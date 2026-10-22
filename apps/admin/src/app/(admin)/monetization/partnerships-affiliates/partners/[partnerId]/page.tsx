/**
 * One partner (TASK-106l · `MON-4`; ADR-164): its standing and the decisions
 * `partnerTransition` allows, the `affiliate_commission` rows naming it, its
 * contracts (draft, activate, end), its links (make one on its behalf,
 * disable), its conversions, and an edit of its name, site and notes.
 *
 * Reads on `permission.plan.read`; every control on `permission.finance.manage`
 * (PRD §12 q1114), replaced by a sentence naming the key for anybody else.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';
import { IdSchema } from '@jeiger/contracts';

import { KeysetPager } from '@/components/certified-partners/keyset-pager';
import { CsrfField } from '@/components/csrf-field';
import { Facts, Key } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import {
  ContractControls,
  ContractForm,
  DisableLinkButton,
  LinkForm,
  PartnerControls,
  PartnerForm,
} from '@/components/partners/forms';
import { DataTable } from '@/components/table';
import { businessPath, instantText, listHref } from '@/lib/certified-partner-consoles';
import { isoToUtcInput } from '@/lib/cms-editing';
import { REVENUE_STREAMS_PATH } from '@/lib/monetization-consoles';
import { can } from '@/lib/operator';
import {
  AFFILIATES_PATH,
  CONVERSIONS_PATH,
  ORDERING_STATEMENTS_PATH,
  PAYOUTS_PATH,
  PARTNER_KIND_LABELS,
  PARTNER_OUTCOMES,
  PARTNER_STATE_TONES,
  contractsWritable,
  feeRowText,
  linkMaking,
  partnerOutcomeOf,
  partnerPath,
} from '@/lib/partner-consoles';
import { revenueStreams } from '@/lib/server/monetization';
import { getPartner, listContracts, listLinks } from '@/lib/server/partners';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Partner' };

function noManage(what: string): React.JSX.Element {
  return (
    <output className="block text-sm text-foreground-muted">
      {what} needs <Key>permission.finance.manage</Key>, which you do not hold.
    </output>
  );
}

export default async function PartnerPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly partnerId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const partnerId = decodeURIComponent((await params).partnerId);
  const query = await searchParams;
  const outcome = partnerOutcomeOf(query['done']);
  const linksAfter =
    typeof query['after'] === 'string' && IdSchema.safeParse(query['after']).success
      ? query['after']
      : undefined;
  if (!IdSchema.safeParse(partnerId).success) {
    return (
      <>
        <PageHeader title="Partner" />
        <EmptyNotice>That is not a partner id.</EmptyNotice>
      </>
    );
  }

  const [session, partner, contracts, links, streams] = await Promise.all([
    currentSession(),
    getPartner(partnerId),
    listContracts(partnerId),
    listLinks(partnerId, linksAfter),
    revenueStreams(),
  ]);
  const canManage = can(session, 'permission.finance.manage');

  if (!partner.ok) {
    return (
      <>
        <PageHeader title="Partner" />
        {partner.reason === 'not_found' ? (
          <EmptyNotice>
            No partner has that id.{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={AFFILIATES_PATH as Route}
            >
              Back to Partnerships/Affiliates
            </Link>
          </EmptyNotice>
        ) : (
          <ReadNotice reason={partner.reason} />
        )}
      </>
    );
  }
  const current = partner.data;
  const now = new Date();
  const making = linkMaking(current, now);
  const feeRows = streams.ok
    ? (
        streams.data.streams.find((stream) => stream.stream === 'affiliate_commission')?.rows ?? []
      ).filter((entry) => entry.row.partnerId === current.id)
    : [];
  return (
    <>
      <PageHeader
        title={current.name}
        description={`${PARTNER_KIND_LABELS[current.kind]}. ${current.state}.`}
      />
      <p className="text-sm">
        <Link className="text-link underline underline-offset-2" href={AFFILIATES_PATH as Route}>
          Back to Partnerships/Affiliates
        </Link>
      </p>

      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {PARTNER_OUTCOMES[outcome]}
        </output>
      )}

      <Panel title="Standing">
        <div className="mb-3">
          <Badge size="sm" mono tone={PARTNER_STATE_TONES[current.state]}>
            {current.state}
          </Badge>
        </div>
        <Facts
          items={[
            ['Partner id', current.id],
            ['Kind', current.kind],
            ['Country', current.country],
            [
              'Business',
              current.businessId === null ? (
                '—'
              ) : (
                <Link
                  key="business"
                  className="font-mono text-link underline underline-offset-2"
                  href={businessPath(current.businessId) as Route}
                >
                  {current.businessId}
                </Link>
              ),
            ],
            [
              'Account',
              current.userId === null ? (
                '—'
              ) : (
                <Link
                  key="account"
                  className="font-mono text-link underline underline-offset-2"
                  href={`/users/${encodeURIComponent(current.userId)}` as Route}
                >
                  {current.userId}
                </Link>
              ),
            ],
            ['Website', current.website ?? '—'],
            ['Why (last change)', current.stateReason ?? '—'],
            ['Notes', current.notes ?? '—'],
            ['Registered', instantText(current.createdAt)],
            ['Updated', instantText(current.updatedAt)],
          ]}
        />
        <p className="mt-3 text-sm">
          <Link
            className="text-link underline underline-offset-2"
            href={listHref(CONVERSIONS_PATH, { partnerId: current.id }) as Route}
          >
            This partner’s conversions
          </Link>
          {' · '}
          <Link
            className="text-link underline underline-offset-2"
            href={listHref(PAYOUTS_PATH, { partnerId: current.id }) as Route}
          >
            Its payouts
          </Link>
          {current.orderingProvider === null ? null : (
            <>
              {' · '}
              <Link
                className="text-link underline underline-offset-2"
                href={
                  listHref(ORDERING_STATEMENTS_PATH, {
                    provider: current.orderingProvider,
                  }) as Route
                }
              >
                Its ordering statements
              </Link>
            </>
          )}
        </p>
        <div className="mt-4">
          {canManage ? (
            <PartnerControls partner={current} csrfField={<CsrfField />} />
          ) : (
            noManage('Changing a partner’s standing')
          )}
        </div>
      </Panel>

      <Panel
        title="Commission rows naming this partner"
        description="affiliate_commission rows whose partner id is this partner's. Written and ended on Revenue Streams."
      >
        {streams.ok ? (
          <DataTable
            caption="Commission rows naming this partner"
            columns={[
              { key: 'state', header: 'State' },
              { key: 'fee', header: 'Rate', numeric: true },
              { key: 'region', header: 'Country', mono: true },
              { key: 'from', header: 'From', mono: true },
            ]}
            rows={feeRows.map((entry) => ({
              key: entry.row.id,
              cells: {
                state: entry.state,
                fee: feeRowText(entry.row),
                region: entry.row.region ?? 'global',
                from: instantText(entry.row.effectiveDate),
              },
            }))}
            empty={
              <>
                No row names this partner, so its conversions are fixed unpriced and earn nothing —
                unless a broader row prices the stream. See{' '}
                <Link
                  className="text-link underline underline-offset-2"
                  href={REVENUE_STREAMS_PATH as Route}
                >
                  Revenue Streams
                </Link>
                .
              </>
            }
          />
        ) : streams.reason === 'forbidden' ? (
          <output className="block text-sm text-foreground-muted">
            Reading fee rows needs <Key>permission.plan.read</Key>, which you do not hold.
          </output>
        ) : (
          <ReadNotice reason={streams.reason} />
        )}
      </Panel>

      <Panel
        title="Contracts"
        description="draft → active → ended. At most one is active; activating a draft ends it. The cookie window is fixed on each click."
      >
        {contracts.ok ? (
          <DataTable
            caption="Contracts, newest first"
            columns={[
              { key: 'state', header: 'State' },
              { key: 'dates', header: 'Governs', mono: true },
              { key: 'window', header: 'Cookie window', numeric: true },
              { key: 'model', header: 'Attribution', mono: true },
              { key: 'terms', header: 'Terms' },
              ...(canManage ? [{ key: 'act', header: 'Change' }] : []),
            ]}
            rows={contracts.data.map((contract) => ({
              key: contract.id,
              cells: {
                state: (
                  <Badge
                    size="sm"
                    mono
                    tone={
                      contract.state === 'active'
                        ? 'success'
                        : contract.state === 'draft'
                          ? 'warning'
                          : 'neutral'
                    }
                  >
                    {contract.state}
                  </Badge>
                ),
                dates: `${instantText(contract.startsAt)} → ${contract.endsAt === null ? 'open-ended' : instantText(contract.endsAt)}`,
                window: `${contract.cookieWindowDays} days`,
                model: contract.attributionModel,
                terms: contract.terms ?? '—',
                act: <ContractControls contract={contract} csrfField={<CsrfField />} />,
              },
            }))}
            empty="No contract: the partner’s links could not be followed."
          />
        ) : (
          <ReadNotice reason={contracts.reason} />
        )}
        <div className="mt-4">
          {!canManage ? (
            noManage('Drafting or changing a contract')
          ) : contractsWritable(current.state) ? (
            <ContractForm
              partner={current}
              defaultStartsAt={isoToUtcInput(now.toISOString())}
              csrfField={<CsrfField />}
            />
          ) : (
            <p className="text-sm text-foreground-muted">A terminated partner takes no contract.</p>
          )}
        </div>
      </Panel>

      <Panel
        title="Links"
        description="Each shares a /a/<code> address on the consumer web. Disabling stops clicks; windows already given stand."
      >
        {links.ok ? (
          <>
            <DataTable
              caption="Links, newest first"
              columns={[
                { key: 'code', header: 'Code', mono: true },
                { key: 'target', header: 'Links to' },
                { key: 'url', header: 'Address', mono: true },
                { key: 'state', header: 'State' },
                ...(canManage ? [{ key: 'act', header: 'Change' }] : []),
              ]}
              rows={links.data.items.map((link) => ({
                key: link.id,
                cells: {
                  code: link.code,
                  target: (
                    <>
                      {link.label ?? (link.targetKind === 'product' ? 'A product' : 'A listing')}{' '}
                      <span className="font-mono text-foreground-muted">
                        ({link.targetKind} {link.targetId})
                      </span>
                    </>
                  ),
                  url: link.url,
                  state:
                    link.disabledAt === null ? 'Live' : `Disabled ${instantText(link.disabledAt)}`,
                  act:
                    link.disabledAt === null ? (
                      <DisableLinkButton link={link} csrfField={<CsrfField />} />
                    ) : null,
                },
              }))}
              empty="No link yet."
            />
            <KeysetPager
              path={partnerPath(current.id)}
              filter={{}}
              after={linksAfter}
              nextAfter={links.data.nextAfter}
            />
          </>
        ) : (
          <ReadNotice reason={links.reason} />
        )}
        <div className="mt-4">
          {!canManage ? (
            noManage('Making or disabling a link')
          ) : making.allowed ? (
            <LinkForm partner={current} csrfField={<CsrfField />} />
          ) : (
            <p className="text-sm text-foreground-muted">{making.why}</p>
          )}
        </div>
      </Panel>

      {canManage ? (
        <Panel title="Edit" description="The kind, country and who the partner is never change.">
          <PartnerForm partner={current} csrfField={<CsrfField />} />
        </Panel>
      ) : null}
    </>
  );
}
