/**
 * The Quotes console's landing page: this business's leads, newest first
 * (P93b · `SVC-1`; feature map §21 row 3, §24 "leads and quote requests").
 *
 * ## Listing a lead does not open it
 *
 * `GET …/services/leads` marks nothing; `GET …/leads/:leadId` marks a `new`
 * lead `viewed`, which is what the consumer's comparison and the response
 * figures read as "somebody at the business looked". So each row links to the
 * lead's page with **prefetching off** — a list that prefetched its rows would
 * mark every lead on screen viewed by being scrolled past.
 *
 * ## What a business is told about a project, and what it is not
 *
 * The row carries the project's title, category, timing, budget and the
 * location **label** the consumer wrote; the coordinates never leave the API
 * for a business (`toLead`, PRD §12 q522), and nor does the person.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { SERVICE_LEAD_STATUSES, type ServiceLead, type ServiceLeadStatus } from '@jeiger/contracts';
import { Badge, cn } from '@jeiger/ui';

import { Panel, ReadNotice } from '@/components/panel';
import { QuotesHeader } from '@/components/quotes/quotes-header';
import { PermissionRequired } from '@/components/section';
import { DataTable, pageSummary } from '@/components/table';
import { can } from '@/lib/membership';
import { QUOTES_PERMISSION, quotesLeadPath, quotesTabPath } from '@/lib/quotes-nav';
import { leadStatusOf, pageOffsetOf, QUOTES_PAGE_SIZE } from '@/lib/quotes-view';
import { membership } from '@/lib/server/memberships';
import { serviceLeads } from '@/lib/server/quotes';
import { businessCategories } from '@/lib/server/taxonomy';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('quotes');
  return { title: t('title') };
}

export default async function QuotesPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, QUOTES_PERMISSION)) return <PermissionRequired permission={QUOTES_PERMISSION} />;

  const status = leadStatusOf(query['status']);
  const offset = pageOffsetOf(query['offset']);
  const [t, format, list, categories] = await Promise.all([
    getTranslations('quotes'),
    getFormatter(),
    serviceLeads(businessId, { status, offset }),
    businessCategories(),
  ]);
  const names = new Map(
    (categories.ok ? categories.data : []).map((category) => [category.id, category.name]),
  );

  const href = (next: { status?: ServiceLeadStatus | undefined; offset?: number }): Route => {
    const search = new URLSearchParams();
    if (next.status !== undefined) search.set('status', next.status);
    if (next.offset !== undefined && next.offset > 0) search.set('offset', String(next.offset));
    const text = search.toString();
    return `${quotesTabPath(businessId, '')}${text.length === 0 ? '' : `?${text}`}` as Route;
  };

  return (
    <div className="flex flex-col gap-6">
      <QuotesHeader
        businessId={businessId}
        permissions={mine.permissions}
        active=""
        done={query['done']}
      />

      <nav aria-label={t('leads.filterLabel')}>
        <ul className="flex flex-wrap gap-2 text-sm">
          {[undefined, ...SERVICE_LEAD_STATUSES].map((value) => (
            <li key={value ?? 'all'}>
              <Link
                href={href({ status: value })}
                aria-current={value === status ? 'page' : undefined}
                data-testid={`leads-filter-${value ?? 'all'}`}
                className={cn(
                  'rounded-full border px-3 py-1',
                  value === status
                    ? 'border-primary text-foreground'
                    : 'border-border text-foreground-muted hover:text-foreground',
                )}
              >
                {value === undefined ? t('leads.all') : t(`statuses.${value}`)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <Panel title={t('leads.heading')} description={t('leads.hint')}>
        {list.ok ? (
          <div className="flex flex-col gap-3">
            <DataTable
              caption={t('leads.heading')}
              empty={status === undefined ? t('leads.empty') : t('leads.emptyFiltered')}
              columns={[
                { key: 'project', header: t('leads.project') },
                { key: 'category', header: t('leads.category') },
                { key: 'where', header: t('leads.where') },
                { key: 'source', header: t('leads.source') },
                { key: 'status', header: t('leads.status') },
                { key: 'delivered', header: t('leads.delivered') },
              ]}
              rows={list.data.items.map((lead: ServiceLead) => ({
                key: lead.id,
                cells: {
                  project: (
                    <Link
                      href={quotesLeadPath(businessId, lead.id) as Route}
                      prefetch={false}
                      className="text-link underline underline-offset-2"
                      data-testid={`lead-link-${lead.id}`}
                    >
                      {lead.project.title}
                    </Link>
                  ),
                  category: names.get(lead.project.categoryId) ?? '—',
                  where: lead.project.locationLabel,
                  source: t(`sources.${lead.source}`),
                  status: (
                    <Badge
                      size="sm"
                      data-testid={`lead-status-${lead.id}`}
                      data-status={lead.status}
                    >
                      {t(`statuses.${lead.status}`)}
                    </Badge>
                  ),
                  delivered: format.dateTime(new Date(lead.deliveredAt), {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  }),
                },
              }))}
            />
            <Pager
              offset={offset}
              shown={list.data.items.length}
              total={list.data.total}
              previous={href({ status, offset: offset - QUOTES_PAGE_SIZE })}
              next={href({ status, offset: offset + QUOTES_PAGE_SIZE })}
              labels={{ previous: t('pager.previous'), next: t('pager.next') }}
              noun={t('pager.noun')}
            />
          </div>
        ) : (
          <ReadNotice reason={list.reason} />
        )}
      </Panel>
    </div>
  );
}

function Pager({
  offset,
  shown,
  total,
  previous,
  next,
  labels,
  noun,
}: {
  readonly offset: number;
  readonly shown: number;
  readonly total: number;
  readonly previous: Route;
  readonly next: Route;
  readonly labels: { readonly previous: string; readonly next: string };
  readonly noun: string;
}): React.JSX.Element | null {
  if (total === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm text-foreground-muted">
      <span>{pageSummary(shown, total, noun)}</span>
      {offset > 0 ? (
        <Link href={previous} className="text-link underline underline-offset-2">
          {labels.previous}
        </Link>
      ) : null}
      {offset + shown < total ? (
        <Link href={next} className="text-link underline underline-offset-2">
          {labels.next}
        </Link>
      ) : null}
    </div>
  );
}
