'use client';

/**
 * An event's registration form, answered (`RSVP-1`, `NET-1`; P100j ·
 * TASK-100j; feature map §27 row 3, §14 row 1; ADR-139).
 *
 * ## Drawn once, sent by two forms
 *
 * Going and Maybe are the RSVP panel's; claiming an offered waitlist place is
 * the waitlist panel's, and it is the same `PUT …/rsvp` — so it needs the same
 * answers, or a form with a required question would refuse every claim. The
 * questions therefore live **outside both forms**, in one
 * {@link RegistrationAnswersProvider}, and each form carries them in a hidden
 * `answers` field ({@link AnswersField}). That also keeps them out of React's
 * reset of a `<form action>` after it settles: a refusal does not empty what
 * somebody wrote (the TASK-088e rule).
 *
 * ## What is asked is the contracts' rule
 *
 * `visibleFieldIds` decides which questions show as the answers change — a
 * condition met, or not any more — and leaves out `restrictedQuestionIds`, the
 * sensitive questions this person's region does not let the event ask them.
 * `registrationAnswersOf` sends only what is asked, so a value typed into a
 * question a condition then hid is kept on screen state but never sent (the
 * API refuses an answer to a question not asked; it does not drop it).
 *
 * ## A refusal is placed, not predicted
 *
 * The API decides every answer (`checkRegistrationAnswers` on its side, with
 * the configured lengths); a refusal names its question, and the action puts
 * it on `answers.<id>` with the problem's code. The question then says it in
 * this app's words, beside the control, with `aria-describedby`.
 */

import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useTranslations } from 'next-intl';
import { Checkbox, Input, Select } from '@jeiger/ui';
import {
  answerDraftOf,
  draftValues,
  isTickField,
  LEGACY_YES_NO_OPTIONS,
  registrationAnswersOf,
  visibleFieldIds,
  type AnswerProblemCode,
  type FormAnswer,
  type FormAnswerValue,
  type FormField,
} from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { TEXTAREA_CLASS } from '@/components/events/event-fields';
import { answerProblemOf } from '@/lib/registration-answers';

interface AnswerProblem {
  readonly fieldId: string;
  readonly code: AnswerProblemCode;
}

interface RegistrationAnswers {
  readonly fields: readonly FormField[];
  readonly restricted: ReadonlySet<string>;
  readonly draft: Readonly<Record<string, FormAnswerValue>>;
  readonly setAnswer: (fieldId: string, value: FormAnswerValue) => void;
  readonly answers: readonly FormAnswer[];
  readonly problem: AnswerProblem | null;
  readonly setProblem: (problem: AnswerProblem | null) => void;
}

const AnswersContext = createContext<RegistrationAnswers | null>(null);

export function RegistrationAnswersProvider({
  questions,
  restrictedQuestionIds,
  saved,
  children,
}: {
  readonly questions: readonly FormField[];
  readonly restrictedQuestionIds: readonly string[];
  /** The person's own answers from their last RSVP, to edit rather than retype. */
  readonly saved: readonly FormAnswer[];
  readonly children: ReactNode;
}): React.JSX.Element {
  const [draft, setDraft] = useState<Record<string, FormAnswerValue>>(() => answerDraftOf(saved));
  const [problem, setProblem] = useState<AnswerProblem | null>(null);
  const restricted = useMemo(() => new Set(restrictedQuestionIds), [restrictedQuestionIds]);

  const value = useMemo<RegistrationAnswers>(
    () => ({
      fields: questions,
      restricted,
      draft,
      setAnswer: (fieldId, answer) => {
        setDraft((current) => ({ ...current, [fieldId]: answer }));
        // Changing the answer is the response to its refusal.
        setProblem((current) => (current?.fieldId === fieldId ? null : current));
      },
      answers: registrationAnswersOf(questions, draft, restricted),
      problem,
      setProblem,
    }),
    [questions, restricted, draft, problem],
  );

  return <AnswersContext.Provider value={value}>{children}</AnswersContext.Provider>;
}

/** The answers as a form field; nothing outside a provider, which the action reads as none. */
export function AnswersField(): React.JSX.Element | null {
  const context = useContext(AnswersContext);
  if (context === null) return null;
  return <input type="hidden" name="answers" value={JSON.stringify(context.answers)} />;
}

/**
 * Hands a settled RSVP's answer refusal to the questions, and clears it on
 * success. A refusal about anything else leaves them alone.
 */
export function useAnswerRefusal<T>(result: ActionResult<T> | undefined): void {
  const context = useContext(AnswersContext);
  const setProblem = context?.setProblem;
  useEffect(() => {
    if (setProblem === undefined || result === undefined) return;
    if (result.ok) {
      setProblem(null);
      return;
    }
    const named = answerProblemOf(result.fieldErrors);
    if (named !== null) setProblem(named);
  }, [result, setProblem]);
}

/**
 * What a form shows **instead of** its usual error when the refusal named a
 * question: the sentence is already beside that question as an alert, so
 * repeating it here would announce it twice. A plain pointer, not an alert.
 */
export function AnswersRefusedNote<T>({
  result,
}: {
  readonly result: ActionResult<T> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('events.registration');
  if (result === undefined || result.ok || answerProblemOf(result.fieldErrors) === null)
    return null;
  return (
    <p className="text-sm text-danger" data-testid="answers-refused">
      {t('checkAbove')}
    </p>
  );
}

/** Whether a settled result is a refusal that named a question. */
export function refusedAnAnswer<T>(result: ActionResult<T> | undefined): boolean {
  return result !== undefined && !result.ok && answerProblemOf(result.fieldErrors) !== null;
}

/** The questions asked of this person now; nothing when there are none. */
export function RegistrationQuestions(): React.JSX.Element | null {
  const t = useTranslations('events.registration');
  const context = useContext(AnswersContext);
  const headingId = useId();
  if (context === null) return null;
  const visible = visibleFieldIds(
    context.fields,
    draftValues(context.fields, context.draft),
    context.restricted,
  );
  const asked = context.fields.filter((field) => visible.has(field.id));
  if (asked.length === 0) return null;

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 rounded-md border border-border p-4"
      data-testid="registration-questions"
    >
      <h3 id={headingId} className="type-label">
        {t('heading')}
      </h3>
      <p className="text-xs text-foreground-muted">{t('hint')}</p>
      {asked.map((field) => (
        <Question
          key={field.id}
          field={field}
          value={context.draft[field.id]}
          problem={context.problem?.fieldId === field.id ? context.problem.code : null}
          onChange={(value) => {
            context.setAnswer(field.id, value);
          }}
        />
      ))}
    </section>
  );
}

function Question({
  field,
  value,
  problem,
  onChange,
}: {
  readonly field: FormField;
  readonly value: FormAnswerValue | undefined;
  readonly problem: AnswerProblemCode | null;
  readonly onChange: (value: FormAnswerValue) => void;
}): React.JSX.Element {
  const t = useTranslations('events.registration');
  const id = useId();
  const errorId = `${id}-error`;
  const error =
    problem === null ? null : (
      <p id={errorId} role="alert" className="text-xs text-danger" data-testid="answer-error">
        {t(`problems.${problem}`, { max: field.maxSelections ?? 0 })}
      </p>
    );
  const described = problem === null ? undefined : errorId;
  const label = (
    <>
      {field.label}
      {field.required ? <span className="text-foreground-muted">{` ${t('required')}`}</span> : null}
    </>
  );
  const text = typeof value === 'string' ? value : '';
  const testId = `answer-${field.id}`;

  if (isTickField(field.type)) {
    return (
      <div className="flex flex-col gap-1">
        <Checkbox
          id={id}
          label={label}
          checked={value === true}
          onCheckedChange={(checked) => {
            onChange(checked === true);
          }}
          aria-describedby={described}
          aria-invalid={problem === null ? undefined : true}
          aria-required={field.required}
          data-testid={testId}
        />
        {error}
      </div>
    );
  }

  if (field.type === 'radio' || field.type === 'multi_select') {
    const options = field.options ?? [];
    const legacyYesNo =
      field.type === 'radio' &&
      options.length === 2 &&
      options.every((option, index) => option === LEGACY_YES_NO_OPTIONS[index]);
    const chosen = Array.isArray(value) ? value : [];
    return (
      <fieldset
        className="flex flex-col gap-1.5"
        aria-describedby={described}
        aria-invalid={problem === null ? undefined : true}
        data-testid={testId}
      >
        <legend className="type-caption mb-1 text-foreground-muted">{label}</legend>
        {field.type === 'multi_select' && field.maxSelections !== undefined ? (
          <p className="text-xs text-foreground-muted">
            {t('chooseUpTo', { max: field.maxSelections })}
          </p>
        ) : null}
        {options.map((option) => (
          <label key={option} className="flex items-center gap-2 text-sm">
            {field.type === 'radio' ? (
              <input
                type="radio"
                name={`${id}-choice`}
                value={option}
                checked={text === option}
                onChange={() => {
                  onChange(option);
                }}
              />
            ) : (
              <input
                type="checkbox"
                value={option}
                checked={chosen.includes(option)}
                onChange={(event) => {
                  onChange(
                    event.target.checked
                      ? options.filter((each) => each === option || chosen.includes(each))
                      : chosen.filter((each) => each !== option),
                  );
                }}
              />
            )}
            {legacyYesNo ? t(option === 'yes' ? 'yes' : 'no') : option}
          </label>
        ))}
        {error}
      </fieldset>
    );
  }

  if (field.type === 'dropdown') {
    return (
      <div className="flex flex-col gap-1">
        <Select
          id={id}
          label={label}
          value={text}
          onChange={onChange}
          options={[
            { value: '', label: t('choose') },
            ...(field.options ?? []).map((option) => ({ value: option, label: option })),
          ]}
          aria-describedby={described}
          aria-invalid={problem === null ? undefined : true}
          aria-required={field.required}
          data-testid={testId}
        />
        {error}
      </div>
    );
  }

  if (field.type === 'textarea') {
    return (
      <div className="flex flex-col gap-1">
        <label htmlFor={id} className="type-caption text-foreground-muted">
          {label}
        </label>
        <textarea
          id={id}
          className={TEXTAREA_CLASS}
          rows={3}
          value={text}
          onChange={(event) => {
            onChange(event.target.value);
          }}
          aria-describedby={described}
          aria-invalid={problem === null ? undefined : true}
          aria-required={field.required}
          data-testid={testId}
        />
        {error}
      </div>
    );
  }

  const inputType =
    field.type === 'email'
      ? 'email'
      : field.type === 'phone'
        ? 'tel'
        : field.type === 'date'
          ? 'date'
          : field.type === 'number'
            ? 'number'
            : 'text';
  return (
    <Input
      id={id}
      type={inputType}
      label={label}
      value={text}
      onChange={(event) => {
        onChange(event.target.value);
      }}
      {...(field.type === 'number'
        ? {
            min: field.min,
            max: field.max,
            step: field.integer === true ? 1 : 'any',
            inputMode: field.integer === true ? ('numeric' as const) : ('decimal' as const),
          }
        : {})}
      autoComplete={field.type === 'email' ? 'email' : field.type === 'phone' ? 'tel' : 'off'}
      error={
        problem === null ? undefined : t(`problems.${problem}`, { max: field.maxSelections ?? 0 })
      }
      aria-required={field.required}
      data-testid={testId}
    />
  );
}
