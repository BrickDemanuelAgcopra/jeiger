/**
 * The Affiliate program section: applying, and what this business's links
 * earned (TASK-106p · `MON-4`; feature map §39 "Affiliate link generation for
 * businesses"; ADR-164).
 *
 * Both routes ask `permission.billing.manage` (PRD §12 q1114): applying
 * commits the business to an agreement it is paid under, and the earnings are
 * money. The standing is a marketing read (`GET …/affiliate`), so a member
 * without `permission.marketing.manage` is told where it is rather than shown
 * a panel that would 403; whether the business is a partner is then read from
 * the earnings list, which answers 404 for a business that is not one.
 *
 * ## Earnings, never buyers
 *
 * A conversion carries what was bought, for how much, when, and what it earns
 * now — the net of its append-only accrual and reversal entries — and never
 * who bought (ADR-164). A conversion with no `affiliate_commission` row at the
 * time is unpriced for good, and the page says so rather than showing a zero.
 *
 * ## Payouts (TASK-106u)
 *
 * P106i's `GET …/affiliate-payouts`, on billing like the earnings: per
 * currency what is ready to pay, what is still held and the currency's
 * minimum, then each payout. Above them, why nothing is being paid when that
 * is so — JEIGER has not set the hold (`holdDays` null), or this business has
 * no Connect account able to receive money (linked to Billing, where it is
 * set up). Paging rides `?payouts=`, beside the earnings' `?after=`.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';
import { affiliateNetOf, type AffiliateConversion } from '@jeiger/contracts';

import { AffiliateHeader } from '@/components/affiliate/affiliate-header';
import { AffiliateApplyForm } from '@/components/affiliate/affiliate-forms';
import { PartnerStanding } from '@/components/affiliate/partner-standing';
import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { DataTable } from '@/components/table';
import {
  AFFILIATE_LINKS_PERMISSION,
  AFFILIATE_PROGRAM_PERMISSION,
  CONVERSION_TONES,
  PAYOUT_TONES,
  affiliateLinksPath,
  affiliateProgramPath,
  payoutErrorKey,
  payoutWaitOf,
} from '@/lib/affiliate-view';
import { cursorOf } from '@/lib/certified-view';
import { can } from '@/lib/membership';
import { affiliateConversions, affiliatePayouts, affiliateStanding } from '@/lib/server/affiliate';
import { payoutAccount } from '@/lib/server/billing';
import { membership } from '@/lib/server/memberships';
import { businessPath } from '@/lib/routes';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('affiliate');
  return { title: t('program.title') };
}

export default async function AffiliateProgramPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, AFFILIATE_PROGRAM_PERMISSION)) {
    return <PermissionRequired permission={AFFILIATE_PROGRAM_PERMISSION} />;
  }
  const readsStanding = can(mine, AFFILIATE_LINKS_PERMISSION);
  const after = cursorOf(query['after']);
  const payoutsAfter = cursorOf(query['payouts']);

  const [t, tAll, format, locale, standing, page, payouts, account] = await Promise.all([
    getTranslations('affiliate'),
    getTranslations(),
    getFormatter(),
    getLocale(),
    readsStanding ? affiliateStanding(businessId) : Promise.resolve(null),
    affiliateConversions(businessId, after),
    affiliatePayouts(businessId, payoutsAfter),
    payoutAccount(businessId),
  ]);

  // Whether this business is a partner: the standing when it can be read, else
  // the earnings list, which answers 404 for a business that is not one.
  const partner = standing !== null && standing.ok ? standing.data.partner : undefined;
  const notPartner =
    partner === null || (partner === undefined && !page.ok && page.reason === 'not_found');
  const listPath = affiliateProgramPath(businessId);
  const pageWith = (cursors: {
    readonly after?: string | undefined;
    readonly payouts?: string | undefined;
  }): string => {
    const search = new URLSearchParams(
      Object.entries(cursors).filter((entry): entry is [string, string] => entry[1] !== undefined),
    ).toString();
    return search.length === 0 ? listPath : `${listPath}?${search}`;
  };
  const payoutWait = payouts.ok
    ? payoutWaitOf(payouts.data.holdDays, account.ok ? account.data : undefined)
    : null;
  const day = (iso: string): string => format.dateTime(new Date(iso), { dateStyle: 'medium' });

  return (
    <div className="flex flex-col gap-6">
      <AffiliateHeader
        title={t('program.title')}
        description={t('program.subtitle')}
        other={
          readsStanding
            ? { href: affiliateLinksPath(businessId), label: t('program.toLinks') }
            : null
        }
        done={query['done']}
      />

      <Panel title={t('standing.heading')}>
        {standing === null ? (
          <EmptyNotice>{t('standing.needsMarketing')}</EmptyNotice>
        ) : !standing.ok ? (
          <ReadNotice reason={standing.reason} />
        ) : standing.data.partner === null ? (
          <EmptyNotice>{t('standing.none')}</EmptyNotice>
        ) : (
          <PartnerStanding partner={standing.data.partner} />
        )}
      </Panel>

      {notPartner ? (
        <Panel title={t('apply.heading')} description={t('apply.hint')}>
          <AffiliateApplyForm
            businessId={businessId}
            defaultName={mine.name}
            defaultCountry={mine.country ?? ''}
            csrfField={<CsrfField />}
          />
        </Panel>
      ) : null}

      <Panel title={t('earnings.heading')} description={t('earnings.hint')}>
        {!page.ok ? (
          page.reason === 'not_found' ? (
            <EmptyNotice>{t('earnings.notPartner')}</EmptyNotice>
          ) : (
            <ReadNotice reason={page.reason} />
          )
        ) : (
          <div className="flex flex-col gap-4">
            <DataTable
              caption={t('earnings.heading')}
              empty={t('earnings.empty')}
              columns={[
                { key: 'when', header: t('earnings.when') },
                { key: 'what', header: t('earnings.what') },
                { key: 'amount', header: t('earnings.amount'), numeric: true },
                { key: 'state', header: t('earnings.state') },
                { key: 'commission', header: t('earnings.commission'), numeric: true },
              ]}
              rows={page.data.items.map((conversion) => ({
                key: conversion.id,
                cells: {
                  when: day(conversion.occurredAt),
                  what: t(`targetKinds.${conversion.targetKind}`),
                  amount: formatMoney(conversion.amountMinor, conversion.currency, locale),
                  state: <ConversionState conversion={conversion} />,
                  commission: <Commission conversion={conversion} locale={locale} />,
                },
              }))}
            />
            <nav aria-label={t('earnings.pages')} className="flex flex-wrap gap-4 text-sm">
              {after === undefined ? null : (
                <Link
                  href={pageWith({ payouts: payoutsAfter }) as Route}
                  prefetch={false}
                  className="text-link underline"
                >
                  {t('firstPage')}
                </Link>
              )}
              {page.data.nextAfter === null ? null : (
                <Link
                  href={pageWith({ after: page.data.nextAfter, payouts: payoutsAfter }) as Route}
                  prefetch={false}
                  className="text-link underline"
                  data-testid="conversions-next"
                >
                  {t('nextPage')}
                </Link>
              )}
            </nav>
          </div>
        )}
      </Panel>

      <Panel title={t('payouts.heading')} description={t('payouts.hint')}>
        {!payouts.ok ? (
          payouts.reason === 'not_found' ? (
            <EmptyNotice>{t('payouts.notPartner')}</EmptyNotice>
          ) : (
            <ReadNotice reason={payouts.reason} />
          )
        ) : (
          <div className="flex flex-col gap-4">
            {payoutWait === 'not_scheduled' ? (
              <p
                className="text-sm text-foreground-muted"
                data-testid="payouts-wait"
                data-wait={payoutWait}
              >
                {t('payouts.notScheduled')}
              </p>
            ) : payoutWait === 'no_account' ? (
              <p className="text-sm text-warning" data-testid="payouts-wait" data-wait={payoutWait}>
                {t('payouts.noAccount')}{' '}
                <Link
                  href={businessPath(businessId, 'billing') as Route}
                  prefetch={false}
                  className="text-link underline underline-offset-2"
                >
                  {t('payouts.accountLink')}
                </Link>
              </p>
            ) : null}
            {payouts.data.holdDays === null ? null : (
              <p className="text-sm text-foreground-muted" data-testid="payouts-held">
                {t('payouts.held', { days: payouts.data.holdDays })}
              </p>
            )}
            <DataTable
              caption={t('payouts.balances')}
              empty={t('payouts.noBalance')}
              columns={[
                { key: 'currency', header: t('payouts.currency') },
                { key: 'payable', header: t('payouts.payable'), numeric: true },
                { key: 'holding', header: t('payouts.holding'), numeric: true },
                { key: 'minimum', header: t('payouts.minimum'), numeric: true },
              ]}
              rows={payouts.data.balances.map((balance) => ({
                key: balance.currency,
                cells: {
                  currency: balance.currency,
                  payable: (
                    <span data-testid={`payout-payable-${balance.currency}`}>
                      {formatMoney(balance.payableMinor, balance.currency, locale)}
                    </span>
                  ),
                  holding: formatMoney(balance.holdingMinor, balance.currency, locale),
                  minimum:
                    balance.minimumMinor === null
                      ? t('payouts.noMinimum')
                      : formatMoney(balance.minimumMinor, balance.currency, locale),
                },
              }))}
            />
            <DataTable
              caption={t('payouts.history')}
              empty={t('payouts.empty')}
              columns={[
                { key: 'made', header: t('payouts.made') },
                { key: 'amount', header: t('payouts.amount'), numeric: true },
                { key: 'status', header: t('payouts.status') },
                { key: 'entries', header: t('payouts.entries'), numeric: true },
                { key: 'paid', header: t('payouts.paid') },
              ]}
              rows={payouts.data.items.map((payout) => {
                const errorKey =
                  payout.status === 'failed' ? payoutErrorKey(payout.lastError) : undefined;
                return {
                  key: payout.id,
                  cells: {
                    made: day(payout.createdAt),
                    amount: formatMoney(payout.amountMinor, payout.currency, locale),
                    status: (
                      <span className="flex flex-col gap-1">
                        <Badge
                          size="sm"
                          tone={PAYOUT_TONES[payout.status]}
                          data-testid={`payout-status-${payout.id}`}
                          data-status={payout.status}
                        >
                          {t(`payouts.statuses.${payout.status}`)}
                        </Badge>
                        {errorKey === undefined ? null : (
                          <span
                            className="text-xs text-danger"
                            data-testid={`payout-error-${payout.id}`}
                          >
                            {tAll(errorKey, { error: payout.lastError ?? '' })}
                          </span>
                        )}
                      </span>
                    ),
                    entries: format.number(
                      new Set(payout.lines.map((line) => line.conversionId)).size,
                    ),
                    paid: payout.paidAt === null ? '—' : day(payout.paidAt),
                  },
                };
              })}
            />
            {payoutsAfter === undefined && payouts.data.nextAfter === null ? null : (
              <nav aria-label={t('payouts.pages')} className="flex flex-wrap gap-4 text-sm">
                {payoutsAfter === undefined ? null : (
                  <Link
                    href={pageWith({ after }) as Route}
                    prefetch={false}
                    className="text-link underline"
                  >
                    {t('firstPage')}
                  </Link>
                )}
                {payouts.data.nextAfter === null ? null : (
                  <Link
                    href={pageWith({ after, payouts: payouts.data.nextAfter }) as Route}
                    prefetch={false}
                    className="text-link underline"
                  >
                    {t('nextPage')}
                  </Link>
                )}
              </nav>
            )}
          </div>
        )}
      </Panel>

      <Panel title={t('how.heading')}>
        <div className="flex flex-col gap-2 text-sm text-foreground-muted">
          <p>{t('how.links')}</p>
          <p>{t('how.window')}</p>
          <p>{t('how.rate')}</p>
          <p>{t('how.refused')}</p>
          <p>{t('how.payouts')}</p>
        </div>
      </Panel>
    </div>
  );
}

async function ConversionState({
  conversion,
}: {
  readonly conversion: AffiliateConversion;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('affiliate');
  return (
    <div className="flex flex-col gap-1">
      <Badge
        size="sm"
        tone={CONVERSION_TONES[conversion.state]}
        data-testid={`conversion-state-${conversion.id}`}
        data-state={conversion.state}
      >
        {t(`conversionStates.${conversion.state}`)}
      </Badge>
      {conversion.refusalReason === null ? null : (
        <span
          className="text-xs text-foreground-muted"
          data-testid={`conversion-refusal-${conversion.id}`}
        >
          {t(`refusalReasons.${conversion.refusalReason}`)}
        </span>
      )}
    </div>
  );
}

async function Commission({
  conversion,
  locale,
}: {
  readonly conversion: AffiliateConversion;
  readonly locale: string;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('affiliate');
  if (!conversion.priced && conversion.state !== 'refused') {
    return (
      <span
        className="text-xs text-foreground-muted"
        data-testid={`conversion-unpriced-${conversion.id}`}
      >
        {t('earnings.unpriced')}
      </span>
    );
  }
  const accrued = conversion.entries
    .filter((entry) => entry.kind === 'accrual')
    .reduce((sum, entry) => sum + entry.amountMinor, 0);
  const net = affiliateNetOf(conversion.entries);
  return (
    <div className="flex flex-col items-end gap-1">
      <span data-testid={`conversion-commission-${conversion.id}`}>
        {formatMoney(conversion.commissionMinor, conversion.currency, locale)}
      </span>
      {accrued !== net ? (
        <span
          className="text-xs text-foreground-muted"
          data-testid={`conversion-reversed-${conversion.id}`}
        >
          {t('earnings.reversedFrom', {
            accrued: formatMoney(accrued, conversion.currency, locale),
          })}
        </span>
      ) : null}
    </div>
  );
}
