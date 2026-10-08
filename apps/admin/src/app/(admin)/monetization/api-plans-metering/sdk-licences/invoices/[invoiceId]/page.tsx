/**
 * One SDK bill (TASK-107j · `MON-4`; P107d's `GET /admin/sdk/invoices/:id`,
 * `permission.api.read`; ADR-173): who it is to, who pays, what priced it and
 * the ledger row in flight. Read only — there is nothing for staff to press: a
 * failed bill is paid by hand by the licensee's member, and a refund is the
 * finance console's.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';
import { IdSchema } from '@jeiger/contracts';

import { Facts, Key } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { sdkAmountText } from '@/components/sdk/invoice-table';
import { businessPath, instantText } from '@/lib/certified-partner-consoles';
import { partnerPath } from '@/lib/partner-consoles';
import {
  SDK_INVOICE_KIND_LABELS,
  SDK_INVOICE_STATUS_TEXT,
  SDK_INVOICE_STATUS_TONES,
  SDK_INVOICES_PATH,
  sdkInvoiceBaseText,
  sdkInvoiceErrorText,
  sdkLicencePath,
} from '@/lib/sdk-licences';
import { getSdkInvoice } from '@/lib/server/sdk';

export const metadata: Metadata = { title: 'SDK bill' };

const LINK = 'text-link underline underline-offset-2';

export default async function SdkInvoicePage({
  params,
}: {
  readonly params: Promise<{ readonly invoiceId: string }>;
}): Promise<React.JSX.Element> {
  const invoiceId = decodeURIComponent((await params).invoiceId);
  const back = (
    <p className="text-sm">
      <Link className={LINK} href={SDK_INVOICES_PATH as Route}>
        Back to SDK bills
      </Link>
    </p>
  );
  if (!IdSchema.safeParse(invoiceId).success) {
    return (
      <>
        <PageHeader title="SDK bill" />
        <EmptyNotice>That is not a bill id.</EmptyNotice>
        {back}
      </>
    );
  }
  const invoice = await getSdkInvoice(invoiceId);
  if (!invoice.ok) {
    return (
      <>
        <PageHeader title="SDK bill" />
        {invoice.reason === 'not_found' ? (
          <EmptyNotice>No SDK bill has that id.</EmptyNotice>
        ) : (
          <ReadNotice reason={invoice.reason} />
        )}
        {back}
      </>
    );
  }
  const bill = invoice.data;

  return (
    <>
      <PageHeader
        title={`${SDK_INVOICE_KIND_LABELS[bill.kind]} · ${bill.month}`}
        description={SDK_INVOICE_STATUS_TEXT[bill.status]}
      />
      {back}
      <Panel title="Bill">
        <div className="mb-3">
          <Badge
            size="sm"
            mono
            tone={SDK_INVOICE_STATUS_TONES[bill.status]}
            data-testid="sdk-bill-status"
          >
            {bill.status}
          </Badge>
        </div>
        <Facts
          items={[
            ['Bill id', bill.id],
            [
              'Licence',
              <Link
                key="licence"
                className={`font-mono ${LINK}`}
                href={sdkLicencePath(bill.licenceId) as Route}
              >
                {bill.licenceId}
              </Link>,
            ],
            [
              'Licensee partner',
              <Link
                key="partner"
                className={`font-mono ${LINK}`}
                href={partnerPath(bill.partnerId) as Route}
              >
                {bill.partnerId}
              </Link>,
            ],
            [
              'Licensee business',
              <Link
                key="business"
                className={`font-mono ${LINK}`}
                href={businessPath(bill.businessId) as Route}
              >
                {bill.businessId}
              </Link>,
            ],
            ['Month (UTC)', bill.month],
            ['Priced on', sdkInvoiceBaseText(bill)],
            [
              'Declared gross',
              bill.grossMinor === null || bill.currency === null
                ? '—'
                : formatMoney(bill.grossMinor, bill.currency),
            ],
            [
              'Amount',
              <span key="amount" data-testid="sdk-bill-amount">
                {sdkAmountText(bill)}
              </span>,
            ],
            ['Fee row', bill.feeScheduleId ?? 'none — no row priced it'],
            ['Payer', bill.payerUserId ?? 'nobody has taken the bills on'],
            ['Declared by', bill.kind === 'rev_share' ? (bill.declaredBy ?? 'erased') : '—'],
            ['Ledger row', bill.transactionId ?? '—'],
            ['Charge attempts', String(bill.attempts)],
            ['Last failure', sdkInvoiceErrorText(bill.lastError)],
            ['Raised', instantText(bill.createdAt)],
            ['Paid', instantText(bill.paidAt)],
          ]}
        />
      </Panel>
      <Panel title="Who acts on it">
        <p className="text-sm text-foreground-muted">
          Nothing here is staff&rsquo;s to press. A failed bill is paid by hand by the
          licensee&rsquo;s payer from its business dashboard, which puts the licence back to{' '}
          <Key>current</Key>; a second payment is refunded by the run, and any other refund is the
          finance console&rsquo;s.
        </p>
      </Panel>
    </>
  );
}
