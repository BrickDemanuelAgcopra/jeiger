/**
 * A listing's deals and gift certificates (TASK-338 · `PAY-4`).
 *
 * Open to a signed-out visitor, like the listing itself; buying asks for a
 * sign-in. Each offer says what the buyer pays, what it is worth, when a
 * deal's extra value ends, and its fine print — the terms the voucher will
 * carry, shown before the card.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { formatMoney } from '@jeiger/ui';

import { VoucherBuy } from '@/components/vouchers/voucher-buy';
import { glassPanel } from '@/lib/glass';
import { business } from '@/lib/server/business';
import { csrfToken } from '@/lib/server/csrf';
import { stripePublishableKey } from '@/lib/server/env';
import { vouchersOnSale } from '@/lib/server/vouchers';
import { MY_VOUCHERS_PATH, savingPercent } from '@/lib/voucher-view';

interface PageProps {
  readonly params: Promise<{ slug: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const [listing, t] = await Promise.all([business(slug), getTranslations('vouchers')]);
  if (listing === null) return { title: 'Not found', robots: { index: false } };
  return { title: t('titleFor', { name: listing.name }) };
}

export default async function BusinessVouchersPage({
  params,
}: PageProps): Promise<React.JSX.Element> {
  const { slug } = await params;
  const [listing, t, locale, csrf] = await Promise.all([
    business(slug),
    getTranslations('vouchers'),
    getLocale(),
    csrfToken(),
  ]);
  if (listing === null) notFound();
  const offers = await vouchersOnSale(listing.id);
  const day = (iso: string): string =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(iso));

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-2">
        <h1 className="type-h1">{t('titleFor', { name: listing.name })}</h1>
        <p className="text-foreground-muted">{t('intro')}</p>
        <p className="text-sm">
          <Link href={`/biz/${slug}` as Route} className="text-link underline underline-offset-2">
            {t('backToListing', { name: listing.name })}
          </Link>
          {' · '}
          <Link href={MY_VOUCHERS_PATH as Route} className="text-link underline underline-offset-2">
            {t('mine.title')}
          </Link>
        </p>
      </header>

      {offers.length === 0 ? (
        <p className={glassPanel('p-5 text-foreground-muted')}>{t('noneOnSale')}</p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2" data-testid="vouchers-on-sale">
          {offers.map((offer) => {
            const price = formatMoney(offer.paidMinor, offer.currency, locale);
            const saving = savingPercent(offer.paidMinor, offer.faceMinor);
            return (
              <li key={offer.offerId} className={glassPanel('flex flex-col gap-3 p-5')}>
                <h2 className="type-h3">{offer.title}</h2>
                <p className="text-sm">
                  {offer.kind === 'deal'
                    ? t('dealTerms', {
                        paid: price,
                        face: formatMoney(offer.faceMinor, offer.currency, locale),
                        saving,
                      })
                    : t('certificateTerms', { paid: price })}
                </p>
                <p className="text-sm text-foreground-muted">
                  {offer.promoEndsAt === null
                    ? t('neverExpires')
                    : t('promoEnds', { date: day(offer.promoEndsAt), paid: price })}
                </p>
                {offer.finePrint.length === 0 ? null : (
                  <p className="whitespace-pre-line text-sm text-foreground-subtle">
                    {offer.finePrint}
                  </p>
                )}
                {offer.remaining === null ? null : (
                  <p className="text-sm text-foreground-subtle">
                    {t('remaining', { count: offer.remaining })}
                  </p>
                )}
                <VoucherBuy
                  csrf={csrf}
                  offerId={offer.offerId}
                  price={price}
                  publishableKey={stripePublishableKey()}
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
