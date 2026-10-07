/**
 * Data Licensing ▸ Licences (TASK-106m · `MON-3`; ADR-165): every request and
 * licence, newest first, by status, dataset and business
 * (`GET /admin/data-licences`), keyset First/Next.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, formatMoney } from '@jeiger/ui';
import { DATA_LICENCE_STATUSES } from '@jeiger/contracts';

import { KeysetPager } from '@/components/certified-partners/keyset-pager';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { FilterSelect } from '@/components/partners/filter-select';
import { DataTable } from '@/components/table';
import { businessPath, instantText } from '@/lib/certified-partner-consoles';
import {
  BILLING_STATUS_TONES,
  DATA_LICENSING_PATH,
  INVOICES_PATH,
  LICENCES_PATH,
  LICENCE_STATUS_TONES,
  droppedIds,
  licenceFilterOf,
  licencePath,
} from '@/lib/data-licensing-consoles';
import { listLicences } from '@/lib/server/data-licensing';

export const metadata: Metadata = { title: 'Data licences' };

export default async function LicencesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const filter = licenceFilterOf(params);
  const dropped = droppedIds(params, ['datasetId', 'businessId']);
  const page = await listLicences(filter);

  return (
    <>
      <PageHeader
        title="Data licences"
        description="A business requests a dataset; JEIGER offers terms or declines; the business accepts or withdraws. An active licence receives a release per period until it expires or is terminated."
      />
      <p className="text-sm">
        <Link
          className="text-link underline underline-offset-2"
          href={DATA_LICENSING_PATH as Route}
        >
          Back to Data Licensing
        </Link>
        {' · '}
        <Link className="text-link underline underline-offset-2" href={INVOICES_PATH as Route}>
          Invoices
        </Link>
      </p>

      <Panel title="Filter">
        <form
          method="get"
          action={LICENCES_PATH}
          className="flex flex-wrap items-end gap-3"
          aria-label="Filter licences"
        >
          <FilterSelect
            id="filter-status"
            name="status"
            label="Status"
            value={filter.status}
            any="every status"
            options={DATA_LICENCE_STATUSES.map((status) => ({ value: status, label: status }))}
          />
          {(['datasetId', 'businessId'] as const).map((name) => (
            <div key={name} className="grid gap-1.5">
              <label htmlFor={`filter-${name}`} className="type-caption text-foreground-muted">
                {name === 'datasetId' ? 'Dataset id' : 'Business id'}
              </label>
              <input
                id={`filter-${name}`}
                name={name}
                defaultValue={filter[name] ?? ''}
                className="h-9 w-80 rounded-card border border-border bg-surface px-2 font-mono text-sm"
              />
            </div>
          ))}
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
        {dropped.length === 0 ? null : (
          <output className="mt-3 block text-sm text-warning">
            {dropped
              .map((name) => (name === 'datasetId' ? 'The dataset id' : 'The business id'))
              .join(' and ')}{' '}
            {dropped.length === 1 ? 'is' : 'are'} not an id, so{' '}
            {dropped.length === 1 ? 'it was' : 'they were'} left out of the filter.
          </output>
        )}
      </Panel>

      <Panel title="Licences" description="Newest first. GET /admin/data-licences.">
        {page.ok ? (
          <>
            <DataTable
              caption="Licences, newest first"
              columns={[
                { key: 'dataset', header: 'Dataset' },
                { key: 'business', header: 'Business', mono: true },
                { key: 'status', header: 'Status' },
                { key: 'billing', header: 'Billing' },
                { key: 'delivery', header: 'Delivery' },
                { key: 'price', header: 'Price', numeric: true },
                { key: 'requested', header: 'Requested', mono: true },
                { key: 'open', header: 'Licence' },
              ]}
              rows={page.data.items.map((licence) => ({
                key: licence.id,
                cells: {
                  dataset: licence.datasetTitle,
                  business: (
                    <Link
                      className="text-link underline underline-offset-2"
                      href={businessPath(licence.businessId) as Route}
                    >
                      {licence.businessId.slice(0, 8)}
                    </Link>
                  ),
                  status: (
                    <Badge size="sm" mono tone={LICENCE_STATUS_TONES[licence.status]}>
                      {licence.status}
                    </Badge>
                  ),
                  billing: (
                    <Badge
                      size="sm"
                      mono
                      tone={BILLING_STATUS_TONES[licence.billingStatus]}
                      data-testid={`licence-billing-${licence.id}`}
                    >
                      {licence.billingStatus}
                    </Badge>
                  ),
                  delivery:
                    licence.delivery === 'feed' ? `feed, ${licence.cadence ?? '—'}` : 'export',
                  price:
                    licence.priceMinor === null || licence.currency === null
                      ? '—'
                      : formatMoney(licence.priceMinor, licence.currency),
                  requested: instantText(licence.requestedAt),
                  open: (
                    <Link
                      className="text-link underline underline-offset-2"
                      href={licencePath(licence.id) as Route}
                    >
                      Open
                    </Link>
                  ),
                },
              }))}
              empty="No licence matches."
            />
            <KeysetPager
              path={LICENCES_PATH}
              filter={{
                status: filter.status,
                datasetId: filter.datasetId,
                businessId: filter.businessId,
              }}
              after={filter.after}
              nextAfter={page.data.nextAfter}
            />
          </>
        ) : (
          <ReadNotice reason={page.reason} />
        )}
      </Panel>
    </>
  );
}
