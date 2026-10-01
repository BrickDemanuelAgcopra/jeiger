/**
 * P100d · `NET-1`, `RSVP-1` — the registration form builder (ADR-139).
 *
 * The acceptance is two properties: **every generated form validates**, and
 * **every answer set validates or names its field**. The examples below them
 * pin each rule the properties cannot see from outside.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  answerCell,
  answerDraftOf,
  answerRefusalOf,
  builderFieldKinds,
  builderKindOf,
  checkRegistrationAnswers,
  formRulesOf,
  registrationAnswersOf,
  RegistrationFormRulesViewSchema,
  storedTypeOf,
  DEFAULT_SENSITIVE_FIELD_RULES,
  FORM_FIELD_TYPES,
  FormFieldSchema,
  isChoiceField,
  isRegistrationForm,
  isTickField,
  RsvpSettingsWriteSchema,
  RsvpWriteSchema,
  sensitiveCategoriesMentioned,
  upgradeLegacyField,
  validateRegistrationForm,
  visibleFieldIds,
  type FormAnswer,
  type FormAnswerValue,
  type FormField,
  type FormFieldType,
  type FormRules,
} from '../src/index.js';

const RULES: FormRules = {
  maxFields: 100,
  labelMaxLength: 300,
  fieldTypes: FORM_FIELD_TYPES,
  sensitive: DEFAULT_SENSITIVE_FIELD_RULES,
  regionRefused: new Set(),
  builder: true,
};

const field = (overrides: Partial<FormField> & Pick<FormField, 'id' | 'type'>): FormField =>
  FormFieldSchema.parse({ label: `Question ${overrides.id}`, required: false, ...overrides });

/* ------------------------------------------------------------- generators */

/** Labels from words no sensitive rule mentions, so a generated form needs no declaration. */
const arbLabel = fc
  .array(fc.constantFrom('Which', 'session', 'shirt', 'size', 'arrival', 'team', 'note', 'time'), {
    minLength: 1,
    maxLength: 5,
  })
  .map((words) => words.join(' '));

const arbOptions = fc.uniqueArray(fc.constantFrom('a', 'b', 'c', 'd', 'e', 'f'), {
  minLength: 2,
  maxLength: 6,
});

interface FieldSpec {
  type: FormFieldType;
  label: string;
  required: boolean;
  options: string[];
  maxSelections: number;
  min: number;
  span: number;
  integer: boolean;
  /** Which earlier field to watch, as a fraction of how many there are; negative = none. */
  watch: number;
  useEquals: boolean;
  sensitive: boolean;
}

const arbSpec: fc.Arbitrary<FieldSpec> = fc.record({
  type: fc.constantFrom(...FORM_FIELD_TYPES),
  label: arbLabel,
  required: fc.boolean(),
  options: arbOptions,
  maxSelections: fc.integer({ min: 1, max: 6 }),
  min: fc.integer({ min: -100, max: 100 }),
  span: fc.integer({ min: 0, max: 100 }),
  integer: fc.boolean(),
  watch: fc.double({ min: -1, max: 0.999, noNaN: true }),
  useEquals: fc.boolean(),
  sensitive: fc.boolean(),
});

/** A form built from specs: conditions only ever point backwards, at a real option. */
function formOf(specs: readonly FieldSpec[]): FormField[] {
  const fields: FormField[] = [];
  specs.forEach((spec, index) => {
    const raw: Record<string, unknown> = {
      id: `f${index}`,
      type: spec.type,
      label: spec.label,
      required: spec.required,
    };
    if (isChoiceField(spec.type)) raw.options = spec.options;
    if (spec.type === 'multi_select') {
      raw.maxSelections = Math.min(spec.maxSelections, spec.options.length);
    }
    if (spec.type === 'number') {
      raw.min = spec.min;
      raw.max = spec.min + spec.span;
      raw.integer = spec.integer;
    }
    if (spec.watch >= 0 && fields.length > 0) {
      const watched = fields[Math.floor(spec.watch * fields.length)];
      if (watched !== undefined) {
        raw.showWhen =
          spec.useEquals && isChoiceField(watched.type)
            ? { fieldId: watched.id, equals: watched.options?.[0] }
            : { fieldId: watched.id };
      }
    }
    // A sensitive declaration is optional by rule, and never on a consent statement.
    if (spec.sensitive && spec.type !== 'consent') {
      raw.sensitive = 'religion';
      raw.required = false;
    }
    fields.push(FormFieldSchema.parse(raw));
  });
  return fields;
}

const arbForm = fc.array(arbSpec, { minLength: 0, maxLength: 12 }).map(formOf);

/** Any value at all — right, wrong or the wrong type. */
const arbAnyValue: fc.Arbitrary<FormAnswerValue> = fc.oneof(
  fc.constantFrom('', ' ', 'a', 'b', 'z', '12', '-3.5', 'x@y.io', '+44 20 7946 0000', '2026-02-30'),
  fc.constantFrom('2026-09-30', 'line\nbreak', 'not an email', '1e3', '999999'),
  fc.string({ maxLength: 30 }),
  fc.boolean(),
  fc.array(fc.constantFrom('a', 'b', 'c', 'q', 'a'), { maxLength: 5 }),
);

/** A valid answer for one field, or `undefined` to leave an optional one empty. */
function validValueFor(
  fieldDef: FormField,
  pick: number,
  skip: boolean,
): FormAnswerValue | undefined {
  if (skip && !fieldDef.required) return undefined;
  const options = fieldDef.options ?? [];
  switch (fieldDef.type) {
    case 'checkbox':
    case 'consent':
      return fieldDef.required ? true : pick % 2 === 0;
    case 'dropdown':
    case 'radio':
      return options[pick % options.length];
    case 'multi_select':
      return options.slice(0, 1 + (pick % (fieldDef.maxSelections ?? options.length)));
    case 'number':
      return String(fieldDef.min ?? 0);
    case 'email':
      return 'someone@example.org';
    case 'phone':
      return '+1 (555) 010-9999';
    case 'date':
      return '2026-10-01';
    case 'textarea':
      return 'Two lines\nof text';
    default:
      return 'An answer';
  }
}

/* --------------------------------------------------------------- properties */

describe('registration form builder — properties (TASK-100d acceptance)', () => {
  it('validates every generated form, and the form survives its own schema', () => {
    fc.assert(
      fc.property(arbForm, (form) => {
        expect(validateRegistrationForm(form, RULES)).toEqual([]);
        expect(
          RsvpSettingsWriteSchema.safeParse({ capacity: 10, maxGuests: 0, questions: form })
            .success,
        ).toBe(true);
        for (const fieldDef of form) expect(FormFieldSchema.parse(fieldDef)).toEqual(fieldDef);
      }),
      { numRuns: 500 },
    );
  });

  it('either accepts an answer set or names the field it refuses', () => {
    fc.assert(
      fc.property(
        arbForm,
        fc.array(
          fc.record({
            questionId: fc.oneof(
              fc.integer({ min: 0, max: 14 }).map((index) => `f${index}`),
              fc.constantFrom('ghost', 'f99'),
            ),
            value: arbAnyValue,
          }),
          { maxLength: 15 },
        ),
        fc.array(fc.integer({ min: 0, max: 14 }), { maxLength: 3 }),
        (form, answers: FormAnswer[], restrictedIndexes) => {
          const restricted = new Set(restrictedIndexes.map((index) => `f${index}`));
          const result = checkRegistrationAnswers(form, answers, {
            answerMaxLength: 40,
            restricted,
          });
          if (!result.ok) {
            const named = new Set([
              ...form.map((fieldDef) => fieldDef.id),
              ...answers.map((answer) => answer.questionId),
            ]);
            expect(result.problem.fieldId.length).toBeGreaterThan(0);
            expect(named.has(result.problem.fieldId)).toBe(true);
            return;
          }
          // Accepted: only asked fields carry answers, every required one is
          // answered, and the stored set is itself accepted unchanged.
          const given = new Map(result.answers.map((answer) => [answer.questionId, answer.value]));
          const visible = visibleFieldIds(form, given, restricted);
          for (const answer of result.answers) expect(visible.has(answer.questionId)).toBe(true);
          for (const fieldDef of form) {
            if (fieldDef.required && visible.has(fieldDef.id)) {
              expect(given.has(fieldDef.id)).toBe(true);
            }
          }
          const again = checkRegistrationAnswers(form, result.answers, {
            answerMaxLength: 40,
            restricted,
          });
          expect(again).toEqual(result);
        },
      ),
      { numRuns: 1_000 },
    );
  });

  it('accepts a respondent who answers what they are asked, correctly', () => {
    fc.assert(
      fc.property(
        arbForm,
        fc.array(fc.nat({ max: 50 }), { minLength: 12, maxLength: 12 }),
        fc.array(fc.boolean(), { minLength: 12, maxLength: 12 }),
        (form, picks, skips) => {
          const answers: FormAnswer[] = [];
          const sofar = new Map<string, FormAnswerValue>();
          form.forEach((fieldDef, index) => {
            if (!visibleFieldIds(form, sofar).has(fieldDef.id)) return;
            const value = validValueFor(fieldDef, picks[index] ?? 0, skips[index] ?? false);
            if (value === undefined) return;
            answers.push({ questionId: fieldDef.id, value });
            sofar.set(fieldDef.id, value);
          });
          const result = checkRegistrationAnswers(form, answers, { answerMaxLength: 1_000 });
          expect(result).toMatchObject({ ok: true });
        },
      ),
      { numRuns: 500 },
    );
  });
});

/* ----------------------------------------------------------------- examples */

describe('P48 rows read as the new shape', () => {
  it('upgrades each of the four types, and keeps a yes/no answer valid', () => {
    expect(FormFieldSchema.parse({ id: 'a', type: 'short_text', label: 'A' }).type).toBe('text');
    expect(FormFieldSchema.parse({ id: 'a', type: 'long_text', label: 'A' }).type).toBe('textarea');
    expect(
      FormFieldSchema.parse({ id: 'a', type: 'single_select', label: 'A', options: ['x', 'y'] }),
    ).toMatchObject({ type: 'dropdown', options: ['x', 'y'] });
    const yesNo = FormFieldSchema.parse({ id: 'a', type: 'yes_no', label: 'A', required: true });
    expect(yesNo).toMatchObject({ type: 'radio', options: ['yes', 'no'] });
    expect(
      checkRegistrationAnswers([yesNo], [{ questionId: 'a', value: 'no' }], {
        answerMaxLength: 10,
      }),
    ).toEqual({ ok: true, answers: [{ questionId: 'a', value: 'no' }] });
    expect(upgradeLegacyField('not an object')).toBe('not an object');
  });

  it('treats an upgraded P48 form exactly as the builder-off flag allows', () => {
    const legacy = ['short_text', 'long_text', 'yes_no'].map((type, index) =>
      FormFieldSchema.parse({ id: `q${index}`, type, label: 'Q' }),
    );
    expect(validateRegistrationForm(legacy, { ...RULES, builder: false })).toEqual([]);
    const radio = field({ id: 'r', type: 'radio', options: ['red', 'blue'] });
    expect(validateRegistrationForm([radio], { ...RULES, builder: false })[0]?.code).toBe(
      'builder_unavailable',
    );
  });

  it('accepts an old client’s string answers through the write schema', () => {
    expect(
      RsvpWriteSchema.parse({ response: 'going', answers: [{ questionId: 'a', value: 'yes' }] }),
    ).toMatchObject({ answers: [{ questionId: 'a', value: 'yes' }] });
  });
});

describe('the builder’s rules', () => {
  it('refuses too many questions, a reused id and an over-long label', () => {
    const form = [
      field({ id: 'a', type: 'text' }),
      field({ id: 'a', type: 'text', label: 'x'.repeat(301) }),
    ];
    const codes = validateRegistrationForm(form, { ...RULES, maxFields: 1 }).map((p) => p.code);
    expect(codes).toEqual(['too_many_fields', 'duplicate_id', 'label_too_long']);
  });

  it('refuses a type the region switched off', () => {
    const problems = validateRegistrationForm([field({ id: 'p', type: 'phone' })], {
      ...RULES,
      fieldTypes: ['text'],
    });
    expect(problems).toEqual([expect.objectContaining({ fieldId: 'p', code: 'type_unavailable' })]);
  });

  it('only lets a question depend on an earlier one, on a real option', () => {
    const later = [
      field({ id: 'a', type: 'text', showWhen: { fieldId: 'b' } }),
      field({ id: 'b', type: 'text' }),
    ];
    expect(validateRegistrationForm(later, RULES)[0]?.code).toBe('condition_order');
    expect(
      validateRegistrationForm(
        [field({ id: 'a', type: 'text', showWhen: { fieldId: 'nope' } })],
        RULES,
      )[0]?.code,
    ).toBe('condition_unknown');
    const badValue = [
      field({ id: 'a', type: 'radio', options: ['x', 'y'] }),
      field({ id: 'b', type: 'text', showWhen: { fieldId: 'a', equals: 'z' } }),
    ];
    expect(validateRegistrationForm(badValue, RULES)[0]?.code).toBe('condition_value');
    expect(
      FormFieldSchema.safeParse({ id: 'a', type: 'text', label: 'A', showWhen: { fieldId: 'a' } })
        .success,
    ).toBe(false);
  });

  it('makes a question that mentions a sensitive category declare it, optional, where allowed', () => {
    const undeclared = field({ id: 'r', type: 'text', label: 'What is your religion?' });
    expect(validateRegistrationForm([undeclared], RULES)).toEqual([
      expect.objectContaining({ fieldId: 'r', code: 'sensitive_undeclared' }),
    ]);
    const declared = field({ ...undeclared, sensitive: 'religion' });
    expect(validateRegistrationForm([declared], RULES)).toEqual([]);
    expect(validateRegistrationForm([{ ...declared, required: true }], RULES)[0]?.code).toBe(
      'sensitive_required',
    );
    expect(
      validateRegistrationForm([declared], { ...RULES, regionRefused: new Set(['religion']) })[0]
        ?.code,
    ).toBe('sensitive_refused');
    const blocked = DEFAULT_SENSITIVE_FIELD_RULES.map((rule) =>
      rule.key === 'religion' ? { ...rule, allowed: false } : rule,
    );
    expect(validateRegistrationForm([declared], { ...RULES, sensitive: blocked })[0]?.code).toBe(
      'sensitive_refused',
    );
    expect(
      validateRegistrationForm([field({ id: 'x', type: 'text', sensitive: 'astrology' })], RULES)[0]
        ?.code,
    ).toBe('sensitive_unknown');
  });

  it('matches terms as whole words — "gracefully" is not "race", though a 5k race is (declare or reword)', () => {
    expect(
      sensitiveCategoriesMentioned('Will you race in the 5k?', DEFAULT_SENSITIVE_FIELD_RULES),
    ).toEqual(['ethnicity']);
    expect(
      sensitiveCategoriesMentioned(
        'Dietary requirements (gracefully)',
        DEFAULT_SENSITIVE_FIELD_RULES,
      ),
    ).toEqual([]);
    expect(
      sensitiveCategoriesMentioned(
        'Any MEDICATION we should know about?',
        DEFAULT_SENSITIVE_FIELD_RULES,
      ),
    ).toEqual(['health']);
  });

  it('does not re-judge a saved question by a rule that changed after it was written', () => {
    const saved = [
      field({ id: 'faith', type: 'text', label: 'Your religion?' }),
      field({ id: 'tel', type: 'phone' }),
    ];
    const stricter = { ...RULES, builder: false, fieldTypes: ['text' as const] };
    // Unchanged (as re-parsed from the stored row): still saveable.
    const reread = saved.map((one) => FormFieldSchema.parse(JSON.parse(JSON.stringify(one))));
    expect(validateRegistrationForm(reread, stricter, saved)).toEqual([]);
    // Edited, or new: judged by today's rules.
    const edited = [{ ...reread[0]!, label: 'Your religion, please?' }, reread[1]!];
    expect(
      validateRegistrationForm(edited, stricter, saved).map((p) => [p.fieldId, p.code]),
    ).toEqual([['faith', 'sensitive_undeclared']]);
    expect(validateRegistrationForm(reread, stricter).map((p) => p.code)).toEqual([
      'sensitive_undeclared',
      'type_unavailable',
      'builder_unavailable',
    ]);
    // The form-level rules are never waived.
    expect(validateRegistrationForm(reread, { ...stricter, maxFields: 1 }, saved)[0]?.code).toBe(
      'too_many_fields',
    );
  });

  it('counts one plain optional text question as the basic RSVP question, and anything else a form', () => {
    expect(isRegistrationForm([field({ id: 'a', type: 'text' })])).toBe(false);
    expect(isRegistrationForm([field({ id: 'a', type: 'email' })])).toBe(true);
    expect(isRegistrationForm([field({ id: 'a', type: 'text', sensitive: 'health' })])).toBe(true);
  });
});

const check = (form: FormField[], answers: FormAnswer[]) =>
  checkRegistrationAnswers(form, answers, { answerMaxLength: 100 });

describe('answers', () => {
  it('checks each typed value', () => {
    const cases: [FormField, FormAnswerValue, string][] = [
      [field({ id: 'n', type: 'number', min: 1, max: 5, integer: true }), '2.5', 'not_a_number'],
      [field({ id: 'n', type: 'number', min: 1, max: 5 }), '6', 'out_of_range'],
      [field({ id: 'e', type: 'email' }), 'nobody', 'not_an_email'],
      [field({ id: 'p', type: 'phone' }), '12', 'not_a_phone'],
      [field({ id: 'd', type: 'date' }), '2026-02-30', 'not_a_date'],
      [field({ id: 't', type: 'text' }), 'one\ntwo', 'single_line'],
      [field({ id: 'c', type: 'checkbox' }), 'yes', 'wrong_type'],
      [
        field({ id: 'm', type: 'multi_select', options: ['a', 'b', 'c'], maxSelections: 1 }),
        ['a', 'b'],
        'too_many_selections',
      ],
      [
        field({ id: 'm', type: 'multi_select', options: ['a', 'b'] }),
        ['a', 'a'],
        'duplicate_option',
      ],
      [field({ id: 's', type: 'dropdown', options: ['a', 'b'] }), 'c', 'not_an_option'],
    ];
    for (const [fieldDef, value, code] of cases) {
      expect(check([fieldDef], [{ questionId: fieldDef.id, value }])).toEqual({
        ok: false,
        problem: expect.objectContaining({ fieldId: fieldDef.id, code }),
      });
    }
  });

  it('requires a required consent to be ticked, and names it', () => {
    const consent = field({
      id: 'terms',
      type: 'consent',
      label: 'I agree to the code of conduct',
      required: true,
    });
    expect(check([consent], [{ questionId: 'terms', value: false }])).toMatchObject({
      ok: false,
      problem: { fieldId: 'terms', code: 'required' },
    });
    expect(check([consent], [{ questionId: 'terms', value: true }])).toMatchObject({ ok: true });
  });

  it('asks a conditional question only once its condition is met, and refuses an answer to it otherwise', () => {
    const form = [
      field({ id: 'bringing', type: 'radio', options: ['yes', 'no'] }),
      field({
        id: 'dish',
        type: 'text',
        required: true,
        showWhen: { fieldId: 'bringing', equals: 'yes' },
      }),
    ];
    expect(check(form, [{ questionId: 'bringing', value: 'no' }])).toMatchObject({ ok: true });
    expect(check(form, [{ questionId: 'bringing', value: 'yes' }])).toMatchObject({
      ok: false,
      problem: { fieldId: 'dish', code: 'required' },
    });
    expect(
      check(form, [
        { questionId: 'bringing', value: 'no' },
        { questionId: 'dish', value: 'Soup' },
      ]),
    ).toMatchObject({ ok: false, problem: { fieldId: 'dish', code: 'not_asked' } });
  });

  it('never asks a restricted question, nor anything that depends on it', () => {
    const form = [
      field({ id: 'faith', type: 'text', label: 'Your religion', sensitive: 'religion' }),
      field({ id: 'more', type: 'text', required: true, showWhen: { fieldId: 'faith' } }),
    ];
    const rules = { answerMaxLength: 100, restricted: new Set(['faith']) };
    expect(checkRegistrationAnswers(form, [], rules)).toMatchObject({ ok: true });
    expect(
      checkRegistrationAnswers(form, [{ questionId: 'faith', value: 'x' }], rules),
    ).toMatchObject({ ok: false, problem: { fieldId: 'faith', code: 'not_asked' } });
  });

  it('stores answers trimmed, in the form’s order, without empty ones', () => {
    const form = [
      field({ id: 'a', type: 'text' }),
      field({ id: 'b', type: 'text' }),
      field({ id: 'c', type: 'text' }),
    ];
    expect(
      check(form, [
        { questionId: 'c', value: ' last ' },
        { questionId: 'b', value: '   ' },
        { questionId: 'a', value: 'first' },
      ]),
    ).toEqual({
      ok: true,
      answers: [
        { questionId: 'a', value: 'first' },
        { questionId: 'c', value: 'last' },
      ],
    });
  });

  it('writes a cell for every kind of value', () => {
    expect([
      answerCell(true),
      answerCell(false),
      answerCell(['a', 'b']),
      answerCell('x'),
      answerCell(undefined),
    ]).toEqual(['yes', 'no', 'a; b', 'x', '']);
    expect(isTickField('consent') && isChoiceField('multi_select')).toBe(true);
  });
});

/* ------------------------------------------- what clients are told (P100j) */

describe('a client’s copy of the rules and the answers (P100j · TASK-100j)', () => {
  it('sends only what a respondent is asked, so a full draft is never refused as not asked', () => {
    fc.assert(
      fc.property(
        arbForm,
        fc.array(fc.nat({ max: 50 }), { minLength: 12, maxLength: 12 }),
        fc.array(fc.boolean(), { minLength: 12, maxLength: 12 }),
        fc.array(fc.boolean(), { minLength: 12, maxLength: 12 }),
        (form, picks, skips, hidden) => {
          // A draft holds a value for every field — including ones a condition hides
          // again and ones the region restricts, as a screen's state does.
          const draft: Record<string, FormAnswerValue> = {};
          form.forEach((fieldDef, index) => {
            const value = validValueFor(fieldDef, picks[index] ?? 0, skips[index] ?? false);
            draft[fieldDef.id] = value ?? '';
          });
          const restricted = new Set(
            form.filter((_, index) => hidden[index] === true).map((fieldDef) => fieldDef.id),
          );
          // A restricted question is never required of anybody (it is sensitive, so optional).
          const asked = form.map((fieldDef) =>
            restricted.has(fieldDef.id) ? { ...fieldDef, required: false } : fieldDef,
          );
          const answers = registrationAnswersOf(asked, draft, restricted);
          const result = checkRegistrationAnswers(asked, answers, {
            answerMaxLength: 1_000,
            restricted,
          });
          expect(result).toMatchObject({ ok: true });
          for (const answer of answers) expect(restricted.has(answer.questionId)).toBe(false);
        },
      ),
      { numRuns: 500 },
    );
  });

  it('drops a value a condition has hidden again, an empty box and an unticked one', () => {
    const form = [
      field({ id: 'bring', type: 'radio', options: ['yes', 'no'] }),
      field({ id: 'dish', type: 'text', showWhen: { fieldId: 'bring', equals: 'yes' } }),
      field({ id: 'vip', type: 'checkbox' }),
      field({ id: 'note', type: 'text' }),
      field({ id: 'tags', type: 'multi_select', options: ['a', 'b'] }),
    ];
    const draft = { bring: 'no', dish: 'Soup', vip: false, note: '  ', tags: [] };
    expect(registrationAnswersOf(form, draft)).toEqual([{ questionId: 'bring', value: 'no' }]);
    expect(registrationAnswersOf(form, { ...draft, bring: 'yes', vip: true })).toEqual([
      { questionId: 'bring', value: 'yes' },
      { questionId: 'dish', value: 'Soup' },
      { questionId: 'vip', value: true },
    ]);
    expect(answerDraftOf([{ questionId: 'bring', value: 'yes' }])).toEqual({ bring: 'yes' });
  });

  it('offers P48’s four kinds with the builder off and the enabled types with it on', () => {
    expect(builderFieldKinds({ builder: false, fieldTypes: FORM_FIELD_TYPES })).toEqual([
      'text',
      'textarea',
      'dropdown',
      'yes_no',
    ]);
    expect(builderFieldKinds({ builder: true, fieldTypes: FORM_FIELD_TYPES })).toEqual([
      ...FORM_FIELD_TYPES,
    ]);
    // A yes/no is a radio: a region without radios has none.
    expect(builderFieldKinds({ builder: false, fieldTypes: ['text', 'dropdown'] })).toEqual([
      'text',
      'dropdown',
    ]);
    expect(storedTypeOf('yes_no')).toBe('radio');
    const yesNo = FormFieldSchema.parse({ id: 'a', type: 'yes_no', label: 'Coming?' });
    expect([builderKindOf(yesNo, false), builderKindOf(yesNo, true)]).toEqual(['yes_no', 'radio']);
    const radio = field({ id: 'b', type: 'radio', options: ['x', 'y'] });
    expect(builderKindOf(radio, false)).toBe('radio');
  });

  it('validates with the view exactly as the API does with its own rules', () => {
    const view = RegistrationFormRulesViewSchema.parse({
      builder: true,
      maxFields: 2,
      labelMaxLength: 300,
      answerMaxLength: 1_000,
      fieldTypes: ['text', 'phone'],
      sensitive: DEFAULT_SENSITIVE_FIELD_RULES.map((rule) => ({
        key: rule.key,
        terms: rule.terms,
        allowed: rule.key !== 'religion',
      })),
      answersExport: true,
    });
    const faith = field({ id: 'faith', type: 'text', label: 'Religion?', sensitive: 'religion' });
    const date = field({ id: 'day', type: 'date' });
    const server: FormRules = {
      ...RULES,
      maxFields: 2,
      fieldTypes: ['text', 'phone'],
      regionRefused: new Set(['religion']),
    };
    const form = [faith, date, field({ id: 'x', type: 'text' })];
    expect(validateRegistrationForm(form, formRulesOf(view))).toEqual(
      validateRegistrationForm(form, server),
    );
  });

  it('reads the question an RSVP refusal names, and its problem', () => {
    expect(
      answerRefusalOf({ reason: 'invalid', questionId: 'tel', problem: 'not_a_phone' }),
    ).toEqual({ fieldId: 'tel', code: 'not_a_phone' });
    expect(answerRefusalOf({ reason: 'answer_required', questionId: 'terms' })).toEqual({
      fieldId: 'terms',
      code: 'required',
    });
    expect(
      answerRefusalOf({ reason: 'invalid', questionId: 'tel', problem: 'made_up' }),
    ).toBeNull();
    expect(answerRefusalOf({ reason: 'capacity_reached' })).toBeNull();
    expect(answerRefusalOf({ questionId: 7 })).toBeNull();
    expect(answerRefusalOf(undefined)).toBeNull();
  });
});
