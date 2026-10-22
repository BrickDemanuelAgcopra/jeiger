'use client';

/**
 * The Request-a-Quote form (`SVC-1`, feature map §21 row 1: "dynamic form …
 * save"; TASK-094c).
 *
 * ## The questions are the category's, as the API sent them
 *
 * `questions` is what `GET /services/questionnaire` answered for this
 * category — never a contracts default — and each is drawn by its type. The
 * action re-reads the same questionnaire rather than trusting what this form
 * posted, and the API validates the answers again; an error it returns for a
 * question (`answers.<key>`) is drawn **on that question**, with
 * `aria-describedby`, because "some answers need attention" above a long form
 * sends somebody hunting.
 *
 * ## A refusal keeps what was typed
 *
 * The form dispatches from `onSubmit` in a transition (P88e): React resets a
 * `<form action>` once its action settles, a refusal included, and a request
 * refused for a missing answer must not come back empty. The controls are
 * uncontrolled — nothing here reacts to their values except the date that only
 * an "on a date" timing asks for.
 *
 * ## The place is a city, and the label is what a business reads
 *
 * The coordinates Nearby Jobs measures from are the chosen city's pin, looked
 * up server-side; they are never shown to a business (PRD §12 q522). What a
 * business is told is the label, which defaults to the city's name and may be
 * narrowed ("Camden, NW1").
 */

import {
  startTransition,
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
  type Ref,
} from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import {
  SERVICE_PROJECT_TIMINGS,
  minorToMajorString,
  currencyDigits,
  serviceAnswerToInput,
  type ServiceProject,
  type ServiceProjectTiming,
  type ServiceQuestion,
} from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { IDLE, type ActionResult } from '@/actions/action-result';
import { saveProject } from '@/actions/services.actions';
import { CsrfField, FormError, errorFor } from '@/components/forms/form-parts';
import { DESCRIBED_JOB_KEY } from '@/components/services/category-chooser';
import { answerControlName } from '@/lib/services-view';

export interface FormCity {
  readonly id: string;
  readonly name: string;
  readonly currency: string | null;
}

const FIELD =
  'rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function ProjectForm({
  csrf,
  categoryId,
  categoryName,
  questions,
  cities,
  initial,
  initialCityId,
  business,
}: {
  readonly csrf: string;
  readonly categoryId: string;
  readonly categoryName: string;
  readonly questions: readonly ServiceQuestion[];
  readonly cities: readonly FormCity[];
  /** The draft being edited, or `undefined` for a new request. */
  readonly initial?: ServiceProject | undefined;
  readonly initialCityId?: string | undefined;
  /** The listing the request started from, carried to the project page. */
  readonly business?: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('services.form');
  const [result, dispatch, pending] = useActionState<
    ActionResult<ServiceProject> | undefined,
    FormData
  >(saveProject, IDLE);
  const [timing, setTiming] = useState<ServiceProjectTiming>(initial?.timing ?? 'flexible');
  const [cityId, setCityId] = useState(initialCityId ?? '');
  const city = cities.find((candidate) => candidate.id === cityId);
  const currency = initial?.budget?.currency ?? city?.currency ?? '';
  const digits = currency.length === 3 ? currencyDigits(currency) : 2;
  const major = (minor: number | null | undefined): string =>
    minor === null || minor === undefined ? '' : minorToMajorString(minor, digits);
  const description = useRef<HTMLTextAreaElement>(null);

  // What was typed to be suggested a category (step one), as the start of the
  // description. Read after hydration, so the server and the first client
  // render agree; used once, then forgotten.
  useEffect(() => {
    if (initial !== undefined || description.current === null) return;
    try {
      const described = sessionStorage.getItem(DESCRIBED_JOB_KEY);
      sessionStorage.removeItem(DESCRIBED_JOB_KEY);
      if (described !== null && description.current.value === '') {
        description.current.value = described;
      }
    } catch {
      // Storage unavailable: the description starts empty.
    }
  }, [initial]);

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => dispatch(data));
      }}
      className={glassPanel('flex flex-col gap-5 p-5 sm:p-6')}
      data-testid="project-form"
      noValidate
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="categoryId" value={categoryId} />
      {initial === undefined ? null : <input type="hidden" name="projectId" value={initial.id} />}
      {business === undefined ? null : <input type="hidden" name="business" value={business} />}

      <p className="text-sm" data-testid="project-form-category">
        {t('categoryIs', { name: categoryName })}
      </p>

      <Input
        name="title"
        label={t('title')}
        hint={t('titleHint')}
        defaultValue={initial?.title ?? ''}
        maxLength={120}
        required
        error={errorFor(result, 'title')}
        data-testid="project-title"
      />

      <TextArea
        name="description"
        label={t('description')}
        hint={t('descriptionHint')}
        defaultValue={initial?.description ?? ''}
        textareaRef={description}
        maxLength={5000}
        rows={5}
        required
        error={errorFor(result, 'description')}
        testId="project-description"
      />

      {questions.length === 0 ? null : (
        <fieldset className="flex flex-col gap-4" data-testid="project-questions">
          <legend className="type-h3 mb-2">{t('questions')}</legend>
          {questions.map((question) => (
            <Question
              key={question.key}
              question={question}
              initial={serviceAnswerToInput(initial?.answers[question.key])}
              error={errorFor(result, `answers.${question.key}`)}
            />
          ))}
        </fieldset>
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm font-medium">{t('timing')}</legend>
        {SERVICE_PROJECT_TIMINGS.map((value) => (
          <label key={value} className="flex items-center gap-2 text-sm">
            <input
              type="radio"
              name="timing"
              value={value}
              checked={timing === value}
              onChange={() => setTiming(value)}
            />
            {t(`timings.${value}`)}
          </label>
        ))}
        {timing === 'on_date' ? (
          <Input
            name="desiredDate"
            type="date"
            label={t('desiredDate')}
            defaultValue={initial?.desiredDate ?? ''}
            error={errorFor(result, 'desiredDate')}
            data-testid="project-date"
          />
        ) : null}
      </fieldset>

      <fieldset className="grid gap-3 sm:grid-cols-3">
        <legend className="mb-2 text-sm font-medium">{t('budget')}</legend>
        <Input
          name="budgetMin"
          inputMode="decimal"
          label={t('budgetMin')}
          defaultValue={major(initial?.budget?.minMinor)}
          error={errorFor(result, 'budgetMin')}
        />
        <Input
          name="budgetMax"
          inputMode="decimal"
          label={t('budgetMax')}
          defaultValue={major(initial?.budget?.maxMinor)}
          error={errorFor(result, 'budgetMax')}
        />
        <Input
          // Keyed on the city, so choosing a city with another currency
          // re-seeds this field rather than keeping the previous city's.
          key={`currency-${cityId}`}
          name="currency"
          label={t('currency')}
          defaultValue={currency}
          maxLength={3}
          error={errorFor(result, 'currency')}
        />
      </fieldset>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="project-city" className="text-sm font-medium">
          {t('city')}
        </label>
        {cities.length === 0 ? (
          <p className="text-sm text-foreground-muted" data-testid="project-no-cities">
            {t('noCities')}
          </p>
        ) : (
          <select
            id="project-city"
            name="cityId"
            value={cityId}
            onChange={(event) => setCityId(event.target.value)}
            aria-describedby="project-city-hint"
            aria-invalid={errorFor(result, 'cityId') === undefined ? undefined : true}
            className={FIELD}
            data-testid="project-city"
          >
            <option value="">{t('chooseCity')}</option>
            {cities.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name}
              </option>
            ))}
          </select>
        )}
        <p id="project-city-hint" className="text-xs text-foreground-muted">
          {errorFor(result, 'cityId') ?? t('cityHint')}
        </p>
      </div>

      <Input
        // Re-seeded with the city's name when the city changes, unless a label was saved.
        key={`label-${cityId}`}
        name="locationLabel"
        label={t('locationLabel')}
        hint={t('locationLabelHint')}
        defaultValue={
          initial !== undefined && cityId === initialCityId
            ? initial.locationLabel
            : (city?.name ?? '')
        }
        maxLength={200}
        error={errorFor(result, 'locationLabel')}
        data-testid="project-location-label"
      />

      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          name="nearbyOptIn"
          defaultChecked={initial?.nearbyOptIn ?? false}
          aria-describedby="project-nearby-hint"
          className="mt-1"
        />
        <span>
          {t('nearby')}
          <span id="project-nearby-hint" className="block text-xs text-foreground-muted">
            {t('nearbyHint')}
          </span>
        </span>
      </label>

      <FormError result={result} />

      <Button type="submit" loading={pending} className="self-start" data-testid="project-save">
        {pending ? t('saving') : initial === undefined ? t('save') : t('saveChanges')}
      </Button>
    </form>
  );
}

function TextArea({
  name,
  label,
  hint,
  defaultValue,
  maxLength,
  rows,
  required,
  error,
  testId,
  textareaRef,
}: {
  readonly textareaRef?: Ref<HTMLTextAreaElement>;
  readonly name: string;
  readonly label: string;
  readonly hint?: string;
  readonly defaultValue: string;
  readonly maxLength?: number | undefined;
  readonly rows: number;
  readonly required?: boolean;
  readonly error: string | undefined;
  readonly testId?: string;
}): React.JSX.Element {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <textarea
        ref={textareaRef}
        id={id}
        name={name}
        rows={rows}
        maxLength={maxLength}
        required={required}
        defaultValue={defaultValue}
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={`${id}-hint`}
        className={FIELD}
        data-testid={testId}
      />
      <p
        id={`${id}-hint`}
        className={error === undefined ? 'text-xs text-foreground-muted' : 'text-xs text-danger'}
      >
        {error ?? hint}
      </p>
    </div>
  );
}

/** One questionnaire question, drawn by its type. */
function Question({
  question,
  initial,
  error,
}: {
  readonly question: ServiceQuestion;
  readonly initial: readonly string[];
  readonly error: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('services.form');
  const id = useId();
  const name = answerControlName(question.key);
  const label = question.required ? `${question.label} ${t('requiredMark')}` : question.label;
  const describedBy = `${id}-hint`;
  const note = (
    <p
      id={describedBy}
      className={error === undefined ? 'text-xs text-foreground-muted' : 'text-xs text-danger'}
      data-testid={error === undefined ? undefined : `answer-error-${question.key}`}
    >
      {error ?? question.help ?? ''}
    </p>
  );
  const invalid = error === undefined ? undefined : true;

  if (question.type === 'multi_choice' || question.type === 'yes_no') {
    const options =
      question.type === 'yes_no'
        ? [
            { key: 'yes', label: t('yes') },
            { key: 'no', label: t('no') },
          ]
        : (question.options ?? []);
    return (
      <fieldset
        className="flex flex-col gap-1"
        aria-describedby={describedBy}
        data-testid={`question-${question.key}`}
      >
        <legend className="text-sm font-medium">{label}</legend>
        {options.map((option) => (
          <label key={option.key} className="flex items-center gap-2 text-sm">
            <input
              type={question.type === 'yes_no' ? 'radio' : 'checkbox'}
              name={name}
              value={option.key}
              defaultChecked={initial.includes(option.key)}
            />
            {option.label}
          </label>
        ))}
        {note}
      </fieldset>
    );
  }

  return (
    <div className="flex flex-col gap-1.5" data-testid={`question-${question.key}`}>
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {question.type === 'single_choice' ? (
        <select
          id={id}
          name={name}
          defaultValue={initial[0] ?? ''}
          aria-describedby={describedBy}
          aria-invalid={invalid}
          className={FIELD}
        >
          <option value="">{t('choose')}</option>
          {(question.options ?? []).map((option) => (
            <option key={option.key} value={option.key}>
              {option.label}
            </option>
          ))}
        </select>
      ) : question.type === 'text' ? (
        <textarea
          id={id}
          name={name}
          rows={3}
          maxLength={question.maxLength ?? undefined}
          defaultValue={initial[0] ?? ''}
          aria-describedby={describedBy}
          aria-invalid={invalid}
          className={FIELD}
        />
      ) : (
        <input
          id={id}
          name={name}
          type={question.type === 'number' ? 'number' : 'date'}
          step={question.type === 'number' ? 'any' : undefined}
          min={question.min ?? undefined}
          max={question.max ?? undefined}
          defaultValue={initial[0] ?? ''}
          aria-describedby={describedBy}
          aria-invalid={invalid}
          className={FIELD}
        />
      )}
      {note}
    </div>
  );
}
