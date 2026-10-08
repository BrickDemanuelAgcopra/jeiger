/**
 * Monetization ▸ Partnerships/Affiliates (TASK-106l · `MON-4`; feature map §39
 * "Partnerships & affiliates", §40; ADR-164). Replaces the TASK-106l
 * placeholder.
 *
 * - **How it is priced** — the `affiliate_commission` `fee_schedule` row keyed
 *   on the partner, written on Revenue Streams; the `affiliates` flag.
 * - **The registry** — affiliates, brands and integrations by state and kind
 *   (keyset First/Next), each opening its own page (standing, contracts,
 *   links, conversions).
 * - **Conversions** — the fraud review, a page of its own.
 * - **Register a partner** — for a `permission.finance.manage` holder;
 *   everybody else reads a sentence naming the key.
 *
 * Every read asks `permission.plan.read` (PRD §12 q1114).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button } from '@jeiger/ui';
import { PARTNER_KINDS, PARTNER_STATES } from '@jeiger/contracts';

import { KeysetPager } from '@/components/certified-partners/keyset-pager';
import { CsrfField } from '@/components/csrf-field';
import { Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { FilterSelect } from '@/components/partners/filter-select';
import { PartnerForm } from '@/components/partners/forms';
import { DataTable } from '@/components/table';
import { instantText, listHref } from '@/lib/certified-partner-consoles';
import { REVENUE_STREAMS_PATH } from '@/lib/monetization-consoles';
import { can } from '@/lib/operator';
import {
  AFFILIATES_PATH,
  COMMISSIONS_PATH,
  CONVERSIONS_PATH,
  ORDERING_STATEMENTS_PATH,
  PAYOUTS_PATH,
  PARTNER_OUTCOMES,
  PARTNER_STATE_TONES,
  partnerFilterOf,
  partnerOutcomeOf,
  partnerPath,
} from '@/lib/partner-consoles';
import { listPartners } from '@/lib/server/partners';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Partnerships/Affiliates' };

export default async function PartnershipsAffiliatesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const outcome = partnerOutcomeOf(params['done']);
  const filter = partnerFilterOf(params);
  const [session, partners] = await Promise.all([currentSession(), listPartners(filter)]);
  const canManage = can(session, 'permission.finance.manage');
  const kept = { state: filter.state, kind: filter.kind };

  return (
    <>
      <PageHeader
        title="Partnerships/Affiliates"
        description="Affiliates and brands share links to products and listings; a purchase inside a link’s cookie window earns them a commission JEIGER pays. Integration partners (ordering providers) are registered here too, and carry no links."
      />

      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {PARTNER_OUTCOMES[outcome]}
        </output>
      )}

      <Panel
        title="How it is priced"
        description="No number on this page is a rate. The commission is a fee_schedule row keyed on the partner."
      >
        <ul className="list-disc space-y-1.5 pl-5 text-sm">
          <li>
            <Key>affiliate_commission</Key> — written on{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={REVENUE_STREAMS_PATH as Route}
            >
              Revenue Streams
            </Link>{' '}
            with the partner&rsquo;s id in <em>Partner id</em>; each partner&rsquo;s page shows the
            rows that name it. It is fixed on a conversion when the purchase is made and never more
            than the price. A partner with no row earns nothing (PRD §12 q1110).
          </li>
          <li>
            A link takes clicks only while its partner is <em>active</em> and a contract is in
            force; the contract fixes the cookie window each click is given. Suspending a partner
            stops clicks and new attributions at once.
          </li>
          <li>
            The <Key>affiliates</Key> flag, per country, is asked when a link is made and when one
            is followed.
          </li>
          <li>
            Every commission stream keyed on a partner, and where each is reconciled:{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={COMMISSIONS_PATH as Route}
            >
              Commissions &amp; Rev-Share
            </Link>
            .
          </li>
        </ul>
      </Panel>

      <Panel title="Registry" description="Newest first. GET /admin/partners.">
        <form
          method="get"
          action={AFFILIATES_PATH}
          className="mb-4 flex flex-wrap items-end gap-3"
          aria-label="Filter partners"
        >
          <FilterSelect
            id="filter-state"
            name="state"
            label="State"
            value={filter.state}
            any="every state"
            options={PARTNER_STATES.map((state) => ({ value: state, label: state }))}
          />
          <FilterSelect
            id="filter-kind"
            name="kind"
            label="Kind"
            value={filter.kind}
            any="every kind"
            options={PARTNER_KINDS.map((kind) => ({ value: kind, label: kind }))}
          />
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
        {partners.ok ? (
          <>
            <DataTable
              caption="Partners, newest first"
              columns={[
                { key: 'name', header: 'Partner' },
                { key: 'kind', header: 'Kind', mono: true },
                { key: 'state', header: 'State' },
                { key: 'country', header: 'Country', mono: true },
                { key: 'contract', header: 'Contract in force' },
                { key: 'created', header: 'Registered', mono: true },
              ]}
              rows={partners.data.items.map((partner) => ({
                key: partner.id,
                cells: {
                  name: (
                    <Link
                      className="text-link underline underline-offset-2"
                      href={partnerPath(partner.id) as Route}
                    >
                      {partner.name}
                    </Link>
                  ),
                  kind: partner.kind,
                  state: (
                    <Badge size="sm" mono tone={PARTNER_STATE_TONES[partner.state]}>
                      {partner.state}
                    </Badge>
                  ),
                  country: partner.country,
                  contract:
                    partner.contract === null
                      ? 'None'
                      : `${partner.contract.cookieWindowDays}-day window`,
                  created: instantText(partner.createdAt),
                },
              }))}
              empty={
                filter.state === undefined && filter.kind === undefined
                  ? 'No partner is registered. Register one below.'
                  : 'No partner matches.'
              }
            />
            <KeysetPager
              path={AFFILIATES_PATH}
              filter={kept}
              after={filter.after}
              nextAfter={partners.data.nextAfter}
            />
          </>
        ) : (
          <ReadNotice reason={partners.reason} />
        )}
      </Panel>

      <Panel title="Conversions">
        <ul className="space-y-2 text-sm">
          <li>
            <Link
              className="text-link underline underline-offset-2"
              href={listHref(CONVERSIONS_PATH, { state: 'refused' }) as Route}
            >
              Refused conversions
            </Link>{' '}
            <span className="text-foreground-muted">
              — self-referrals, purchases too fast after the click, inactive partners.
            </span>
          </li>
          <li>
            <Link
              className="text-link underline underline-offset-2"
              href={CONVERSIONS_PATH as Route}
            >
              Every conversion
            </Link>{' '}
            <span className="text-foreground-muted">
              — attributed, refused and reversed, with the purchase, the click and the buyer.
            </span>
          </li>
        </ul>
      </Panel>

      <Panel title="Payouts and statements">
        <ul className="space-y-2 text-sm">
          <li>
            <Link
              className="text-link underline underline-offset-2"
              href={listHref(PAYOUTS_PATH, { status: 'failed' }) as Route}
            >
              Failed payouts
            </Link>{' '}
            <span className="text-foreground-muted">
              — no payout account, a partner not active, or Stripe&rsquo;s refusal; retried by hand.
            </span>
          </li>
          <li>
            <Link className="text-link underline underline-offset-2" href={PAYOUTS_PATH as Route}>
              Every payout
            </Link>{' '}
            <span className="text-foreground-muted">
              — what each partner was paid, and the commission entries it claimed.
            </span>
          </li>
          <li>
            <Link
              className="text-link underline underline-offset-2"
              href={ORDERING_STATEMENTS_PATH as Route}
            >
              Ordering statements
            </Link>{' '}
            <span className="text-foreground-muted">
              — record a delivery provider&rsquo;s statement; it settles or fails each referred
              order&rsquo;s claim once.
            </span>
          </li>
        </ul>
      </Panel>

      <Panel
        title="Register a partner"
        description="Registered pending. A business can also apply from its own dashboard."
      >
        {canManage ? (
          <PartnerForm csrfField={<CsrfField />} />
        ) : (
          <output className="block text-sm text-foreground-muted">
            Registering or changing a partner needs <Key>permission.finance.manage</Key>, which you
            do not hold.
          </output>
        )}
      </Panel>
    </>
  );
}
