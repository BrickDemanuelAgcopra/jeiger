'use client';

/**
 * Paying a held place (TASK-244i · `TRN-5`; TASK-244c, q1362).
 *
 * A paid entry that holds a place is `pending_payment` until its
 * `paymentDueAt`: every accepted member owes a share, and the entry is
 * confirmed when the last one is paid. This panel says what the viewer owes,
 * by when, and how:
 *
 * - **Card**: `POST …/entries/:entryId/checkout` answers a client secret that is
 *   confirmed in Stripe's own iframe, the way the ticket and dues checkouts do
 *   (the card never touches this origin). The captain may also pay a partner's
 *   owed share (`paymentId`). The `Idempotency-Key` is minted at the press and
 *   kept for a retry of the same share (P56).
 * - **Offline**: no button — the organizer marks the share paid with a
 *   reference once the money arrives, so the panel says that.
 *
 * Success here means Stripe took the payment; the entry is confirmed when the
 * API hears so on its webhook, so the page refreshes and shows the entry as the
 * server then stands. Nothing here computes money: every amount is the share's.
 */

import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { useActionState, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Button, formatMoney } from '@jeiger/ui';
import type { TournamentEntryPaymentView, TournamentEntryView } from '@jeiger/contracts';

import { checkoutTournamentShare, type ShareCheckout } from '@/actions/tournament.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField } from '@/components/forms/form-parts';
import { TournamentFormError } from '@/components/tournaments/tournament-form-error';
import { stripeFor } from '@/lib/client/stripe';
import { cardPayableShares, myShare, payerName, tournamentHref } from '@/lib/tournament-view';

export interface EntryPaymentProps {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly entry: TournamentEntryView;
  readonly viewerId: string | null;
  /** The tournament's zone, for the deadline. */
  readonly timezone: string;
  /** `undefined` on a deployment with no Stripe key; the panel then says so. */
  readonly publishableKey: string | undefined;
}

export function EntryPayment(props: EntryPaymentProps): React.JSX.Element | null {
  const { csrf, tournamentId, entry, viewerId, timezone, publishableKey } = props;
  const t = useTranslations('tournaments.payment');
  const locale = useLocale();
  if (entry.admission !== 'pending_payment' || entry.payments.length === 0) return null;

  const mine = myShare(entry, viewerId);
  const payable = cardPayableShares(entry, viewerId);
  const offline = entry.paymentRail === 'offline';
  const money = (share: TournamentEntryPaymentView): string =>
    formatMoney(share.amountMinor, share.currency, locale);
  const due =
    entry.paymentDueAt === null
      ? null
      : new Intl.DateTimeFormat(locale, {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          timeZone: timezone,
        }).format(new Date(entry.paymentDueAt));

  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="tournament-payment">
      {mine === undefined ? null : (
        <p data-testid="tournament-payment-mine" data-status={mine.status}>
          {t('yourShare', { amount: money(mine), status: t(`status.${mine.status}`) })}
        </p>
      )}
      {due === null ? null : (
        <p className="text-xs text-foreground-muted">{t('dueBy', { at: due })}</p>
      )}
      {offline ? (
        <p className="text-foreground-muted" data-testid="tournament-payment-offline">
          {t('offline')}
        </p>
      ) : publishableKey === undefined ? (
        <p className="text-foreground-muted">{t('noPayments')}</p>
      ) : (
        payable.map((share) => (
          <PayShare
            key={share.id}
            csrf={csrf}
            tournamentId={tournamentId}
            entryId={entry.id}
            share={share}
            label={
              share.userId === viewerId
                ? t('payMine', { amount: money(share) })
                : t('payPartner', {
                    amount: money(share),
                    name: payerName(entry, share) ?? t('partner'),
                  })
            }
            publishableKey={publishableKey}
          />
        ))
      )}
    </div>
  );
}

function PayShare({
  csrf,
  tournamentId,
  entryId,
  share,
  label,
  publishableKey,
}: {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly entryId: string;
  readonly share: TournamentEntryPaymentView;
  readonly label: string;
  readonly publishableKey: string;
}): React.JSX.Element {
  const router = useRouter();
  /** One key per share: kept across a retry of the same press. */
  const key = useRef<string | null>(null);
  const [result, action, pending] = useActionState<
    ActionResult<ShareCheckout> | undefined,
    FormData
  >(async (previous, form) => {
    key.current ??= crypto.randomUUID();
    form.set('idempotencyKey', key.current);
    const outcome = await checkoutTournamentShare(previous, form);
    if (outcome.ok && outcome.data.clientSecret === null) router.refresh();
    return outcome;
  }, undefined);
  const secret = result?.ok === true ? result.data.clientSecret : null;

  if (secret !== null) {
    return (
      <Elements stripe={stripeFor(publishableKey)} options={{ clientSecret: secret }}>
        <ConfirmShare tournamentId={tournamentId} label={label} />
      </Elements>
    );
  }
  return (
    <form action={action} className="flex flex-col gap-2" aria-label={label}>
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="entryId" value={entryId} />
      <input type="hidden" name="paymentId" value={share.id} />
      <TournamentFormError result={result} />
      <div>
        <Button type="submit" loading={pending} data-testid="tournament-pay">
          {label}
        </Button>
      </div>
    </form>
  );
}

function ConfirmShare({
  tournamentId,
  label,
}: {
  readonly tournamentId: string;
  readonly label: string;
}): React.JSX.Element {
  const t = useTranslations('tournaments.payment');
  const stripe = useStripe();
  const elements = useElements();
  const router = useRouter();
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, startConfirming] = useTransition();

  return (
    <div className="flex flex-col gap-3">
      <PaymentElement />
      {error === undefined ? null : (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <Button
        type="button"
        loading={confirming}
        disabled={stripe === null || elements === null}
        data-testid="tournament-pay-confirm"
        onClick={() => {
          if (stripe === null || elements === null) return;
          setError(undefined);
          startConfirming(async () => {
            try {
              const outcome = await stripe.confirmPayment({
                elements,
                redirect: 'if_required',
                // Only used when a bank's challenge must redirect: back to the page.
                confirmParams: {
                  return_url: `${globalThis.location.origin}${tournamentHref(tournamentId)}`,
                },
              });
              if (outcome.error !== undefined) {
                setError(outcome.error.message ?? t('payFailed'));
                return;
              }
              router.refresh();
            } catch {
              setError(t('payFailed'));
            }
          });
        }}
      >
        {label}
      </Button>
    </div>
  );
}
