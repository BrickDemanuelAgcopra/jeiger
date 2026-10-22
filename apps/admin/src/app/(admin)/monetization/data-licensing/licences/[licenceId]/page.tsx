/**
 * One data licence (TASK-106m · `MON-3`; ADR-165): who asked, for what and
 * why; the terms offered; the moves `dataLicenceAdminMoves` allows — offer
 * only while the dataset is published, said where it would be; decline and
 * terminate with the note the business reads; and the delivery audit: every
 * release (counts and checksum, never rows) and every download.
 *
 * The release list and the download log page separately (`?releases=`,
 * `?downloads=`), each keeping the other's cursor.
 *
 * TASK-106t adds the bill (P106j, ADR-168): the licence's standing and payer,
 * and its invoices (`GET /admin/data-licence-invoices?licenceId=`, paging on
 * `?invoices=`). Nothing here charges, pays or waives one: the business pays
 * a failed invoice by hand from its dashboard (PRD §12 q1162).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';
import { IdSchema } from '@jeiger/contracts';

import { KeysetPager } from '@/components/certified-partners/keyset-pager';
import { CsrfField } from '@/components/csrf-field';
import { EndLicenceForm, OfferForm } from '@/components/data-licensing/forms';
import { Facts, Key } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { InvoiceTable } from '@/components/data-licensing/invoice-table';
import { DataTable } from '@/components/table';
import { businessPath, instantText } from '@/lib/certified-partner-consoles';
import { isoToUtcInput } from '@/lib/cms-editing';
import {
  BILLING_STATUS_TONES,
  DATA_LICENSING_OUTCOMES,
  INVOICES_PATH,
  LICENCES_PATH,
  LICENCE_STATUS_TONES,
  dataLicensingOutcomeOf,
  datasetPath,
  licenceMovesToDraw,
  licencePath,
} from '@/lib/data-licensing-consoles';
import { can } from '@/lib/operator';
import {
  getDataset,
  getLicence,
  listDownloads,
  listInvoices,
  listReleases,
} from '@/lib/server/data-licensing';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Data licence' };

const YEAR_MS = 365 * 86_400_000;

function cursor(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' && IdSchema.safeParse(value).success ? value : undefined;
}

function person(userId: string | null): React.ReactNode {
  return userId === null ? (
    '—'
  ) : (
    <Link
      className="font-mono text-link underline underline-offset-2"
      href={`/users/${encodeURIComponent(userId)}` as Route}
    >
      {userId}
    </Link>
  );
}

export default async function LicencePage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly licenceId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const licenceId = decodeURIComponent((await params).licenceId);
  const query = await searchParams;
  const outcome = dataLicensingOutcomeOf(query['done']);
  const releasesAfter = cursor(query['releases']);
  const downloadsAfter = cursor(query['downloads']);
  const invoicesAfter = cursor(query['invoices']);
  if (!IdSchema.safeParse(licenceId).success) {
    return (
      <>
        <PageHeader title="Data licence" />
        <EmptyNotice>That is not a licence id.</EmptyNotice>
      </>
    );
  }

  const [session, licence, releases, downloads, invoices] = await Promise.all([
    currentSession(),
    getLicence(licenceId),
    listReleases(licenceId, releasesAfter),
    listDownloads(licenceId, downloadsAfter),
    listInvoices({ licenceId, ...(invoicesAfter === undefined ? {} : { after: invoicesAfter }) }),
  ]);
  const canManage = can(session, 'permission.finance.manage');

  if (!licence.ok) {
    return (
      <>
        <PageHeader title="Data licence" />
        {licence.reason === 'not_found' ? (
          <EmptyNotice>
            No licence has that id.{' '}
            <Link className="text-link underline underline-offset-2" href={LICENCES_PATH as Route}>
              Back to the licences
            </Link>
          </EmptyNotice>
        ) : (
          <ReadNotice reason={licence.reason} />
        )}
      </>
    );
  }
  const current = licence.data;
  const dataset = await getDataset(current.datasetId);
  const { moves, offerWaits } = licenceMovesToDraw(
    current.status,
    dataset.ok ? dataset.data.status : null,
  );
  const ending = moves.filter((move) => move !== 'offer');
  const now = new Date();
  const here = licencePath(current.id);

  return (
    <>
      <PageHeader
        title={`Licence to ${current.datasetTitle}`}
        description={`${current.status}${current.inForce ? ' — in force: a release can be made now' : ''}.`}
      />
      <p className="text-sm">
        <Link className="text-link underline underline-offset-2" href={LICENCES_PATH as Route}>
          Back to the licences
        </Link>
      </p>

      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {DATA_LICENSING_OUTCOMES[outcome]}
        </output>
      )}

      <Panel title="Request">
        <div className="mb-3">
          <Badge size="sm" mono tone={LICENCE_STATUS_TONES[current.status]}>
            {current.status}
          </Badge>
        </div>
        <Facts
          items={[
            ['Licence id', current.id],
            [
              'Dataset',
              <Link
                key="dataset"
                className="text-link underline underline-offset-2"
                href={datasetPath(current.datasetId) as Route}
              >
                {current.datasetTitle}
              </Link>,
            ],
            [
              'Business',
              <Link
                key="business"
                className="text-link underline underline-offset-2"
                href={businessPath(current.businessId) as Route}
              >
                {current.businessId}
              </Link>,
            ],
            ['Purpose', current.purpose],
            [
              'Asked for',
              current.delivery === 'feed' ? `a ${current.cadence ?? ''} feed` : 'an export',
            ],
            ['Requested', instantText(current.requestedAt)],
            ['Requested by', person(current.requestedBy)],
          ]}
        />
      </Panel>

      <Panel title="Terms">
        {current.offeredAt === null ? (
          <p className="text-sm text-foreground-muted">No terms have been offered.</p>
        ) : (
          <Facts
            items={[
              [
                'Delivery',
                current.delivery === 'feed' ? `feed, ${current.cadence ?? '—'}` : 'one export',
              ],
              ['Runs', `${instantText(current.startsAt)} → ${instantText(current.endsAt)}`],
              [
                'Price',
                current.priceMinor === null || current.currency === null
                  ? '—'
                  : formatMoney(current.priceMinor, current.currency),
              ],
              ['Permitted use', current.terms ?? '—'],
              ['Offered', instantText(current.offeredAt)],
              ['Offered by', person(current.offeredBy)],
              ['Accepted', instantText(current.acceptedAt)],
              ['Accepted by', person(current.acceptedBy)],
              ['Ended', instantText(current.endedAt)],
              ['Decided by', person(current.decidedBy)],
              ['Note to the business', current.decisionNote ?? '—'],
            ]}
          />
        )}
      </Panel>

      <Panel title="Decision">
        {!canManage ? (
          <output className="block text-sm text-foreground-muted">
            Offering, declining or terminating needs <Key>permission.finance.manage</Key>, which you
            do not hold.
          </output>
        ) : moves.length === 0 && !offerWaits ? (
          <p className="text-sm text-foreground-muted">
            A {current.status} licence is a record: no decision is left to JEIGER.
            {current.status === 'offered' ? ' The business may accept or withdraw.' : ''}
          </p>
        ) : (
          <div className="space-y-6">
            {moves.includes('offer') ? (
              <OfferForm
                licence={current}
                defaultStartsAt={isoToUtcInput(current.startsAt ?? now.toISOString())}
                defaultEndsAt={isoToUtcInput(
                  current.endsAt ?? new Date(now.getTime() + YEAR_MS).toISOString(),
                )}
                csrfField={<CsrfField />}
              />
            ) : null}
            {offerWaits ? (
              <p className="text-sm text-warning">
                Offer terms appears once the dataset is published again
                {dataset.ok ? ` — it is ${dataset.data.status}` : ''}.
              </p>
            ) : null}
            {ending.length > 0 ? (
              <EndLicenceForm
                licence={current}
                moves={ending as ('decline' | 'terminate')[]}
                csrfField={<CsrfField />}
              />
            ) : null}
          </div>
        )}
      </Panel>

      <Panel
        title="Billing"
        description="An export is invoiced once, a feed once per period it touches, at the agreed price. A failed invoice makes the licence past due until the business pays it by hand."
      >
        <div className="mb-3 flex items-center gap-3 text-sm">
          <Badge
            size="sm"
            mono
            tone={BILLING_STATUS_TONES[current.billingStatus]}
            data-testid="licence-billing-status"
          >
            {current.billingStatus}
          </Badge>
          <span className="text-foreground-muted">
            {current.billingStatus === 'past_due'
              ? 'No release is made until the failed invoice is paid.'
              : 'Nothing is owed and unpaid.'}
          </span>
        </div>
        <Facts items={[['Payer (next invoices)', person(current.payerUserId)]]} />
        {invoices.ok ? (
          <>
            <InvoiceTable invoices={invoices.data.items} showLicence={false} />
            <KeysetPager
              path={here}
              filter={{ releases: releasesAfter, downloads: downloadsAfter }}
              after={invoicesAfter === undefined ? undefined : 'set'}
              nextAfter={invoices.data.nextAfter}
              cursorName="invoices"
              label="Invoice pages"
            />
            <p className="pt-3 text-sm">
              <Link
                className="text-link underline underline-offset-2"
                href={`${INVOICES_PATH}?licenceId=${encodeURIComponent(current.id)}` as Route}
              >
                Open in the invoice list
              </Link>
            </p>
          </>
        ) : (
          <ReadNotice reason={invoices.reason} />
        )}
      </Panel>

      <Panel
        title="Releases"
        description="What was delivered, once per period: its k, consent basis, counts and checksum — never its rows."
      >
        {releases.ok ? (
          <>
            <DataTable
              caption="Releases, newest first"
              columns={[
                { key: 'period', header: 'Period', mono: true },
                { key: 'k', header: 'k', numeric: true },
                { key: 'basis', header: 'Basis', mono: true },
                { key: 'rows', header: 'Rows', numeric: true },
                { key: 'withheld', header: 'Cells withheld', numeric: true },
                { key: 'checksum', header: 'SHA-256', mono: true },
                { key: 'made', header: 'Made', mono: true },
              ]}
              rows={releases.data.items.map((release) => ({
                key: release.id,
                cells: {
                  period: release.period,
                  k: release.k,
                  basis: release.basis,
                  rows: release.rowCount,
                  withheld: release.suppressedCells,
                  checksum: release.checksum.slice(0, 16),
                  made: instantText(release.createdAt),
                },
              }))}
              empty="No release has been made."
            />
            <KeysetPager
              path={here}
              filter={{ downloads: downloadsAfter, invoices: invoicesAfter }}
              after={releasesAfter === undefined ? undefined : 'set'}
              nextAfter={releases.data.nextAfter}
              cursorName="releases"
              label="Release pages"
            />
          </>
        ) : (
          <ReadNotice reason={releases.reason} />
        )}
      </Panel>

      <Panel
        title="Download log"
        description="Every read of a release: who, which, in what format, when. Append-only."
      >
        {downloads.ok ? (
          <>
            <DataTable
              caption="Downloads, newest first"
              columns={[
                { key: 'when', header: 'When', mono: true },
                { key: 'who', header: 'Who' },
                { key: 'release', header: 'Release', mono: true },
                { key: 'format', header: 'Format', mono: true },
              ]}
              rows={downloads.data.items.map((download) => ({
                key: download.id,
                cells: {
                  when: instantText(download.downloadedAt),
                  who: download.userId === null ? 'Erased' : person(download.userId),
                  release: download.releaseId.slice(0, 8),
                  format: download.format,
                },
              }))}
              empty="Nobody has read a release."
            />
            <KeysetPager
              path={here}
              filter={{ releases: releasesAfter, invoices: invoicesAfter }}
              after={downloadsAfter === undefined ? undefined : 'set'}
              nextAfter={downloads.data.nextAfter}
              cursorName="downloads"
              label="Download pages"
            />
          </>
        ) : (
          <ReadNotice reason={downloads.reason} />
        )}
      </Panel>
    </>
  );
}
