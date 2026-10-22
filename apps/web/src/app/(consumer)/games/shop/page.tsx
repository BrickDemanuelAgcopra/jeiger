/**
 * `/games/shop` — the RPS cosmetics shop (P102c · TASK-102c · `RPS-8`;
 * feature map §13 "Buy/earn/equip"; PDD §9.4).
 *
 * One read, `GET /me/virtual-goods` (`lib/server/virtual-goods.ts`): the
 * catalogue, the balance, what is owned and equipped, and whether the age
 * gate is open. What each item is to this viewer — owned, equipped, buyable,
 * affordable, giftable — is `shopSections` in `@jeiger/contracts`, the
 * phone's answer too. Every price is the catalogue's and every refusal the
 * API's; the page decides nothing.
 *
 * **Cosmetics only.** The page says so in words: coins have no cash value,
 * are never cashed out and never sent to anybody (PRD `RPS-8`, PDD §9.4).
 * The one thing that reaches another person is a gift — an item the sender's
 * coins buy them — on its own page.
 *
 * Gated by the `virtual_goods` flag through `can()`: off, the API answers 403
 * with the step and the page says the shop is not open here. Under the age
 * gate (PRD §12.1 #6) the catalogue still shows, without a Buy or Gift.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge, Button } from '@jeiger/ui';
import { shopSections, type ShopEntry } from '@jeiger/contracts';

import { FormSuccess } from '@/components/forms/form-parts';
import { BuyItemForm } from '@/components/virtual-goods/economy-forms';
import { EconomyNotice, EligibilityNotice } from '@/components/virtual-goods/economy-notice';
import { ItemPreview } from '@/components/virtual-goods/item-preview';
import { csrfToken } from '@/lib/server/csrf';
import { isRefused } from '@/lib/server/dating';
import { hasSessionCookie } from '@/lib/server/session';
import { myVirtualGoods } from '@/lib/server/virtual-goods';
import {
  COINS_PATH,
  giftPath,
  INVENTORY_PATH,
  outcomeOf,
  SHOP_OUTCOMES,
  SHOP_PATH,
} from '@/lib/virtual-goods-view';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('virtualGoods');
  return { title: t('shop.title'), robots: { index: false, follow: false } };
}

export default async function ShopPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const query = await searchParams;
  const [t, signedIn, csrf, view] = await Promise.all([
    getTranslations('virtualGoods'),
    hasSessionCookie(),
    csrfToken(),
    myVirtualGoods(),
  ]);
  if (!signedIn) redirect(`/login?next=${encodeURIComponent(SHOP_PATH)}`);
  const outcome = outcomeOf(SHOP_OUTCOMES, query['done']);

  const header = (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex flex-col gap-1">
        <h1 className="type-h1">{t('shop.title')}</h1>
        <p className="type-body-sm text-foreground-muted">{t('cosmeticsOnly')}</p>
      </div>
      <nav aria-label={t('nav.label')} className="flex gap-2">
        <Button asChild variant="secondary" size="sm">
          <Link href={INVENTORY_PATH}>{t('nav.inventory')}</Link>
        </Button>
        <Button asChild variant="secondary" size="sm">
          <Link href={COINS_PATH}>{t('nav.coins')}</Link>
        </Button>
      </nav>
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

  const status = (entry: ShopEntry): string => {
    if (entry.equipped) return t('status.equipped');
    if (entry.owned) return t('status.owned');
    if (entry.item.priceCoins === null) return t('status.notForSale');
    return t('status.price', { coins: entry.item.priceCoins });
  };

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      {header}
      {outcome === undefined ? null : <FormSuccess>{t(`shop.outcome.${outcome}`)}</FormSuccess>}
      <p className="type-h3" data-testid="coin-balance">
        {t('balance', { coins: view.coins.balance })}
      </p>
      <EligibilityNotice reason={view.eligibility.reason} />

      {shopSections(view).map((section) => (
        <section
          key={section.kind}
          aria-labelledby={`shop-${section.kind}`}
          className="flex flex-col gap-3"
        >
          <h2 id={`shop-${section.kind}`} className="type-h2">
            {t(`kinds.${section.kind}`)}
          </h2>
          <ul className="grid gap-4 sm:grid-cols-2">
            {section.entries.map((entry) => (
              <li
                key={entry.item.id}
                data-testid="shop-item"
                data-sku={entry.item.sku}
                className={glassPanel('flex flex-col gap-3 p-4')}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex flex-col gap-1">
                    <h3 className="type-h3">{entry.item.name}</h3>
                    <Badge size="sm" tone="neutral">
                      {t(`rarity.${entry.item.rarity}`)}
                    </Badge>
                  </div>
                  <ItemPreview item={entry.item} />
                </div>
                {entry.item.description.length === 0 ? null : (
                  <p className="text-sm text-foreground-muted">{entry.item.description}</p>
                )}
                <p className="text-sm font-medium" data-testid="shop-item-status">
                  {status(entry)}
                </p>
                {entry.buyable ? (
                  entry.affordable ? (
                    <BuyItemForm
                      itemId={entry.item.id}
                      csrf={csrf}
                      label={t('shop.buy', {
                        name: entry.item.name,
                        coins: entry.item.priceCoins ?? 0,
                      })}
                    />
                  ) : (
                    <p className="text-sm text-foreground-muted" data-testid="shop-short">
                      {t('shop.short')}{' '}
                      <Link href={COINS_PATH} className="underline underline-offset-2">
                        {t('shop.getCoins')}
                      </Link>
                    </p>
                  )
                ) : null}
                {entry.giftable ? (
                  <Link
                    href={giftPath(entry.item.id)}
                    className="text-sm underline underline-offset-2"
                    data-testid="shop-gift"
                  >
                    {t('shop.gift', { name: entry.item.name })}
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ))}

      <Link href="/games" className="text-sm underline underline-offset-2">
        {t('nav.back')}
      </Link>
    </div>
  );
}
