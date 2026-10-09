/**
 * Monetization ▸ API Plans & Metering ▸ SDK licences (TASK-107j · `MON-4`;
 * feature map §39 "Third-party technology / SDK licensing … SDK license
 * manager, keys, usage metering, revenue-share"; ADR-172, ADR-173).
 *
 * §40 gives the licence manager no node of its own, so it is a sub-page of the
 * node whose routes ask the same keys — API Plans & Metering
 * (`permission.api.read` to read, `permission.api.manage` to write, PRD §12
 * q1188) — linked from it, never an invented child (`nav.test.ts` holds §40).
 *
 * - **How it works** — the `sdk_licensing` switch, who a licensee is, the
 *   engines, keys minted by the licensee and shown once, metering, the two
 *   bills priced by `fee_schedule` rows and what a failed one does.
 * - **The registry** — licences by state (keyset First/Next), each opening its
 *   own page (standing, terms, keys, usage, bills).
 * - **Issue a licence** — for a `permission.api.manage` holder, over the live
 *   business `integration` partners; everybody else reads a sentence naming
 *   the key.
 * - **The rules** — every `sdk.*` config key, edited through the config editor.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button } from '@jeiger/ui';
import { CONFIG_KEYS, SDK_LICENCE_STATES } from '@jeiger/contracts';

import { KeysetPager } from '@/components/certified-partners/keyset-pager';
import { SettingsScreen } from '@/components/config/settings-screen';
import { CsrfField } from '@/components/csrf-field';
import { FlagStates, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { FilterSelect } from '@/components/partners/filter-select';
import { SdkLicenceForm } from '@/components/sdk/forms';
import { DataTable } from '@/components/table';
import { API_PLANS_PATH } from '@/lib/api-plans';
import { instantText, listHref } from '@/lib/certified-partner-consoles';
import { REVENUE_STREAMS_PATH } from '@/lib/monetization-consoles';
import { can } from '@/lib/operator';
import { AFFILIATES_PATH, partnerPath } from '@/lib/partner-consoles';
import {
  SDK_BILLING_STATUS_TONES,
  SDK_ENGINE_LABELS,
  SDK_INVOICES_PATH,
  SDK_LICENCE_STATE_TONES,
  SDK_LICENCES_PATH,
  SDK_OUTCOMES,
  mayHoldSdkLicence,
  sdkLicenceFilterOf,
  sdkLicencePath,
  sdkOutcomeOf,
} from '@/lib/sdk-licences';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { listAllPartners } from '@/lib/server/partners';
import { currentSession } from '@/lib/server/roles';
import { listSdkLicences } from '@/lib/server/sdk';

export const metadata: Metadata = { title: 'SDK licences' };

const LINK = 'text-link underline underline-offset-2';

/** The config keys this page is the home of: every `sdk.*` rule. */
const SETTINGS_KEYS: readonly string[] = CONFIG_KEYS.map((entry) => entry.key).filter((key) =>
  key.startsWith('sdk.'),
);

export default async function SdkLicencesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const outcome = sdkOutcomeOf(params['done']);
  const filter = sdkLicenceFilterOf(params);
  const [session, licences, flags, partners, settings] = await Promise.all([
    currentSession(),
    listSdkLicences(filter),
    listFlags(),
    listAllPartners({ kind: 'integration' }),
    listConfig(),
  ]);
  const canManage = can(session, 'permission.api.manage');
  const licensees = partners.ok ? partners.data.items.filter(mayHoldSdkLicence) : [];
  const names = new Map(
    partners.ok ? partners.data.items.map((partner) => [partner.id, partner.name]) : [],
  );

  return (
    <>
      <PageHeader
        title="SDK licences"
        description="JEIGER's engines — the RPS judge, the matching ranker and the review aggregator — licensed to a partner's own servers. A licence says which engines, how often and for which days; the licensee's keys call them, and every served call is metered and billed."
      />
      <p className="text-sm">
        <Link className={LINK} href={API_PLANS_PATH as Route}>
          Back to API Plans & Metering
        </Link>
      </p>

      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {SDK_OUTCOMES[outcome]}
        </output>
      )}

      <Panel
        title="How it works"
        description="ADR-172 (licences, keys, metering), ADR-173 (bills)."
      >
        <ul className="list-disc space-y-1.5 pl-5 text-sm">
          <li>
            The <Key>sdk_licensing</Key> flag switches the engines: while it is off every engine
            call is refused and no licence can be issued. Suspending and ending are never gated.
          </li>
          <li>
            A licensee is a live <em>integration</em> partner that is a business (PRD §12 q1187). A
            licence opens only while that partner is active.
          </li>
          <li>
            Each engine is a pure function of the request body and reads no JEIGER data:{' '}
            {Object.values(SDK_ENGINE_LABELS)
              .map((engine) => engine.route)
              .join(', ')}
            .
          </li>
          <li>
            Keys (<Key>jsk_</Key>) are minted by the licensee from its business dashboard and shown
            to it once, at most <Key>sdk.keys_max_per_licence</Key> live at a time. This console
            lists and revokes them; it never mints one (PRD §12 q1199).
          </li>
          <li>
            Every served call is one unit per licence, engine and UTC day; a refusal is never
            metered. A month closes at the first hourly rollup after it ends.
          </li>
          <li>
            Each ended month raises a licence invoice priced by the <Key>sdk_licence</Key> fee row
            on its calls, and the licensee&rsquo;s declared gross a rev-share statement priced by{' '}
            <Key>sdk_rev_share</Key> — both rows written on{' '}
            <Link className={LINK} href={REVENUE_STREAMS_PATH as Route}>
              Revenue Streams
            </Link>
            . A failed bill makes the licence past due and its keys answer 402 until the licensee
            pays it.
          </li>
        </ul>
      </Panel>

      <FlagStates flags={['sdk_licensing']} result={flags} title="The switch" />

      <Panel title="Licences" description="Newest first. GET /admin/sdk/licences.">
        <form
          method="get"
          action={SDK_LICENCES_PATH}
          className="mb-4 flex flex-wrap items-end gap-3"
          aria-label="Filter licences"
        >
          <FilterSelect
            id="filter-state"
            name="state"
            label="State"
            value={filter.state}
            any="every state"
            options={SDK_LICENCE_STATES.map((state) => ({ value: state, label: state }))}
          />
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
        {licences.ok ? (
          <>
            <DataTable
              caption="SDK licences, newest first"
              columns={[
                { key: 'name', header: 'Licence' },
                { key: 'licensee', header: 'Licensee' },
                { key: 'engines', header: 'Engines', mono: true },
                { key: 'state', header: 'State' },
                { key: 'billing', header: 'Billing' },
                { key: 'term', header: 'Term (UTC)', mono: true },
                { key: 'issued', header: 'Issued', mono: true },
              ]}
              rows={licences.data.items.map((licence) => ({
                key: licence.id,
                cells: {
                  name: (
                    <Link className={LINK} href={sdkLicencePath(licence.id) as Route}>
                      {licence.name}
                    </Link>
                  ),
                  licensee: (
                    <Link className={LINK} href={partnerPath(licence.partnerId) as Route}>
                      {names.get(licence.partnerId) ?? licence.partnerId.slice(0, 8)}
                    </Link>
                  ),
                  engines: licence.engines.join(' '),
                  state: (
                    <Badge size="sm" mono tone={SDK_LICENCE_STATE_TONES[licence.state]}>
                      {licence.state}
                    </Badge>
                  ),
                  billing: (
                    <Badge size="sm" mono tone={SDK_BILLING_STATUS_TONES[licence.billingStatus]}>
                      {licence.billingStatus}
                    </Badge>
                  ),
                  term: `${licence.startsOn} → ${licence.endsOn ?? 'no end'}`,
                  issued: instantText(licence.createdAt),
                },
              }))}
              empty={
                filter.state === undefined
                  ? 'No licence is issued. Issue one below.'
                  : 'No licence matches.'
              }
            />
            <KeysetPager
              path={SDK_LICENCES_PATH}
              filter={{ state: filter.state }}
              after={filter.after}
              nextAfter={licences.data.nextAfter}
            />
          </>
        ) : (
          <ReadNotice reason={licences.reason} />
        )}
        <p className="mt-4 text-sm">
          <Link className={LINK} href={listHref(SDK_INVOICES_PATH, { status: 'failed' }) as Route}>
            Failed bills
          </Link>{' '}
          ·{' '}
          <Link className={LINK} href={SDK_INVOICES_PATH as Route}>
            Every bill
          </Link>
        </p>
      </Panel>

      <Panel
        title="Issue a licence"
        description="Issued as a draft. Its keys can be minted at once; none is served until it is active."
      >
        {!canManage ? (
          <output className="block text-sm text-foreground-muted">
            Issuing or changing a licence needs <Key>permission.api.manage</Key>, which you do not
            hold.
          </output>
        ) : !partners.ok ? (
          <ReadNotice reason={partners.reason} />
        ) : licensees.length === 0 ? (
          <output className="block text-sm text-foreground-muted">
            A licence is held by a live <em>integration</em> partner that is a business, and none is
            registered.{' '}
            <Link className={LINK} href={AFFILIATES_PATH as Route}>
              Register one at Partnerships/Affiliates
            </Link>{' '}
            first.
          </output>
        ) : (
          <SdkLicenceForm
            licensees={licensees.map((partner) => ({
              id: partner.id,
              label: `${partner.name} (${partner.state})`,
            }))}
            csrfField={<CsrfField />}
          />
        )}
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={SETTINGS_KEYS}
        emptyMessage="None of the SDK keys is catalogued, which means the config seed has not been run against this database."
      />
    </>
  );
}
