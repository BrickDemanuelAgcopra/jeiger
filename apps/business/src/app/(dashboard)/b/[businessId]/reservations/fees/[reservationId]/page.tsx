/**
 * Reservations ▸ one reservation's fee (`RST-8`; TASK-330, PRD §12 q1518).
 *
 * What the policy fixed as owed when a guest did not arrive or cancelled late,
 * and the one decision a person at the venue makes about it: charge it in
 * full, in part, or waive it, with a reason. Nothing is charged without that
 * press, nothing above the policy, and nothing after the window.
 *
 * The page draws exactly what the API says can be done (`refusal`), so a form
 * every submit of which would be refused is never offered: the reason is said
 * instead. After a decision the form is gone and the record stands in its
 * place — including a declined card, which leaves the fee open to another try.
 *
 * `permission.reservation.manage`, the key both routes ask. No node in the
 * section's navigation: it is reached from a booking's card.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { FeeDecisionForm } from '@/components/reservations/fee-decision-form';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { feeOutcomeOf } from '@/lib/reservation-fee-form';
import { businessPath } from '@/lib/routes';
import { membership } from '@/lib/server/memberships';
import { reservationFee } from '@/lib/server/restaurant';

export const metadata: Metadata = { title: 'Reservation fee' };

const MANAGE = 'permission.reservation.manage';

export default async function ReservationFeePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; reservationId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, reservationId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const [t, format, fee] = await Promise.all([
    getTranslations('reservations.fee'),
    getFormatter(),
    reservationFee(businessId, reservationId),
  ]);
  if (!fee.ok && fee.reason === 'not_found') notFound();
  const outcome = feeOutcomeOf(query['done']);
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
      <>
        <PageHeader title={t('title')} actions={back} />
        <Panel title={t('title')}>
          <ReadNotice reason={fee.reason} />
        </Panel>
      </>
    );
  }

  const money = (minor: number, currency: string): string =>
    format.number(minor / 10 ** fractionDigitsOf(currency), { style: 'currency', currency });
  const { data } = fee;
  const dueLabel = data.currency === null ? '—' : money(data.dueMinor, data.currency);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} actions={back} />
      {outcome === undefined ? null : (
        <output className="block text-sm" data-testid="fee-outcome" data-outcome={outcome}>
          {t(`done.${outcome}`)}
        </output>
      )}

      <Panel title={t('owed')}>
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
