/**
 * `/games/coins` — the coin balance, its history, and coin packs bought with
 * money (P102c · TASK-102c · `RPS-8`, `PAY-2`; feature map §13 "coin wallet").
 *
 * Four reads (`lib/server/virtual-goods.ts`): the economy view (for the age
 * gate), one page of `GET /me/coins/ledger` (newest first; "older" is a link
 * carrying the API's `next`, so paging is a request rather than a client
 * state), the packs priced **where this request is** (`GET /me/coins/packs`),
 * and the saved cards. Every row is permanent and every figure the API's: a
 * reason is worded, never re-derived, and a pack not priced here is absent.
 *
 * Coins buy cosmetics only and the page says so (PRD `RPS-8`). There is no
 * self-service refund of coins (PRD §12 q1020): a refund is the finance
 * team's or the store's, and the ledger shows what it took back.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { Button, formatMoney } from '@jeiger/ui';
import type { PaymentMethod } from '@jeiger/contracts';

import { FormSuccess } from '@/components/forms/form-parts';
import { CoinPackCheckout } from '@/components/virtual-goods/coin-pack-checkout';
import { EconomyNotice, EligibilityNotice } from '@/components/virtual-goods/economy-notice';
import { csrfToken } from '@/lib/server/csrf';
import { isRefused } from '@/lib/server/dating';
import { stripePublishableKey } from '@/lib/server/env';
import { hasSessionCookie } from '@/lib/server/session';
import { coinLedger, coinPurchaseOptions, myVirtualGoods } from '@/lib/server/virtual-goods';
import {
  COINS_OUTCOMES,
  COINS_PATH,
  ledgerCursorOf,
  outcomeOf,
  SHOP_PATH,
} from '@/lib/virtual-goods-view';
import { preferredMethodOf } from '@/lib/wallet-view';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('virtualGoods');
  return { title: t('coins.title'), robots: { index: false, follow: false } };
}

export default async function CoinsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const query = await searchParams;
  const before = ledgerCursorOf(query['before']);
  const [t, locale, format, signedIn, csrf, view, ledger] = await Promise.all([
    getTranslations('virtualGoods'),
    getLocale(),
    getFormatter(),
    hasSessionCookie(),
    csrfToken(),
    myVirtualGoods(),
    coinLedger(before),
  ]);
  if (!signedIn) redirect(`/login?next=${encodeURIComponent(COINS_PATH)}`);
  const outcome = outcomeOf(COINS_OUTCOMES, query['done']);

  const header = (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex flex-col gap-1">
        <h1 className="type-h1">{t('coins.title')}</h1>
        <p className="type-body-sm text-foreground-muted">{t('cosmeticsOnly')}</p>
      </div>
      <Button asChild variant="secondary" size="sm">
        <Link href={SHOP_PATH}>{t('nav.shop')}</Link>
      </Button>
    </header>
  );

  if (view === null || isRefused(view)) {
    return (
      <div className="flex max-w-3xl flex-col gap-6">
        {header}
        <EconomyNotice refused={view} />
      </div>
    );
  }

  // Only an adult may buy (the API asks the gate before the card), so the
  // packs are not even read for anybody else.
  const options = view.eligibility.allowed
    ? await coinPurchaseOptions()
    : { packs: [], paymentMethods: [] };
  const preferred = preferredMethodOf(options.paymentMethods ?? []);
  const methods: PaymentMethod[] =
    preferred === undefined
      ? []
      : [preferred, ...(options.paymentMethods ?? []).filter((m) => m.id !== preferred.id)];
  const publishableKey = stripePublishableKey();
  const dateTime = (iso: string): string =>
    format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' });
  const page = ledger === null || isRefused(ledger) ? null : ledger;

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      {header}
      {outcome === undefined ? null : <FormSuccess>{t(`coins.outcome.${outcome}`)}</FormSuccess>}
      <p className="type-h3" data-testid="coin-balance">
        {t('balance', { coins: page?.balance ?? view.coins.balance })}
      </p>
      <EligibilityNotice reason={view.eligibility.reason} />

      {view.eligibility.allowed ? (
        <section aria-labelledby="coins-packs" className="flex flex-col gap-3">
          <h2 id="coins-packs" className="type-h2">
            {t('coins.packsHeading')}
          </h2>
          {options.packs === null ? (
            <p role="alert" className="text-sm text-danger">
              {t('coins.packsUnreadable')}
            </p>
          ) : options.packs.length === 0 ? (
            <p className="text-sm text-foreground-muted" data-testid="coins-no-packs">
              {t('coins.noPacks')}
            </p>
          ) : (
            <ul className="grid gap-4 sm:grid-cols-2">
              {options.packs.map((pack) => {
                const price = formatMoney(pack.amount, pack.currency, locale);
                return (
                  <li
                    key={pack.code}
                    data-testid="coins-pack"
                    data-pack={pack.code}
                    className={glassPanel('flex flex-col gap-2 p-4')}
                  >
                    <p className="font-medium">{t('coins.pack', { coins: pack.coins })}</p>
                    <CoinPackCheckout
                      pack={pack}
                      price={price}
                      csrf={csrf}
                      methods={methods}
                      publishableKey={publishableKey}
                    />
                  </li>
                );
              })}
            </ul>
          )}
          <p className="text-xs text-foreground-subtle">{t('coins.noRefund')}</p>
        </section>
      ) : null}

      <section
        aria-labelledby="coins-history"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="coins-history" className="type-h2">
          {t('coins.historyHeading')}
        </h2>
        {page === null ? (
          <p role="alert" className="text-sm text-danger">
            {t('unreadable')}
          </p>
        ) : page.rows.length === 0 ? (
          <p className="text-sm text-foreground-muted">{t('coins.historyEmpty')}</p>
        ) : (
          <table className="w-full text-left text-sm" data-testid="coins-ledger">
            <caption className="sr-only">{t('coins.historyCaption')}</caption>
            <thead>
              <tr className="border-b border-border">
                <th scope="col" className="py-2 pr-3 font-medium">
                  {t('coins.when')}
                </th>
                <th scope="col" className="py-2 pr-3 font-medium">
                  {t('coins.what')}
                </th>
                <th scope="col" className="py-2 pr-3 text-right font-medium">
                  {t('coins.change')}
                </th>
                <th scope="col" className="py-2 text-right font-medium">
                  {t('coins.after')}
                </th>
              </tr>
            </thead>
            <tbody>
              {page.rows.map((row) => (
                <tr key={row.id} className="border-b border-border" data-reason={row.reason}>
                  <td className="py-2 pr-3">{dateTime(row.createdAt)}</td>
                  <td className="py-2 pr-3">{t(`coins.reason.${row.reason}`)}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">
                    {row.delta > 0 ? `+${row.delta}` : String(row.delta)}
                  </td>
                  <td className="py-2 text-right tabular-nums">{row.balanceAfter}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {page?.next == null ? null : (
          <Link
            href={`${COINS_PATH}?before=${encodeURIComponent(page.next)}`}
            className="self-start text-sm underline underline-offset-2"
            data-testid="coins-older"
          >
            {t('coins.older')}
          </Link>
        )}
      </section>
    </div>
  );
}
