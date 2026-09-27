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
import { businessSettlements } from '@/lib/server/settlements';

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

  const page = await businessSettlements(businessId);
  const dateOf = (iso: string | null): string =>
    iso === null
      ? '—'
      : new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(iso));

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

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
