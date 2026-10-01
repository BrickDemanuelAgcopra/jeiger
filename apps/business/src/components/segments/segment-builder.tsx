'use client';

/**
 * The saved-segment builder (P100k · TASK-100k over P100e; `NET-1`'s "member
 * segmentation", feature map §27 row 3, §32 "segment builder"; ADR-140).
 *
 * One fieldset per rule the subject answers (`SEGMENT_RULES_BY_SUBJECT` — a
 * network's adds "in these groups"), each ticked to be used; the ticked rules
 * are ANDed, and each says its own "any of" inside itself (q931), so the form
 * reads as one sentence. The boxes are a draft (`SegmentDraft`) and become
 * rules only through `rulesOfDraft` — the contracts' `SegmentRuleSchema` — so
 * the live count is asked only of a definition the API would parse, and a
 * refusal comes back beside its rule.
 *
 * **The live count** is the API's (`POST /broadcast-segments/count`, through
 * `countSegmentDraftAction`), asked a moment after the boxes stop changing and
 * announced politely; an answer to an older draft is dropped. It is "N of M":
 * the members matched, of the members the rules were asked about.
 *
 * The values a rule names come from their owners (`SegmentChoices`): a choice
 * list that could not be read says so, and a saved value no longer listed (an
 * event past the list, an interest retired from the catalogue) is still drawn,
 * ticked, so re-saving does not silently drop it.
 */

import { useActionState, useEffect, useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import {
  SEGMENT_DAYS_MAX,
  SEGMENT_NAME_MAX,
  SEGMENT_RSVP_STATUSES,
  type SegmentCount,
  type SegmentRsvpStatus,
  type SegmentRuleKind,
  type SegmentView,
} from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { countSegmentDraftAction, saveSegmentAction } from '@/actions/segment.actions';
import { SUBJECT_ID_FIELD, type ConsoleBroadcastSubject } from '@/lib/broadcast-form';
import {
  EMPTY_SEGMENT_DRAFT,
  SEGMENT_FIELDS,
  builderKinds,
  draftOfRules,
  ruleFieldPath,
  rulesOfDraft,
  type SegmentDraft,
} from '@/lib/segment-form';
import { submitWithoutReset } from '@/lib/client/submit-without-reset';

/** The builder's boxes — `SegmentChoices` from `lib/server/segments`, as plain props. */
export interface BuilderChoices {
  readonly groups?: readonly { readonly key: string; readonly label: string }[] | null;
  readonly events:
    | readonly {
        readonly id: string;
        readonly title: string | null;
        readonly startsAt: string | null;
        readonly groupName: string | null;
      }[]
    | null;
  readonly interests: readonly { readonly key: string; readonly label: string }[] | null;
}

type CountState =
  | { readonly status: 'idle' }
  | { readonly status: 'counting' }
  | { readonly status: 'counted'; readonly count: SegmentCount }
  | { readonly status: 'failed' };

/** How long the boxes must be still before the count is asked. */
const COUNT_DELAY_MS = 600;

function errorFor(result: ActionResult<never> | undefined, path: string): string | undefined {
  if (result === undefined || result.ok) return undefined;
  return result.fieldErrors.find((error) => error.path === path)?.message;
}

function toggled<T>(list: readonly T[], value: T, on: boolean): readonly T[] {
  return on ? (list.includes(value) ? list : [...list, value]) : list.filter((v) => v !== value);
}

export function SegmentBuilder({
  subject,
  csrfField,
  choices,
  locale,
  segment,
}: {
  readonly subject: ConsoleBroadcastSubject;
  readonly csrfField: React.ReactNode;
  readonly choices: BuilderChoices;
  readonly locale: string;
  /** The segment being changed; absent for a new one. */
  readonly segment?: SegmentView | undefined;
}): React.JSX.Element {
  const t = useTranslations('segments.builder');
  const formRef = useRef<HTMLFormElement>(null);
  const [name, setName] = useState(segment?.name ?? '');
  const [draft, setDraft] = useState<SegmentDraft>(
    segment === undefined ? EMPTY_SEGMENT_DRAFT : draftOfRules(segment.rules),
  );
  const [count, setCount] = useState<CountState>({ status: 'idle' });
  const asked = useRef(0);
  const [result, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    saveSegmentAction,
    IDLE,
  );

  const built = rulesOfDraft(subject.type, draft);
  const ready = built.ok;
  // The definition the count is about; the draft's unticked boxes do not change it.
  const fingerprint = built.ok ? JSON.stringify(built.rules) : null;

  useEffect(() => {
    if (fingerprint === null) return undefined;
    const ticket = ++asked.current;
    const timer = setTimeout(() => {
      const form = formRef.current;
      if (form === null) return;
      setCount({ status: 'counting' });
      void (async () => {
        let next: CountState;
        try {
          const answer = await countSegmentDraftAction(new FormData(form));
          next = answer.ok ? { status: 'counted', count: answer.data } : { status: 'failed' };
        } catch {
          next = { status: 'failed' };
        }
        if (ticket === asked.current) setCount(next);
      })();
    }, COUNT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [fingerprint]);

  const patch = (change: Partial<SegmentDraft>): void => setDraft({ ...draft, ...change });
  const when = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
  const rulesError = errorFor(result, 'rules');

  return (
    <form
      ref={formRef}
      onSubmit={submitWithoutReset(action)}
      className="flex flex-col gap-5"
      aria-label={segment === undefined ? t('newLabel') : t('editLabel')}
      data-testid="segment-builder"
    >
      {csrfField}
      <input type="hidden" name={SUBJECT_ID_FIELD[subject.type]} value={subject.id} />
      {segment === undefined ? null : (
        <input type="hidden" name={SEGMENT_FIELDS.segmentId} value={segment.id} />
      )}

      <Input
        name={SEGMENT_FIELDS.name}
        label={t('name')}
        hint={t('nameHint')}
        maxLength={SEGMENT_NAME_MAX}
        required
        value={name}
        onChange={(event) => setName(event.target.value)}
        error={errorFor(result, SEGMENT_FIELDS.name)}
        data-testid="segment-name"
      />

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-sm font-medium">{t('rulesLegend')}</legend>
        <p className="text-xs text-foreground-muted">{t('rulesHint')}</p>
        {builderKinds(subject.type).map((kind) => (
          <RuleFieldset
            key={kind}
            kind={kind}
            ticked={draft.kinds.includes(kind)}
            onTick={(on) => patch({ kinds: toggled(draft.kinds, kind, on) })}
            error={errorFor(result, ruleFieldPath(kind))}
          >
            <RuleBoxes kind={kind} draft={draft} patch={patch} choices={choices} when={when} />
          </RuleFieldset>
        ))}
        {rulesError === undefined ? null : (
          <p role="alert" className="text-sm text-danger">
            {rulesError}
          </p>
        )}
      </fieldset>

      <output
        aria-live="polite"
        className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm"
        data-testid="segment-count"
        data-count={count.status === 'counted' ? String(count.count.count) : undefined}
      >
        {!ready
          ? t('countWaiting')
          : count.status === 'counted'
            ? t('countOf', { count: count.count.count, population: count.count.population })
            : count.status === 'failed'
              ? t('countFailed')
              : t('counting')}
      </output>

      <Refusal result={result} />

      <div>
        <Button type="submit" loading={pending} data-testid="segment-save">
          {segment === undefined ? t('save') : t('saveChanges')}
        </Button>
      </div>
    </form>
  );
}

function RuleFieldset({
  kind,
  ticked,
  onTick,
  error,
  children,
}: {
  readonly kind: SegmentRuleKind;
  readonly ticked: boolean;
  readonly onTick: (on: boolean) => void;
  readonly error: string | undefined;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('segments.rules');
  const errorId = useId();
  return (
    <fieldset
      className="flex flex-col gap-2 rounded-md border border-border p-3"
      aria-describedby={error === undefined ? undefined : errorId}
      data-testid={`segment-rule-${kind}`}
    >
      <legend className="sr-only">{t(`${kind}.label`)}</legend>
      <label className="flex items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          name={SEGMENT_FIELDS.kinds}
          value={kind}
          checked={ticked}
          onChange={(event) => onTick(event.target.checked)}
          data-testid={`segment-use-${kind}`}
        />
        <span>{t(`${kind}.label`)}</span>
      </label>
      {ticked ? <div className="flex flex-col gap-2 pl-6">{children}</div> : null}
      {error === undefined ? null : (
        <p id={errorId} role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </fieldset>
  );
}

function RuleBoxes({
  kind,
  draft,
  patch,
  choices,
  when,
}: {
  readonly kind: SegmentRuleKind;
  readonly draft: SegmentDraft;
  readonly patch: (change: Partial<SegmentDraft>) => void;
  readonly choices: BuilderChoices;
  readonly when: Intl.DateTimeFormat;
}): React.JSX.Element {
  const t = useTranslations('segments.rules');
  switch (kind) {
    case 'group':
      return (
        <ChoiceBoxes
          name={SEGMENT_FIELDS.groupIds}
          legend={t('group.pick')}
          choices={choices.groups ?? null}
          picked={draft.groupIds}
          onChange={(groupIds) => patch({ groupIds })}
          unread={t('group.unread')}
          none={t('group.none')}
          missing={t('group.missing')}
          testId="segment-groups"
        />
      );
    case 'joined_within':
      return (
        <Input
          type="number"
          name={SEGMENT_FIELDS.joinedDays}
          label={t('joined_within.days')}
          min={1}
          max={SEGMENT_DAYS_MAX}
          step={1}
          inputMode="numeric"
          value={draft.joinedDays}
          onChange={(event) => patch({ joinedDays: event.target.value })}
          data-testid="segment-joined-days"
        />
      );
    case 'attended':
      return (
        <Input
          type="number"
          name={SEGMENT_FIELDS.attendedDays}
          label={t('attended.days')}
          min={1}
          max={SEGMENT_DAYS_MAX}
          step={1}
          inputMode="numeric"
          value={draft.attendedDays}
          onChange={(event) => patch({ attendedDays: event.target.value })}
          data-testid="segment-attended-days"
        />
      );
    case 'rsvp_status':
      return <RsvpBoxes draft={draft} patch={patch} events={choices.events} when={when} />;
    case 'topics':
      return (
        <ChoiceBoxes
          name={SEGMENT_FIELDS.interests}
          legend={t('topics.pick')}
          hint={t('topics.publicOnly')}
          choices={choices.interests}
          picked={draft.interests}
          onChange={(interests) => patch({ interests })}
          unread={t('topics.unread')}
          none={t('topics.none')}
          missing={t('topics.missing')}
          testId="segment-interests"
        />
      );
  }
}

function RsvpBoxes({
  draft,
  patch,
  events,
  when,
}: {
  readonly draft: SegmentDraft;
  readonly patch: (change: Partial<SegmentDraft>) => void;
  readonly events: BuilderChoices['events'];
  readonly when: Intl.DateTimeFormat;
}): React.JSX.Element {
  const t = useTranslations('segments.rules.rsvp_status');
  const selectId = useId();
  const listed = events ?? [];
  const unlisted = draft.eventId !== '' && !listed.some((event) => event.id === draft.eventId);
  return (
    <>
      {events === null ? <p className="text-sm text-foreground-muted">{t('unread')}</p> : null}
      <div className="flex flex-col gap-1.5">
        <label htmlFor={selectId} className="text-sm">
          {t('event')}
        </label>
        <select
          id={selectId}
          name={SEGMENT_FIELDS.eventId}
          value={draft.eventId}
          onChange={(event) => patch({ eventId: event.target.value })}
          className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
          data-testid="segment-event"
        >
          <option value="">{listed.length === 0 ? t('noEvents') : t('chooseEvent')}</option>
          {unlisted ? <option value={draft.eventId}>{t('unlisted')}</option> : null}
          {listed.map((event) => (
            <option key={event.id} value={event.id}>
              {[
                event.title ?? t('untitled'),
                event.startsAt === null ? null : when.format(new Date(event.startsAt)),
                event.groupName,
              ]
                .filter((part): part is string => part !== null)
                .join(' · ')}
            </option>
          ))}
        </select>
      </div>
      <fieldset className="flex flex-wrap gap-x-4 gap-y-1" data-testid="segment-statuses">
        <legend className="mb-1 text-sm">{t('answers')}</legend>
        {SEGMENT_RSVP_STATUSES.map((status: SegmentRsvpStatus) => (
          <label key={status} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              name={SEGMENT_FIELDS.statuses}
              value={status}
              checked={draft.statuses.includes(status)}
              onChange={(event) =>
                patch({ statuses: toggled(draft.statuses, status, event.target.checked) })
              }
            />
            <span>{t(`status.${status}`)}</span>
          </label>
        ))}
      </fieldset>
    </>
  );
}

function ChoiceBoxes({
  name,
  legend,
  hint,
  choices,
  picked,
  onChange,
  unread,
  none,
  missing,
  testId,
}: {
  readonly name: string;
  readonly legend: string;
  readonly hint?: string;
  readonly choices: readonly { readonly key: string; readonly label: string }[] | null;
  readonly picked: readonly string[];
  readonly onChange: (picked: readonly string[]) => void;
  readonly unread: string;
  readonly none: string;
  /** The label for a saved value no longer offered. */
  readonly missing: string;
  readonly testId: string;
}): React.JSX.Element {
  const offered = choices ?? [];
  const stale = picked.filter((key) => !offered.some((choice) => choice.key === key));
  const rows = [...offered, ...stale.map((key) => ({ key, label: `${missing} (${key})` }))];
  return (
    <fieldset className="flex max-h-60 flex-col gap-1 overflow-y-auto" data-testid={testId}>
      <legend className="mb-1 text-sm">{legend}</legend>
      {hint === undefined ? null : <p className="text-xs text-foreground-muted">{hint}</p>}
      {choices === null ? <p className="text-sm text-foreground-muted">{unread}</p> : null}
      {choices !== null && rows.length === 0 ? (
        <p className="text-sm text-foreground-muted">{none}</p>
      ) : null}
      {rows.map((choice) => (
        <label key={choice.key} className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name={name}
            value={choice.key}
            checked={picked.includes(choice.key)}
            onChange={(event) => onChange(toggled(picked, choice.key, event.target.checked))}
          />
          <span>{choice.label}</span>
        </label>
      ))}
    </fieldset>
  );
}

/** A refusal worded by its reason; field errors are drawn beside their boxes. */
function Refusal({
  result,
}: {
  readonly result: ActionResult<never> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('segments.builder');
  if (result === undefined || result.ok) return null;
  const message =
    result.fieldErrors.length > 0
      ? t('checkFields')
      : result.code === 'flag'
        ? t('switchedOff')
        : result.code === 'segments_full'
          ? t('full')
          : result.message;
  return (
    <p
      role="alert"
      className="rounded-md border border-danger bg-danger-soft px-3 py-2 text-sm text-foreground"
      data-testid="segment-refusal"
    >
      {message}
    </p>
  );
}
