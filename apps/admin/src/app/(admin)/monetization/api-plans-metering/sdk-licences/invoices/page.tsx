/**
 * Every SDK licence's bills (TASK-107j · `MON-4`; P107d's
 * `GET /admin/sdk/invoices`, `permission.api.read`; ADR-173), by licence, kind
 * and status. Read only: a bill is raised by the run, declared and paid by the
 * licensee.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Button, Input } from '@jeiger/ui';
import { SDK_INVOICE_KINDS, SDK_INVOICE_STATUSES } from '@jeiger/contracts';

import { KeysetPager } from '@/components/certified-partners/keyset-pager';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { FilterSelect } from '@/components/partners/filter-select';
import { SdkInvoiceTable } from '@/components/sdk/invoice-table';
import {
  SDK_INVOICE_KIND_LABELS,
  SDK_INVOICE_STATUS_TEXT,
  SDK_INVOICES_PATH,
  SDK_LICENCES_PATH,
  droppedLicenceId,
  sdkInvoiceFilterOf,
} from '@/lib/sdk-licences';
import { listSdkInvoices } from '@/lib/server/sdk';

export const metadata: Metadata = { title: 'SDK bills' };

const LINK = 'text-link underline underline-offset-2';

export default async function SdkInvoicesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const filter = sdkInvoiceFilterOf(params);
  const invoices = await listSdkInvoices(filter);

  return (
    <>
      <PageHeader
        title="SDK bills"
        description="Every licence invoice and rev-share statement, newest first. A failed one has made its licence past due."
      />
      <p className="text-sm">
        <Link className={LINK} href={SDK_LICENCES_PATH as Route}>
          Back to SDK licences
        </Link>
      </p>

      <Panel title="Statuses">
        <ul className="list-disc space-y-1 pl-5 text-sm">
          {SDK_INVOICE_STATUSES.map((status) => (
            <li key={status}>
              <span className="font-mono">{status}</span> — {SDK_INVOICE_STATUS_TEXT[status]}
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title="Bills" description="GET /admin/sdk/invoices.">
        <form
          method="get"
          action={SDK_INVOICES_PATH}
          className="mb-4 flex flex-wrap items-end gap-3"
          aria-label="Filter bills"
        >
          <FilterSelect
            id="filter-kind"
            name="kind"
            label="Kind"
            value={filter.kind}
            any="every kind"
            options={SDK_INVOICE_KINDS.map((kind) => ({
              value: kind,
              label: SDK_INVOICE_KIND_LABELS[kind],
            }))}
          />
          <FilterSelect
            id="filter-status"
            name="status"
            label="Status"
            value={filter.status}
            any="every status"
            options={SDK_INVOICE_STATUSES.map((status) => ({ value: status, label: status }))}
          />
          <Input
            id="filter-licence"
            name="licenceId"
            label="Licence id"
            mono
            defaultValue={filter.licenceId}
          />
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
        {droppedLicenceId(params) ? (
          <output className="mb-3 block text-sm text-warning">
            That licence id could not be read, so every licence&rsquo;s bills are shown.
          </output>
        ) : null}
        {invoices.ok ? (
          <>
            <SdkInvoiceTable invoices={invoices.data.items} showLicence empty="No bill matches." />
            <KeysetPager
              path={SDK_INVOICES_PATH}
              filter={{ licenceId: filter.licenceId, kind: filter.kind, status: filter.status }}
              after={filter.after}
              nextAfter={invoices.data.nextAfter}
            />
          </>
        ) : (
          <ReadNotice reason={invoices.reason} />
        )}
      </Panel>
    </>
  );
}
