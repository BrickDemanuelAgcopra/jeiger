/**
 * `/games/inventory` — what this player owns, and what they wear into a match
 * (P102c · TASK-102c · `RPS-8`; feature map §13 "Buy/earn/equip").
 *
 * The same `GET /me/virtual-goods` as the shop, drawn as `inventorySections`
 * (`@jeiger/contracts`): the free defaults and every inventory row, by kind.
 * An item in one of the four slots — arena, skin, victory animation, badge —
 * is equipped with one `PUT /me/virtual-goods/equipped` naming that slot, and
 * taken off with the same call naming nothing; the arena falls back to the
 * default, which is never "taken off". Emotes are not a slot: a seat may send
 * every one it owns (P102a).
 *
 * The room reads what is equipped **when a player joins** (PRD §12 q1016), so
 * the page says a change shows from the next match.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Badge, Button } from '@jeiger/ui';
import { DEFAULT_ARENA_THEME_SKU, inventorySections } from '@jeiger/contracts';

import { FormSuccess } from '@/components/forms/form-parts';
import { EquipForm } from '@/components/virtual-goods/economy-forms';
import { EconomyNotice, EligibilityNotice } from '@/components/virtual-goods/economy-notice';
import { ItemPreview } from '@/components/virtual-goods/item-preview';
import { csrfToken } from '@/lib/server/csrf';
import { isRefused } from '@/lib/server/dating';
import { hasSessionCookie } from '@/lib/server/session';
import { myVirtualGoods } from '@/lib/server/virtual-goods';
import { INVENTORY_OUTCOMES, INVENTORY_PATH, outcomeOf, SHOP_PATH } from '@/lib/virtual-goods-view';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('virtualGoods');
  return { title: t('inventory.title'), robots: { index: false, follow: false } };
}

export default async function InventoryPage({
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
  if (!signedIn) redirect(`/login?next=${encodeURIComponent(INVENTORY_PATH)}`);
  const outcome = outcomeOf(INVENTORY_OUTCOMES, query['done']);

  const header = (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="flex flex-col gap-1">
        <h1 className="type-h1">{t('inventory.title')}</h1>
        <p className="type-body-sm text-foreground-muted">{t('inventory.intro')}</p>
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

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      {header}
      {outcome === undefined ? null : (
        <FormSuccess>{t(`inventory.outcome.${outcome}`)}</FormSuccess>
      )}
      <EligibilityNotice reason={view.eligibility.reason} />

      {inventorySections(view).map((section) => (
        <section
          key={section.kind}
          aria-labelledby={`inventory-${section.kind}`}
          className="flex flex-col gap-3"
        >
          <h2 id={`inventory-${section.kind}`} className="type-h2">
            {t(`kinds.${section.kind}`)}
          </h2>
          <ul className="grid gap-4 sm:grid-cols-2">
            {section.entries.map(({ item, slot, equipped }) => (
              <li
                key={item.id}
                data-testid="inventory-item"
                data-sku={item.sku}
                data-equipped={equipped}
                className={glassPanel('flex flex-col gap-3 p-4')}
              >
                <div className="flex items-start justify-between gap-3">
                  <h3 className="type-h3">{item.name}</h3>
                  <ItemPreview item={item} />
                </div>
                {slot === null ? (
                  <p className="text-sm text-foreground-muted">{t('inventory.emote')}</p>
                ) : equipped ? (
                  <div className="flex flex-wrap items-center gap-3">
                    <Badge tone="ember" size="sm">
                      {t('status.equipped')}
                    </Badge>
                    {item.sku === DEFAULT_ARENA_THEME_SKU && slot === 'arena_theme' ? null : (
                      <EquipForm
                        slot={slot}
                        itemId={null}
                        csrf={csrf}
                        variant="ghost"
                        label={t('inventory.unequip', { name: item.name })}
                      />
                    )}
                  </div>
                ) : view.eligibility.allowed ? (
                  <EquipForm
                    slot={slot}
                    itemId={item.id}
                    csrf={csrf}
                    label={t('inventory.equip', { name: item.name })}
                  />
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
