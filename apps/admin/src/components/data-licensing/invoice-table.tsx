/**
 * Data licence invoices as a table (TASK-106t · `MON-3`; P106j's
 * `AdminDataLicenceInvoice`, ADR-168): period, amount, status — with why a
 * failed one failed — the payer it was raised with, the ledger row in flight,
 * and when it was raised and paid. Drawn on a licence's page and on the
 * invoice list, which also names the licence and the business.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';
import type { AdminDataLicenceInvoice } from '@jeiger/contracts';

import { DataTable } from '@/components/table';
import { businessPath, instantText } from '@/lib/certified-partner-consoles';
import { INVOICE_STATUS_TONES, licencePath } from '@/lib/data-licensing-consoles';

function link(href: string, text: string): React.ReactNode {
  return (
    <Link className="font-mono text-link underline underline-offset-2" href={href as Route}>
      {text}
    </Link>
  );
}

export function InvoiceTable({
  invoices,
  showLicence,
}: {
  readonly invoices: readonly AdminDataLicenceInvoice[];
  /** The list across licences names each one's licence and business; a licence's page does not. */
  readonly showLicence: boolean;
}): React.JSX.Element {
  return (
    <DataTable
      caption="Invoices, newest first"
      columns={[
        ...(showLicence
          ? [
              { key: 'licence', header: 'Licence', mono: true },
              { key: 'business', header: 'Business', mono: true },
            ]
          : []),
        { key: 'period', header: 'Period', mono: true },
        { key: 'amount', header: 'Amount', numeric: true },
        { key: 'status', header: 'Status' },
        { key: 'attempts', header: 'Attempts', numeric: true },
        { key: 'payer', header: 'Payer', mono: true },
        { key: 'transaction', header: 'Transaction', mono: true },
        { key: 'raised', header: 'Raised', mono: true },
        { key: 'paid', header: 'Paid', mono: true },
      ]}
      rows={invoices.map((invoice) => ({
        key: invoice.id,
        cells: {
          licence: link(licencePath(invoice.licenceId), invoice.licenceId.slice(0, 8)),
          business: link(businessPath(invoice.businessId), invoice.businessId.slice(0, 8)),
          period: invoice.period,
          amount: formatMoney(invoice.amountMinor, invoice.currency),
          status: (
            <span className="flex flex-col gap-1">
              <Badge
                size="sm"
                mono
                tone={INVOICE_STATUS_TONES[invoice.status]}
                data-testid={`invoice-status-${invoice.id}`}
              >
                {invoice.status}
              </Badge>
              {invoice.status === 'failed' && invoice.lastError !== null ? (
                <span className="font-mono text-xs text-danger">{invoice.lastError}</span>
              ) : null}
            </span>
          ),
          attempts: invoice.attempts,
          payer:
            invoice.payerUserId === null
              ? '—'
              : link(
                  `/users/${encodeURIComponent(invoice.payerUserId)}`,
                  invoice.payerUserId.slice(0, 8),
                ),
          transaction: invoice.transactionId === null ? '—' : invoice.transactionId.slice(0, 8),
          raised: instantText(invoice.createdAt),
          paid: instantText(invoice.paidAt),
        },
      }))}
      empty="No invoice matches."
    />
  );
}
