/**
 * `/gifts/sent` — the gifts you bought (P76 · TASK-076b · `HOME-5`).
 *
 * What was paid, a *masked* recipient (the API never returns an address whole)
 * and the status. An unredeemed gift offers "Cancel and refund" when the API
 * says it is `cancellable` — the refund policy is the API's (`gift.refund_rules`),
 * not a rule this page restates. `?sent=1` and `?cancelled=1` are the two
 * outcomes the checkout and the cancel action redirect with (P52), read as
 * flags and nothing else.
 */

import type { Metadata } from 'next';
import { giftItemName } from '@jeiger/contracts';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';

import { CancelGift } from '@/components/gifts/cancel-gift';
import { csrfToken } from '@/lib/server/csrf';
import { sentGifts } from '@/lib/server/gifts';
import { glassNotice, glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('gifts.sent');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function SentGiftsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [query, t, tStatus, locale, gifts, csrf] = await Promise.all([
    searchParams,
    getTranslations('gifts.sent'),
    getTranslations('gifts.status'),
    getLocale(),
    sentGifts(),
    csrfToken(),
  ]);
  const notice =
    query['sent'] === '1'
      ? t('sentNotice')
      : query['cancelled'] === '1'
        ? t('cancelledNotice')
        : null;

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="type-h1">{t('title')}</h1>
        <Link
          href="/gifts/received"
          className="type-body-sm text-link underline-offset-2 hover:underline"
        >
          {t('toReceived')}
        </Link>
      </div>
      {notice === null ? null : <output className={glassNotice()}>{notice}</output>}
      {gifts.length === 0 ? (
        <p className={glassPanel('type-body-sm text-foreground-muted p-4')}>{t('empty')}</p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="sent-gifts">
          {gifts.map((gift) => (
            <li key={gift.id} className={glassPanel('flex flex-col gap-2 p-4')}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-semibold">{giftItemName(gift)}</p>
                <Badge>{tStatus(gift.status)}</Badge>
              </div>
              <p className="type-body-sm text-foreground-muted">
                {t('line', {
                  business: gift.businessName,
                  recipient: gift.recipientLabel,
                  total: formatMoney(gift.total, gift.currency, locale),
                })}
              </p>
              {gift.cancellable ? (
                <CancelGift csrf={csrf} giftId={gift.id} productName={gift.productName} />
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
