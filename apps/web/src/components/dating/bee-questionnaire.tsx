'use client';

/**
 * Bee's questionnaire (TASK-105c · `DATE-7`; PRD §12 q1082).
 *
 * Every question is a choice — one option, any options, or a point on the
 * 1–5 scale — so the form is radios and checkboxes, grouped per question in a
 * `fieldset` whose `legend` is the question. Nothing here is free text.
 *
 * ## It keeps what was picked when a save is refused
 *
 * The picks are React state and the form dispatches from `onSubmit` in a
 * transition (P88e): a `<form action>` is reset by React once its action
 * settles, a refusal included, which would throw away every answer somebody
 * just chose. A refusal names its question (`beeErrorsByQuestion` in the
 * action) and is drawn inside that question's fieldset.
 *
 * Questions can be saved a few at a time — a required one left empty is named
 * above the button, and the API keeps whatever was saved before.
 */

import { useActionState, useId, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { BeeAnswer, BeeQuestionView } from '@jeiger/contracts';

import { saveBeeAnswers } from '@/actions/dating.actions';
import { CsrfField, errorFor, FormError, FormSuccess } from '@/components/forms/form-parts';
import {
  beeDraftOf,
  beeFieldName,
  beeText,
  beeUnansweredRequired,
  type BeeDraftValue,
} from '@/lib/bee-view';

export interface BeeQuestionnaireProps {
  readonly questions: readonly BeeQuestionView[];
  readonly answers: readonly BeeAnswer[];
  readonly csrf: string;
  readonly locale: string;
}

export function BeeQuestionnaire({
  questions,
  answers,
  csrf,
  locale,
}: BeeQuestionnaireProps): React.JSX.Element {
  const t = useTranslations('dating.bee.questionnaire');
  const baseId = useId();
  const [draft, setDraft] = useState(() => beeDraftOf(questions, answers));
  const [result, dispatch, pending] = useActionState(saveBeeAnswers, undefined);
  const [, startTransition] = useTransition();

  const set = (key: string, value: BeeDraftValue): void => {
    setDraft((previous) => ({ ...previous, [key]: value }));
  };
  const missing = beeUnansweredRequired(questions, draft);
  const formError = errorFor(result, '');

  return (
    <form
      className="flex flex-col gap-4"
      aria-label={t('heading')}
      data-testid="bee-questionnaire"
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => {
          dispatch(data);
        });
      }}
    >
      <CsrfField token={csrf} />

      {questions.map((question, index) => {
        const value = draft[question.key] ?? null;
        const picked = Array.isArray(value) ? value : [];
        const name = beeFieldName(question);
        const errorId = `${baseId}-q${String(index)}-error`;
        const hintId = `${baseId}-q${String(index)}-hint`;
        const error = errorFor(result, question.key);
        const describedBy =
          [question.scale === null ? null : hintId, error === undefined ? null : errorId]
            .filter((id) => id !== null)
            .join(' ') || undefined;

        return (
          <fieldset
            key={question.key}
            className="flex flex-col gap-2 rounded-xl border border-border p-3"
            aria-describedby={describedBy}
            data-question={question.key}
          >
            <legend className="px-1 type-label">
              {beeText(question.prompt, locale)}{' '}
              <span className="type-caption text-foreground-muted">
                ({question.required ? t('required') : t('optional')})
              </span>
            </legend>

            {question.scale === null ? (
              <div className="flex flex-col gap-1">
                {question.options.map((option) => (
                  <label key={option.key} className="flex items-center gap-2 text-sm">
                    <input
                      type={question.kind === 'multi' ? 'checkbox' : 'radio'}
                      name={name}
                      value={option.key}
                      checked={picked.includes(option.key)}
                      onChange={(event) => {
                        if (question.kind !== 'multi') {
                          set(question.key, [option.key]);
                          return;
                        }
                        const next = event.currentTarget.checked
                          ? [...picked, option.key]
                          : picked.filter((key) => key !== option.key);
                        set(question.key, next.length === 0 ? null : next);
                      }}
                    />
                    {beeText(option.labels, locale)}
                  </label>
                ))}
              </div>
            ) : (
              <>
                <div className="flex flex-wrap gap-3">
                  {scalePoints(question.scale).map((point) => (
                    <label key={point} className="flex items-center gap-1 text-sm">
                      <input
                        type="radio"
                        name={name}
                        value={String(point)}
                        checked={value === point}
                        onChange={() => {
                          set(question.key, point);
                        }}
                      />
                      {point}
                    </label>
                  ))}
                </div>
                <p id={hintId} className="type-caption text-foreground-muted">
                  {t('scaleHint', { min: question.scale.min, max: question.scale.max })}
                </p>
              </>
            )}

            {error === undefined ? null : (
              <p id={errorId} className="text-sm text-danger">
                {error}
              </p>
            )}
          </fieldset>
        );
      })}

      {missing.length === 0 ? null : (
        <p className="type-body-sm" data-testid="bee-missing">
          {t('missing', { count: missing.length })}
        </p>
      )}
      <FormError result={result} />
      {formError === undefined ? null : <p className="text-sm text-danger">{formError}</p>}
      {result?.ok === true ? <FormSuccess>{t('saved')}</FormSuccess> : null}

      <div>
        <Button type="submit" disabled={pending}>
          {pending ? t('saving') : t('save')}
        </Button>
      </div>
    </form>
  );
}

function scalePoints(scale: { readonly min: number; readonly max: number }): number[] {
  const points: number[] = [];
  for (let point = scale.min; point <= scale.max; point += 1) points.push(point);
  return points;
}
