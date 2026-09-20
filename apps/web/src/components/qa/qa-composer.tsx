'use client';

/**
 * One composer for both halves of §20's first row: asking and answering.
 *
 * `mode` picks the action and the hidden binding — P53's rule, and the reason
 * there is one component rather than two is that the pair would otherwise drift
 * on the things that matter and are invisible: the counter, the `maxlength`,
 * the error placement and the reset-on-success.
 *
 * ## `maxLength` comes from the server, never from the ceiling
 *
 * `QA_QUESTION_CEILING` is 1 000 and `qa.limits.questionMax` ships at 500;
 * `QA_ANSWER_CEILING` is 20 000 against an `answerMax` of 2 000. A form built
 * from the ceiling would accept four times what this deployment takes and turn
 * a typed paragraph into a 400 — so the number arrives on `QaRules` and this
 * component has no default for it.
 *
 * ## The field is cleared by React, not by the DOM
 *
 * `useActionState` keeps the form mounted across the write, so an uncontrolled
 * `<textarea>` would still hold the sent text afterwards. The value is held in
 * state and reset when the result turns successful, which also keeps the draft
 * intact when the write is *refused* — losing a paragraph to a spent daily
 * allowance is the failure this guards.
 */

import { useActionState, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import type { QaQuestion } from '@jeiger/contracts';

import { answerQuestion, askQuestion } from '@/actions/qa.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField, FormError, SubmitButton } from '@/components/forms/form-parts';

export interface QaComposerProps {
  readonly csrf: string;
  readonly mode: 'ask' | 'answer';
  /** The business id when asking, the question id when answering. */
  readonly subjectId: string;
  readonly maxLength: number;
  /** The path to re-render after the write. */
  readonly returnTo: string;
}

export function QaComposer({
  csrf,
  mode,
  subjectId,
  maxLength,
  returnTo,
}: QaComposerProps): React.JSX.Element {
  const t = useTranslations('qa.composer');
  const fieldId = useId();
  const countId = useId();

  const [body, setBody] = useState('');
  /*
   * Both actions answer `ActionResult<QaQuestion>` — the ask returns the new
   * question, the answer returns the whole refreshed one — so the two are one
   * type here and neither result is read for anything but its `ok`.
   */
  const [result, action] = useActionState<ActionResult<QaQuestion> | undefined, FormData>(
    mode === 'ask' ? askQuestion : answerQuestion,
    undefined,
  );

  /*
   * Cleared during render, not in an effect.
   *
   * React's own "adjust state when a prop changes" shape: comparing the result
   * against the last one we cleared for makes this run once per successful
   * write, and a second submit of the same text gets a new result object. An
   * effect would do the same thing one wasted render later, which is what
   * `react(set-state-in-effect)` objects to.
   */
  const [clearedFor, setClearedFor] = useState<ActionResult<QaQuestion> | undefined>(undefined);
  if (result?.ok === true && result !== clearedFor) {
    setClearedFor(result);
    setBody('');
  }

  const remaining = maxLength - body.length;

  return (
    /* The form's name is what it *is*; the field's is what goes in it. Giving
       both the same string put three "Your question" nodes on one page — the
       AI panel's input, this field and this form — which a screen reader reads
       as three identical controls and Playwright reads as a strict-mode
       violation. Found by running the flow, not by a unit test. */
    <form action={action} className="flex flex-col gap-2" aria-label={t(`${mode}.form`)}>
      <CsrfField token={csrf} />
      <input type="hidden" name={mode === 'ask' ? 'businessId' : 'questionId'} value={subjectId} />
      <input type="hidden" name="returnTo" value={returnTo} />

      <label htmlFor={fieldId} className="text-sm font-medium">
        {t(`${mode}.label`)}
      </label>
      <textarea
        id={fieldId}
        name="body"
        rows={mode === 'ask' ? 2 : 4}
        maxLength={maxLength}
        required
        value={body}
        onChange={(event) => setBody(event.target.value)}
        placeholder={t(`${mode}.placeholder`)}
        aria-describedby={countId}
        className="w-full rounded-md border border-border bg-surface p-2 text-sm"
      />
      {/* Announced only as it runs out: a live region counting every keystroke
          is a screen reader reading the number over the typing. */}
      <p
        id={countId}
        className="text-xs text-foreground-subtle"
        {...(remaining <= 20 ? { role: 'status' } : {})}
      >
        {t('remaining', { count: remaining })}
      </p>

      <FormError result={result} />

      <div>
        <SubmitButton pendingLabel={t('saving')}>{t(`${mode}.submit`)}</SubmitButton>
      </div>
    </form>
  );
}
