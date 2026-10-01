/**
 * The registration form builder's draft model (`NET-1`, `RSVP-1`; P100j ·
 * TASK-100j; feature map §27 row 3; ADR-139).
 *
 * A builder edits text boxes, and a stored field is typed: options are a list,
 * a range is numbers. So the screen holds a {@link DraftField} — every box as
 * the organizer typed it — and {@link fieldOf} turns it into the field the API
 * takes. Every rule is the contracts' (`validateRegistrationForm`, the field
 * schema, `builderFieldKinds`) with the rules the API resolved for this
 * organizer (`GET …/rsvp-settings/form-rules`): nothing here decides what a
 * form may say, it only says it in boxes.
 *
 * ## A question saved unchanged is sent back exactly as it was read
 *
 * The API does not re-judge a saved question by the rules about its own
 * content (ADR-139 §2) — that is what lets an organizer whose builder was
 * switched off still change the rest of the form. It recognises "unchanged" by
 * comparing the field, so a draft nobody touched sends its `original` rather
 * than a rebuilt copy that could differ by an `integer: false` the boxes cannot
 * show. A saved question the builder is now off for is drawn **locked**: it can
 * be removed or moved, not edited, because any edit would make it new and
 * refused.
 */

import {
  builderKindOf,
  FormFieldSchema,
  isChoiceField,
  LEGACY_YES_NO_OPTIONS,
  needsFormBuilder,
  storedTypeOf,
  validateRegistrationForm,
  formRulesOf,
  type BuilderFieldKind,
  type FieldError,
  type FormField,
  type FormProblemCode,
  type RegistrationFormRulesView,
} from '@jeiger/contracts';

export interface DraftField {
  /** The question's id: fixed once made, because a condition and the stored answers name it. */
  readonly id: string;
  readonly kind: BuilderFieldKind;
  readonly label: string;
  readonly required: boolean;
  /** One option per line. */
  readonly options: string;
  readonly min: string;
  readonly max: string;
  readonly integer: boolean;
  readonly maxSelections: string;
  /** `''` for "always asked". */
  readonly showWhenFieldId: string;
  /** `''` for "once answered at all". */
  readonly showWhenEquals: string;
  /** `''` for "not a sensitive question". */
  readonly sensitive: string;
  /** The field as saved; sent unchanged while {@link dirty} is false. */
  readonly original?: FormField;
  readonly dirty: boolean;
  /** Saved, and needing the builder while it is off: kept, not editable. */
  readonly locked: boolean;
}

/** A saved field as boxes. */
export function draftOf(field: FormField, builder: boolean): DraftField {
  const kind = builderKindOf(field, builder);
  return {
    id: field.id,
    kind,
    label: field.label,
    required: field.required,
    options: kind === 'yes_no' ? '' : (field.options ?? []).join('\n'),
    min: field.min === undefined ? '' : String(field.min),
    max: field.max === undefined ? '' : String(field.max),
    integer: field.integer === true,
    maxSelections: field.maxSelections === undefined ? '' : String(field.maxSelections),
    showWhenFieldId: field.showWhen?.fieldId ?? '',
    showWhenEquals: field.showWhen?.equals ?? '',
    sensitive: field.sensitive ?? '',
    original: field,
    dirty: false,
    locked: !builder && needsFormBuilder(field),
  };
}

/** The first `q<n>` no question uses. */
export function nextFieldId(drafts: readonly DraftField[]): string {
  const used = new Set(drafts.map((draft) => draft.id));
  let n = drafts.length + 1;
  while (used.has(`q${n}`)) n += 1;
  return `q${n}`;
}

/** A new, empty question of one kind. */
export function newDraft(kind: BuilderFieldKind, drafts: readonly DraftField[]): DraftField {
  return {
    id: nextFieldId(drafts),
    kind,
    label: '',
    required: false,
    options: '',
    min: '',
    max: '',
    integer: false,
    maxSelections: '',
    showWhenFieldId: '',
    showWhenEquals: '',
    sensitive: '',
    dirty: true,
    locked: false,
  };
}

/** A draft with some boxes changed: from then on it is a new question to the API. */
export function edited(draft: DraftField, change: Partial<DraftField>): DraftField {
  return { ...draft, ...change, dirty: true };
}

function lines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** A box as a number, `NaN` when it is not one (the schema then names it). */
function numberOf(text: string): number | undefined {
  const trimmed = text.trim();
  return trimmed.length === 0 ? undefined : Number(trimmed);
}

/** The field the API takes. Boxes a kind does not use are left out, never sent empty. */
export function fieldOf(draft: DraftField): FormField {
  if (!draft.dirty && draft.original !== undefined) return draft.original;
  const type = storedTypeOf(draft.kind);
  const min = type === 'number' ? numberOf(draft.min) : undefined;
  const max = type === 'number' ? numberOf(draft.max) : undefined;
  const maxSelections = type === 'multi_select' ? numberOf(draft.maxSelections) : undefined;
  return {
    id: draft.id,
    type,
    label: draft.label.trim(),
    required: draft.required,
    ...(draft.kind === 'yes_no'
      ? { options: [...LEGACY_YES_NO_OPTIONS] }
      : isChoiceField(type)
        ? { options: lines(draft.options) }
        : {}),
    ...(min === undefined ? {} : { min }),
    ...(max === undefined ? {} : { max }),
    ...(type === 'number' && draft.integer ? { integer: true } : {}),
    ...(maxSelections === undefined ? {} : { maxSelections }),
    ...(draft.showWhenFieldId === ''
      ? {}
      : {
          showWhen: {
            fieldId: draft.showWhenFieldId,
            ...(draft.showWhenEquals === '' ? {} : { equals: draft.showWhenEquals }),
          },
        }),
    ...(draft.sensitive === '' ? {} : { sensitive: draft.sensitive }),
  };
}

/** A problem with a code a screen can word; `shape` keeps the contracts' sentence. */
export interface BuilderProblem {
  readonly code: FormProblemCode | 'label_missing' | 'not_a_number';
  readonly message: string;
}

/**
 * Every problem with the draft, by question id (`''` for the form as a
 * whole): the field schema's own refusals first, then the builder's rules
 * exactly as the API will apply them.
 */
export function builderProblems(
  drafts: readonly DraftField[],
  rules: RegistrationFormRulesView,
  saved: readonly FormField[],
): Map<string, BuilderProblem[]> {
  const problems = new Map<string, BuilderProblem[]>();
  const add = (fieldId: string, problem: BuilderProblem): void => {
    const list = problems.get(fieldId) ?? [];
    if (!list.some((known) => known.code === problem.code && known.message === problem.message)) {
      list.push(problem);
    }
    problems.set(fieldId, list);
  };

  const fields = drafts.map(fieldOf);
  for (const field of fields) {
    if (field.label.length === 0) {
      add(field.id, { code: 'label_missing', message: 'Write the question.' });
    }
    const numbers = [field.min, field.max, field.maxSelections];
    if (numbers.some((n) => n !== undefined && !Number.isFinite(n))) {
      add(field.id, { code: 'not_a_number', message: 'That is not a number.' });
    }
    // What the schema refuses beyond those two: a selection limit below one or
    // not whole, a label past the wire ceiling. Its per-type rules (`custom`)
    // arrive below as `shape`, so they are not worded twice.
    for (const issue of FormFieldSchema.safeParse(field).error?.issues ?? []) {
      const path = String(issue.path[0] ?? '');
      if (issue.code === 'custom' || ['label', 'min', 'max'].includes(path)) continue;
      if (path === 'maxSelections' && !Number.isFinite(field.maxSelections)) continue;
      add(field.id, { code: 'shape', message: issue.message });
    }
  }
  for (const problem of validateRegistrationForm(fields, formRulesOf(rules), saved)) {
    add(problem.fieldId ?? '', { code: problem.code, message: problem.message });
  }
  return problems;
}

/** Where a builder problem rides on an action's `fieldErrors`. */
export const QUESTIONS_PATH = 'questions';

/** A problem as an action's field error: `questions.<id>`, or `questions` for the whole form. */
export function questionPathOf(fieldId: string | null): string {
  return fieldId === null || fieldId === '' ? QUESTIONS_PATH : `${QUESTIONS_PATH}.${fieldId}`;
}

/**
 * The problems a refused save carried (`details.problems`, ADR-139 §2), as the
 * action passed them on — so a rule that changed between this screen's read
 * and the save still lands beside its question.
 */
export function refusedProblems(fieldErrors: readonly FieldError[]): Map<string, BuilderProblem[]> {
  const problems = new Map<string, BuilderProblem[]>();
  for (const error of fieldErrors) {
    if (error.path !== QUESTIONS_PATH && !error.path.startsWith(`${QUESTIONS_PATH}.`)) continue;
    const key = error.path.slice(QUESTIONS_PATH.length + 1);
    problems.set(key, [
      ...(problems.get(key) ?? []),
      { code: error.code as FormProblemCode, message: error.message },
    ]);
  }
  return problems;
}

/** The earlier questions a condition may watch: conditions point backwards. */
export function conditionTargets(
  drafts: readonly DraftField[],
  index: number,
): readonly DraftField[] {
  return drafts.slice(0, index).filter((draft) => draft.label.trim().length > 0);
}

/** The values a condition on this question may wait for: its options, when it has any. */
export function conditionValues(target: DraftField | undefined): string[] {
  if (target === undefined) return [];
  if (target.kind === 'yes_no') return [...LEGACY_YES_NO_OPTIONS];
  return isChoiceField(storedTypeOf(target.kind)) ? lines(target.options) : [];
}

/** Move one question up or down; anything past either end is left where it is. */
export function moved(
  drafts: readonly DraftField[],
  index: number,
  by: -1 | 1,
): readonly DraftField[] {
  const to = index + by;
  if (index < 0 || to < 0 || index >= drafts.length || to >= drafts.length) return drafts;
  const next = [...drafts];
  const [taken] = next.splice(index, 1);
  if (taken !== undefined) next.splice(to, 0, taken);
  return next;
}
