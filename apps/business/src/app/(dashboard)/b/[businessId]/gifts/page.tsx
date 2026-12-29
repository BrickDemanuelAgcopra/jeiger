/**
 * Gifts — redeem a code at the counter, and the gifts bought for this
 * business's products (P76 · TASK-076b · `HOME-5` "business fulfils/redeems",
 * `HOME-6` per-product gifts; feature map §6 Dashboard column).
 *
 * `permission.gift.redeem` at this business, re-read from `/me/businesses`
 * before anything renders (P51); a member without it gets the sentence naming
 * the permission rather than a form that would 403 (P54).
 *
 * The list shows what this business is owed per gift — the price less the
 * commission fixed when it was bought — and whether it has been paid. No
 * sender and no recipient: the API does not send them and this screen would
 * not show them.
 *
 * The same till redeems a **sponsored offer's counter code** (q987 ·
 * TASK-101p): one permission, because the people at the counter are the ones
 * a customer shows it to.
 */

import type { Metadata } from 'next';
import { giftItemName } from '@jeiger/contracts';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { CounterRedeemForm } from '@/components/gifts/counter-redeem-form';
import { RedeemForm } from '@/components/gifts/redeem-form';
import { VoucherCounter } from '@/components/gifts/voucher-counter';
import { VoucherOffers } from '@/components/gifts/voucher-offers';
import { EmptyNotice, PageHeader, Panel, ReadNotice, TableScroll } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { DataTable } from '@/components/table';
import { can } from '@/lib/membership';
import { businessGifts, voucherOffers } from '@/lib/server/gifts';
import { membership } from '@/lib/server/memberships';

const REDEEM = 'permission.gift.redeem';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('gifts');
  return { title: t('title') };
}

export default async function GiftsPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, t, locale] = await Promise.all([
    params,
    getTranslations('gifts'),
    getLocale(),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, REDEEM)) return <PermissionRequired permission={REDEEM} />;

  // TASK-338 · the offers are the listing editor's; redeeming stays the counter's.
  const sells = can(mine, 'permission.business.edit');
  const [page, offers] = await Promise.all([
    businessGifts(businessId),
    sells ? voucherOffers(businessId) : Promise.resolve(undefined),
  ]);
  const dateOf = (iso: string | null): string =>
    iso === null
      ? '—'
      : new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(iso));

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      <Panel title={t('redeemTitle')} description={t('redeemHint')}>
        <RedeemForm businessId={businessId} csrfField={<CsrfField />} />
      </Panel>

      <Panel title={t('counter.title')} description={t('counter.hint')}>
        <CounterRedeemForm businessId={businessId} csrfField={<CsrfField />} />
      </Panel>

      <Panel title={t('vouchers.counter.title')} description={t('vouchers.counter.hint')}>
        <VoucherCounter businessId={businessId} csrfField={<CsrfField />} />
      </Panel>

      {offers === undefined ? null : (
        <VoucherOffers businessId={businessId} offers={offers} csrfField={<CsrfField />} />
      )}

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
                { key: 'product', header: t('columns.product') },
                { key: 'status', header: t('columns.status') },
                { key: 'payout', header: t('columns.payout'), numeric: true },
                { key: 'paid', header: t('columns.paid') },
                { key: 'expires', header: t('columns.expires') },
                { key: 'redeemed', header: t('columns.redeemed') },
              ]}
              rows={page.data.items.map((gift) => ({
                key: gift.id,
                cells: {
                  // TASK-294: which combination to hand over ("Navy / M").
                  product: giftItemName(gift),
                  status: <Badge>{t(`status.${gift.status}`)}</Badge>,
                  payout: formatMoney(gift.payout, gift.currency, locale),
                  paid: t(`payout.${gift.payoutStatus}`),
                  expires: dateOf(gift.expiresAt),
                  redeemed: dateOf(gift.redeemedAt),
                },
              }))}
            />
          </TableScroll>
        )}
      </Panel>
    </>
  );
}
