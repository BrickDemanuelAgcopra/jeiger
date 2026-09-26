/**
 * The public API's invoices and abuse findings, as read-only tables (P91b's
 * `GET /admin/api/{invoices,detections}`; P91d · TASK-091d; ADR-119).
 *
 * Neither carries a verb. An invoice is charged, and paid by hand, by the
 * business; a finding is a Trust & Safety case whose actions are a
 * moderator's. The finding links to its case, or says it is recorded and not
 * filed (`caseId: null`) — which is a finding whose filing failed, not a
 * finding nobody needs to look at.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';
import type { ApiAbuseDetectionPage, ApiInvoicePage } from '@jeiger/contracts';

import { ReadNotice } from '@/components/panel';
import { DataTable, pageSummary } from '@/components/table';
import { applicationPath } from '@/lib/api-plans';
import type { ReadResult } from '@/lib/server/read';

export function InvoicesTable({
  invoices,
}: {
  readonly invoices: ReadResult<ApiInvoicePage>;
}): React.JSX.Element {
  if (!invoices.ok) return <ReadNotice reason={invoices.reason} />;
  return (
    <div className="space-y-2">
      <p className="text-sm text-foreground-muted">
        {pageSummary(invoices.data.items.length, invoices.data.total, 'invoices')}
      </p>
      <DataTable
        caption="Public API invoices: the month, the application, what was charged and where it stands."
        empty="No invoice has been raised."
        columns={[
          { key: 'month', header: 'Month', mono: true },
          { key: 'application', header: 'Application', mono: true },
          { key: 'tier', header: 'Tier price', numeric: true },
          { key: 'overage', header: 'Overage', numeric: true },
          { key: 'total', header: 'Total', numeric: true },
          { key: 'status', header: 'Status' },
          { key: 'attempts', header: 'Attempts', numeric: true },
        ]}
        rows={invoices.data.items.map((invoice) => ({
          key: invoice.id,
          cells: {
            month: invoice.month,
            application: (
              <Link
                href={applicationPath(invoice.applicationId) as Route}
                className="underline underline-offset-4"
              >
                {invoice.applicationId.slice(0, 8)}
              </Link>
            ),
            tier: formatMoney(invoice.planPriceMinor, invoice.currency),
            overage: `${invoice.overageCalls.toLocaleString('en-GB')} · ${formatMoney(invoice.overageAmountMinor, invoice.currency)}`,
            total: formatMoney(invoice.amountMinor, invoice.currency),
            status: (
              <span className="flex flex-col">
                <Badge
                  mono
                  size="sm"
                  tone={
                    invoice.status === 'failed'
                      ? 'danger'
                      : invoice.status === 'paid'
                        ? 'success'
                        : 'neutral'
                  }
                >
                  {invoice.status}
                </Badge>
                {invoice.lastError === null ? null : (
                  <span className="font-mono text-xs text-foreground-muted">
                    {invoice.lastError}
                  </span>
                )}
              </span>
            ),
            attempts: String(invoice.attempts),
          },
        }))}
      />
    </div>
  );
}

export function DetectionsTable({
  detections,
}: {
  readonly detections: ReadResult<ApiAbuseDetectionPage>;
}): React.JSX.Element {
  if (!detections.ok) return <ReadNotice reason={detections.reason} />;
  return (
    <div className="space-y-2">
      <p className="text-sm text-foreground-muted">
        {pageSummary(detections.data.items.length, detections.data.total, 'findings')}
      </p>
      <DataTable
        caption="Burst and scrape findings: the day, the application, what was counted against which threshold, and the case."
        empty="Nothing has been found. With public_api.abuse_thresholds unset, nothing is being looked for."
        columns={[
          { key: 'day', header: 'Day', mono: true },
          { key: 'application', header: 'Application', mono: true },
          { key: 'kind', header: 'Detector' },
          { key: 'observed', header: 'Counted', numeric: true },
          { key: 'threshold', header: 'Threshold then', numeric: true },
          { key: 'case', header: 'Case' },
        ]}
        rows={detections.data.items.map((finding) => ({
          key: finding.id,
          cells: {
            day: finding.day,
            application: (
              <Link
                href={applicationPath(finding.applicationId) as Route}
                className="underline underline-offset-4"
              >
                {finding.applicationId.slice(0, 8)}
              </Link>
            ),
            kind: finding.kind,
            observed: finding.observed.toLocaleString('en-GB'),
            threshold: finding.threshold.toLocaleString('en-GB'),
            case:
              finding.caseId === null ? (
                <span className="text-warning">recorded, not filed</span>
              ) : (
                <Link
                  href={`/trust-safety/moderation-queue/${finding.caseId}` as Route}
                  className="underline underline-offset-4"
                >
                  open the case
                </Link>
              ),
          },
        }))}
      />
    </div>
  );
}
