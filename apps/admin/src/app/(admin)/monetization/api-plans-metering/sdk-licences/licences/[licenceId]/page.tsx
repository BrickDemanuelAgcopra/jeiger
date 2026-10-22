/**
 * One SDK licence (TASK-107j · `MON-4`; P107c's `/admin/sdk/licences/:id`
 * routes, P107d's `/admin/sdk/invoices?licenceId=`; ADR-172, ADR-173).
 *
 * - **Licence** — the licensee, engines, rate limit, term, and whether its
 *   keys are served today and why not (`sdkServingText`).
 * - **Standing** — the moves `sdkLicenceTransition` allows, the reason box when
 *   one needs it; activate and reinstate only while the licensee partner is
 *   active, otherwise the reason in their place (`sdkLicenceMovesToDraw`).
 * - **Billing** — `current` or `past_due`, beside the state and never one of
 *   them, and the payer.
 * - **Terms** — name, engines, rate limit and term, replaced whole.
 * - **Keys** — live and revoked, never a secret; Revoke on a live one.
 * - **Usage** — a month of metered calls per day and engine, and each
 *   engine's month once the rollup ran.
 * - **Bills** — the licence's invoices and rev-share statements.
 *
 * Every read asks `permission.api.read`; every control is drawn only for a
 * `permission.api.manage` holder, and an ended licence draws only Revoke.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Input } from '@jeiger/ui';
import { IdSchema, SDK_ENGINES } from '@jeiger/contracts';

import { KeysetPager } from '@/components/certified-partners/keyset-pager';
import { CsrfField } from '@/components/csrf-field';
import { Facts, Key } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { RevokeSdkKeyButton, SdkLicenceControls, SdkLicenceForm } from '@/components/sdk/forms';
import { SdkInvoiceTable } from '@/components/sdk/invoice-table';
import { DataTable } from '@/components/table';
import { businessPath, instantText } from '@/lib/certified-partner-consoles';
import { can } from '@/lib/operator';
import { partnerPath } from '@/lib/partner-consoles';
import {
  SDK_BILLING_STATUS_TEXT,
  SDK_BILLING_STATUS_TONES,
  SDK_ENGINE_LABELS,
  SDK_KEY_STATUS_TONES,
  SDK_LICENCE_STATE_TEXT,
  SDK_LICENCE_STATE_TONES,
  SDK_LICENCES_PATH,
  SDK_OUTCOMES,
  sdkKeyRevocable,
  sdkLicenceMovesToDraw,
  sdkLicencePath,
  sdkLicenceWritable,
  sdkOutcomeOf,
  sdkServingText,
  sdkUsageGrid,
  sdkUsageMonthOf,
} from '@/lib/sdk-licences';
import { getPartner } from '@/lib/server/partners';
import { currentSession } from '@/lib/server/roles';
import { getSdkLicence, listSdkInvoices, sdkLicenceKeys, sdkLicenceUsage } from '@/lib/server/sdk';

export const metadata: Metadata = { title: 'SDK licence' };

const LINK = 'text-link underline underline-offset-2';

export default async function SdkLicencePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly licenceId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const licenceId = decodeURIComponent((await params).licenceId);
  const query = await searchParams;
  const outcome = sdkOutcomeOf(query['done']);
  const usageMonth = sdkUsageMonthOf(query['month'], new Date());
  const rawAfter = typeof query['after'] === 'string' ? query['after'] : undefined;
  const after =
    rawAfter !== undefined && IdSchema.safeParse(rawAfter).success ? rawAfter : undefined;
  const back = (
    <p className="text-sm">
      <Link className={LINK} href={SDK_LICENCES_PATH as Route}>
        Back to SDK licences
      </Link>
    </p>
  );
  if (!IdSchema.safeParse(licenceId).success) {
    return (
      <>
        <PageHeader title="SDK licence" />
        <EmptyNotice>That is not a licence id.</EmptyNotice>
        {back}
      </>
    );
  }

  const [session, licence] = await Promise.all([currentSession(), getSdkLicence(licenceId)]);
  if (!licence.ok) {
    return (
      <>
        <PageHeader title="SDK licence" />
        {licence.reason === 'not_found' ? (
          <EmptyNotice>No SDK licence has that id.</EmptyNotice>
        ) : (
          <ReadNotice reason={licence.reason} />
        )}
        {back}
      </>
    );
  }
  const current = licence.data;
  const [licensee, keys, usage, invoices] = await Promise.all([
    getPartner(current.partnerId),
    sdkLicenceKeys(licenceId),
    sdkLicenceUsage(licenceId, usageMonth.month),
    listSdkInvoices({ licenceId, after }),
  ]);
  const mayManage = can(session, 'permission.api.manage');
  const canEdit = mayManage && sdkLicenceWritable(current.state);
  const moves = sdkLicenceMovesToDraw(current.state, licensee.ok ? licensee.data.state : undefined);
  const csrf = <CsrfField />;
  const needsKey = (
    <output className="block text-sm text-foreground-muted">
      Changing a licence needs <Key>permission.api.manage</Key>, which you do not hold.
    </output>
  );
  const ended = (
    <output className="block text-sm text-foreground-muted">
      An ended licence is a record: nothing about it can change.
    </output>
  );
  const grid = usage.ok ? sdkUsageGrid(usage.data.days) : [];

  return (
    <>
      <PageHeader title={current.name} description={SDK_LICENCE_STATE_TEXT[current.state]} />
      {back}
      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {SDK_OUTCOMES[outcome]}
        </output>
      )}

      <Panel title="Licence">
        <div className="mb-3 flex flex-wrap gap-2">
          <Badge
            size="sm"
            mono
            tone={SDK_LICENCE_STATE_TONES[current.state]}
            data-testid="sdk-licence-state"
          >
            {current.state}
          </Badge>
          <Badge
            size="sm"
            mono
            tone={SDK_BILLING_STATUS_TONES[current.billingStatus]}
            data-testid="sdk-licence-billing"
          >
            {current.billingStatus}
          </Badge>
        </div>
        <Facts
          items={[
            ['Licence id', current.id],
            [
              'Licensee partner',
              <Link key="licensee" className={LINK} href={partnerPath(current.partnerId) as Route}>
                {licensee.ok ? `${licensee.data.name} (${licensee.data.state})` : current.partnerId}
              </Link>,
            ],
            [
              'Licensee business',
              licensee.ok && licensee.data.businessId !== null ? (
                <Link
                  key="business"
                  className={`font-mono ${LINK}`}
                  href={businessPath(licensee.data.businessId) as Route}
                >
                  {licensee.data.businessId}
                </Link>
              ) : (
                '—'
              ),
            ],
            [
              'Engines',
              current.engines.map((engine) => SDK_ENGINE_LABELS[engine].label).join(', '),
            ],
            ['Calls a minute', current.rateLimitPerMinute.toLocaleString('en-GB')],
            [
              'Term (UTC, both days included)',
              `${current.startsOn} → ${current.endsOn ?? 'no end'}`,
            ],
            [
              'Today',
              <span key="serving" data-testid="sdk-serving">
                {sdkServingText(current)}
              </span>,
            ],
            ['Why it is down', current.stateReason ?? '—'],
            ['Issued', instantText(current.createdAt)],
            ['Changed', instantText(current.updatedAt)],
          ]}
        />
      </Panel>

      <Panel title="Standing">
        {!mayManage ? (
          needsKey
        ) : current.state === 'ended' ? (
          ended
        ) : (
          <div className="space-y-3">
            {moves.waits === null ? null : (
              <output className="block text-sm text-warning" data-testid="sdk-moves-wait">
                {moves.waits}
              </output>
            )}
            <SdkLicenceControls licenceId={current.id} actions={moves.draw} csrfField={csrf} />
          </div>
        )}
      </Panel>

      <Panel
        title="Billing"
        description="Beside the licence's state, never one of them: no administrator decides it."
      >
        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li data-testid="sdk-billing-text">{SDK_BILLING_STATUS_TEXT[current.billingStatus]}</li>
          <li>
            {current.payerUserId === null ? (
              'Nobody at the licensee has taken the bills on, so a bill that owes something fails with no_billing_member.'
            ) : (
              <>
                Charged to the saved card of member <Key>{current.payerUserId}</Key>.
              </>
            )}
          </li>
        </ul>
      </Panel>

      {canEdit ? (
        <Panel
          title="Terms"
          description="Saving replaces every term, from the next engine call. The licensee never changes."
        >
          <SdkLicenceForm licence={current} csrfField={csrf} />
        </Panel>
      ) : null}

      <Panel
        title="Keys"
        description="Minted by the licensee from its business dashboard and shown to it once; this console never sees a secret. A revoked key is refused with 401 on its next call."
      >
        {keys.ok ? (
          <DataTable
            caption={`${current.name}’s keys`}
            empty="The licensee has minted no key."
            columns={[
              { key: 'name', header: 'Key' },
              { key: 'prefix', header: 'Starts', mono: true },
              { key: 'cidrs', header: 'Addresses', mono: true },
              { key: 'status', header: 'Status' },
              { key: 'used', header: 'Last used', mono: true },
              { key: 'made', header: 'Minted', mono: true },
              ...(mayManage ? [{ key: 'controls', header: 'Controls' }] : []),
            ]}
            rows={keys.data.items.map((sdkKey) => ({
              key: sdkKey.id,
              cells: {
                name: sdkKey.name,
                prefix: `${sdkKey.prefix}…`,
                cidrs: sdkKey.allowedCidrs.length === 0 ? 'any' : sdkKey.allowedCidrs.join(' '),
                status: (
                  <Badge
                    size="sm"
                    mono
                    tone={SDK_KEY_STATUS_TONES[sdkKey.status]}
                    data-testid={`sdk-key-status-${sdkKey.name}`}
                  >
                    {sdkKey.status}
                  </Badge>
                ),
                used: instantText(sdkKey.lastUsedAt),
                made: instantText(sdkKey.createdAt),
                controls:
                  mayManage && sdkKeyRevocable(sdkKey.status) ? (
                    <RevokeSdkKeyButton sdkKey={sdkKey} csrfField={csrf} />
                  ) : (
                    instantText(sdkKey.revokedAt)
                  ),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={keys.reason} />
        )}
        {mayManage ? null : <div className="mt-3">{needsKey}</div>}
      </Panel>

      <Panel
        title="Usage"
        description={`${usageMonth.month}, UTC. Served calls only: a refusal is never metered. Days are flushed every minute; each engine's month is recomputed hourly and closed at the first run after it ends.`}
      >
        <form
          method="get"
          action={sdkLicencePath(current.id)}
          className="mb-4 flex flex-wrap items-end gap-3"
          aria-label="Usage month"
        >
          <Input name="month" label="Month (UTC)" type="month" defaultValue={usageMonth.month} />
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
        {usageMonth.adjusted ? (
          <output className="mb-3 block text-sm text-warning">
            That month could not be read, so this month is shown.
          </output>
        ) : null}
        {usage.ok ? (
          <div className="space-y-4">
            <DataTable
              caption={`Each engine’s month, ${usageMonth.month}`}
              empty="The hourly rollup has not computed this month yet."
              columns={[
                { key: 'engine', header: 'Engine' },
                { key: 'calls', header: 'Calls', numeric: true },
                { key: 'status', header: 'Month' },
                { key: 'computed', header: 'Computed', mono: true },
              ]}
              rows={usage.data.months.map((month) => ({
                key: month.engine,
                cells: {
                  engine: SDK_ENGINE_LABELS[month.engine].label,
                  calls: month.calls.toLocaleString('en-GB'),
                  status: month.status,
                  computed: instantText(month.computedAt),
                },
              }))}
            />
            <DataTable
              caption={`Calls per day, ${usageMonth.month}`}
              empty="No served call was metered this month."
              columns={[
                { key: 'day', header: 'Day', mono: true },
                ...SDK_ENGINES.map((engine) => ({
                  key: engine,
                  header: SDK_ENGINE_LABELS[engine].label,
                  numeric: true,
                })),
              ]}
              rows={grid.map((row) => ({
                key: row.day,
                cells: {
                  day: row.day,
                  rps: row.calls.rps.toLocaleString('en-GB'),
                  matching: row.calls.matching.toLocaleString('en-GB'),
                  reviews: row.calls.reviews.toLocaleString('en-GB'),
                },
              }))}
            />
          </div>
        ) : (
          <ReadNotice reason={usage.reason} />
        )}
      </Panel>

      <Panel
        title="Bills"
        description="One licence invoice per ended month it owes, and one rev-share statement per month the licensee declared. Read only: the licensee pays and declares from its dashboard."
      >
        {invoices.ok ? (
          <>
            <SdkInvoiceTable
              invoices={invoices.data.items}
              empty="No bill has been raised for this licence."
            />
            <KeysetPager
              path={sdkLicencePath(current.id)}
              filter={{ month: query['month'] === undefined ? undefined : usageMonth.month }}
              after={after}
              nextAfter={invoices.data.nextAfter}
              label="Bill pages"
            />
          </>
        ) : (
          <ReadNotice reason={invoices.reason} />
        )}
      </Panel>
    </>
  );
}
