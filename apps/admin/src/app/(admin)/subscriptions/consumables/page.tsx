/**
 * Subscriptions ▸ Consumables (`PAY-2`; feature map §28 "Consumables catalog,
 * package manager, pricing, expiration", §40; P68 · TASK-068).
 *
 * The packs of SuperSwipes, Spotlights and Notes people can buy, with their
 * regional prices. Both lists ship empty — what a pack holds and what it costs
 * are commercial decisions (PRD §12 q33's argument) — so a fresh deployment
 * sells nothing until somebody here creates, prices and switches one on.
 *
 * The **weekly allowances** are not here: they are the `dating.superswipe`,
 * `dating.spotlight` and `dating.note` cells of the entitlement matrix, and the
 * page says so rather than restating them. Nor is a per-account wallet or a
 * manual credit: no document names either (PRD §12 q397).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import {
  CreateSkuForm,
  SkuActiveToggle,
  SkuPricesForm,
} from '@/components/subscriptions/consumable-forms';
import { DataTable } from '@/components/table';
import { can } from '@/lib/operator';
import { listConsumableSkus } from '@/lib/server/consumables';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Consumables' };

export default async function ConsumablesPage(): Promise<React.JSX.Element> {
  const [session, skus] = await Promise.all([currentSession(), listConsumableSkus()]);
  const canEdit = session !== undefined && can(session, 'permission.plan.edit');

  return (
    <>
      <PageHeader
        title="Consumables"
        description="Packs of SuperSwipes, Spotlights and Notes, and what they cost where. A pack is created off sale; its kind and credits never change — a different pack is a new code — and a pack somebody bought is never deleted, only taken off sale."
      />

      <Panel
        title="Packs"
        description="A buyer is quoted their country's price, else the global (*) price; with neither, the pack is not sold to them. Credits bought expire the stated number of days after purchase."
      >
        {skus.ok ? (
          <DataTable
            caption="Every consumable pack, what it holds, how long its credits last, its prices and whether it is on sale."
            empty="No packs exist, so nothing is sold. Create one below."
            columns={[
              { key: 'code', header: 'Code', mono: true },
              { key: 'kind', header: 'Kind' },
              { key: 'quantity', header: 'Credits', numeric: true },
              { key: 'expiry', header: 'Expiry' },
              { key: 'boost', header: 'Boost' },
              { key: 'prices', header: 'Prices' },
              { key: 'state', header: 'State' },
            ]}
            rows={skus.data.map((sku) => ({
              key: sku.id,
              cells: {
                code: sku.code,
                kind: (
                  <Badge mono size="sm">
                    {sku.kind}
                  </Badge>
                ),
                quantity: sku.quantity,
                expiry:
                  sku.expiryDays === null ? (
                    <span className="text-foreground-subtle">never</span>
                  ) : (
                    <span className="font-mono text-xs">{`${sku.expiryDays} days`}</span>
                  ),
                // TASK-092i · a Spotlight pack's own terms (TASK-092g), or the region's.
                boost:
                  sku.boost === null ? (
                    <span className="text-foreground-subtle">
                      {sku.kind === 'spotlight' ? "region's terms" : '—'}
                    </span>
                  ) : (
                    <span className="font-mono text-xs">{`${sku.boost.minutes} min × ${sku.boost.multiplier}`}</span>
                  ),
                prices:
                  sku.prices.length === 0 ? (
                    <span className="text-foreground-subtle">not priced — not sold anywhere</span>
                  ) : (
                    <span className="flex flex-wrap gap-1.5">
                      {sku.prices.map((price) => (
                        <Badge key={price.country ?? '*'} mono size="sm">
                          {`${price.country ?? '*'} ${formatMoney(price.amount, price.currency)}`}
                        </Badge>
                      ))}
                    </span>
                  ),
                state: (
                  <span className="flex flex-wrap items-center gap-2">
                    <Badge mono size="sm" tone={sku.active ? 'success' : 'neutral'}>
                      {sku.active ? 'on sale' : 'off sale'}
                    </Badge>
                    {canEdit ? <SkuActiveToggle sku={sku} csrfField={<CsrfField />} /> : null}
                  </span>
                ),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={skus.reason} />
        )}
      </Panel>

      {canEdit ? (
        <>
          {skus.ok && skus.data.length > 0 ? (
            <Panel title="Prices" description="Each pack's whole regional list, replaced on save.">
              <div className="grid gap-4 lg:grid-cols-2">
                {skus.data.map((sku) => (
                  <SkuPricesForm key={sku.id} sku={sku} csrfField={<CsrfField />} />
                ))}
              </div>
            </Panel>
          ) : null}
          <Panel title="Create a pack">
            <CreateSkuForm csrfField={<CsrfField />} />
          </Panel>
        </>
      ) : (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.plan.read</span> and not{' '}
          <span className="font-mono">permission.plan.edit</span>, so the packs are listed and no
          controls are offered.
        </output>
      )}

      <Panel title="Weekly allowances" description="Not a pack: a plan grant.">
        <p className="text-sm text-foreground-muted">
          What a plan gives every week is the <span className="font-mono">dating.superswipe</span>,{' '}
          <span className="font-mono">dating.spotlight</span> and{' '}
          <span className="font-mono">dating.note</span> cells of the{' '}
          <Link
            className="text-link underline underline-offset-2"
            href={'/subscriptions/entitlements' as Route}
          >
            entitlement matrix
          </Link>
          . Each week&rsquo;s allowance arrives in the wallet at the first use of the week and
          expires when the week ends; a pack&rsquo;s credits are spent after it.
        </p>
      </Panel>
    </>
  );
}
