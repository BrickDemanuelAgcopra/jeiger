/**
 * Advertising ▸ Boosts/Spotlights (`ADS-2`, `EVT-10`; feature map §11 row 12,
 * §26 row 6, §39 rows 1 and 3, §40 Advertising ▸ Boosts/Spotlights; P87e ·
 * TASK-087e; ADR-087, ADR-106).
 *
 * ## Built ahead of its section
 *
 * The Advertising section is TASK-095's, and until P95 every other child of it
 * was a placeholder. This one shipped with its feature, the way Money's five did and
 * Enterprise & Networks ▸ Sponsors did: `ad_packages` **ships empty** and
 * nothing else in any app writes one, so until this screen existed
 * `EVT-10`'s Event Boost could not be put on sale from any browser at all.
 * (P95 built the rest of the section around it.)
 *
 * ## Two things the node's name covers, and only one of them lives here
 *
 * "Boosts" is the promotion catalogue — the packages an organizer or a
 * business buys outright — and it is edited here because nothing else edits
 * it. "Spotlights" is P68's dating consumable: a wallet credit, its packs
 * priced at Subscriptions ▸ Consumables and its two rules explained at
 * Dating ▸ Notes/SuperSwipes/Spotlights. It is **linked**, not restated: one
 * rule has one home, and a second editor for a `dating.*` key would be the
 * quieter half of that failure (P85e).
 *
 * ## Read, decide, explain
 *
 * `permission.ad.read` draws the page; `permission.ad.manage` draws the two
 * forms. The boosts themselves are **read-only** here — approving, rejecting
 * and suspending a campaign is Advertising ▸ Campaigns' review queue (P95),
 * and a console that decided for it would be a transition with no honest
 * owner. The `ads.*` rules are resolved and named, never edited here:
 * `ads.review_mode` is edited on Campaigns and `ads.organizer_boosts_max` in
 * Central Settings.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';
import { boostIsCounted, type AdCampaign } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { CreatePackageForm, EditPackageForm } from '@/components/advertising/package-forms';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { can } from '@/lib/operator';
import { adCampaignPage, adPackages, adRules } from '@/lib/server/advertising';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Boosts/Spotlights' };

/**
 * The `ads.*` keys this screen explains, out of what `GET /admin/ads/rules`
 * resolves.
 *
 * `ads.organizer_boosts_max` reached that route at P87e: it was added with the
 * organizer's Event Boost at P87a and left out of `EXPLAINED_KEYS`, so the one
 * key bounding how many boosts a person may hold was the one the ads console
 * could not explain. Found by building the first caller.
 *
 * `ranking.weights` is deliberately **not** here: it is `search`'s key, it is
 * explained on Discovery ▸ Ranking, and asking this route for it would put a
 * second home on a row that has one (P85e). The paragraph below says what it
 * does to a boost without pretending to resolve it.
 */
const EXPLAINED = [
  ['ads.organizer_boosts_max', 'How many boosts one organizer may have running or waiting.'],
  ['ads.review_mode', 'Whether a paid promotion is reviewed by a person or approved on payment.'],
] as const;

export default async function BoostsSpotlightsPage(): Promise<React.JSX.Element> {
  const [session, packages, boosts, rules] = await Promise.all([
    currentSession(),
    adPackages(),
    adCampaignPage({ kind: 'event_boost', limit: 50 }),
    adRules(),
  ]);
  const canEdit = session !== undefined && can(session, 'permission.ad.manage');

  return (
    <>
      <PageHeader
        title="Boosts/Spotlights"
        description="The promotion packages people buy outright — an organizer's Event Boost and a business's featured masonry placement — and the boosts bought from them. A package is created off sale and is only sold where it has a price."
      />

      <Panel
        title="Packages"
        description="A buyer is quoted their own country's price, else the global (*) price; with neither, the package is not sold to them. A boost already bought keeps the price and the duration it was sold at, whatever is changed here."
      >
        {packages.ok ? (
          packages.data.items.length === 0 ? (
            <EmptyNotice>
              No packages exist, so nothing is on sale and no boost can be bought anywhere.
              {canEdit ? ' Create one below.' : ' Creating one needs permission.ad.manage.'}
            </EmptyNotice>
          ) : (
            <DataTable
              caption="Every promotion package: its code and kind, how long it runs, what it costs where, and whether it is on sale."
              empty="No packages."
              columns={[
                { key: 'code', header: 'Code', mono: true },
                { key: 'kind', header: 'Kind' },
                { key: 'name', header: 'Name' },
                { key: 'duration', header: 'Runs for', numeric: true },
                { key: 'prices', header: 'Prices' },
                { key: 'state', header: 'State' },
              ]}
              rows={packages.data.items.map((item) => ({
                key: item.id,
                cells: {
                  code: item.code,
                  kind: (
                    <Badge mono size="sm">
                      {item.kind}
                    </Badge>
                  ),
                  name: item.name,
                  duration: `${String(item.durationDays)} days`,
                  prices:
                    item.prices.length === 0 ? (
                      <span className="text-foreground-subtle">not priced — not sold anywhere</span>
                    ) : (
                      <span className="flex flex-wrap gap-1.5">
                        {item.prices.map((price) => (
                          <Badge key={price.country ?? '*'} mono size="sm">
                            {`${price.country ?? '*'} ${formatMoney(price.amountMinor, price.currency)}`}
                          </Badge>
                        ))}
                      </span>
                    ),
                  state: item.active ? (
                    <Badge size="sm">on sale</Badge>
                  ) : (
                    <span className="text-foreground-subtle">off sale</span>
                  ),
                },
              }))}
            />
          )
        ) : (
          <ReadNotice reason={packages.reason} />
        )}
      </Panel>

      {canEdit && packages.ok
        ? packages.data.items.map((item) => (
            <Panel
              key={item.id}
              title={`Edit ${item.code}`}
              description="Saving replaces every term and the whole price list."
            >
              <EditPackageForm csrfField={<CsrfField />} item={item} />
            </Panel>
          ))
        : null}

      {canEdit ? (
        <Panel
          title="Create a package"
          description="Off sale unless you tick it, so a price typed wrongly sells nothing."
        >
          <CreatePackageForm csrfField={<CsrfField />} />
        </Panel>
      ) : null}

      <Panel
        title="Event Boosts bought"
        description="Read only. Approving, rejecting and suspending a campaign is the review queue at Advertising ▸ Campaigns — a decision belongs where its audit trail is."
      >
        {boosts.ok ? (
          <DataTable
            caption="Event Boosts, newest first: who bought it, what it says, where it stands and what was paid."
            empty="Nobody has bought an Event Boost."
            columns={[
              { key: 'headline', header: 'Headline' },
              { key: 'owner', header: 'Bought by' },
              { key: 'status', header: 'Status' },
              { key: 'counted', header: 'Counts to cap' },
              { key: 'paid', header: 'Paid', numeric: true },
              { key: 'window', header: 'Runs' },
            ]}
            rows={boosts.data.items.map((campaign) => ({
              key: campaign.id,
              cells: {
                headline: (
                  <span className="flex flex-col">
                    <span>{campaign.creative.headline}</span>
                    <span className="font-mono text-xs text-foreground-muted">
                      {campaign.subject.type === 'event' ? campaign.subject.id : '—'}
                    </span>
                  </span>
                ),
                owner: ownerOf(campaign),
                status: (
                  <Badge mono size="sm">
                    {campaign.status}
                  </Badge>
                ),
                counted: boostIsCounted(campaign) ? (
                  'yes'
                ) : (
                  <span className="text-foreground-subtle">no</span>
                ),
                paid:
                  campaign.priceMinor === null
                    ? '—'
                    : formatMoney(campaign.priceMinor, campaign.currency),
                window: windowOf(campaign),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={boosts.reason} />
        )}
      </Panel>

      <Panel
        title="Rules this screen does not edit"
        description="One config row has one home. These are resolved here; ads.review_mode is edited at Advertising ▸ Campaigns and the boost cap in Central Settings."
      >
        {rules.ok ? (
          <ul className="space-y-1 text-sm">
            {EXPLAINED.map(([key, what]) => {
              const row = rules.data.keys.find((entry) => entry.key === key);
              return (
                <li key={key}>
                  <span className="font-mono">{key}</span> —{' '}
                  {row === undefined ? (
                    <span className="text-foreground-subtle">not explained by the API</span>
                  ) : row.unset ? (
                    <span className="text-warning">unset</span>
                  ) : (
                    <span className="font-mono text-xs">{JSON.stringify(row.value)}</span>
                  )}
                  <span className="text-foreground-muted"> · {what}</span>
                </li>
              );
            })}
            <li className="pt-1">
              <Link
                href={'/system/global-settings' as Route}
                className="underline underline-offset-4"
              >
                Central Settings
              </Link>
            </li>
          </ul>
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
        <p className="pt-2 text-sm text-foreground-muted">
          An Event Boost is switched on by the <span className="font-mono">event_boost</span> flag
          on top of <span className="font-mono">ads</span>, both of which ship off and are asked
          together — either one off is the whole feature off. They are read-only at{' '}
          <Link href={'/system/feature-flags' as Route} className="underline underline-offset-4">
            Feature Flags
          </Link>
          . With no <span className="font-mono">ranking.weights.sponsorship</span> row, a running
          boost still takes its pinned slot and lifts organic ranking by nothing at all — which is
          the shipped state, and deliberate (PRD §12 q661).
        </p>
      </Panel>

      <Panel
        title="Spotlights"
        description="A dater's Spotlight is a wallet credit, not a promotion package — it is edited on the two screens that own it."
      >
        <ul className="space-y-1 text-sm">
          <li>
            <Link
              href={'/dating/notes-superswipes-spotlights' as Route}
              className="underline underline-offset-4"
            >
              Dating ▸ Notes/SuperSwipes/Spotlights
            </Link>{' '}
            <span className="text-foreground-muted">
              — how long a Spotlight lasts and what it multiplies ranking by, and the weekly
              allowance each plan grants.
            </span>
          </li>
          <li>
            <Link
              href={'/subscriptions/consumables' as Route}
              className="underline underline-offset-4"
            >
              Subscriptions ▸ Consumables
            </Link>{' '}
            <span className="text-foreground-muted">
              — the packs of Spotlights people buy, and what they cost where.
            </span>
          </li>
        </ul>
      </Panel>
    </>
  );
}

/** Who bought a boost. `null` is an organizer erased under `AUTH-6` — cancelled, then detached. */
function ownerOf(campaign: AdCampaign): React.ReactNode {
  if (campaign.owner === null) {
    return <span className="text-foreground-subtle">erased account</span>;
  }
  return (
    <span className="flex flex-col">
      <span>{campaign.owner.type}</span>
      <span className="font-mono text-xs text-foreground-muted">{campaign.owner.id}</span>
    </span>
  );
}

/** A promotion's window exists only once it has gone live. */
function windowOf(campaign: AdCampaign): React.ReactNode {
  if (campaign.startsAt === null || campaign.endsAt === null) {
    return <span className="text-foreground-subtle">not yet</span>;
  }
  return (
    <span className="font-mono text-xs">
      {`${campaign.startsAt.slice(0, 10)} → ${campaign.endsAt.slice(0, 10)}`}
    </span>
  );
}
