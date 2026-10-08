/**
 * SDK bills as one table (TASK-107j · `MON-4`; ADR-173), drawn by a licence's
 * page and by the cross-licence list — the latter with the licence column
 * (`showLicence`), the TASK-106t `InvoiceTable` rule. Read only: a bill is
 * raised by the run, declared and paid by the licensee.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';
import type { AdminSdkInvoice } from '@jeiger/contracts';

import { DataTable } from '@/components/table';
import {
  SDK_INVOICE_KIND_LABELS,
  SDK_INVOICE_STATUS_TONES,
  sdkInvoiceErrorText,
  sdkInvoicePath,
  sdkLicencePath,
} from '@/lib/sdk-licences';

const LINK = 'text-link underline underline-offset-2';

/** An amount, or the words for a bill no row priced. */
export function sdkAmountText(invoice: Pick<AdminSdkInvoice, 'amountMinor' | 'currency'>): string {
  return invoice.currency === null
    ? 'unpriced'
    : formatMoney(invoice.amountMinor, invoice.currency);
}

export function SdkInvoiceTable({
  invoices,
  showLicence = false,
  empty,
}: {
  readonly invoices: readonly AdminSdkInvoice[];
  readonly showLicence?: boolean;
  readonly empty: string;
}): React.JSX.Element {
  return (
    <DataTable
      caption="SDK bills, newest first"
      empty={empty}
      columns={[
        { key: 'month', header: 'Month', mono: true },
        { key: 'kind', header: 'Bill' },
        ...(showLicence ? [{ key: 'licence', header: 'Licence', mono: true }] : []),
        { key: 'base', header: 'Priced on', numeric: true },
        { key: 'amount', header: 'Amount', numeric: true },
        { key: 'status', header: 'Status' },
        { key: 'error', header: 'Last failure' },
        { key: 'open', header: 'Bill' },
      ]}
      rows={invoices.map((invoice) => ({
        key: invoice.id,
        cells: {
          month: invoice.month,
          kind: SDK_INVOICE_KIND_LABELS[invoice.kind],
          licence: (
            <Link className={LINK} href={sdkLicencePath(invoice.licenceId) as Route}>
              {invoice.licenceId.slice(0, 8)}
            </Link>
          ),
          base:
            invoice.kind === 'licence'
              ? `${(invoice.calls ?? 0).toLocaleString('en-GB')} calls`
              : invoice.grossMinor === null || invoice.currency === null
                ? '—'
                : `${formatMoney(invoice.grossMinor, invoice.currency)} gross`,
          amount: sdkAmountText(invoice),
          status: (
            <Badge
              size="sm"
              mono
              tone={SDK_INVOICE_STATUS_TONES[invoice.status]}
              data-testid={`sdk-invoice-status-${invoice.id}`}
            >
              {invoice.status}
            </Badge>
          ),
          error: <span className="text-xs">{sdkInvoiceErrorText(invoice.lastError)}</span>,
          open: (
            <Link className={LINK} href={sdkInvoicePath(invoice.id) as Route}>
              Open
            </Link>
          ),
        },
      }))}
    />
  );
}
