'use client';

/**
 * Reporting a question or an answer to Trust & Safety (§20, PRD §12 q558).
 *
 * ## There is no business-side queue, and the copy says so
 *
 * A question is *about* the listing, so letting its subject decide what stays
 * visible would hand the accused the complaints — P50's two-reader shape drops
 * to the enforcement listener alone here. The sentence under the form is that
 * fact, not decoration: somebody reporting an answer on a shop's own page is
 * entitled to know the shop is not the one reading it.
 *
 * ## The reason list ships empty
 *
 * `report_reasons` is an administrator's catalogue and a fresh platform has
 * none, so the select is rendered only when there is something to choose and a
 * free-text note stands in otherwise. A `requiresNote` reason makes the note
 * required — the API refuses it either way, and this makes the control agree.
 */

import { useActionState, useId, useState } from 'react';
import { useTranslations } from 'next-intl';

import { reportQaPost } from '@/actions/qa.actions';
import type { ActionResult } from '@/actions/action-result';
import type { ApiReportReason } from '@/lib/server/content';
import { CsrfField, FormError, FormSuccess, SubmitButton } from '@/components/forms/form-parts';

export interface QaReportFormProps {
  readonly csrf: string;
  readonly kind: 'question' | 'answer';
  readonly postId: string;
  readonly reasons: readonly ApiReportReason[];
}

export function QaReportForm({
  csrf,
  kind,
  postId,
  reasons,
}: QaReportFormProps): React.JSX.Element {
  const t = useTranslations('qa.report');
  const reasonId = useId();
  const noteId = useId();

  const [chosen, setChosen] = useState(reasons[0]?.key ?? '');
  const [result, action] = useActionState<ActionResult<{ caseId: string }> | undefined, FormData>(
    reportQaPost,
    undefined,
  );

  const requiresNote = reasons.find((reason) => reason.key === chosen)?.requiresNote ?? false;

  if (result?.ok === true) return <FormSuccess>{t('filed')}</FormSuccess>;

  return (
    <form action={action} className="flex flex-col gap-2" aria-label={t(`label.${kind}`)}>
      <CsrfField token={csrf} />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="postId" value={postId} />

      {reasons.length === 0 ? (
        <input type="hidden" name="reason" value="other" />
      ) : (
        <>
          <label htmlFor={reasonId} className="text-sm font-medium">
            {t('reason')}
          </label>
          <select
            id={reasonId}
            name="reason"
            value={chosen}
            onChange={(event) => setChosen(event.target.value)}
            className="rounded-md border border-border bg-surface p-2 text-sm"
          >
            {reasons.map((reason) => (
              <option key={reason.key} value={reason.key}>
                {reason.label}
              </option>
            ))}
          </select>
        </>
      )}

      <label htmlFor={noteId} className="text-sm font-medium">
        {requiresNote || reasons.length === 0 ? t('note') : t('noteOptional')}
      </label>
      <textarea
        id={noteId}
        name="note"
        rows={2}
        maxLength={2_000}
        required={requiresNote || reasons.length === 0}
        className="w-full rounded-md border border-border bg-surface p-2 text-sm"
      />

      <p className="text-xs text-foreground-subtle">{t('goesToTrustAndSafety')}</p>

      <FormError result={result} />

      <div>
        <SubmitButton pendingLabel={t('filing')}>{t('submit')}</SubmitButton>
      </div>
    </form>
  );
}
