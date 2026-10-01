/**
 * The saved-segment builder's control names, its draft and the rules it
 * becomes (P100k · TASK-100k over P100e's `/broadcast-segments`; `NET-1`'s
 * "member segmentation & campaigns", feature map §27 row 3, §32; ADR-140).
 *
 * Pure — imported by the builder (a Client Component), the actions and the
 * tests — so the boxes the organizer ticks, the live count's request and the
 * save are one translation. What a rule **means** is the contracts' (the
 * closed `SEGMENT_RULE_KINDS`, `SegmentRuleSchema`); which rules a subject
 * answers is `SEGMENT_RULES_BY_SUBJECT`. Nothing here restates either: a
 * draft becomes rules only through `SegmentRuleSchema`, rule by rule, so a box
 * the API would refuse is refused here first, beside that rule.
 *
 * A segment's rules are **positional** on the wire (`rules.1.groupIds`), and
 * the builder draws one fieldset per **kind**. The rules are always built in
 * `SEGMENT_RULE_KINDS` order, so {@link fieldErrorsByKind} can carry a
 * refusal at a position back to the fieldset of the rule that was there.
 */

import {
  SEGMENT_RULES_BY_SUBJECT,
  SEGMENT_RSVP_STATUSES,
  SegmentNameSchema,
  SegmentRuleSchema,
  type FieldError,
  type SegmentRsvpStatus,
  type SegmentRule,
  type SegmentRuleKind,
  type SegmentRuleOf,
  type SegmentSubjectType,
} from '@jeiger/contracts';

import { SUBJECT_ID_FIELD, type ConsoleBroadcastSubject } from '@/lib/broadcast-form';
import { groupConsolePath } from '@/lib/group-nav';
import { networkConsolePath } from '@/lib/network-nav';

export const SEGMENT_FIELDS = {
  segmentId: 'segmentId',
  name: 'name',
  /** One checkbox per rule kind the subject answers; ticked means "use this rule". */
  kinds: 'ruleKinds',
  groupIds: 'groupIds',
  joinedDays: 'joinedDays',
  attendedDays: 'attendedDays',
  eventId: 'eventId',
  statuses: 'statuses',
  interests: 'interests',
  confirm: 'confirm',
} as const;

/** The query the list reads after a save or a delete, naming what happened. */
export const SEGMENT_DONE_PARAM = 'done';
export const SEGMENT_DONE = ['saved', 'deleted'] as const;
export type SegmentDone = (typeof SEGMENT_DONE)[number];

/** Where a field error about a whole rule is bound: its fieldset. */
export function ruleFieldPath(kind: SegmentRuleKind): string {
  return `rule.${kind}`;
}

/** The section, or one segment's page under it. */
export function segmentsPath(subject: ConsoleBroadcastSubject, segmentId?: string): string {
  const section =
    segmentId === undefined ? 'segments' : `segments/${encodeURIComponent(segmentId)}`;
  return subject.type === 'group'
    ? groupConsolePath(subject.id, section)
    : networkConsolePath(subject.id, section);
}

/** The rule kinds a subject's builder draws, in the contracts' order. */
export function builderKinds(subjectType: SegmentSubjectType): readonly SegmentRuleKind[] {
  return SEGMENT_RULES_BY_SUBJECT[subjectType];
}

/* ----------------------------------------------------------------- draft */

/** Every box as typed. A number box stays a string until the rule is built. */
export interface SegmentDraft {
  readonly kinds: readonly SegmentRuleKind[];
  readonly groupIds: readonly string[];
  readonly joinedDays: string;
  readonly attendedDays: string;
  readonly eventId: string;
  readonly statuses: readonly SegmentRsvpStatus[];
  readonly interests: readonly string[];
}

export const EMPTY_SEGMENT_DRAFT: SegmentDraft = {
  kinds: [],
  groupIds: [],
  joinedDays: '30',
  attendedDays: '90',
  eventId: '',
  statuses: ['going'],
  interests: [],
};

/** A saved segment's rules as the boxes that would build them again. */
export function draftOfRules(rules: readonly SegmentRule[]): SegmentDraft {
  const of = <K extends SegmentRuleKind>(kind: K): SegmentRuleOf<K> | undefined =>
    rules.find((rule): rule is SegmentRuleOf<K> => rule.kind === kind);
  const group = of('group');
  const joined = of('joined_within');
  const attended = of('attended');
  const rsvp = of('rsvp_status');
  const topics = of('topics');
  return {
    kinds: rules.map((rule) => rule.kind),
    groupIds: group?.groupIds ?? EMPTY_SEGMENT_DRAFT.groupIds,
    joinedDays: joined === undefined ? EMPTY_SEGMENT_DRAFT.joinedDays : String(joined.days),
    attendedDays:
      attended === undefined ? EMPTY_SEGMENT_DRAFT.attendedDays : String(attended.withinDays),
    eventId: rsvp?.eventId ?? EMPTY_SEGMENT_DRAFT.eventId,
    statuses: rsvp?.statuses ?? EMPTY_SEGMENT_DRAFT.statuses,
    interests: topics?.interests ?? EMPTY_SEGMENT_DRAFT.interests,
  };
}

/** A whole number as typed, or `NaN` — never `Number('')`'s zero. */
function wholeNumber(typed: string): number {
  return /^\d+$/u.test(typed.trim()) ? Number(typed.trim()) : Number.NaN;
}

function candidateOf(kind: SegmentRuleKind, draft: SegmentDraft): unknown {
  switch (kind) {
    case 'group':
      return { kind, groupIds: draft.groupIds };
    case 'joined_within':
      return { kind, days: wholeNumber(draft.joinedDays) };
    case 'attended':
      return { kind, withinDays: wholeNumber(draft.attendedDays) };
    case 'rsvp_status':
      return { kind, eventId: draft.eventId, statuses: draft.statuses };
    case 'topics':
      return { kind, interests: draft.interests };
  }
}

/** The message each kind's refusal is worded with, by the box that is wrong. */
const RULE_PROBLEM: Readonly<Record<SegmentRuleKind, string>> = {
  group: 'Pick at least one group.',
  joined_within: 'Give a number of days.',
  attended: 'Give a number of days.',
  rsvp_status: 'Pick an event and at least one answer.',
  topics: 'Pick at least one interest.',
};

export type SegmentRulesResult =
  | { readonly ok: true; readonly rules: readonly SegmentRule[] }
  | { readonly ok: false; readonly fieldErrors: readonly FieldError[] };

/**
 * The draft's ticked rules, each judged by `SegmentRuleSchema`, in the
 * contracts' order. A kind the subject does not answer is dropped, never sent;
 * a ticked rule that does not parse is a field error on its fieldset; no
 * ticked rule at all is one on `rules`.
 */
export function rulesOfDraft(
  subjectType: SegmentSubjectType,
  draft: SegmentDraft,
): SegmentRulesResult {
  const ticked = new Set(draft.kinds);
  const rules: SegmentRule[] = [];
  const fieldErrors: FieldError[] = [];
  for (const kind of builderKinds(subjectType)) {
    if (!ticked.has(kind)) continue;
    const parsed = SegmentRuleSchema.safeParse(candidateOf(kind, draft));
    if (parsed.success) rules.push(parsed.data);
    else {
      fieldErrors.push({ path: ruleFieldPath(kind), code: 'invalid', message: RULE_PROBLEM[kind] });
    }
  }
  if (fieldErrors.length > 0) return { ok: false, fieldErrors };
  if (rules.length === 0) {
    return {
      ok: false,
      fieldErrors: [{ path: 'rules', code: 'required', message: 'Add at least one rule.' }],
    };
  }
  return { ok: true, rules };
}

/* ------------------------------------------------------------- the form */

function strings(form: FormData, name: string): string[] {
  return form.getAll(name).filter((value): value is string => typeof value === 'string');
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

const KINDS: ReadonlySet<string> = new Set(builderKinds('network'));
const STATUSES: ReadonlySet<string> = new Set(SEGMENT_RSVP_STATUSES);

/** The draft a submitted builder carries. Unknown kinds and statuses are dropped. */
export function draftOfForm(form: FormData): SegmentDraft {
  return {
    kinds: strings(form, SEGMENT_FIELDS.kinds).filter((kind): kind is SegmentRuleKind =>
      KINDS.has(kind),
    ),
    groupIds: strings(form, SEGMENT_FIELDS.groupIds),
    joinedDays: text(form, SEGMENT_FIELDS.joinedDays),
    attendedDays: text(form, SEGMENT_FIELDS.attendedDays),
    eventId: text(form, SEGMENT_FIELDS.eventId),
    statuses: strings(form, SEGMENT_FIELDS.statuses).filter((status): status is SegmentRsvpStatus =>
      STATUSES.has(status),
    ),
    interests: strings(form, SEGMENT_FIELDS.interests),
  };
}

/** The name box, judged by the contracts' rule. */
export function segmentNameOf(
  form: FormData,
):
  | { readonly ok: true; readonly name: string }
  | { readonly ok: false; readonly error: FieldError } {
  const parsed = SegmentNameSchema.safeParse(text(form, SEGMENT_FIELDS.name));
  return parsed.success
    ? { ok: true, name: parsed.data }
    : {
        ok: false,
        error: { path: SEGMENT_FIELDS.name, code: 'invalid', message: 'Give the segment a name.' },
      };
}

/**
 * The subject a form names, by the **exactly-one** rule (`sponsorOwnerOf`'s):
 * a `groupId` or a `networkId`, never both and never neither.
 */
export function segmentSubjectOf(form: FormData): ConsoleBroadcastSubject | undefined {
  const groupId = text(form, SUBJECT_ID_FIELD.group);
  const networkId = text(form, SUBJECT_ID_FIELD.network);
  if (groupId.length > 0 && networkId.length === 0) return { type: 'group', id: groupId };
  if (networkId.length > 0 && groupId.length === 0) return { type: 'network', id: networkId };
  return undefined;
}

/**
 * A refusal's field errors moved from the wire's positions to the builder's
 * fieldsets: `rules.1.groupIds` → `rule.group` when the second rule sent was
 * the `group` rule. A path that names no position (`name`, `rules`) is kept.
 */
export function fieldErrorsByKind(
  rules: readonly SegmentRule[],
  errors: readonly FieldError[],
): FieldError[] {
  return errors.map((error) => {
    const match = /^rules\.(\d+)(?:\.|$)/u.exec(error.path);
    const kind = match === null ? undefined : rules[Number(match[1])]?.kind;
    return kind === undefined ? error : { ...error, path: ruleFieldPath(kind) };
  });
}
