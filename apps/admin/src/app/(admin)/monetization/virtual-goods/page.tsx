/**
 * Monetization ▸ Virtual Goods (`RPS-8`, `MON-1`; feature map §13 "Virtual-goods
 * catalog, coin economy, pricing, drop rates, gifting of cosmetics, revenue
 * reports", §40; P102d · TASK-102d).
 *
 * The coin economy's money half and the decisions that keep it switched off:
 *
 * 1. **The flag and the legal sign-off.** `virtual_goods` is the economy's one
 *    key, and PDD §19 step 3 holds it off until counsel signs
 *    `docs/legal/VIRTUAL-GOODS-SIGNOFF.md`. The page draws the checklist's
 *    rows and section E as recorded (held to the document by a unit test) and
 *    says, in so many words, when the flag's state contradicts it. The flag
 *    itself is edited on System ▸ Feature Flags — one editor per flag.
 * 2. **Who may take part and what a game earns** — `virtual_goods.min_age_years`
 *    and `virtual_goods.earn_rules`, each in a sentence, then through the one
 *    config editor. Earning ships **unset**, and the sentence says "nothing is
 *    earned" rather than drawing a zero (q1014, the P85e rule).
 * 3. **Coin packs** over P102b's `/admin/coin-packs` — the consumables
 *    console's verbs and keys (`permission.plan.read`/`.edit`) — with what each
 *    sold and q1020's **unrecovered** coins from the narrow read P102d added
 *    (`GET /admin/coin-packs/sales`): coins a refund, a lost dispute or a store
 *    revocation was owed back but could not take because they were spent.
 *
 * The items themselves are the Games section's asset and skin manager, under
 * `permission.games.*`; this page counts them and links there.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';
import { CONFIG_SCOPE_GLOBAL } from '@jeiger/contracts';

import { SettingsScreen } from '@/components/config/settings-screen';
import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash } from '@/components/table';
import {
  CoinPackPricesForm,
  CoinPackStoreProductsForm,
  CoinPackToggle,
  CreateCoinPackForm,
} from '@/components/virtual-goods/coin-pack-forms';
import { can } from '@/lib/operator';
import type { ReadFailure } from '@/lib/read-failure';
import { listConfig, valueAt, type ConfigSetting } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { currentSession } from '@/lib/server/roles';
import { coinPackSales, listCoinPacks, listVirtualGoods } from '@/lib/server/virtual-goods';
import {
  PACK_OUTCOMES,
  SIGNOFF_DOCUMENT,
  SIGNOFF_JURISDICTIONS,
  SIGNOFF_SECTIONS,
  SIGNOFF_SIGNED,
  VIRTUAL_GOODS_CONFIG_KEYS,
  earnRulesSentence,
  flagContradictsSignoff,
  outcomeOf,
} from '@/lib/virtual-goods-consoles';

export const metadata: Metadata = { title: 'Virtual Goods' };

export default async function VirtualGoodsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const outcome = outcomeOf((await searchParams)['done'], PACK_OUTCOMES);
  const [session, flags, settings, packs, sales, items] = await Promise.all([
    currentSession(),
    listFlags(),
    listConfig(),
    listCoinPacks(),
    coinPackSales(),
    listVirtualGoods(),
  ]);
  const canEditPacks = session !== undefined && can(session, 'permission.plan.edit');
  const canEditConfig = session !== undefined && can(session, 'permission.config.edit');
  const flag = flags.ok ? flags.data.find((entry) => entry.key === 'virtual_goods') : undefined;
  const salesByPack = new Map((sales.ok ? sales.data : []).map((row) => [row.packId, row]));
  const ageSetting = settings.ok
    ? settings.data.find((setting) => setting.key === 'virtual_goods.min_age_years')
    : undefined;
  const earnSetting = settings.ok
    ? settings.data.find((setting) => setting.key === 'virtual_goods.earn_rules')
    : undefined;

  return (
    <>
      <PageHeader
        title="Virtual Goods"
        description="The RPS coin economy: whether it is on, what stands between it and going on, who may take part, what a game earns, and the coin packs money buys. Cosmetics only — coins have no cash value, never move between people, and are never cashed out."
      />
      {outcome === undefined ? null : (
        <output className="block text-sm text-success">{outcome}</output>
      )}

      <Panel
        title="Whether the economy is on"
        description="One flag, held off until counsel signs the checklist below."
      >
        <div className="space-y-3 text-sm text-foreground-muted">
          <p data-testid="virtual-goods-flag">
            <span className="font-mono">virtual_goods</span> is{' '}
            <strong>
              {flags.ok
                ? flag === undefined
                  ? 'not catalogued in this database'
                  : flag.state
                : unreadable(flags.reason, 'permission.flag.read')}
            </strong>
            . Off, nobody sees the shop, holds coins, buys, gifts, equips or earns; every seat draws
            the free defaults. It gates <span className="font-mono">rps.cosmetics</span>, and
            earning asks it inside the service. Edit it at{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={'/system/feature-flags' as Route}
            >
              System ▸ Feature Flags
            </Link>{' '}
            — and only with <span className="font-mono">countries</span> targeting naming signed
            jurisdictions.
          </p>
          {flagContradictsSignoff(flag?.state) ? (
            <p role="alert" className="font-medium text-danger">
              The flag is not disabled, but nothing on the checklist is signed. PDD §19 step 3 says
              coins go live only after the legal sign-off, and both pilot scripts fail a run that
              finds this flag on.
            </p>
          ) : null}
        </div>
      </Panel>

      <Panel
        title="The legal sign-off checklist"
        description={`${SIGNOFF_DOCUMENT} — the questions counsel answers per jurisdiction. Recorded here as the document has it; the answers live there.`}
      >
        <div className="space-y-4">
          <p className="text-sm">
            Status:{' '}
            <Badge mono size="sm" tone={SIGNOFF_SIGNED ? 'success' : 'warning'}>
              {SIGNOFF_SIGNED ? 'signed' : 'not signed'}
            </Badge>{' '}
            <span className="text-foreground-muted">
              A row is closed only when counsel has answered and signed it for every launch
              jurisdiction. B5 (refunds of unspent coins) is answered in code only by a provisional
              default (q1020).
            </span>
          </p>
          <div className="grid gap-4 lg:grid-cols-2">
            {SIGNOFF_SECTIONS.map((section) => (
              <section key={section.id} aria-labelledby={`signoff-${section.id}`}>
                <h3 id={`signoff-${section.id}`} className="type-title-sm">
                  {`${section.id}. ${section.title}`}
                </h3>
                <ul className="mt-1 space-y-0.5 text-sm">
                  {section.rows.map((row) => (
                    <li key={row.id}>
                      <span className="font-mono">{row.id}</span>
                      {` ${row.summary} — `}
                      <span className="text-foreground-muted">unanswered</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
          <DataTable
            caption="Section E: whether each section is answered for each launch jurisdiction."
            empty="No launch jurisdiction is recorded."
            columns={[
              { key: 'jurisdiction', header: 'Jurisdiction' },
              { key: 'A', header: 'A answered' },
              { key: 'B', header: 'B answered' },
              { key: 'C', header: 'C answered' },
              { key: 'D', header: 'D answered' },
            ]}
            rows={SIGNOFF_JURISDICTIONS.map((jurisdiction) => ({
              key: jurisdiction.country,
              cells: {
                jurisdiction: `${jurisdiction.name} (${jurisdiction.country})`,
                A: jurisdiction.answered.A ? 'yes' : 'no',
                B: jurisdiction.answered.B ? 'yes' : 'no',
                C: jurisdiction.answered.C ? 'yes' : 'no',
                D: jurisdiction.answered.D ? 'yes' : 'no',
              },
            }))}
          />
        </div>
      </Panel>

      <Panel
        title="Who may take part, and what a game earns"
        description="Two config rows, explained here and edited through the one config editor."
      >
        <div className="space-y-2 text-sm text-foreground-muted">
          <p data-testid="virtual-goods-age">
            <strong className="text-foreground">The age floor.</strong>{' '}
            {ageSetting === undefined
              ? unreadable(settings.ok ? 'not_found' : settings.reason, 'permission.config.read')
              : ageSentence(ageSetting)}{' '}
            The gate is server-side and hard: an unknown age is refused, and so is somebody under it
            as a gift&rsquo;s recipient — with the same answer a block gets, so a sender learns
            nothing about anybody&rsquo;s age.
          </p>
          <p data-testid="virtual-goods-earn">
            <strong className="text-foreground">Earning.</strong>{' '}
            {earnSetting === undefined
              ? unreadable(settings.ok ? 'not_found' : settings.reason, 'permission.config.read')
              : earnRulesSentence(valueAt(earnSetting, CONFIG_SCOPE_GLOBAL).value)}{' '}
            Both players of a game decided by play earn the same, whoever won; a forfeit and the
            50/50 fallback earn nothing. Earning by winning is checklist A4&rsquo;s question.
          </p>
        </div>
        <SettingsScreen
          settings={settings}
          canEdit={canEditConfig}
          keys={VIRTUAL_GOODS_CONFIG_KEYS}
          emptyMessage="The virtual_goods.* settings are not catalogued, which means the config seed has not been run against this database."
        />
      </Panel>

      <Panel
        title="Coin packs"
        description="What money buys: a fixed number of coins, priced per country. A buyer is quoted their country's price, else the global (*) price; with neither, the pack is not sold to them. A pack is created off sale, and its code and coins never change."
      >
        {packs.ok ? (
          <div className="space-y-2">
            <DataTable
              caption="Every coin pack, its prices and store products, whether it is on sale, and what it has sold."
              empty="No coin packs exist, so coins cannot be bought. Create one below."
              columns={[
                { key: 'code', header: 'Code', mono: true },
                { key: 'coins', header: 'Coins', numeric: true },
                { key: 'prices', header: 'Prices' },
                { key: 'stores', header: 'Store products' },
                { key: 'sold', header: 'Sold', numeric: true },
                { key: 'revoked', header: 'Taken back', numeric: true },
                { key: 'unrecovered', header: 'Unrecovered', numeric: true },
                { key: 'state', header: 'State' },
              ]}
              rows={packs.data.map((pack) => {
                const sold = salesByPack.get(pack.id);
                return {
                  key: pack.id,
                  cells: {
                    code: pack.code,
                    coins: pack.coins.toLocaleString('en'),
                    prices:
                      pack.prices.length === 0 ? (
                        <span className="text-foreground-subtle">
                          not priced — not sold anywhere
                        </span>
                      ) : (
                        <span className="flex flex-wrap gap-1.5">
                          {pack.prices.map((price) => (
                            <Badge key={price.country ?? '*'} mono size="sm">
                              {`${price.country ?? '*'} ${formatMoney(price.amount, price.currency)}`}
                            </Badge>
                          ))}
                        </span>
                      ),
                    stores:
                      pack.storeProducts.apple === undefined &&
                      pack.storeProducts.google === undefined ? (
                        <span className="text-foreground-subtle">web only</span>
                      ) : (
                        <span className="grid font-mono text-xs">
                          {pack.storeProducts.apple === undefined ? null : (
                            <span>{`apple ${pack.storeProducts.apple}`}</span>
                          )}
                          {pack.storeProducts.google === undefined ? null : (
                            <span>{`google ${pack.storeProducts.google}`}</span>
                          )}
                        </span>
                      ),
                    // Unreadable sales are a dash, never a zero (P85e).
                    sold: !sales.ok ? (
                      <Dash />
                    ) : (
                      `${String(sold?.credited ?? 0)} of ${String(sold?.purchases ?? 0)}`
                    ),
                    revoked: !sales.ok ? <Dash /> : (sold?.coinsRevoked ?? 0).toLocaleString('en'),
                    unrecovered: !sales.ok ? (
                      <Dash />
                    ) : (sold?.coinsUnrecovered ?? 0) > 0 ? (
                      <strong className="text-warning">
                        {(sold?.coinsUnrecovered ?? 0).toLocaleString('en')}
                      </strong>
                    ) : (
                      '0'
                    ),
                    state: (
                      <span className="flex flex-wrap items-center gap-2">
                        <Badge mono size="sm" tone={pack.active ? 'success' : 'neutral'}>
                          {pack.active ? 'on sale' : 'off sale'}
                        </Badge>
                        {canEditPacks ? (
                          <CoinPackToggle pack={pack} csrfField={<CsrfField />} />
                        ) : null}
                      </span>
                    ),
                  },
                };
              })}
            />
            <p className="text-sm text-foreground-muted">
              <strong className="text-foreground">Sold</strong> is credited charges of all charges
              (a card still pending is counted, not credited).{' '}
              <strong className="text-foreground">Taken back</strong> is what refunds, lost disputes
              and store revocations took from balances;{' '}
              <strong className="text-foreground">unrecovered</strong> is what they were owed but
              could not take, because the buyer had already spent it — the items it bought stay, and
              the balance never goes negative (q1020). Whether to pursue it is checklist B5&rsquo;s
              question.
              {sales.ok
                ? null
                : ` The sales read was refused or failed (${sales.reason}), so those three columns are blank.`}
            </p>
          </div>
        ) : (
          <ReadNotice reason={packs.reason} />
        )}
      </Panel>

      {packs.ok && canEditPacks ? (
        <>
          {packs.data.length > 0 ? (
            <Panel
              title="Prices and store products"
              description="Each pack's whole regional list, replaced on save; a store product maps to one thing across plans, consumables and packs."
            >
              <div className="grid gap-6 lg:grid-cols-2">
                {packs.data.map((pack) => (
                  <div key={pack.id} className="space-y-3">
                    <CoinPackPricesForm pack={pack} csrfField={<CsrfField />} />
                    <CoinPackStoreProductsForm pack={pack} csrfField={<CsrfField />} />
                  </div>
                ))}
              </div>
            </Panel>
          ) : null}
          <Panel title="Create a coin pack">
            <CreateCoinPackForm csrfField={<CsrfField />} />
          </Panel>
        </>
      ) : packs.ok ? (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.plan.read</span> and not{' '}
          <span className="font-mono">permission.plan.edit</span>, so the packs are listed and no
          controls are offered.
        </output>
      ) : null}

      <Panel
        title="The items"
        description="Arena themes, skins, victory animations, emotes and badges — priced in coins only."
      >
        <p className="text-sm text-foreground-muted" data-testid="virtual-goods-items">
          {items.ok
            ? `${String(items.data.length)} item${items.data.length === 1 ? '' : 's'} in the catalogue, ${String(items.data.filter((item) => item.active && item.priceCoins !== null).length)} on sale for coins. `
            : 'The catalogue is read with permission.games.read, which you do not hold here. '}
          The catalogue, its looks, drop rates and the compliance guard are the Games
          section&rsquo;s{' '}
          <Link className="text-link underline underline-offset-2" href={'/games' as Route}>
            asset and skin manager
          </Link>
          .
        </p>
      </Panel>
    </>
  );
}

/** `virtual_goods.min_age_years` in force: the global value, and every region that raises it. */
function ageSentence(setting: ConfigSetting): string {
  const global = valueAt(setting, CONFIG_SCOPE_GLOBAL);
  const regions = setting.rows
    .filter((row) => row.scope.startsWith('region:'))
    .map((row) => `${row.scope.slice('region:'.length)} ${String(row.value)}`);
  return `${String(global.value)} everywhere${global.stored ? '' : ' (the catalogue default)'}${
    regions.length === 0 ? '' : `, raised in ${regions.join(', ')}`
  }. A region may raise it, never lower it below 18.`;
}

/** Why a value is missing: a key the viewer lacks is named, anything else is said plainly. */
function unreadable(reason: ReadFailure, permission: string): string {
  if (reason === 'forbidden') return `Not readable without ${permission}.`;
  if (reason === 'not_found') return 'Not catalogued in this database.';
  return 'Could not be read just now.';
}
