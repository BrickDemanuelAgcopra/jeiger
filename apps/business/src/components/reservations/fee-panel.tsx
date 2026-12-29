/**
 * One reservation's fee, drawn on the Reservations book (`RST-8`; TASK-330,
 * PRD §12 q1518).
 *
 * What the policy fixed as owed when a guest did not arrive or cancelled late,
 * and the one decision a person at the venue makes about it: charge it in
 * full, in part, or waive it, with a reason. Nothing is charged without that
 * press, nothing above the policy, and nothing after the window.
 *
 * It is a **state of the book** (`?fee=<reservation>`), not a page of its own:
 * the section's tabs are a catalogue the routes on disk are held to, and a
 * booking's fee is not a tab. The panel draws exactly what the API says can be
 * done (`refusal`), so a form every submit of which would be refused is never
 * offered: the reason is said instead. After a decision the form is gone and
 * the record stands in its place — including a declined card, which leaves the
 * fee open to another try.
 *
 * A charge that succeeded can be given back, whole: the refund form is drawn
 * on the decision's own row exactly where `reservationFeeRefundRefusal` — the
 * rule the service asks under its lock — says it can be, and nowhere else.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getFormatter, getTranslations } from 'next-intl/server';
import { reservationFeeRefundRefusal } from '@jeiger/contracts';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { Panel, ReadNotice } from '@/components/panel';
import { FeeDecisionForm } from '@/components/reservations/fee-decision-form';
import { FeeRefundForm } from '@/components/reservations/fee-refund-form';
import { feeOutcomeOf } from '@/lib/reservation-fee-form';
import { businessPath } from '@/lib/routes';
import { reservationFee } from '@/lib/server/restaurant';

export async function ReservationFeePanel({
  businessId,
  reservationId,
  done,
}: {
  readonly businessId: string;
  readonly reservationId: string;
  /** The raw `?feeDone=` value; anything outside the closed list says nothing. */
  readonly done: unknown;
}): Promise<React.JSX.Element> {
  const [t, format, fee] = await Promise.all([
    getTranslations('reservations.fee'),
    getFormatter(),
    reservationFee(businessId, reservationId),
  ]);
  const outcome = feeOutcomeOf(done);
  const back = (
    <Link
      className="text-sm text-link underline underline-offset-2"
      href={businessPath(businessId, 'reservations') as Route}
    >
      {t('back')}
    </Link>
  );

  if (!fee.ok) {
    return (
      <Panel title={t('title')} actions={back}>
        <ReadNotice reason={fee.reason} />
      </Panel>
    );
  }

  const money = (minor: number, currency: string): string =>
    format.number(minor / 10 ** fractionDigitsOf(currency), { style: 'currency', currency });
  const { data } = fee;
  const dueLabel = data.currency === null ? '—' : money(data.dueMinor, data.currency);

  return (
    <>
      {outcome === undefined ? null : (
        <output className="block text-sm" data-testid="fee-outcome" data-outcome={outcome}>
          {t(`done.${outcome}`)}
        </output>
      )}

      <Panel title={t('title')} description={t('subtitle')} actions={back}>
        <dl className="grid gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-foreground-muted">{t('due')}</dt>
            <dd className="tabular-nums" data-testid="fee-due">
              {dueLabel}
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('card')}</dt>
            <dd>{data.hasCard ? t('cardHeld') : t('cardNone')}</dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('decideBy')}</dt>
            <dd>
              {data.decideBy === null
                ? '—'
                : format.dateTime(new Date(data.decideBy), { dateStyle: 'medium' })}
            </dd>
          </div>
        </dl>
      </Panel>

      <Panel title={t('decide')} description={t('decideHint')}>
        {data.refusal === null && data.currency !== null ? (
          <FeeDecisionForm
            businessId={businessId}
            reservationId={reservationId}
            dueLabel={dueLabel}
            canCharge={data.hasCard}
            csrfField={<CsrfField />}
          />
        ) : (
          <p className="text-sm text-foreground-muted" data-testid="fee-refusal">
            {t(`refusals.${data.refusal ?? 'nothing_due'}`)}
          </p>
        )}
      </Panel>

      {data.decisions.length === 0 ? null : (
        <Panel title={t('record')}>
          <ul className="divide-y divide-border" data-testid="fee-decisions">
            {data.decisions.map((decision) => (
              <li key={decision.id} className="flex flex-col gap-1 py-3 text-sm">
                <p className="flex flex-wrap items-center gap-2">
                  <Badge size="sm" data-status={decision.status}>
                    {t(`statuses.${decision.status}`)}
                  </Badge>
                  {decision.decision === 'charge' ? (
                    <span className="tabular-nums">
                      {money(decision.amountMinor, decision.currency)}
                    </span>
                  ) : null}
                  <span className="text-foreground-muted">
                    {format.dateTime(new Date(decision.createdAt), {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    })}
                  </span>
                </p>
                <p>{decision.reason}</p>
                {decision.status === 'succeeded' ? (
                  <p className="text-xs text-foreground-muted">
                    {t(decision.paidOut ? 'shareSent' : 'shareWaiting', {
                      fee: money(decision.platformFeeMinor, decision.currency),
                      net: money(
                        decision.amountMinor - decision.platformFeeMinor,
                        decision.currency,
                      ),
                    })}
                  </p>
                ) : null}
                {decision.status === 'failed' ? (
                  <p className="text-xs text-foreground-muted">{t('failedHint')}</p>
                ) : null}
                {decision.refund === null ? null : (
                  <div className="flex flex-col gap-1" data-testid="fee-refund">
                    <p className="flex flex-wrap items-center gap-2">
                      <Badge size="sm" data-status={decision.refund.status}>
                        {t(`refund.statuses.${decision.refund.status}`)}
                      </Badge>
                      <span className="tabular-nums">
                        {money(decision.refund.amountMinor, decision.currency)}
                      </span>
                      <span className="text-foreground-muted">
                        {format.dateTime(new Date(decision.refund.createdAt), {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        })}
                      </span>
                    </p>
                    <p>{decision.refund.reason}</p>
                    {decision.refund.status === 'failed' ? (
                      <p className="text-xs text-foreground-muted">{t('refund.failedHint')}</p>
                    ) : null}
                  </div>
                )}
                {reservationFeeRefundRefusal(decision) === null ? (
                  <FeeRefundForm
                    businessId={businessId}
                    reservationId={reservationId}
                    amountLabel={money(decision.amountMinor, decision.currency)}
                    csrfField={<CsrfField />}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </>
  );
}

/** A currency's decimals, for writing minor units; an unknown code is read as two. */
function fractionDigitsOf(currency: string): number {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}
