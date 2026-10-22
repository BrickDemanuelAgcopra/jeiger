'use client';

/**
 * The survey a guest was texted, as controls (`REV-3`, feature map §16 row 8).
 *
 * ## Every control comes from the server's `template`
 *
 * Which aspects are asked about, whether there is an NPS question, and what
 * the custom questions are, all arrive on `GuestSurveyView.template` — the
 * `survey.template` config row as it was **frozen on the row when the link was
 * sent** (P67's rule, applied by P85d). So editing the template never
 * re-tallies answers under questions nobody saw, and this component renders
 * what it was given rather than a default it carries. There is no fallback
 * list here, on purpose: a survey with nothing in its template is a survey
 * that asks nothing, and inventing four questions would be inventing a
 * requirement.
 *
 * ## Nothing is required, except what the template says is
 *
 * A rating left unset is **no answer**, not a zero, and it is sent as an
 * absent field rather than a score — a guest who rated the food and skipped
 * the drinks has said one thing. Only a question whose own `required` flag is
 * set is compulsory, and the API says so too.
 *
 * ## A refusal lands on the control it came from
 *
 * `validateSurveyAnswer`'s field paths (`ratings.<aspect>`, `nps`,
 * `answers.<id>`) are the control names, so a structured 400 binds straight to
 * an input with `aria-describedby` — P52's rule, and the reason
 * `lib/survey-form.ts` owns both halves.
 *
 * ## The scales are radios, not a select
 *
 * Five and eleven options, all visible, all reachable by arrow key, and the
 * whole group announced with its question. A `<select>` hides the range behind
 * a control somebody has to open, which for a one-screen survey on a phone is
 * the wrong trade.
 */

import { useActionState, useId } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import {
  NPS_MAX,
  NPS_MIN,
  SURVEY_RATING_MAX,
  SURVEY_RATING_MIN,
  MAX_SURVEY_COMMENT_LENGTH,
  type GuestSurveyTemplate,
  type SurveyQuestion,
} from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { answerSurvey } from '@/actions/survey.actions';
import type { ActionResult } from '@/actions/action-result';
import { aspectField, questionField, COMMENT_FIELD, NPS_FIELD } from '@/lib/survey-form';
import { CsrfField, FormError, errorFor } from '@/components/forms/form-parts';

function range(from: number, to: number): readonly number[] {
  return Array.from({ length: to - from + 1 }, (_, index) => from + index);
}

const RATINGS = range(SURVEY_RATING_MIN, SURVEY_RATING_MAX);
const NPS_SCALE = range(NPS_MIN, NPS_MAX);

export function SurveyForm({
  csrf,
  token,
  idempotencyKey,
  template,
}: {
  readonly csrf: string;
  /** The link's own token. In the body, never in a URL this app builds. */
  readonly token: string;
  /** Minted when the page rendered, so a double submit replays the first answer. */
  readonly idempotencyKey: string;
  readonly template: GuestSurveyTemplate;
}): React.JSX.Element {
  const t = useTranslations('surveys.form');
  const [result, formAction, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    answerSurvey,
    undefined,
  );

  return (
    <form
      action={formAction}
      className={glassPanel('flex flex-col gap-6 p-5 sm:p-6')}
      data-testid="survey-form"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="t" value={token} />
      <input type="hidden" name="idempotencyKey" value={idempotencyKey} />

      {template.aspects.map((aspect) => (
        <Scale
          key={aspect}
          name={aspectField(aspect)}
          legend={t(`aspects.${aspect}`)}
          values={RATINGS}
          lowLabel={t('ratingLow')}
          highLabel={t('ratingHigh')}
          error={errorFor(result, aspectField(aspect))}
        />
      ))}

      {template.askNps ? (
        <Scale
          name={NPS_FIELD}
          legend={t('nps')}
          values={NPS_SCALE}
          lowLabel={t('npsLow')}
          highLabel={t('npsHigh')}
          error={errorFor(result, NPS_FIELD)}
        />
      ) : null}

      {template.questions.map((question) => (
        <Question
          key={question.id}
          question={question}
          error={errorFor(result, questionField(question.id))}
        />
      ))}

      <Comment
        error={errorFor(result, COMMENT_FIELD)}
        label={t('comment')}
        hint={t('commentHint')}
      />

      <FormError result={result} />

      <Button type="submit" className="self-start" loading={pending}>
        {t('send')}
      </Button>
    </form>
  );
}

/**
 * One numeric scale as a radio group.
 *
 * `role="radiogroup"` comes free with `<fieldset>` + radios, so the markup is
 * the semantics: the legend is the question, each input is an option, and the
 * arrow keys move between them without any JavaScript at all. That matters
 * here more than usual — this page is opened from a text message, often on a
 * phone, by somebody who will give it fifteen seconds.
 */
function Scale({
  name,
  legend,
  values,
  lowLabel,
  highLabel,
  error,
}: {
  readonly name: string;
  readonly legend: string;
  readonly values: readonly number[];
  readonly lowLabel: string;
  readonly highLabel: string;
  readonly error: string | undefined;
}): React.JSX.Element {
  const errorId = useId();

  return (
    <fieldset
      className="flex flex-col gap-2"
      {...(error === undefined ? {} : { 'aria-describedby': errorId })}
    >
      <legend className="text-sm font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-1.5">
        {values.map((value) => (
          /*
            A visible native radio, not a styled box with the input hidden.
            The browser's own focus ring, checked state and high-contrast
            rendering are all things a `sr-only` input gives up, and this is a
            page somebody opens once, from a text message, on a phone.
          */
          <label
            key={value}
            className="flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-3 py-2 text-sm"
          >
            <input type="radio" name={name} value={value} className="size-4" />
            {value}
          </label>
        ))}
      </div>
      <p className="flex justify-between type-caption text-foreground-subtle">
        <span>{lowLabel}</span>
        <span>{highLabel}</span>
      </p>
      {error === undefined ? null : (
        <p id={errorId} className="type-caption text-danger">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/** One of the template's own questions — a rating, a choice, or words. */
function Question({
  question,
  error,
}: {
  readonly question: SurveyQuestion;
  readonly error: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('surveys.form');
  const controlId = useId();
  const errorId = useId();
  const name = questionField(question.id);

  if (question.kind === 'rating') {
    return (
      <Scale
        name={name}
        legend={question.prompt}
        values={RATINGS}
        lowLabel={t('ratingLow')}
        highLabel={t('ratingHigh')}
        error={error}
      />
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={controlId} className="text-sm font-medium">
        {question.prompt}
      </label>
      {question.kind === 'choice' ? (
        <select
          id={controlId}
          name={name}
          required={question.required}
          defaultValue=""
          {...(error === undefined ? {} : { 'aria-describedby': errorId })}
          className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
        >
          {/* Empty and first, so nothing is chosen for a guest who skips it. */}
          <option value="">{t('noAnswer')}</option>
          {(question.choices ?? []).map((choice) => (
            <option key={choice} value={choice}>
              {choice}
            </option>
          ))}
        </select>
      ) : (
        <textarea
          id={controlId}
          name={name}
          required={question.required}
          rows={3}
          maxLength={MAX_SURVEY_COMMENT_LENGTH}
          {...(error === undefined ? {} : { 'aria-describedby': errorId })}
          className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
        />
      )}
      {error === undefined ? null : (
        <p id={errorId} className="type-caption text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** The free-text comment. Always offered; never required. */
function Comment({
  error,
  label,
  hint,
}: {
  readonly error: string | undefined;
  readonly label: string;
  readonly hint: string;
}): React.JSX.Element {
  const controlId = useId();
  const hintId = useId();

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={controlId} className="text-sm font-medium">
        {label}
      </label>
      <textarea
        id={controlId}
        name={COMMENT_FIELD}
        rows={4}
        maxLength={MAX_SURVEY_COMMENT_LENGTH}
        aria-describedby={hintId}
        className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
      />
      <p id={hintId} className="type-caption text-foreground-subtle">
        {hint}
      </p>
      {error === undefined ? null : <p className="type-caption text-danger">{error}</p>}
    </div>
  );
}
