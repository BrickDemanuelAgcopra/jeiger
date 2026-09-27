/**
 * One table for Leads and Quotes (`SVC-1`; P95 · TASK-095).
 *
 * The two screens read the same route and differ by a status preset and by
 * which columns matter, so they share one table and the quote column is always
 * there — a dash where the business answered without quoting.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';
import type { ServiceLead } from '@jeiger/contracts';

import { DataTable, Dash } from '@/components/table';
import { quotePriceText } from '@/lib/services-consoles';

export function LeadTable({
  leads,
  caption,
  empty,
}: {
  readonly leads: readonly ServiceLead[];
  readonly caption: string;
  readonly empty: string;
}): React.JSX.Element {
  return (
    <DataTable
      caption={caption}
      empty={empty}
      columns={[
        { key: 'project', header: 'Project' },
        { key: 'business', header: 'Business', mono: true },
        { key: 'source', header: 'How', mono: true },
        { key: 'status', header: 'Status' },
        { key: 'quote', header: 'Quote', numeric: true },
        { key: 'validUntil', header: 'Valid until', mono: true },
        { key: 'responded', header: 'First response', mono: true },
      ]}
      rows={leads.map((lead) => ({
        key: lead.id,
        cells: {
          project: (
            <Link
              href={`/services-marketplace/projects/${lead.project.id}` as Route}
              className="text-link underline underline-offset-2"
            >
              {lead.project.title}
            </Link>
          ),
          business: lead.businessId,
          source: lead.source,
          status: (
            <Badge mono size="sm">
              {lead.status}
            </Badge>
          ),
          quote:
            lead.quote === null ? (
              <Dash />
            ) : (
              <span className="flex flex-col items-end">
                <span>{quotePriceText(lead.quote, formatMoney)}</span>
                {lead.quote.expired ? <span className="text-xs text-warning">expired</span> : null}
              </span>
            ),
          validUntil: lead.quote?.validUntil?.slice(0, 10) ?? <Dash />,
          responded: lead.firstResponseAt?.slice(0, 16).replace('T', ' ') ?? <Dash />,
        },
      }))}
    />
  );
}
