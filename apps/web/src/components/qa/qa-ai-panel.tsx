'use client';

/**
 * The grounded answer — feature map §20 row 2, `QA-1`.
 *
 * ## It is a button, never something the page fetches
 *
 * Each press is a model call this deployment pays for. A panel that asked on
 * render would bill a vendor once per page view of every listing, which is a
 * cost nobody decided (P83b's rule about a model call on a hot read path). So
 * it is an action somebody takes, with their own words, and the route needs a
 * session for the same reason voice search does.
 *
 * ## `available: false` is an absent answer, not an error
 *
 * Six things produce it — AI off, no registered prompt, a refusal, a model
 * slower than `qa.rag_timeout_ms`, prose instead of JSON, and an answer whose
 * citations named nothing supplied — and the contract collapses them into one
 * because no reader could act on the difference. The panel says "no answer
 * could be put together" and points at the human questions below it, which is
 * the thing a reader *can* do.
 *
 * ## The citations are the point
 *
 * An answer citing nothing is never returned at all, and each citation carries
 * the excerpt the model was shown — so a reader can check the answer against
 * the words it came from rather than trusting it. A `listing` citation has no
 * id (the shop's own copy is one source however many fields built it); a
 * `review` or an `answer` names a row. The tags the prompt used (`L1`, `R2`)
 * are deliberately not on the wire: they are how the model refers to a source,
 * not how a reader does.
 */

import { useActionState, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Icon } from '@jeiger/ui';
import type { QaAiAnswer, QaCitation } from '@jeiger/contracts';

import { askAiQuestion } from '@/actions/qa.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField, FormError, SubmitButton } from '@/components/forms/form-parts';
import { glassPanel } from '@/lib/glass';

export interface QaAiPanelProps {
  readonly csrf: string;
  readonly businessId: string;
  readonly businessName: string;
  /** `qa.limits.questionMax`, the same bound the ask composer uses. */
  readonly maxLength: number;
}

export function QaAiPanel({
  csrf,
  businessId,
  businessName,
  maxLength,
}: QaAiPanelProps): React.JSX.Element {
  const t = useTranslations('qa.ai');
  const fieldId = useId();
  const [question, setQuestion] = useState('');

  const [result, action] = useActionState<ActionResult<QaAiAnswer> | undefined, FormData>(
    askAiQuestion,
    undefined,
  );

  const answer = result?.ok === true ? result.data : undefined;

  return (
    <section
      aria-labelledby="qa-ai-heading"
      className={glassPanel('flex flex-col gap-3 p-4')}
      data-testid="qa-ai"
    >
      <h2 id="qa-ai-heading" className="type-h3 flex items-center gap-2 text-base">
        <Icon name="sparkles" className="size-4" />
        {t('title', { name: businessName })}
      </h2>
      <p className="text-sm text-foreground-muted">{t('intro')}</p>

      <form action={action} className="flex flex-col gap-2">
        <CsrfField token={csrf} />
        <input type="hidden" name="businessId" value={businessId} />

        <label htmlFor={fieldId} className="text-sm font-medium">
          {t('label')}
        </label>
        <input
          id={fieldId}
          name="question"
          type="text"
          required
          maxLength={maxLength}
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder={t('placeholder')}
          className="w-full rounded-md border border-border bg-surface p-2 text-sm"
        />

        <FormError result={result} />

        <div>
          <SubmitButton pendingLabel={t('thinking')}>{t('submit')}</SubmitButton>
        </div>
      </form>

      {answer === undefined ? null : answer.available && answer.answer !== null ? (
        <div className="flex flex-col gap-2" data-testid="qa-ai-answer">
          {/* Polite, not an alert: nothing is blocked on it and the reader is
              the one who asked, so it does not need to interrupt. */}
          <output className="whitespace-pre-line text-sm">{answer.answer}</output>
          <Citations citations={answer.citations} />
        </div>
      ) : (
        <p className="text-sm text-foreground-muted" data-testid="qa-ai-unavailable">
          {t('unavailable')}
        </p>
      )}
    </section>
  );
}

function Citations({
  citations,
}: {
  readonly citations: readonly QaCitation[];
}): React.JSX.Element {
  const t = useTranslations('qa.ai');

  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-xs font-medium uppercase tracking-wide text-foreground-subtle">
        {t('sources')}
      </h3>
      <ul className="flex flex-col gap-1">
        {citations.map((citation) => (
          <li
            // Unique without an index: `parseRagAnswer` de-duplicates the tags
            // the model returned before resolving them, and the listing is one
            // source however many of its fields went into the excerpt — so
            // there is exactly one `listing` citation and at most one per row.
            key={`${citation.kind}:${citation.id ?? 'listing'}`}
            className="border-l-2 border-border pl-3 text-xs text-foreground-muted"
          >
            <span className="font-medium">{t(`kind.${citation.kind}`)}</span>{' '}
            <q className="italic">{citation.excerpt}</q>
          </li>
        ))}
      </ul>
    </div>
  );
}
