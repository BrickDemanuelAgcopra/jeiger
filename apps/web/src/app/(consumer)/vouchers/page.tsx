/**
 * The vouchers a person bought (TASK-338 · `PAY-4`).
 *
 * Each with what is left on it — the paid part, which never expires, and the
 * promotional part with its end date — and a button that shows a code for the
 * counter. Reading this list also asks about any voucher whose payment was
 * still pending, so closing the tab after paying strands nothing.
 *
 * A second read (`/me/vouchers/standing`) says what the voucher shape does
 * not: a voucher held while its payment is disputed draws a sentence where
 * the code button would be, and a refund request draws where it stands. A
 * refund is asked for here and answered by an administrator; whether it may
 * be asked is the API's answer (`mayAskRefund`), never this page's.
 */

import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';

import { VoucherCode } from '@/components/vouchers/voucher-code';
import { VoucherRefundAsk } from '@/components/vouchers/voucher-refund-ask';
import { glassPanel } from '@/lib/glass';
import { csrfToken } from '@/lib/server/csrf';
import { myVoucherStanding, myVouchers } from '@/lib/server/vouchers';
import { voucherNoticeOf } from '@/lib/voucher-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('vouchers.mine');
  return { title: t('title'), robots: { index: false } };
}

export default async function MyVouchersPage(): Promise<React.JSX.Element> {
  const [vouchers, standing, t, locale, csrf] = await Promise.all([
    myVouchers(),
    myVoucherStanding(),
    getTranslations('vouchers.mine'),
    getLocale(),
    csrfToken(),
  ]);
  const day = (iso: string): string =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(iso));

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="type-h1">{t('title')}</h1>
        <p className="text-foreground-muted">{t('intro')}</p>
      </header>

      {vouchers === null ? (
        <p className={glassPanel('p-5 text-foreground-muted')}>{t('unavailable')}</p>
      ) : vouchers.length === 0 ? (
        <p className={glassPanel('p-5 text-foreground-muted')}>{t('none')}</p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2" data-testid="my-vouchers">
          {vouchers.map((voucher) => {
            const money = (minor: number): string => formatMoney(minor, voucher.currency, locale);
            const mine = standing.get(voucher.id);
            const notice = voucherNoticeOf(mine);
            const request = mine?.refundRequest ?? null;
            return (
              <li key={voucher.id} className={glassPanel('flex flex-col gap-3 p-5')}>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="type-h3">{voucher.title}</h2>
                  <Badge size="sm" data-testid="voucher-status">
                    {t(`status.${voucher.status}`)}
                  </Badge>
                </div>
                {voucher.status === 'active' ? (
                  <>
                    <p className="text-sm">
                      {t('left', {
                        total: money(voucher.balance.redeemableMinor),
                        paid: money(voucher.balance.paidLeftMinor),
                        promo: money(voucher.balance.promoLeftMinor),
                      })}
                    </p>
                    <p className="text-sm text-foreground-muted">
                      {voucher.promoEndsAt === null
                        ? t('neverExpires')
                        : voucher.balance.promoExpired
                          ? t('promoEnded')
                          : t('promoEnds', { date: day(voucher.promoEndsAt) })}
                    </p>
                    {notice.hold !== null ? (
                      <p className="text-sm text-foreground-muted" data-testid="voucher-hold">
                        {t(`hold.${notice.hold}`)}
                      </p>
                    ) : voucher.balance.redeemableMinor === 0 ? null : (
                      <VoucherCode csrf={csrf} voucherId={voucher.id} />
                    )}
                    {notice.ask === 'waiting' && request !== null ? (
                      <p
                        className="text-sm text-foreground-muted"
                        data-testid="voucher-refund-waiting"
                      >
                        {t('refund.waiting', { date: day(request.createdAt) })}
                      </p>
                    ) : null}
                    {notice.ask === 'declined' && request !== null ? (
                      <div
                        className="text-sm text-foreground-muted"
                        data-testid="voucher-refund-declined"
                      >
                        <p>{t('refund.declined')}</p>
                        {request.decisionNote === null ? null : (
                          <p className="whitespace-pre-line">{request.decisionNote}</p>
                        )}
                      </div>
                    ) : null}
                    {notice.mayAsk && mine !== undefined ? (
                      <VoucherRefundAsk
                        csrf={csrf}
                        voucherId={voucher.id}
                        amount={money(mine.refundableMinor)}
                      />
                    ) : null}
                  </>
                ) : voucher.status === 'pending' ? (
                  <p className="text-sm text-foreground-muted">{t('pending')}</p>
                ) : voucher.status === 'refunded' ? (
                  <p className="text-sm text-foreground-muted">
                    {t('refunded', { amount: money(voucher.refundedMinor) })}
                  </p>
                ) : null}
                {voucher.finePrint.length === 0 ? null : (
                  <p className="whitespace-pre-line text-sm text-foreground-subtle">
                    {voucher.finePrint}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
