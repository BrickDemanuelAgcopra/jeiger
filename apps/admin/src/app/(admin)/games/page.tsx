/**
 * The Games section landing (`RPS-7`, `RPS-8`, feature map §13, §40; P64 ·
 * TASK-064, P102d · TASK-102d).
 *
 * The five §40 children, and one panel §40 gives no node: feature map §13's
 * **asset and skin manager**. It stays a panel here rather than a sixth child,
 * because the nav catalogue is compared to §40 by a test and an invented child
 * would break the only thing keeping it honest (the P55 rule) — and here rather
 * than on Monetization ▸ Virtual Goods because its routes ask
 * `permission.games.read`/`.manage`, the Games section's keys, while the money
 * half of the economy asks `permission.plan.*`.
 *
 * Since P102d the panel is the catalogue itself, over P102a's
 * `/admin/virtual-goods/items`: every item with its look drawn from its own
 * assets, the add and edit forms for `permission.games.manage`, and **the
 * compliance guard's refusals** — both the ones a write gets back (worded on
 * the form) and the ones a stored row would get **at the till**, where the API
 * runs the guard again, so a row edited by hand is named here before a buyer
 * is refused.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { Panel, ReadNotice } from '@/components/panel';
import { SectionPage } from '@/components/shell/section-page';
import { DataTable, Dash } from '@/components/table';
import { AssetPreview } from '@/components/virtual-goods/asset-preview';
import { CreateItemForm, EditItemForm } from '@/components/virtual-goods/item-forms';
import { can } from '@/lib/operator';
import { currentSession } from '@/lib/server/roles';
import { listVirtualGoods, type VirtualGood } from '@/lib/server/virtual-goods';
import {
  ITEM_OUTCOMES,
  KIND_LABELS,
  dropRateSummary,
  outcomeOf,
  percent,
  refusedAtTheTill,
} from '@/lib/virtual-goods-consoles';

export const metadata: Metadata = { title: 'Games' };

export default async function GamesSectionPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const outcome = outcomeOf((await searchParams)['done'], ITEM_OUTCOMES);
  const [session, items] = await Promise.all([currentSession(), listVirtualGoods()]);
  const canManage = session !== undefined && can(session, 'permission.games.manage');

  return (
    <>
      <SectionPage
        path="/games"
        description="The Rock-Paper-Scissors challenge as the platform sees it: the rooms open right now and whether the game server is alive, every result and forfeit, the leaderboards as last built, what the nightly scan found in the game log, and the catalogue of cosmetics a seat can wear. Reading is permission.games.read; a leaderboard rebuild and a catalogue write are permission.games.manage. The rules are config rows and a cheat finding's decision is its Trust & Safety case."
      />
      <Panel
        title="Assets and skins"
        description="The cosmetics catalogue (RPS-8): arena themes, skins, victory animations, emotes and badges. Cosmetics only — bought with coins or dropped free, never sold for money, never cashed out."
      >
        <div className="space-y-4" id="assets-and-skins">
          {outcome === undefined ? null : (
            <output className="block text-sm text-success">{outcome}</output>
          )}
          <p className="text-sm text-foreground-muted">
            Whether anybody can see or buy any of this is the{' '}
            <span className="font-mono">virtual_goods</span> flag, which waits on the legal
            sign-off; what a game earns and the minimum age are on{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={'/monetization/virtual-goods' as Route}
            >
              Monetization ▸ Virtual Goods
            </Link>
            , with the coin packs money buys. A change here shows in a match from the next time a
            player joins one.
          </p>
          {items.ok ? (
            <Catalogue items={items.data} canManage={canManage} />
          ) : (
            <ReadNotice reason={items.reason} />
          )}
        </div>
      </Panel>
    </>
  );
}

function Catalogue({
  items,
  canManage,
}: {
  readonly items: readonly VirtualGood[];
  readonly canManage: boolean;
}): React.JSX.Element {
  const refused = refusedAtTheTill(items);
  const drops = dropRateSummary(items);

  return (
    <>
      <p className="text-sm" data-testid="drop-rate-summary">
        {drops.droppable === 0
          ? 'No active item drops, so a game decided by play drops nothing.'
          : `The active items' drop rates add up to ${percent(drops.total)} across ${String(drops.droppable)} item${drops.droppable === 1 ? '' : 's'}: the chance that a game decided by play drops one, free. Landing on an item the player owns drops nothing.`}
        {drops.exceeds ? (
          <strong className="block text-danger">
            That is more than 100%, which the API refuses on every write until a rate is lowered.
          </strong>
        ) : null}
      </p>

      <DataTable
        caption="Every catalogue item, its look, its price in coins, its chance to drop, and whether the compliance guard would let it be sold."
        empty="The catalogue is empty — not even the free defaults are seeded, which means the migration has not run."
        columns={[
          { key: 'sku', header: 'SKU', mono: true },
          { key: 'item', header: 'Item' },
          { key: 'look', header: 'Look' },
          { key: 'price', header: 'Price', numeric: true },
          { key: 'drop', header: 'Drop', numeric: true },
          { key: 'state', header: 'State' },
          { key: 'guard', header: 'Guard' },
        ]}
        rows={items.map((item) => {
          const refusals = refused.get(item.id);
          return {
            key: item.id,
            cells: {
              sku: item.sku,
              item: (
                <span className="grid">
                  <span>{item.name}</span>
                  <span className="text-xs text-foreground-muted">{`${KIND_LABELS[item.kind]} · ${item.rarity}`}</span>
                </span>
              ),
              look: <AssetPreview item={item} />,
              price:
                item.priceCoins === null ? (
                  <span className="text-foreground-subtle">
                    {item.defaultOwned ? 'free' : 'not sold'}
                  </span>
                ) : (
                  <span className="font-mono">{`${item.priceCoins.toLocaleString('en')} coins`}</span>
                ),
              drop:
                item.dropRate === null ? (
                  <Dash />
                ) : (
                  <span className="font-mono">{percent(item.dropRate)}</span>
                ),
              state: (
                <span className="flex flex-wrap gap-1">
                  {item.defaultOwned ? (
                    <Badge mono size="sm" tone="uv">
                      default
                    </Badge>
                  ) : null}
                  <Badge mono size="sm" tone={item.active ? 'success' : 'neutral'}>
                    {item.active ? 'active' : 'inactive'}
                  </Badge>
                </span>
              ),
              guard:
                refusals === undefined ? (
                  <span className="text-sm text-foreground-muted">passes</span>
                ) : (
                  <span className="grid gap-1 text-sm text-danger">
                    <strong>refused at the till</strong>
                    {refusals.map((refusal) => (
                      <span key={refusal.reason}>{`${refusal.sentence} (${refusal.detail})`}</span>
                    ))}
                  </span>
                ),
            },
          };
        })}
      />

      {canManage ? (
        <>
          {items.length === 0 ? null : (
            <div className="space-y-2">
              <h3 className="type-title-sm">Edit an item</h3>
              <p className="text-sm text-foreground-muted">
                A SKU and a kind never change: an inventory and an equip slot were sold against
                them. There is no delete — take an item off with Active.
              </p>
              {items.map((item) => (
                <details key={item.id} className="rounded-card border border-border p-3">
                  <summary className="cursor-pointer text-sm">
                    <span className="font-mono">{item.sku}</span>
                    {` — ${item.name}`}
                  </summary>
                  <div className="mt-3">
                    <EditItemForm item={item} csrfField={<CsrfField />} />
                  </div>
                </details>
              ))}
            </div>
          )}
          <div className="space-y-2">
            <h3 className="type-title-sm">Add an item</h3>
            <CreateItemForm csrfField={<CsrfField />} />
          </div>
        </>
      ) : (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.games.read</span> and not{' '}
          <span className="font-mono">permission.games.manage</span>, so the catalogue is listed and
          no controls are offered.
        </output>
      )}
    </>
  );
}
