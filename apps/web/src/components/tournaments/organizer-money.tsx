'use client';

/**
 * The organizer's money (TASK-244i · `TRN-5`; TASK-244c offline shares,
 * TASK-244h fee bills, PRD §12 q1363).
 *
 * - `OfflineShareForm`: a share paid outside JEIGER (cash, a bank transfer, a
 *   GCash reference) is recorded by hand — **paid** once the money arrived, or
 *   **refunded** once a decided refund was handed back — always with the
 *   reference that proves it (required; the API audits it).
 * - `FeeBillsList`: the bills for the platform fees of offline entries, with
 *   Pay now on a pending or failed one, charged on the saved card.
 *
 * Each press mints its `Idempotency-Key` and keeps it for a retry of the same
 * press (P56); a refusal is worded in place and keeps what was typed.
 */

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Badge, Button, Input, formatMoney } from '@jeiger/ui';
import type { MyTournamentFeeBillsView, TournamentFeeBillView } from '@jeiger/contracts';

import { markOfflineShare, payTournamentFeeBill } from '@/actions/tournament.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { TournamentFormError, useFieldError } from '@/components/tournaments/tournament-form-error';
import type { OfflineShareRow } from '@/lib/tournament-view';

function useRefreshOnSuccess(result: ActionResult<null> | undefined): void {
  const router = useRouter();
  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);
}

/** An action wrapped to send one key per press, kept across a retry. */
function useKeyedAction(
  action: (previous: ActionResult<null> | undefined, form: FormData) => Promise<ActionResult<null>>,
): (previous: ActionResult<null> | undefined, form: FormData) => Promise<ActionResult<null>> {
  const key = useRef<string | null>(null);
  return async (previous, form) => {
    key.current ??= crypto.randomUUID();
    form.set('idempotencyKey', key.current);
    const outcome = await action(previous, form);
    if (outcome.ok) key.current = null;
    return outcome;
  };
}

export function OfflineShareForm({
  csrf,
  tournamentId,
  row,
  payer,
}: {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly row: OfflineShareRow;
  /** The member's name, or `null` for an erased one. */
  readonly payer: string | null;
}): React.JSX.Element {
  const t = useTranslations('tournaments.manage.money');
  const locale = useLocale();
  const form = useKeptForm(useKeyedAction(markOfflineShare), { resetOnSuccess: true });
  const errorFor = useFieldError(form.result);
  useRefreshOnSuccess(form.result);
  const amount = formatMoney(
    row.mark === 'paid' ? row.payment.amountMinor : row.payment.refundMinor,
    row.payment.currency,
    locale,
  );
  const who = payer ?? t('formerPlayer');
  const label =
    row.mark === 'paid'
      ? t('markPaidLabel', { name: who, entry: row.entry.displayName })
      : t('markRefundedLabel', { name: who, entry: row.entry.displayName });

  return (
    <form
      action={form.formProps.action}
      onSubmit={form.formProps.onSubmit}
      className="flex flex-col gap-2 text-sm"
      aria-label={label}
      data-testid="offline-share"
      data-mark={row.mark}
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="entryId" value={row.entry.id} />
      <input type="hidden" name="paymentId" value={row.payment.id} />
      <input type="hidden" name="mark" value={row.mark} />
      <p>
        {row.mark === 'paid'
          ? t('owes', { name: who, entry: row.entry.displayName, amount })
          : t('refundOwed', { name: who, entry: row.entry.displayName, amount })}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <Input
          name="reference"
          label={t('reference')}
          hint={t('referenceHint')}
          maxLength={500}
          required
          containerClassName="min-w-56 flex-1"
          error={errorFor('reference')}
        />
        <Button type="submit" size="sm" variant="secondary" loading={form.pending}>
          {row.mark === 'paid' ? t('markPaid') : t('markRefunded')}
        </Button>
      </div>
      <TournamentFormError result={form.result} />
    </form>
  );
}

export function FeeBillsList({
  csrf,
  bills,
  tournamentId,
}: {
  readonly csrf: string;
  readonly bills: MyTournamentFeeBillsView;
  /** On a tournament's console: revalidate that page after a payment. */
  readonly tournamentId?: string;
}): React.JSX.Element {
  const t = useTranslations('tournaments.feeBills');
  return (
    <div className="flex flex-col gap-3" data-testid="fee-bills" data-standing={bills.standing}>
      {bills.standing === 'past_due' ? (
        <output className="block text-sm">{t('pastDue')}</output>
      ) : null}
      {bills.items.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('none')}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {bills.items.map((bill) => (
            <FeeBillRow key={bill.id} csrf={csrf} bill={bill} tournamentId={tournamentId} />
          ))}
        </ul>
      )}
    </div>
  );
}

function FeeBillRow({
  csrf,
  bill,
  tournamentId,
}: {
  readonly csrf: string;
  readonly bill: TournamentFeeBillView;
  readonly tournamentId: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('tournaments.feeBills');
  const locale = useLocale();
  const form = useKeptForm(useKeyedAction(payTournamentFeeBill));
  useRefreshOnSuccess(form.result);
  const owed = bill.status === 'pending' || bill.status === 'failed';
  const amount = formatMoney(bill.amountMinor, bill.currency, locale);

  return (
    <li className="flex flex-col gap-1 text-sm" data-testid="fee-bill" data-status={bill.status}>
      <p className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{bill.tournamentTitle}</span>
        <span>{amount}</span>
        <Badge size="sm">{t(`status.${bill.status}`)}</Badge>
      </p>
      {bill.waivedReason === null ? null : (
        <p className="text-xs text-foreground-muted">
          {t('waivedBecause', { reason: bill.waivedReason })}
        </p>
      )}
      {owed ? (
        <form
          action={form.formProps.action}
          onSubmit={form.formProps.onSubmit}
          className="flex flex-col gap-2"
          aria-label={t('payLabel', { title: bill.tournamentTitle })}
        >
          <CsrfField token={csrf} />
          <input type="hidden" name="billId" value={bill.id} />
          {tournamentId === undefined ? null : (
            <input type="hidden" name="tournamentId" value={tournamentId} />
          )}
          <TournamentFormError result={form.result} />
          <div>
            <Button type="submit" size="sm" loading={form.pending}>
              {t('payNow', { amount })}
            </Button>
          </div>
        </form>
      ) : null}
    </li>
  );
}
