/**
 * Money — this venue's cost-share payouts (P77 · TASK-077b · `CS-8`, `PAY-3`;
 * feature map §28 "Receive payouts", §12 "payouts to venue business"; ADR-085).
 *
 * `permission.billing.manage` at this business — the permission that sets up
 * the payout account on Billing — re-read from `/me/businesses` before anything
 * renders (P51); a member without it gets the sentence naming the permission
 * (P54).
 *
 * One row per event held at this venue: what the parties agreed, what has been
 * collected, and — once the event is over and the booking was accepted — the
 * payout: the gross, JEIGER's commission and what was transferred. A deposit
 * kept from an organizer's cancellation shows on its own line. No payer is
 * named: the API does not send one.
 *
 * ## No ticket half (TASK-093d, PRD §12 q836)
 *
 * Ticket sales are an organizer's (P86b/c): an event's one link to a business
 * is the venue it is held at, and `event_ticket_payouts` pays the organizer's
 * own Connect account and nobody else. So no business sells a ticket, and this
 * page says so in one sentence rather than drawing a section that would always
 * be empty — or one that published an organizer's takings to the room they
 * rented. Dues are TASK-103.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';

import { EmptyNotice, PageHeader, Panel, ReadNotice, TableScroll } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { DataTable } from '@/components/table';
import { can } from '@/lib/membership';
import { membership } from '@/lib/server/memberships';
import { businessEarnings, businessSettlements } from '@/lib/server/settlements';

const BILLING = 'permission.billing.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('money');
  return { title: t('title') };
}

export default async function MoneyPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, t, locale] = await Promise.all([
    params,
    getTranslations('money'),
    getLocale(),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, BILLING)) return <PermissionRequired permission={BILLING} />;

  const [page, earnings] = await Promise.all([
    businessSettlements(businessId),
    // TASK-340 · every payout to this business in the last ninety days, from the one ledger.
    businessEarnings(businessId),
  ]);
  const dateOf = (iso: string | null): string =>
    iso === null
      ? '—'
      : new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(iso));

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      <Panel title={t('earnings.title')} description={t('earnings.hint')}>
        {!earnings.ok ? (
          <ReadNotice reason={earnings.reason} />
        ) : earnings.data.lines.length === 0 ? (
          <EmptyNotice>{t('earnings.empty')}</EmptyNotice>
        ) : (
          <>
            <dl className="mb-4 grid gap-1 text-sm" data-testid="earnings-totals">
              {earnings.data.totals.map((total) => (
                <div key={total.currency}>
                  <dt className="sr-only">{total.currency}</dt>
                  <dd>
                    {t('earnings.total', {
                      sent: formatMoney(total.sentMinor, total.currency, locale),
                      gross: formatMoney(total.grossMinor, total.currency, locale),
                      fee: formatMoney(total.feeMinor, total.currency, locale),
                    })}
                    {total.pendingMinor === 0
                      ? ''
                      : ` ${t('earnings.pending', {
                          amount: formatMoney(total.pendingMinor, total.currency, locale),
                        })}`}
                    {total.heldBackMinor === 0
                      ? ''
                      : ` ${t('earnings.heldBack', {
                          amount: formatMoney(total.heldBackMinor, total.currency, locale),
                        })}`}
                  </dd>
                </div>
              ))}
            </dl>
            {earnings.data.owedBack.length === 0 ? null : (
              <p className="mb-4 text-sm text-danger" data-testid="earnings-owed">
                {t('earnings.owed', {
                  amounts: earnings.data.owedBack
                    .map((line) => formatMoney(line.amountMinor, line.currency, locale))
                    .join(', '),
                })}
              </p>
            )}
            <TableScroll>
              <DataTable
                caption={t('earnings.title')}
                empty={t('earnings.empty')}
                columns={[
                  { key: 'at', header: t('earnings.columns.at') },
                  { key: 'kind', header: t('earnings.columns.kind') },
                  { key: 'status', header: t('earnings.columns.status') },
                  { key: 'gross', header: t('earnings.columns.gross'), numeric: true },
                  { key: 'fee', header: t('earnings.columns.fee'), numeric: true },
                  { key: 'sent', header: t('earnings.columns.sent'), numeric: true },
                ]}
                rows={earnings.data.lines.map((line) => ({
                  key: line.id,
                  cells: {
                    at: new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(
                      new Date(line.at),
                    ),
                    kind: t.has(`earnings.kind.${line.kind}`)
                      ? t(`earnings.kind.${line.kind}`)
                      : line.kind,
                    status: <Badge>{line.status}</Badge>,
                    gross: formatMoney(line.grossMinor, line.currency, locale),
                    fee: formatMoney(line.feeMinor, line.currency, locale),
                    sent: formatMoney(line.sentMinor, line.currency, locale),
                  },
                }))}
              />
            </TableScroll>
          </>
        )}
      </Panel>

      <Panel title={t('listTitle')} description={t('listHint')}>
        {!page.ok ? (
          <ReadNotice reason={page.reason} />
        ) : page.data.items.length === 0 ? (
          <EmptyNotice>{t('empty')}</EmptyNotice>
        ) : (
          <TableScroll>
            <DataTable
              caption={t('listTitle')}
              empty={t('empty')}
              columns={[
                { key: 'event', header: t('columns.event') },
                { key: 'status', header: t('columns.status') },
                { key: 'agreed', header: t('columns.agreed'), numeric: true },
                { key: 'collected', header: t('columns.collected'), numeric: true },
                { key: 'payout', header: t('columns.payout'), numeric: true },
                { key: 'when', header: t('columns.when') },
              ]}
              rows={page.data.items.map((row) => {
                const money = (amount: number): string => formatMoney(amount, row.currency, locale);
                return {
                  key: row.id,
                  cells: {
                    event: row.eventTitle ?? t('untitled'),
                    status: (
                      <span className="flex flex-col gap-1">
                        <Badge>{t(`status.${row.status}`)}</Badge>
                        {row.holdReason === null ? null : (
                          <span className="text-xs text-foreground-muted">
                            {t(`hold.${row.holdReason}`)}
                          </span>
                        )}
                      </span>
                    ),
                    agreed: money(row.totalAmount),
                    collected: money(row.collectedAmount),
                    payout:
                      row.payoutAmount === null ? (
                        '—'
                      ) : (
                        <span className="flex flex-col">
                          <span>{money(row.payoutAmount)}</span>
                          <span className="text-xs text-foreground-muted">
                            {t('commission', { amount: money(row.payoutFee ?? 0) })}
                          </span>
                          {row.retainedAmount > 0 ? (
                            <span className="text-xs text-foreground-muted">
                              {t('deposit', { amount: money(row.retainedAmount) })}
                            </span>
                          ) : null}
                        </span>
                      ),
                    when:
                      row.paidOutAt === null
                        ? t('due', { date: dateOf(row.payoutDueAt) })
                        : t('paidOn', { date: dateOf(row.paidOutAt) }),
                  },
                };
              })}
            />
          </TableScroll>
        )}
      </Panel>

      <p className="max-w-2xl text-sm text-foreground-muted" data-testid="money-no-tickets">
        {t('tickets')}
      </p>
    </>
  );
}
