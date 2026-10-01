/**
 * The registration form builder and its answering, rendered (P100j ·
 * TASK-100j; `NET-1`, `RSVP-1`; ADR-139).
 *
 * The rules are the contracts' and are property-tested there; what is tested
 * here is that the screens **ask** them: the builder offers what
 * `builderFieldKinds` offers for the flag (P48's four when it is off), shows
 * `validateRegistrationForm`'s problems beside the question before saving,
 * sends a saved question back exactly as stored, and words
 * `registration.forms`; the answering side draws only `visibleFieldIds`,
 * leaves the region's restricted questions out, sends only what is asked and
 * puts a refusal beside the question it names.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SENSITIVE_FIELD_RULES,
  FORM_FIELD_TYPES,
  FormFieldSchema,
  type FormField,
  type RegistrationFormRulesView,
} from '@jeiger/contracts';

import messages from '../../messages/en.json';

// Radix's checkbox measures itself; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
};

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('@/actions/attendance.actions', () => ({ saveRegistrationForm: vi.fn() }));

const builderLib = await import('@/lib/registration-form-builder');
const { RegistrationFormBuilder } = await import('@/components/events/registration-form-builder');
const { AnswersField, RegistrationAnswersProvider, RegistrationQuestions, useAnswerRefusal } =
  await import('@/components/events/registration-questions');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';

const RULES: RegistrationFormRulesView = {
  builder: true,
  maxFields: 10,
  labelMaxLength: 300,
  answerMaxLength: 2_000,
  fieldTypes: [...FORM_FIELD_TYPES],
  sensitive: DEFAULT_SENSITIVE_FIELD_RULES.map((rule) => ({
    key: rule.key,
    terms: [...rule.terms],
    allowed: rule.key !== 'religion',
  })),
  answersExport: true,
};

const field = (raw: Record<string, unknown>): FormField =>
  FormFieldSchema.parse({ label: `Question ${String(raw['id'])}`, ...raw });

afterEach(cleanup);

/* ------------------------------------------------------------- the model */

describe('the builder’s draft model', () => {
  it('sends a saved question back exactly as stored until it is edited', () => {
    const saved = field({ id: 'age', type: 'number', min: 18, integer: false });
    const draft = builderLib.draftOf(saved, true);
    expect(builderLib.fieldOf(draft)).toBe(saved);
    expect(builderLib.fieldOf(builderLib.edited(draft, { label: 'Age' }))).toEqual({
      id: 'age',
      type: 'number',
      label: 'Age',
      required: false,
      min: 18,
    });
  });

  it('builds each kind from its boxes, leaving out what the kind does not use', () => {
    const base = builderLib.newDraft('yes_no', []);
    expect(builderLib.fieldOf({ ...base, label: 'Coming?', options: 'a\nb' })).toEqual({
      id: 'q1',
      type: 'radio',
      label: 'Coming?',
      required: false,
      options: ['yes', 'no'],
    });
    const multi = builderLib.edited(builderLib.newDraft('multi_select', [base]), {
      label: 'Topics',
      options: ' a \n\nb\nc ',
      maxSelections: '2',
      showWhenFieldId: 'q1',
      showWhenEquals: 'yes',
      min: '4',
    });
    expect(builderLib.fieldOf(multi)).toEqual({
      id: 'q2',
      type: 'multi_select',
      label: 'Topics',
      required: false,
      options: ['a', 'b', 'c'],
      maxSelections: 2,
      showWhen: { fieldId: 'q1', equals: 'yes' },
    });
  });

  it('never reuses an id', () => {
    const drafts = [builderLib.newDraft('text', []), builderLib.newDraft('text', [])].map(
      (draft, index) => ({ ...draft, id: `q${index + 2}` }),
    );
    expect(builderLib.nextFieldId(drafts)).toBe('q4');
  });

  it('reports each problem beside its question, as the API will', () => {
    const name = builderLib.edited(builderLib.newDraft('text', []), { label: '' });
    const later = builderLib.edited(builderLib.newDraft('text', [name]), {
      label: 'Your religion?',
      showWhenFieldId: 'q9',
    });
    const problems = builderLib.builderProblems([name, later], RULES, []);
    expect(problems.get('q1')?.map((problem) => problem.code)).toEqual(['label_missing']);
    expect(problems.get('q2')?.map((problem) => problem.code)).toEqual([
      'condition_unknown',
      'sensitive_undeclared',
    ]);
    const declared = builderLib.edited(later, { showWhenFieldId: '', sensitive: 'religion' });
    expect(builderLib.builderProblems([declared], RULES, []).get('q2')?.[0]?.code).toBe(
      'sensitive_refused',
    );
  });

  it('reads a refused save’s problems back by question', () => {
    expect(
      builderLib.refusedProblems([
        { path: 'questions.q1', code: 'type_unavailable', message: 'No.' },
        { path: 'questions', code: 'too_many_fields', message: 'Too many.' },
        { path: 'capacity', code: 'x', message: 'Elsewhere.' },
      ]),
    ).toEqual(
      new Map([
        ['q1', [{ code: 'type_unavailable', message: 'No.' }]],
        ['', [{ code: 'too_many_fields', message: 'Too many.' }]],
      ]),
    );
  });

  it('moves within the list and nowhere past its ends', () => {
    const [a, b] = [
      builderLib.newDraft('text', []),
      { ...builderLib.newDraft('text', []), id: 'q2' },
    ];
    expect(builderLib.moved([a, b], 0, 1).map((draft) => draft.id)).toEqual(['q2', 'q1']);
    expect(builderLib.moved([a, b], 0, -1)).toEqual([a, b]);
  });
});

/* ------------------------------------------------------------- the builder */

function drawBuilder(
  over: Partial<RegistrationFormRulesView> = {},
  saved: FormField[] = [],
  forms: 'allow' | 'upgrade' | 'hide' = 'allow',
): void {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <RegistrationFormBuilder
        csrf="token"
        eventId={EVENT}
        rules={{ ...RULES, ...over }}
        saved={saved}
        forms={forms}
        answersHref={saved.length === 0 ? null : `/api/events/${EVENT}/answers`}
      />
    </NextIntlClientProvider>,
  );
}

const kindOptions = (): string[] =>
  within(screen.getByTestId('builder-add-kind'))
    .getAllByRole('option')
    .map((option) => (option as HTMLOptionElement).value);

function questionsSent(): unknown {
  const hidden = screen
    .getByTestId('registration-builder')
    .querySelector<HTMLInputElement>('input[name="questions"]');
  return JSON.parse(hidden?.value ?? 'null');
}

describe('the builder', () => {
  it('offers every enabled type with the flag on, and P48’s four with it off', () => {
    drawBuilder();
    expect(kindOptions()).toEqual([...FORM_FIELD_TYPES]);
    cleanup();
    drawBuilder({ builder: false });
    expect(kindOptions()).toEqual(['text', 'textarea', 'dropdown', 'yes_no']);
    expect(screen.getByText(messages.events.registrationBuilder.builderOff)).toBeInTheDocument();
  });

  it('draws no condition or sensitive control with the flag off', () => {
    drawBuilder({ builder: false });
    fireEvent.click(screen.getByTestId('builder-add'));
    expect(screen.queryByTestId('builder-show-when')).not.toBeInTheDocument();
    expect(screen.queryByTestId('builder-sensitive')).not.toBeInTheDocument();
  });

  it('keeps a saved builder question it cannot edit with the flag off', () => {
    const phone = field({ id: 'tel', type: 'phone' });
    drawBuilder({ builder: false }, [phone]);
    expect(screen.getByTestId('builder-locked')).toBeInTheDocument();
    expect(questionsSent()).toEqual([phone]);
  });

  it('holds the save until each problem beside its question is fixed', () => {
    drawBuilder();
    fireEvent.click(screen.getByTestId('builder-add'));
    const question = screen.getByTestId('builder-question-q1');
    expect(within(question).getByTestId('builder-problems')).toHaveTextContent(
      'Write the question.',
    );
    expect(screen.getByTestId('builder-save')).toBeDisabled();
    fireEvent.change(within(question).getByTestId('builder-label'), {
      target: { value: 'Your name' },
    });
    expect(within(question).queryByTestId('builder-problems')).not.toBeInTheDocument();
    expect(screen.getByTestId('builder-save')).toBeEnabled();
    expect(questionsSent()).toEqual([
      { id: 'q1', type: 'text', label: 'Your name', required: false },
    ]);
  });

  it('offers a condition only on an earlier question, and its choices', () => {
    drawBuilder();
    fireEvent.change(screen.getByTestId('builder-add-kind'), { target: { value: 'radio' } });
    fireEvent.click(screen.getByTestId('builder-add'));
    const first = screen.getByTestId('builder-question-q1');
    fireEvent.change(within(first).getByTestId('builder-label'), {
      target: { value: 'Bringing food?' },
    });
    fireEvent.change(within(first).getByTestId('builder-options'), {
      target: { value: 'yes\nno' },
    });
    fireEvent.change(screen.getByTestId('builder-add-kind'), { target: { value: 'text' } });
    fireEvent.click(screen.getByTestId('builder-add'));
    const second = screen.getByTestId('builder-question-q2');
    fireEvent.change(within(second).getByTestId('builder-show-when'), {
      target: { value: 'q1' },
    });
    const values = within(within(second).getByTestId('builder-show-when-equals'))
      .getAllByRole('option')
      .map((option) => (option as HTMLOptionElement).value);
    expect(values).toEqual(['', 'yes', 'no']);
    // The first question has nothing before it to wait for.
    expect(
      within(screen.getByTestId('builder-question-q1')).getByTestId('builder-show-when'),
    ).toBeDisabled();
  });

  it('marks a category the region refuses as not allowed', () => {
    drawBuilder();
    fireEvent.click(screen.getByTestId('builder-add'));
    const refused = within(screen.getByTestId('builder-sensitive'))
      .getAllByRole('option')
      .find((option) => (option as HTMLOptionElement).value === 'religion') as HTMLOptionElement;
    expect(refused.disabled).toBe(true);
    expect(refused.textContent).toBe('Religion (not allowed here)');
  });

  it('stops adding at the configured count', () => {
    drawBuilder({ maxFields: 1 });
    fireEvent.click(screen.getByTestId('builder-add'));
    expect(screen.getByTestId('builder-add')).toBeDisabled();
    expect(screen.getByTestId('builder-count')).toHaveTextContent('(1)');
  });

  it('words registration.forms: an upgrade where a plan sells it, a sentence elsewhere', () => {
    const two = [field({ id: 'a', type: 'text' }), field({ id: 'b', type: 'text' })];
    drawBuilder({}, two, 'upgrade');
    expect(screen.getByTestId('builder-needs-forms')).toBeInTheDocument();
    expect(screen.getByTestId('builder-upgrade-link')).toHaveAttribute('href', '/plans');
    expect(screen.getByTestId('builder-save')).toBeDisabled();
    cleanup();
    drawBuilder({}, two, 'hide');
    expect(screen.queryByTestId('builder-upgrade-link')).not.toBeInTheDocument();
    cleanup();
    // One optional text question is the basic RSVP question, which needs nothing.
    drawBuilder({}, [field({ id: 'a', type: 'text' })], 'hide');
    expect(screen.queryByTestId('builder-needs-forms')).not.toBeInTheDocument();
  });

  it('links the answers file only where the page passed one', () => {
    drawBuilder({}, [field({ id: 'a', type: 'text' })]);
    expect(screen.getByTestId('builder-answers-export')).toHaveAttribute(
      'href',
      `/api/events/${EVENT}/answers`,
    );
  });
});

/* ---------------------------------------------------------- answering it */

const FORM: FormField[] = [
  field({ id: 'bring', type: 'yes_no', label: 'Bringing food?' }),
  field({
    id: 'dish',
    type: 'text',
    label: 'What dish?',
    showWhen: { fieldId: 'bring', equals: 'yes' },
  }),
  field({ id: 'faith', type: 'text', label: 'Religion', sensitive: 'religion' }),
  field({ id: 'terms', type: 'consent', label: 'I accept the code of conduct', required: true }),
];

function Probe({ refusal }: { readonly refusal?: Parameters<typeof useAnswerRefusal>[0] }) {
  useAnswerRefusal(refusal);
  return (
    <form data-testid="probe">
      <AnswersField />
    </form>
  );
}

function drawAnswers(
  restricted: string[] = [],
  refusal?: Parameters<typeof useAnswerRefusal>[0],
): void {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <RegistrationAnswersProvider questions={FORM} restrictedQuestionIds={restricted} saved={[]}>
        <RegistrationQuestions />
        <Probe refusal={refusal} />
      </RegistrationAnswersProvider>
    </NextIntlClientProvider>,
  );
}

const sent = (): unknown =>
  JSON.parse(
    screen.getByTestId('probe').querySelector<HTMLInputElement>('input[name="answers"]')?.value ??
      'null',
  );

describe('answering the form', () => {
  it('asks a conditional question only once its condition is met, and sends only what is asked', () => {
    drawAnswers();
    expect(screen.queryByTestId('answer-dish')).not.toBeInTheDocument();
    const yes = within(screen.getByTestId('answer-bring')).getByLabelText('Yes');
    fireEvent.click(yes);
    fireEvent.change(screen.getByTestId('answer-dish'), { target: { value: 'Soup' } });
    expect(sent()).toEqual([
      { questionId: 'bring', value: 'yes' },
      { questionId: 'dish', value: 'Soup' },
    ]);
    fireEvent.click(within(screen.getByTestId('answer-bring')).getByLabelText('No'));
    expect(screen.queryByTestId('answer-dish')).not.toBeInTheDocument();
    expect(sent()).toEqual([{ questionId: 'bring', value: 'no' }]);
  });

  it('leaves out a question this person’s region does not let the event ask', () => {
    drawAnswers(['faith']);
    expect(screen.queryByTestId('answer-faith')).not.toBeInTheDocument();
    cleanup();
    drawAnswers();
    expect(screen.getByTestId('answer-faith')).toBeInTheDocument();
  });

  it('puts a refusal beside the question it names, in this app’s words', async () => {
    drawAnswers([], {
      ok: false,
      message: 'Please agree to continue.',
      fieldErrors: [
        { path: 'answers.terms', code: 'required', message: 'Please agree to continue.' },
      ],
    });
    await act(async () => undefined);
    expect(screen.getByTestId('answer-error')).toHaveTextContent(
      messages.events.registration.problems.required,
    );
    expect(screen.getByTestId('answer-terms')).toHaveAttribute('aria-invalid', 'true');
  });
});
