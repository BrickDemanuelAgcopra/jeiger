/**
 * Data Licensing ▸ Invoices (TASK-106t · `MON-3`; P106j's
 * `GET /admin/data-licence-invoices`, ADR-168; PRD §12 q1164): every
 * licence's invoices, newest first, by status, licence and business, keyset
 * First/Next. Read-only: the business pays a failed invoice from its
 * dashboard, and nothing here charges, pays or waives one (q1162).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Button } from '@jeiger/ui';
import { DATA_LICENCE_INVOICE_STATUSES } from '@jeiger/contracts';

import { KeysetPager } from '@/components/certified-partners/keyset-pager';
import { InvoiceTable } from '@/components/data-licensing/invoice-table';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { FilterSelect } from '@/components/partners/filter-select';
import {
  DATA_LICENSING_PATH,
  INVOICES_PATH,
  INVOICE_STATUS_TEXT,
  droppedIds,
  invoiceFilterOf,
} from '@/lib/data-licensing-consoles';
import { listInvoices } from '@/lib/server/data-licensing';

export const metadata: Metadata = { title: 'Data licence invoices' };

const ID_FILTERS = [
  { name: 'licenceId', label: 'Licence id', said: 'The licence id' },
  { name: 'businessId', label: 'Business id', said: 'The business id' },
] as const;

export default async function InvoicesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const filter = invoiceFilterOf(params);
  const dropped = droppedIds(
    params,
    ID_FILTERS.map((entry) => entry.name),
  );
  const page = await listInvoices(filter);

  return (
    <>
      <PageHeader
        title="Data licence invoices"
        description="An export is invoiced once and a feed once per week or month its term touches, at the agreed price, charged to the payer's saved card. A failed invoice makes its licence past due: nothing is released until the business pays it by hand."
      />
      <p className="text-sm">
        <Link
          className="text-link underline underline-offset-2"
          href={DATA_LICENSING_PATH as Route}
        >
          Back to Data Licensing
        </Link>
      </p>

      <Panel title="Filter">
        <form
          method="get"
          action={INVOICES_PATH}
          className="flex flex-wrap items-end gap-3"
          aria-label="Filter invoices"
        >
          <FilterSelect
            id="filter-status"
            name="status"
            label="Status"
            value={filter.status}
            any="every status"
            options={DATA_LICENCE_INVOICE_STATUSES.map((status) => ({
              value: status,
              label: status,
            }))}
          />
          {ID_FILTERS.map(({ name, label }) => (
            <div key={name} className="grid gap-1.5">
              <label htmlFor={`filter-${name}`} className="type-caption text-foreground-muted">
                {label}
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
              .map((name) => ID_FILTERS.find((entry) => entry.name === name)?.said ?? name)
              .join(' and ')}{' '}
            {dropped.length === 1 ? 'is' : 'are'} not an id, so{' '}
            {dropped.length === 1 ? 'it was' : 'they were'} left out of the filter.
          </output>
        )}
        <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          {DATA_LICENCE_INVOICE_STATUSES.map((status) => (
            <div key={status} className="contents">
              <dt className="font-mono">{status}</dt>
              <dd className="text-foreground-muted">{INVOICE_STATUS_TEXT[status]}</dd>
            </div>
          ))}
        </dl>
      </Panel>

      <Panel title="Invoices" description="Newest first. GET /admin/data-licence-invoices.">
        {page.ok ? (
          <>
            <InvoiceTable invoices={page.data.items} showLicence />
            <KeysetPager
              path={INVOICES_PATH}
              filter={{
                status: filter.status,
                licenceId: filter.licenceId,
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
