/**
 * One white-label brand (TASK-107e · `MON-4`; P107a's `/admin/brands/:id`
 * routes, P107i's `…/rev-share`; ADR-011, ADR-171).
 *
 * - **Standing** — the moves `brandTransition` allows, the reason box when
 *   one needs it; activate and reinstate only while the operator partner is
 *   active, otherwise the reason in their place (`brandMovesToDraw`).
 * - **Domains** — each with the TXT challenge to publish, Verify while
 *   pending, Remove; claim another.
 * - **Theme** — the four `site.*` settings, the brand's own value or the
 *   core's, saved or put back.
 * - **Feature set** — the flags switched off on this storefront.
 * - **Rev-share** — what the operator has earned and not been paid, per
 *   currency, the payout account, and its payouts.
 *
 * Every read asks `permission.plan.read`; every control is drawn only for a
 * `permission.finance.manage` holder, and nothing is drawn on a retired brand.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';
import { FLAG_KEYS, IdSchema } from '@jeiger/contracts';

import {
  BrandControls,
  BrandForm,
  DomainControls,
  DomainForm,
  FeatureSetForm,
  ThemeSettingForm,
} from '@/components/brands/forms';
import { KeysetPager } from '@/components/certified-partners/keyset-pager';
import { CsrfField } from '@/components/csrf-field';
import { Facts, Key } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  BRAND_OUTCOMES,
  BRAND_PAYOUT_STATUS_TONES,
  BRAND_STATE_TEXT,
  BRAND_STATE_TONES,
  BRANDS_PATH,
  DOMAIN_STATE_TONES,
  brandMovesToDraw,
  brandOutcomeOf,
  brandPath,
  brandPayoutPath,
  brandWritable,
  themeTextOf,
} from '@/lib/brand-consoles';
import { instantText } from '@/lib/certified-partner-consoles';
import { can } from '@/lib/operator';
import { partnerPath } from '@/lib/partner-consoles';
import {
  brandDomains,
  brandFeatureSet,
  brandRevShare,
  brandSettings,
  getBrand,
} from '@/lib/server/brands';
import { listFlags } from '@/lib/server/flags';
import { getPartner } from '@/lib/server/partners';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Brand' };

const LINK = 'text-link underline underline-offset-2';

export default async function BrandPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly brandId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const brandId = decodeURIComponent((await params).brandId);
  const query = await searchParams;
  const outcome = brandOutcomeOf(query['done']);
  const rawAfter = typeof query['after'] === 'string' ? query['after'] : undefined;
  const after =
    rawAfter !== undefined && IdSchema.safeParse(rawAfter).success ? rawAfter : undefined;
  const back = (
    <p className="text-sm">
      <Link className={LINK} href={BRANDS_PATH as Route}>
        Back to White-label Brands
      </Link>
    </p>
  );
  if (!IdSchema.safeParse(brandId).success) {
    return (
      <>
        <PageHeader title="Brand" />
        <EmptyNotice>That is not a brand id.</EmptyNotice>
        {back}
      </>
    );
  }

  const [session, brand] = await Promise.all([currentSession(), getBrand(brandId)]);
  if (!brand.ok) {
    return (
      <>
        <PageHeader title="Brand" />
        {brand.reason === 'not_found' ? (
          <EmptyNotice>No brand has that id.</EmptyNotice>
        ) : (
          <ReadNotice reason={brand.reason} />
        )}
        {back}
      </>
    );
  }
  const current = brand.data;
  const [operator, domains, settings, features, flags, revShare] = await Promise.all([
    getPartner(current.operatorPartnerId),
    brandDomains(brandId),
    brandSettings(brandId),
    brandFeatureSet(brandId),
    listFlags(),
    brandRevShare(brandId, after),
  ]);
  const canManage = can(session, 'permission.finance.manage') && brandWritable(current.state);
  const moves = brandMovesToDraw(current.state, operator.ok ? operator.data.state : undefined);
  const csrf = <CsrfField />;
  const offEverywhere = new Set(
    flags.ok ? flags.data.filter((flag) => flag.state === 'disabled').map((flag) => flag.key) : [],
  );
  const needsKey = (
    <output className="block text-sm text-foreground-muted">
      Changing a brand needs <Key>permission.finance.manage</Key>, which you do not hold.
    </output>
  );
  const retired = (
    <output className="block text-sm text-foreground-muted">
      A retired brand is a record: nothing about it can change.
    </output>
  );
  /** What a write panel shows to somebody who may not write. */
  const readOnly = current.state === 'retired' ? retired : needsKey;

  return (
    <>
      <PageHeader title={current.name} description={BRAND_STATE_TEXT[current.state]} />
      {back}
      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {BRAND_OUTCOMES[outcome]}
        </output>
      )}

      <Panel title="Brand">
        <div className="mb-3">
          <Badge size="sm" mono tone={BRAND_STATE_TONES[current.state]} data-testid="brand-state">
            {current.state}
          </Badge>
        </div>
        <Facts
          items={[
            ['Brand id', current.id],
            ['Slug', current.slug],
            [
              'Operator partner',
              <Link
                key="operator"
                className={`font-mono ${LINK}`}
                href={partnerPath(current.operatorPartnerId) as Route}
              >
                {operator.ok
                  ? `${operator.data.name} (${operator.data.state})`
                  : current.operatorPartnerId}
              </Link>,
            ],
            ['Default country', current.defaultCountry],
            ['Why it is down', current.stateReason ?? '—'],
            ['Registered', instantText(current.createdAt)],
            ['Changed', instantText(current.updatedAt)],
          ]}
        />
      </Panel>

      <Panel title="Standing">
        {!can(session, 'permission.finance.manage') ? (
          needsKey
        ) : current.state === 'retired' ? (
          retired
        ) : (
          <div className="space-y-3">
            {moves.waits === null ? null : (
              <output className="block text-sm text-warning" data-testid="brand-moves-wait">
                {moves.waits}
              </output>
            )}
            <BrandControls brandId={current.id} actions={moves.draw} csrfField={csrf} />
          </div>
        )}
      </Panel>

      {canManage ? (
        <Panel title="Name and country" description="The slug and the operator never change.">
          <BrandForm brand={current} csrfField={csrf} />
        </Panel>
      ) : null}

      <Panel
        title="Domains"
        description="A domain answers as this brand once its TXT record is seen and while the brand is active. Removing one stops it at once and frees the name."
      >
        {domains.ok ? (
          <DataTable
            caption={`${current.name}’s domains`}
            empty="No domain is claimed."
            columns={[
              { key: 'hostname', header: 'Hostname', mono: true },
              { key: 'state', header: 'State' },
              { key: 'challenge', header: 'TXT record to publish' },
              { key: 'verified', header: 'Verified', mono: true },
              ...(canManage ? [{ key: 'controls', header: 'Controls' }] : []),
            ]}
            rows={domains.data.items.map((domain) => ({
              key: domain.id,
              cells: {
                hostname: domain.hostname,
                state: (
                  <Badge
                    size="sm"
                    mono
                    tone={DOMAIN_STATE_TONES[domain.state]}
                    data-testid={`domain-state-${domain.hostname}`}
                  >
                    {domain.state}
                  </Badge>
                ),
                challenge: (
                  <span className="font-mono text-xs">
                    {domain.challengeName}
                    <br />
                    {domain.challengeValue}
                  </span>
                ),
                verified: instantText(domain.verifiedAt),
                controls: canManage ? <DomainControls domain={domain} csrfField={csrf} /> : null,
              },
            }))}
          />
        ) : (
          <ReadNotice reason={domains.reason} />
        )}
        <div className="mt-4">
          {canManage ? <DomainForm brandId={current.id} csrfField={csrf} /> : readOnly}
        </div>
      </Panel>

      <Panel
        title="Theme"
        description="The four settings the operator also writes from its dashboard, kept as brand:<slug> rows. Every other rule for this brand is a JEIGER decision at System ▸ Config."
      >
        {!settings.ok ? (
          <ReadNotice reason={settings.reason} />
        ) : canManage ? (
          <div className="grid gap-6">
            {settings.data.items.map((setting) => (
              <ThemeSettingForm
                key={setting.key}
                brandId={current.id}
                setting={setting}
                csrfField={csrf}
              />
            ))}
          </div>
        ) : (
          <>
            <DataTable
              caption={`${current.name}’s theme`}
              empty="No theme setting could be read."
              columns={[
                { key: 'key', header: 'Setting', mono: true },
                { key: 'value', header: 'Shows', mono: true },
                { key: 'whose', header: 'Whose' },
              ]}
              rows={settings.data.items.map((setting) => ({
                key: setting.key,
                cells: {
                  key: setting.key,
                  value: themeTextOf(setting.key, setting.value) || '—',
                  whose: setting.overridden ? 'The brand’s' : 'JEIGER’s',
                },
              }))}
            />
            <div className="mt-3">{readOnly}</div>
          </>
        )}
      </Panel>

      <Panel
        title="Feature set"
        description="Flags switched off on this storefront whatever their own state says. A feature set only subtracts: it cannot switch on what JEIGER has off (PRD §12 q1175)."
      >
        {!features.ok ? (
          <ReadNotice reason={features.reason} />
        ) : canManage ? (
          <FeatureSetForm
            brandId={current.id}
            flags={FLAG_KEYS.map((flag) => ({
              key: flag.key,
              description: flag.description,
              offEverywhere: offEverywhere.has(flag.key),
            }))}
            disabled={features.data.disabled}
            csrfField={csrf}
          />
        ) : (
          <>
            <p className="text-sm" data-testid="feature-set">
              {features.data.disabled.length === 0
                ? 'Nothing is switched off for this brand.'
                : features.data.disabled.join(', ')}
            </p>
            <div className="mt-3">{readOnly}</div>
          </>
        )}
      </Panel>

      <Panel
        title="Rev-share"
        description="The operator’s share of JEIGER’s fee on this brand’s charges (brand_rev_share), reversed with a refund, and paid per currency to the operator business’s Connect account."
      >
        {revShare.ok ? (
          <div className="space-y-4">
            <ul className="list-disc space-y-1 pl-5 text-sm">
              <li data-testid="rev-share-hold">
                {revShare.data.holdDays === null ? (
                  <>
                    <Key>brand.rev_share_hold_days</Key> is not written, so nothing is paid out yet.
                  </>
                ) : (
                  <>
                    Each share is held {revShare.data.holdDays} days before it can be paid (
                    <Key>brand.rev_share_hold_days</Key>).
                  </>
                )}
              </li>
              <li>
                {revShare.data.payoutAccountReady
                  ? 'The operator business has a payable Connect account.'
                  : 'The operator business has no payable Connect account: a payout would fail with no_payout_account until it finishes onboarding.'}
              </li>
            </ul>
            <DataTable
              caption="Balances per currency"
              empty="Nothing is earned or owed in any currency."
              columns={[
                { key: 'currency', header: 'Currency', mono: true },
                { key: 'payable', header: 'Payable now', numeric: true },
                { key: 'holding', header: 'Still held', numeric: true },
                { key: 'minimum', header: 'Minimum' },
              ]}
              rows={revShare.data.balances.map((balance) => ({
                key: balance.currency,
                cells: {
                  currency: balance.currency,
                  payable: formatMoney(balance.payableMinor, balance.currency),
                  holding: formatMoney(balance.holdingMinor, balance.currency),
                  minimum:
                    balance.minimumMinor === null
                      ? 'None written: nothing is paid in this currency'
                      : formatMoney(balance.minimumMinor, balance.currency),
                },
              }))}
            />
            <DataTable
              caption="Payouts, newest first"
              empty="No payout has been made to this brand’s operator."
              columns={[
                { key: 'made', header: 'Made', mono: true },
                { key: 'amount', header: 'Amount', numeric: true },
                { key: 'status', header: 'Status' },
                { key: 'open', header: 'Payout' },
              ]}
              rows={revShare.data.items.map((payout) => ({
                key: payout.id,
                cells: {
                  made: instantText(payout.createdAt),
                  amount: formatMoney(payout.amountMinor, payout.currency),
                  status: (
                    <Badge size="sm" mono tone={BRAND_PAYOUT_STATUS_TONES[payout.status]}>
                      {payout.status}
                    </Badge>
                  ),
                  open: (
                    <Link className={LINK} href={brandPayoutPath(payout.id) as Route}>
                      Open
                    </Link>
                  ),
                },
              }))}
            />
            <KeysetPager
              path={brandPath(current.id)}
              filter={{}}
              after={after}
              nextAfter={revShare.data.nextAfter}
              label="Payout pages"
            />
          </div>
        ) : (
          <ReadNotice reason={revShare.reason} />
        )}
      </Panel>
    </>
  );
}
