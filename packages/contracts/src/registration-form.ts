/**
 * The registration form builder — `NET-1`, `RSVP-1` (P100d · TASK-100d; feature
 * map §27 row 3; ADR-139).
 *
 * > "Pro event templates, registration form builder (text/textarea/number/email/
 * > phone/dropdown/radio/checkbox/multi/date/required/conditional/consent)" —
 * > Super Admin: "Field types, max questions, sensitive-field restrictions,
 * > retention, export/consent permissions"
 *
 * It **replaces** P48's four question types rather than sitting beside them: an
 * event has one list of questions (`event_rsvp_settings.questions_json`) and
 * one list of answers per RSVP (`rsvps.answers_json`), and a second "form"
 * column would leave every reader asking which of the two is the real one.
 *
 * ## Old rows read as the new shape, and nothing rewrites them
 *
 * `upgradeLegacyField` is applied by the schema (`z.preprocess`) and by the
 * API's column transformer, so a row P48 wrote — and a body an old phone build
 * still sends — reads as a field of this file:
 *
 * | P48 | now |
 * |---|---|
 * | `short_text` | `text` |
 * | `long_text` | `textarea` |
 * | `single_select` | `dropdown` |
 * | `yes_no` | `radio` with the options `yes`, `no` |
 *
 * P48's answers were strings, and every one stays valid: `yes`/`no` are the
 * radio's options. **No migration rewrites the JSON** — the release before this
 * one parses `questions_json` with P48's closed enum, so a rewritten row would
 * break a rollback (CLAUDE.md, `deploy.yml`).
 *
 * ## What is pure and lives here
 *
 * - `validateRegistrationForm` — the builder's rules: count, ids, label length,
 *   enabled types, conditions that point backwards at a real field and value,
 *   and the sensitive-field rules. Every config value arrives as an argument.
 * - `checkRegistrationAnswers` — one attendee's answers against a form: every
 *   refusal **names its field**, which is what lets a client put the message
 *   beside the control (the property test's second half).
 * - `visibleFieldIds` — which fields are asked, given the answers so far.
 *
 * The API asks both with the resolved config; a client may ask them first.
 */

import { z } from 'zod';

/* --------------------------------------------------------------- field types */

/** Feature map §27's list, in its order; `multi` is `multi_select`. */
export const FORM_FIELD_TYPES = [
  'text',
  'textarea',
  'number',
  'email',
  'phone',
  'dropdown',
  'radio',
  'checkbox',
  'multi_select',
  'date',
  'consent',
] as const;
export const FormFieldTypeSchema = z.enum(FORM_FIELD_TYPES);
export type FormFieldType = z.infer<typeof FormFieldTypeSchema>;

/** P48's four, still accepted on the way in and upgraded at once. */
export const LEGACY_RSVP_QUESTION_TYPES = [
  'short_text',
  'long_text',
  'single_select',
  'yes_no',
] as const;
export type LegacyRsvpQuestionType = (typeof LEGACY_RSVP_QUESTION_TYPES)[number];

/** Types whose answer is one or more of `options`. */
export const CHOICE_FIELD_TYPES = ['dropdown', 'radio', 'multi_select'] as const;
/** Types whose answer is a tick (`true`/`false`). */
export const TICK_FIELD_TYPES = ['checkbox', 'consent'] as const;

export function isChoiceField(type: FormFieldType): boolean {
  return (CHOICE_FIELD_TYPES as readonly string[]).includes(type);
}

export function isTickField(type: FormFieldType): boolean {
  return (TICK_FIELD_TYPES as readonly string[]).includes(type);
}

/** The options a P48 `yes_no` question becomes. Its stored answers are exactly these. */
export const LEGACY_YES_NO_OPTIONS = ['yes', 'no'] as const;

/* ------------------------------------------------------------------ a field */

const FIELD_ID = /^[a-z0-9_]{1,40}$/u;

/** A sensitive category key: the config row's own vocabulary. */
export const SensitiveCategoryKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,39}$/u, 'A sensitive category is 1–40 lowercase letters, digits or _.');

/**
 * "Show when another field has a value" — the field it watches, and optionally
 * the value: without `equals` it is shown once that field is answered (ticked,
 * for a tick field); with it, once the answer is (or, for a multi-select,
 * includes) that option.
 */
export const FormFieldConditionSchema = z
  .object({
    fieldId: z.string().regex(FIELD_ID),
    equals: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type FormFieldCondition = z.infer<typeof FormFieldConditionSchema>;

const FormFieldObjectSchema = z
  .object({
    id: z.string().regex(FIELD_ID, 'A question id is 1–40 lowercase letters, digits or _.'),
    type: FormFieldTypeSchema,
    /** The question, or for `consent` the statement being agreed to. */
    label: z.string().trim().min(1).max(2_000),
    /** For a tick field: it must be ticked. */
    required: z.boolean().default(false),
    /** Choice fields only, and at least two there. */
    options: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
    /** `number` only. */
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    /** `number` only: whole numbers. */
    integer: z.boolean().optional(),
    /** `multi_select` only: at most this many chosen. */
    maxSelections: z.int().min(1).max(50).optional(),
    showWhen: FormFieldConditionSchema.optional(),
    /** The sensitive category this question asks about (`rsvp.form_sensitive_fields`). */
    sensitive: SensitiveCategoryKeySchema.optional(),
  })
  .strict();

/**
 * A P48 question as this file's field. Anything that is not an object with a
 * legacy `type` passes through untouched for the schema to judge.
 */
export function upgradeLegacyField(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw;
  const field = raw as Record<string, unknown>;
  switch (field.type) {
    case 'short_text':
      return { ...field, type: 'text' };
    case 'long_text':
      return { ...field, type: 'textarea' };
    case 'single_select':
      return { ...field, type: 'dropdown' };
    case 'yes_no':
      return { ...field, type: 'radio', options: [...LEGACY_YES_NO_OPTIONS] };
    default:
      return raw;
  }
}

/** Every per-type property rule, so the schema and the builder say the same thing. */
function shapeIssues(
  field: z.infer<typeof FormFieldObjectSchema>,
): { path: string; message: string }[] {
  const issues: { path: string; message: string }[] = [];
  const choice = isChoiceField(field.type);
  if (choice) {
    const options = field.options ?? [];
    if (options.length < 2) {
      issues.push({ path: 'options', message: 'A choice question needs at least two options.' });
    } else if (new Set(options).size !== options.length) {
      issues.push({ path: 'options', message: 'Two options are the same.' });
    }
  } else if (field.options !== undefined) {
    issues.push({ path: 'options', message: 'Only a choice question has options.' });
  }
  if (field.type !== 'number') {
    if (field.min !== undefined || field.max !== undefined || field.integer !== undefined) {
      issues.push({ path: 'min', message: 'Only a number question has a range.' });
    }
  } else if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
    issues.push({ path: 'max', message: 'The largest number is below the smallest.' });
  }
  if (field.maxSelections !== undefined) {
    if (field.type !== 'multi_select') {
      issues.push({ path: 'maxSelections', message: 'Only a multi-select has a selection limit.' });
    } else if (field.maxSelections > (field.options?.length ?? 0)) {
      issues.push({ path: 'maxSelections', message: 'The limit is more than the options.' });
    }
  }
  if (field.showWhen?.fieldId === field.id) {
    issues.push({ path: 'showWhen', message: 'A question cannot depend on itself.' });
  }
  if (field.type === 'consent' && field.sensitive !== undefined) {
    issues.push({ path: 'sensitive', message: 'A consent statement is not a sensitive question.' });
  }
  return issues;
}

/**
 * One field. The length ceilings (`rsvp.question_max_length`,
 * `rsvp.max_questions`) and the enabled types are config, checked by
 * `validateRegistrationForm`; the bounds here only stop an absurd body.
 */
export const FormFieldSchema = z.preprocess(
  upgradeLegacyField,
  FormFieldObjectSchema.superRefine((field, context) => {
    for (const issue of shapeIssues(field)) {
      context.addIssue({ code: 'custom', message: issue.message, path: [issue.path] });
    }
  }),
);
export type FormField = z.infer<typeof FormFieldSchema>;

/* ------------------------------------------------------------------ answers */

/**
 * One answer. A string for every typed-in or single-choice field (a number and
 * a date are strings too, so the export and P48's rows need no second shape),
 * `true`/`false` for a tick, a list for a multi-select.
 */
export const FormAnswerValueSchema = z.union([
  z.string().max(20_000),
  z.boolean(),
  z.array(z.string().max(200)).max(50),
]);
export type FormAnswerValue = z.infer<typeof FormAnswerValueSchema>;

export const FormAnswerSchema = z
  .object({ questionId: z.string().min(1).max(40), value: FormAnswerValueSchema })
  .strict();
export type FormAnswer = z.infer<typeof FormAnswerSchema>;

/* ------------------------------------------------------------- config shapes */

/**
 * `rsvp.form_sensitive_fields` — §27's "sensitive-field restrictions" as data.
 *
 * Each entry is a category an organizer may (`allowed`) or may not ask about,
 * and the words that make a question one: a label matching a category's term
 * must **declare** it (`sensitive`), so the rule does not rest on the organizer
 * volunteering a tag. A declared category is never required and its answers
 * leave on an export only when `rsvp.answers_export.includeSensitive` says so.
 *
 * The four dating categories (`SENSITIVE_PROFILE_FIELD_KEYS`) are additionally
 * refused wherever the profile catalogue does not offer that field — the API
 * asks the profile module, so one region rule governs both.
 */
export const SensitiveFieldRuleSchema = z
  .object({
    key: SensitiveCategoryKeySchema,
    allowed: z.boolean(),
    terms: z.array(z.string().trim().min(2).max(60)).max(50),
  })
  .strict();
export type SensitiveFieldRule = z.infer<typeof SensitiveFieldRuleSchema>;

export const SensitiveFieldRulesSchema = z
  .array(SensitiveFieldRuleSchema)
  .max(50)
  .refine((rules) => new Set(rules.map((rule) => rule.key)).size === rules.length, {
    message: 'Two rules share a category.',
  });

/**
 * The shipped list: the profile's four sensitive fields and health. Working
 * defaults (PRD §12 q925) — `allowed`, so the region rule and the declaration
 * are what bite, and the terms are the obvious words, not a classifier.
 */
export const DEFAULT_SENSITIVE_FIELD_RULES: readonly SensitiveFieldRule[] = Object.freeze([
  { key: 'ethnicity', allowed: true, terms: ['ethnicity', 'ethnic', 'race', 'racial'] },
  {
    key: 'orientation',
    allowed: true,
    terms: ['sexual orientation', 'orientation', 'sexuality', 'gay', 'lesbian', 'bisexual'],
  },
  { key: 'religion', allowed: true, terms: ['religion', 'religious', 'faith', 'church'] },
  {
    key: 'political_views',
    allowed: true,
    terms: ['political', 'politics', 'party affiliation', 'vote for'],
  },
  {
    key: 'health',
    allowed: true,
    terms: ['medical condition', 'health condition', 'diagnosis', 'disability', 'medication'],
  },
]);

/**
 * `rsvp.answers_export` — §27's "export/consent permissions": which of an
 * event's roles may download the answers, and whether a sensitive question's
 * answers go with them. Nobody else's export carries an answer at all.
 */
export const ANSWER_EXPORT_ROLES = ['editor', 'host'] as const;
export const AnswersExportPolicySchema = z
  .object({
    roles: z.array(z.enum(ANSWER_EXPORT_ROLES)).max(2),
    includeSensitive: z.boolean(),
  })
  .strict();
export type AnswersExportPolicy = z.infer<typeof AnswersExportPolicySchema>;

/* ------------------------------------------------------------------ builder */

export const FORM_PROBLEM_CODES = [
  'too_many_fields',
  'duplicate_id',
  'label_too_long',
  'shape',
  'type_unavailable',
  'condition_unknown',
  'condition_order',
  'condition_value',
  'sensitive_unknown',
  'sensitive_refused',
  'sensitive_undeclared',
  'sensitive_required',
  'builder_unavailable',
] as const;
export type FormProblemCode = (typeof FORM_PROBLEM_CODES)[number];

export interface FormProblem {
  /** The field the problem is about; `null` for the form as a whole (too many). */
  readonly fieldId: string | null;
  readonly code: FormProblemCode;
  readonly message: string;
}

export interface FormRules {
  readonly maxFields: number;
  readonly labelMaxLength: number;
  readonly fieldTypes: readonly FormFieldType[];
  readonly sensitive: readonly SensitiveFieldRule[];
  /** Categories the caller's region refuses (the dating fields' region rules). */
  readonly regionRefused: ReadonlySet<string>;
  /** The `registration_form_builder` flag: off keeps the form to what P48 could say. */
  readonly builder: boolean;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/** Whether a label contains a term as whole words, case-insensitively. */
export function labelMentions(label: string, term: string): boolean {
  const pattern = new RegExp(
    `(^|[^\\p{L}\\p{N}])${escapeRegExp(term.trim().toLowerCase())}($|[^\\p{L}\\p{N}])`,
    'u',
  );
  return pattern.test(label.toLowerCase());
}

/** The categories a label mentions, in the rules' order. */
export function sensitiveCategoriesMentioned(
  label: string,
  rules: readonly SensitiveFieldRule[],
): string[] {
  return rules
    .filter((rule) => rule.terms.some((term) => labelMentions(label, term)))
    .map((rule) => rule.key);
}

/**
 * Whether a field needs the builder — anything P48's four types could not say.
 * With `registration_form_builder` off a form is held to exactly that.
 */
export function needsFormBuilder(field: FormField): boolean {
  if (field.showWhen !== undefined || field.sensitive !== undefined) return true;
  switch (field.type) {
    case 'text':
    case 'textarea':
    case 'dropdown':
      return false;
    case 'radio': {
      const options = field.options ?? [];
      return !(
        options.length === LEGACY_YES_NO_OPTIONS.length &&
        options.every((option, index) => option === LEGACY_YES_NO_OPTIONS[index])
      );
    }
    default:
      return true;
  }
}

/**
 * Problems about one question's own content that a question **already saved,
 * unchanged** is not re-judged by: a rule that changed after it was written (a
 * type switched off, the builder flag turned back off, a new sensitive term, a
 * shorter label limit) must not stop its organizer saving anything else — a
 * capacity change resends the whole form. Count, ids, shape and conditions are
 * about the form as sent, and always apply.
 */
const SAVED_FIELD_EXEMPT: ReadonlySet<FormProblemCode> = new Set<FormProblemCode>([
  'label_too_long',
  'type_unavailable',
  'builder_unavailable',
  'sensitive_unknown',
  'sensitive_refused',
  'sensitive_undeclared',
  'sensitive_required',
]);

/** A field's content, comparable across a parse and a stored row (`undefined` keys dropped). */
function fieldKey(field: FormField): string {
  return JSON.stringify(field);
}

/**
 * Every rule the builder enforces, in field order. Empty means the form may be
 * saved. Never throws, so a client can show the whole list.
 *
 * @param saved the form as currently stored: a question identical to its saved
 *   self is exempt from `SAVED_FIELD_EXEMPT`'s rules.
 */
export function validateRegistrationForm(
  fields: readonly FormField[],
  rules: FormRules,
  saved: readonly FormField[] = [],
): FormProblem[] {
  const unchanged = new Set(saved.map(fieldKey));
  return checkForm(fields, rules).filter(
    (problem) =>
      problem.fieldId === null ||
      !SAVED_FIELD_EXEMPT.has(problem.code) ||
      !fields.some((field) => field.id === problem.fieldId && unchanged.has(fieldKey(field))),
  );
}

function checkForm(fields: readonly FormField[], rules: FormRules): FormProblem[] {
  const problems: FormProblem[] = [];
  if (fields.length > rules.maxFields) {
    problems.push({
      fieldId: null,
      code: 'too_many_fields',
      message: `A form may ask at most ${rules.maxFields} questions.`,
    });
  }
  const enabled = new Set<string>(rules.fieldTypes);
  const sensitive = new Map(rules.sensitive.map((rule) => [rule.key, rule]));
  const earlier = new Map<string, FormField>();

  for (const field of fields) {
    const problem = (code: FormProblemCode, message: string): void => {
      problems.push({ fieldId: field.id, code, message });
    };
    if (earlier.has(field.id)) problem('duplicate_id', 'Two questions share an id.');
    if (field.label.length > rules.labelMaxLength) {
      problem('label_too_long', `A question may be at most ${rules.labelMaxLength} characters.`);
    }
    for (const issue of shapeIssues(field)) problem('shape', issue.message);
    if (!enabled.has(field.type))
      problem('type_unavailable', 'That kind of question is not offered.');
    if (!rules.builder && needsFormBuilder(field)) {
      problem('builder_unavailable', 'That kind of question is not available yet.');
    }

    const condition = field.showWhen;
    if (condition !== undefined && condition.fieldId !== field.id) {
      const watched = earlier.get(condition.fieldId);
      if (watched === undefined) {
        problem(
          fields.some((other) => other.id === condition.fieldId)
            ? 'condition_order'
            : 'condition_unknown',
          'A question can only depend on a question before it.',
        );
      } else if (condition.equals !== undefined) {
        const options = isChoiceField(watched.type) ? (watched.options ?? []) : undefined;
        if (options === undefined || !options.includes(condition.equals)) {
          problem('condition_value', 'That is not one of the other question’s options.');
        }
      }
    }

    if (field.sensitive !== undefined) {
      const rule = sensitive.get(field.sensitive);
      if (rule === undefined) {
        problem('sensitive_unknown', 'That is not a sensitive category this platform knows.');
      } else if (!rule.allowed || rules.regionRefused.has(rule.key)) {
        problem('sensitive_refused', 'Events here may not ask that.');
      } else if (field.required) {
        problem('sensitive_required', 'A sensitive question must be optional.');
      }
    }
    for (const mentioned of sensitiveCategoriesMentioned(field.label, rules.sensitive)) {
      if (mentioned !== field.sensitive) {
        problems.push({
          fieldId: field.id,
          code: 'sensitive_undeclared',
          message: `This question asks about ${mentioned.replace(/_/gu, ' ')}; mark it as such.`,
        });
      }
    }
    if (!earlier.has(field.id)) earlier.set(field.id, field);
  }
  return problems;
}

/**
 * Whether a set of fields is a *registration form* rather than the basic RSVP
 * question everybody gets (q263): one optional, unconditional, plain `text`
 * question is not; anything more needs `registration.forms`.
 */
export function isRegistrationForm(fields: readonly FormField[]): boolean {
  if (fields.length === 0) return false;
  if (fields.length > 1) return true;
  const [only] = fields;
  return (
    only === undefined ||
    only.type !== 'text' ||
    only.required ||
    only.showWhen !== undefined ||
    only.sensitive !== undefined
  );
}

/* ------------------------------------------------------------------ answers */

export const ANSWER_PROBLEM_CODES = [
  'unknown_field',
  'duplicate_answer',
  'not_asked',
  'wrong_type',
  'too_long',
  'single_line',
  'not_an_option',
  'duplicate_option',
  'too_many_selections',
  'not_a_number',
  'out_of_range',
  'not_an_email',
  'not_a_phone',
  'not_a_date',
  'required',
] as const;
export type AnswerProblemCode = (typeof ANSWER_PROBLEM_CODES)[number];

export interface AnswerProblem {
  /** Always set: every refusal names the field it is about. */
  readonly fieldId: string;
  readonly code: AnswerProblemCode;
  readonly message: string;
}

export interface AnswerRules {
  readonly answerMaxLength: number;
  /** Fields this respondent is not asked — a sensitive category their region refuses. */
  readonly restricted?: ReadonlySet<string>;
}

export type AnswerCheck =
  | { readonly ok: true; readonly answers: FormAnswer[] }
  | { readonly ok: false; readonly problem: AnswerProblem };

/** Whether a stored answer counts as "has a value" for a condition. */
function hasValue(value: FormAnswerValue | undefined): boolean {
  if (value === undefined) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.length > 0;
  return value.length > 0;
}

function matches(value: FormAnswerValue | undefined, condition: FormFieldCondition): boolean {
  if (!hasValue(value)) return false;
  if (condition.equals === undefined) return true;
  if (typeof value === 'string') return value === condition.equals;
  if (Array.isArray(value)) return value.includes(condition.equals);
  return false;
}

/**
 * The fields asked of a respondent with these answers: not restricted, and
 * every condition met by a field that is itself asked. Conditions point
 * backwards, so one pass in order settles a chain.
 */
export function visibleFieldIds(
  fields: readonly FormField[],
  answers: ReadonlyMap<string, FormAnswerValue>,
  restricted: ReadonlySet<string> = new Set(),
): Set<string> {
  const visible = new Set<string>();
  for (const field of fields) {
    if (restricted.has(field.id)) continue;
    const condition = field.showWhen;
    if (
      condition === undefined ||
      (visible.has(condition.fieldId) && matches(answers.get(condition.fieldId), condition))
    ) {
      visible.add(field.id);
    }
  }
  return visible;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const PHONE = /^\+?[0-9 ()\-.]{6,32}$/u;
const NUMBER = /^-?\d+(\.\d+)?$/u;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

function isCalendarDate(text: string): boolean {
  const match = DATE.exec(text);
  if (match === null) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/** One answer against its field: the value to store, or what is wrong with it. */
function checkOne(
  field: FormField,
  raw: FormAnswerValue,
  maxLength: number,
): { value: FormAnswerValue | undefined } | { code: AnswerProblemCode; message: string } {
  if (isTickField(field.type)) {
    if (typeof raw !== 'boolean') return { code: 'wrong_type', message: 'Tick or untick this.' };
    return { value: raw };
  }
  if (field.type === 'multi_select') {
    if (!Array.isArray(raw)) return { code: 'wrong_type', message: 'Choose from the list.' };
    const chosen = raw.map((option) => option.trim()).filter((option) => option.length > 0);
    const options = field.options ?? [];
    if (chosen.some((option) => !options.includes(option))) {
      return { code: 'not_an_option', message: 'That is not one of the question’s choices.' };
    }
    if (new Set(chosen).size !== chosen.length) {
      return { code: 'duplicate_option', message: 'A choice was picked twice.' };
    }
    if (field.maxSelections !== undefined && chosen.length > field.maxSelections) {
      return {
        code: 'too_many_selections',
        message: `Choose at most ${field.maxSelections}.`,
      };
    }
    return { value: chosen.length === 0 ? undefined : chosen };
  }
  if (typeof raw !== 'string') return { code: 'wrong_type', message: 'Type an answer.' };
  const value = raw.trim();
  if (value.length === 0) return { value: undefined };
  if (value.length > maxLength) {
    return { code: 'too_long', message: `An answer may be at most ${maxLength} characters.` };
  }
  switch (field.type) {
    case 'text':
      return /[\r\n]/u.test(value)
        ? { code: 'single_line', message: 'Keep this answer to one line.' }
        : { value };
    case 'textarea':
      return { value };
    case 'dropdown':
    case 'radio':
      return (field.options ?? []).includes(value)
        ? { value }
        : { code: 'not_an_option', message: 'That is not one of the question’s choices.' };
    case 'email':
      return EMAIL.test(value) && value.length <= 254
        ? { value }
        : { code: 'not_an_email', message: 'That is not an email address.' };
    case 'phone':
      return PHONE.test(value) && value.replace(/\D/gu, '').length >= 6
        ? { value }
        : { code: 'not_a_phone', message: 'That is not a phone number.' };
    case 'date':
      return isCalendarDate(value)
        ? { value }
        : { code: 'not_a_date', message: 'Give a date as YYYY-MM-DD.' };
    case 'number': {
      if (!NUMBER.test(value)) return { code: 'not_a_number', message: 'That is not a number.' };
      const number = Number(value);
      if (field.integer === true && !Number.isInteger(number)) {
        return { code: 'not_a_number', message: 'Give a whole number.' };
      }
      if (
        (field.min !== undefined && number < field.min) ||
        (field.max !== undefined && number > field.max)
      ) {
        return { code: 'out_of_range', message: 'That number is out of range.' };
      }
      return { value };
    }
    default:
      return { code: 'wrong_type', message: 'That answer does not fit this question.' };
  }
}

function answerFailure(fieldId: string, code: AnswerProblemCode, message: string): AnswerCheck {
  return { ok: false, problem: { fieldId, code, message } };
}

/**
 * One respondent's answers against a form.
 *
 * Answers are normalised (trimmed; an empty one is no answer) and returned in
 * the form's order. Refusals, first one wins: an answer to no field, a field
 * answered twice, an answer to a field not asked (a condition unmet or the
 * region's restriction — refused rather than dropped, the profile module's
 * rule), a value that does not fit, then a required field left empty — a tick
 * field's "required" is "must be ticked". **Every refusal names a field.**
 */
export function checkRegistrationAnswers(
  fields: readonly FormField[],
  answers: readonly FormAnswer[],
  rules: AnswerRules,
): AnswerCheck {
  const byId = new Map(fields.map((field) => [field.id, field]));
  const given = new Map<string, FormAnswerValue>();

  for (const answer of answers) {
    const field = byId.get(answer.questionId);
    if (field === undefined) {
      return answerFailure(
        answer.questionId,
        'unknown_field',
        'That is not one of this event’s questions.',
      );
    }
    if (given.has(field.id)) {
      return answerFailure(field.id, 'duplicate_answer', 'A question was answered twice.');
    }
    const checked = checkOne(field, answer.value, rules.answerMaxLength);
    if ('code' in checked) return answerFailure(field.id, checked.code, checked.message);
    if (checked.value !== undefined) given.set(field.id, checked.value);
  }

  const visible = visibleFieldIds(fields, given, rules.restricted);
  for (const fieldId of given.keys()) {
    if (!visible.has(fieldId)) {
      return answerFailure(fieldId, 'not_asked', 'That question is not asked of you.');
    }
  }
  for (const field of fields) {
    if (!field.required || !visible.has(field.id)) continue;
    const value = given.get(field.id);
    if (value === undefined || (isTickField(field.type) && value !== true)) {
      return answerFailure(
        field.id,
        'required',
        field.type === 'consent'
          ? 'Please agree to continue.'
          : 'Please answer every required question.',
      );
    }
  }
  return {
    ok: true,
    answers: fields.flatMap((field) => {
      const value = given.get(field.id);
      return value === undefined ? [] : [{ questionId: field.id, value }];
    }),
  };
}

/** An answer as one CSV cell: a list joined, a tick as yes/no. */
export function answerCell(value: FormAnswerValue | undefined): string {
  if (value === undefined) return '';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (Array.isArray(value)) return value.join('; ');
  return value;
}

/* --------------------------------------------------- what a client is told */

/**
 * `GET /events/:eventId/rsvp-settings/form-rules` (P100j · TASK-100j): the
 * builder's rules **as they apply to this organizer**, so the screen draws what
 * the save would accept rather than the wire ceilings — the composer rule
 * (`GET /broadcasts/rules`, `GET /events/form-rules`).
 *
 * `sensitive` is the configured list with the organizer's region already
 * folded into `allowed`, so {@link formRulesOf} needs no region of its own.
 * `answersExport` is whether this caller's role on the event may download the
 * answers (`rsvp.answers_export`).
 */
export const RegistrationFormRulesViewSchema = z
  .object({
    builder: z.boolean(),
    maxFields: z.int().min(0),
    labelMaxLength: z.int().min(1),
    answerMaxLength: z.int().min(1),
    fieldTypes: z.array(FormFieldTypeSchema),
    sensitive: z.array(SensitiveFieldRuleSchema),
    answersExport: z.boolean(),
  })
  .strict();
export type RegistrationFormRulesView = z.infer<typeof RegistrationFormRulesViewSchema>;

/** The view as `validateRegistrationForm`'s rules: the region is already in `allowed`. */
export function formRulesOf(view: RegistrationFormRulesView): FormRules {
  return {
    maxFields: view.maxFields,
    labelMaxLength: view.labelMaxLength,
    fieldTypes: view.fieldTypes,
    sensitive: view.sensitive,
    regionRefused: new Set(),
    builder: view.builder,
  };
}

/**
 * What a builder offers to add. `yes_no` is P48's question, which the store
 * keeps as a `radio` with the options `yes` and `no`: with
 * `registration_form_builder` off a builder offers **P48's four and nothing
 * else**, because those are the only fields `needsFormBuilder` lets through.
 */
export const BUILDER_FIELD_KINDS = [...FORM_FIELD_TYPES, 'yes_no'] as const;
export type BuilderFieldKind = (typeof BUILDER_FIELD_KINDS)[number];

const LEGACY_KINDS: readonly BuilderFieldKind[] = ['text', 'textarea', 'dropdown', 'yes_no'];

/** The kind a stored field is the type of. */
export function storedTypeOf(kind: BuilderFieldKind): FormFieldType {
  return kind === 'yes_no' ? 'radio' : kind;
}

/** The kinds an organizer may add, in §27's order: enabled types, and P48's alone with the flag off. */
export function builderFieldKinds(rules: {
  readonly builder: boolean;
  readonly fieldTypes: readonly FormFieldType[];
}): BuilderFieldKind[] {
  const enabled = new Set<FormFieldType>(rules.fieldTypes);
  const kinds = rules.builder ? FORM_FIELD_TYPES : LEGACY_KINDS;
  return kinds.filter((kind) => enabled.has(storedTypeOf(kind)));
}

/** A stored field as a builder kind: a P48 yes/no reads as one while the builder is off. */
export function builderKindOf(field: FormField, builder: boolean): BuilderFieldKind {
  return !builder && field.type === 'radio' && !needsFormBuilder(field) ? 'yes_no' : field.type;
}

/* ------------------------------------------------------- answering a form */

/** A respondent's answers while they type: by field id, empties included. */
export type AnswerDraft = Readonly<Record<string, FormAnswerValue>>;

function isAnswered(value: FormAnswerValue | undefined): boolean {
  if (value === undefined) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.trim().length > 0;
  return value.length > 0;
}

/** The draft's answered fields, as `visibleFieldIds` reads them. */
export function draftValues(
  fields: readonly FormField[],
  draft: AnswerDraft,
): Map<string, FormAnswerValue> {
  const values = new Map<string, FormAnswerValue>();
  for (const field of fields) {
    const value = draft[field.id];
    if (value !== undefined && isAnswered(value)) values.set(field.id, value);
  }
  return values;
}

/**
 * The answers to send: the fields asked of this respondent (`visibleFieldIds`
 * over what they have answered so far), each with a value. An unticked box,
 * an empty box and an emptied list are no answer — the API reads them so — and
 * a field a condition has hidden again is **not sent**, because an answer to a
 * question not asked is refused (`not_asked`), not dropped.
 */
export function registrationAnswersOf(
  fields: readonly FormField[],
  draft: AnswerDraft,
  restricted: ReadonlySet<string> = new Set(),
): FormAnswer[] {
  const values = draftValues(fields, draft);
  const visible = visibleFieldIds(fields, values, restricted);
  return fields.flatMap((field) => {
    const value = values.get(field.id);
    return value === undefined || !visible.has(field.id) ? [] : [{ questionId: field.id, value }];
  });
}

/** A saved RSVP's answers as a draft to edit. */
export function answerDraftOf(answers: readonly FormAnswer[]): Record<string, FormAnswerValue> {
  return Object.fromEntries(answers.map((answer) => [answer.questionId, answer.value]));
}

/**
 * The question an RSVP refusal names, and what was wrong with its answer.
 * `PUT /events/:id/rsvp` answers `answer_required` (a required question left
 * empty) or `invalid` with `questionId` and `problem` in the envelope's
 * `details` (ADR-139 §2): a client puts its own sentence for the code beside
 * that control. `null` for every other refusal.
 */
export function answerRefusalOf(
  details: Readonly<Record<string, unknown>> | undefined,
): { readonly fieldId: string; readonly code: AnswerProblemCode } | null {
  const questionId = details?.['questionId'];
  if (typeof questionId !== 'string' || questionId.length === 0) return null;
  if (details?.['reason'] === 'answer_required') return { fieldId: questionId, code: 'required' };
  const problem = details?.['problem'];
  return typeof problem === 'string' &&
    (ANSWER_PROBLEM_CODES as readonly string[]).includes(problem)
    ? { fieldId: questionId, code: problem as AnswerProblemCode }
    : null;
}
