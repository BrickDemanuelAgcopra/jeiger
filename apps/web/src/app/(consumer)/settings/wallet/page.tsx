/**
 * `/settings/wallet` — the consumables wallet (TASK-094b · `PAY-2`; feature map
 * §28 "Consumables: SuperSwipes, Spotlights, Notes packs, credits,
 * wallet/ledger, expiry").
 *
 * Three reads (`lib/server/wallet.ts`): the wallet, the packs on sale **where
 * this request is**, and the saved cards. Per kind the page draws what can be
 * spent now, this week's allowance from the plan, and the lots in the order
 * they will be spent (soonest expiry first — the API's own order, never
 * re-sorted here), then the recent ledger and the packs.
 *
 * Every figure is the API's: an allowance under an unlimited grant is said as
 * unlimited, never a number, and a kind the plan grants nothing of says so
 * rather than drawing a zero that reads as "used up". A pack not priced here
 * is simply absent — the catalogue read already left it out.
 *
 * Signed out, the page asks to sign in and returns here.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { cardVariants, cn, formatMoney } from '@jeiger/ui';
import type { PaymentMethod, WalletKindView } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { FormSuccess } from '@/components/forms/form-parts';
import { PackCheckout } from '@/components/wallet/wallet-checkout';
import { csrfToken } from '@/lib/server/csrf';
import { isRefused } from '@/lib/server/dating';
import { stripePublishableKey } from '@/lib/server/env';
import { walletScreen } from '@/lib/server/wallet';
import { packsByKind, preferredMethodOf, WALLET_PATH, walletOutcomeOf } from '@/lib/wallet-view';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('wallet');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function WalletPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const query = await searchParams;
  const [t, locale, format, csrf, data] = await Promise.all([
    getTranslations('wallet'),
    getLocale(),
    getFormatter(),
    csrfToken(),
    walletScreen(),
  ]);
  if (data === undefined) redirect(`/login?next=${encodeURIComponent(WALLET_PATH)}`);

  const outcome = walletOutcomeOf(query['done']);
  const dateTime = (iso: string): string =>
    format.dateTime(new Date(iso), { dateStyle: 'medium', timeStyle: 'short' });
  const preferred = preferredMethodOf(data.paymentMethods ?? []);
  const methods: PaymentMethod[] =
    preferred === undefined
      ? []
      : [preferred, ...(data.paymentMethods ?? []).filter((method) => method.id !== preferred.id)];
  const publishableKey = stripePublishableKey();

  // Under an unlimited grant nothing is counted, and a kind the plan grants
  // nothing of says so — a bare zero would read as "used up".
  const allowanceOf = ({ allowance }: WalletKindView): string => {
    if (!allowance.granted || allowance.limit === null) {
      return allowance.unlimited ? t('allowance.unlimited') : t('allowance.none');
    }
    return allowance.resetsAt === null
      ? t('allowance.weekly', { count: allowance.limit })
      : t('allowance.weeklyResets', { count: allowance.limit, at: dateTime(allowance.resetsAt) });
  };

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <header className="flex flex-col gap-2">
        <h1 className="type-h1">{t('title')}</h1>
        <p className="type-body-sm text-foreground-muted">{t('intro')}</p>
      </header>

      {outcome === undefined ? null : <FormSuccess>{t(`outcome.${outcome}`)}</FormSuccess>}

      {data.wallet === null || isRefused(data.wallet) ? (
        <p role="alert" className="text-sm text-danger">
          {t('unreadable')}
        </p>
      ) : (
        <>
          <section aria-labelledby="balances-heading" className="flex flex-col gap-3">
            <h2 id="balances-heading" className="type-h2">
              {t('balances.heading')}
            </h2>
            <ul className="grid gap-4 sm:grid-cols-3">
              {data.wallet.kinds.map((kind) => (
                <li
                  key={kind.kind}
                  data-testid="wallet-kind"
                  data-kind={kind.kind}
                  className={cn(cardVariants({ variant: 'glass' }), 'flex flex-col gap-2 p-4')}
                >
                  <h3 className="type-h3">{t(`kinds.${kind.kind}`)}</h3>
                  <p className="text-2xl font-semibold" data-testid="wallet-available">
                    {kind.allowance.unlimited
                      ? t('balances.unlimited')
                      : t('balances.available', { count: kind.available })}
                  </p>
                  <p className="text-sm text-foreground-muted">{allowanceOf(kind)}</p>
                  {kind.lots.length === 0 ? null : (
                    <ul aria-label={t('lots.label', { kind: t(`kinds.${kind.kind}`) })}>
                      {kind.lots.map((lot) => (
                        <li key={lot.id} className="text-sm">
                          {t(`lots.source.${lot.source}`, { count: lot.remaining })}{' '}
                          <span className="text-foreground-muted">
                            {lot.expiresAt === null
                              ? t('lots.noExpiry')
                              : t('lots.expires', { at: dateTime(lot.expiresAt) })}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </section>

          <section
            aria-labelledby="history-heading"
            className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
          >
            <h2 id="history-heading" className="type-h2">
              {t('history.heading')}
            </h2>
            {data.wallet.ledger.length === 0 ? (
              <p className="text-sm text-foreground-muted">{t('history.empty')}</p>
            ) : (
              <table className="w-full text-left text-sm" data-testid="wallet-ledger">
                <caption className="sr-only">{t('history.caption')}</caption>
                <thead>
                  <tr className="border-b border-border">
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {t('history.when')}
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      {t('history.what')}
                    </th>
                    <th scope="col" className="py-2 pr-3 text-right font-medium">
                      {t('history.change')}
                    </th>
                    <th scope="col" className="py-2 text-right font-medium">
                      {t('history.after')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.wallet.ledger.map((entry) => (
                    <tr key={entry.id} className="border-b border-border">
                      <td className="py-2 pr-3">{dateTime(entry.createdAt)}</td>
                      <td className="py-2 pr-3">
                        {t(`history.reason.${entry.reason}`, { kind: t(`kinds.${entry.kind}`) })}
                      </td>
                      <td className="py-2 pr-3 text-right tabular-nums">
                        {entry.delta > 0 ? `+${entry.delta}` : String(entry.delta)}
                      </td>
                      <td className="py-2 text-right tabular-nums">{entry.balanceAfter}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}

      <section aria-labelledby="packs-heading" className="flex flex-col gap-3">
        <h2 id="packs-heading" className="type-h2">
          {t('packs.heading')}
        </h2>
        {data.skus === null ? (
          <p role="alert" className="text-sm text-danger">
            {t('packs.unreadable')}
          </p>
        ) : data.skus.length === 0 ? (
          <p className="text-sm text-foreground-muted" data-testid="wallet-no-packs">
            {t('packs.empty')}
          </p>
        ) : (
          packsByKind(data.skus).map((group) => (
            <div key={group.kind} className="flex flex-col gap-2">
              <h3 className="type-h3">{t(`kinds.${group.kind}`)}</h3>
              <ul className="grid gap-4 sm:grid-cols-2">
                {group.packs.map((sku) => {
                  const price = formatMoney(sku.amount, sku.currency, locale);
                  return (
                    <li
                      key={sku.code}
                      data-testid="wallet-pack"
                      data-sku={sku.code}
                      className={cn(cardVariants({ variant: 'glass' }), 'flex flex-col gap-2 p-4')}
                    >
                      <p className="font-medium">
                        {t('packs.quantity', {
                          count: sku.quantity,
                          kind: t(`kinds.${sku.kind}`),
                        })}
                      </p>
                      <p className="text-sm text-foreground-muted">
                        {sku.expiryDays === null
                          ? t('packs.noExpiry')
                          : t('packs.expiry', { days: sku.expiryDays })}
                      </p>
                      <PackCheckout
                        sku={sku}
                        price={price}
                        csrf={csrf}
                        methods={methods}
                        publishableKey={publishableKey}
                      />
                    </li>
                  );
                })}
              </ul>
            </div>
          ))
        )}
      </section>

      <Link href="/settings" className="text-sm underline underline-offset-2">
        {t('back')}
      </Link>
    </div>
  );
}
