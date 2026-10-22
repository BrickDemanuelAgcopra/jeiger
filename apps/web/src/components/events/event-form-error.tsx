'use client';

/**
 * `FormError` for the event forms, which words a `can()` refusal itself.
 *
 * The API's 403 says only "You do not have access to this capability.", so an
 * organizer whose `events.per_month` is spent pressed *Send invitations* and
 * read that — nothing about the allowance, nor when it comes back (TASK-130b).
 * A `denied:<reason>` failure from `event.actions` is a sentence per `can()`
 * step here instead, and a quota's `resetsAt` is drawn in the region's zone
 * (next-intl's configured `timeZone`, `i18n/locales.ts`). Every other failure
 * is `FormError`'s as before.
 */

import { useTranslations } from 'next-intl';
import { DenyReasonSchema, type DenyReason } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { FormError } from '@/components/forms/form-parts';

/** The `can()` step a failure names, or `undefined` for any other failure. */
export function deniedReasonOf<T>(result: ActionResult<T> | undefined): DenyReason | undefined {
  const code = result === undefined || result.ok ? undefined : result.code;
  if (code === undefined || !code.startsWith('denied:')) return undefined;
  const parsed = DenyReasonSchema.safeParse(code.slice('denied:'.length));
  return parsed.success ? parsed.data : undefined;
}

export function EventFormError<T>({
  result,
}: {
  readonly result: ActionResult<T> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('events.denied');
  const reason = deniedReasonOf(result);
  if (reason === undefined || result === undefined || result.ok) {
    return <FormError result={result} />;
  }

  const resetsAt = result.details?.['resetsAt'];
  return (
    <p
      role="alert"
      data-testid="event-denied"
      data-reason={reason}
      className="rounded-md border border-danger bg-danger-soft px-3 py-2 text-sm text-foreground"
    >
      {reason === 'quota' && resetsAt !== undefined
        ? t('quotaUntil', { at: new Date(resetsAt) })
        : t(reason)}
    </p>
  );
}
