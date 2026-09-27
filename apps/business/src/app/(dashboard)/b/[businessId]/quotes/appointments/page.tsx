/**
 * Appointments (P93b · feature map §21 row 5: "Appointment booking"), soonest
 * first.
 *
 * Each row's buttons are `appointmentDecisionsFor(status)` — the transition
 * table `AppointmentService.move` asks under its lock — and none is gated: a
 * request already made can always be answered, whatever the plan now says
 * (P80). Times are drawn in the **listing's** zone, because the slot was laid
 * in it (`appointmentSlots`) and "Tuesday 09:00" means the business's Tuesday.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { APPOINTMENT_STATUSES, type AppointmentStatus } from '@jeiger/contracts';
import { Badge, cn } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { Panel, ReadNotice } from '@/components/panel';
import { QuotesHeader } from '@/components/quotes/quotes-header';
import { AppointmentActions } from '@/components/quotes/row-actions';
import { PermissionRequired } from '@/components/section';
import { DataTable, pageSummary } from '@/components/table';
import { can } from '@/lib/membership';
import { QUOTES_PERMISSION, quotesLeadPath, quotesTabPath } from '@/lib/quotes-nav';
import {
  appointmentDecisionsFor,
  appointmentStatusOf,
  pageOffsetOf,
  QUOTES_PAGE_SIZE,
} from '@/lib/quotes-view';
import { businessDetail } from '@/lib/server/business';
import { membership } from '@/lib/server/memberships';
import { serviceAppointments } from '@/lib/server/quotes';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('quotes');
  return { title: t('appointments.heading') };
}

export default async function AppointmentsPage({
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

  const status = appointmentStatusOf(query['status']);
  const offset = pageOffsetOf(query['offset']);
  const [t, format, list, detail] = await Promise.all([
    getTranslations('quotes'),
    getFormatter(),
    serviceAppointments(businessId, { status, offset }),
    businessDetail(businessId),
  ]);
  const timeZone = (detail.ok ? detail.data.timezone : null) ?? 'UTC';
  const csrf = <CsrfField />;

  const href = (next: { status?: AppointmentStatus | undefined; offset?: number }): Route => {
    const search = new URLSearchParams();
    if (next.status !== undefined) search.set('status', next.status);
    if (next.offset !== undefined && next.offset > 0) search.set('offset', String(next.offset));
    const text = search.toString();
    return `${quotesTabPath(businessId, 'appointments')}${text.length === 0 ? '' : `?${text}`}` as Route;
  };

  return (
    <div className="flex flex-col gap-6">
      <QuotesHeader
        businessId={businessId}
        permissions={mine.permissions}
        active="appointments"
        done={query['done']}
      />

      <nav aria-label={t('appointments.filterLabel')}>
        <ul className="flex flex-wrap gap-2 text-sm">
          {[undefined, ...APPOINTMENT_STATUSES].map((value) => (
            <li key={value ?? 'all'}>
              <Link
                href={href({ status: value })}
                aria-current={value === status ? 'page' : undefined}
                className={cn(
                  'rounded-full border px-3 py-1',
                  value === status
                    ? 'border-primary text-foreground'
                    : 'border-border text-foreground-muted hover:text-foreground',
                )}
              >
                {value === undefined ? t('leads.all') : t(`appointmentStatuses.${value}`)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <Panel
        title={t('appointments.heading')}
        description={t('appointments.hint', { zone: timeZone })}
      >
        {list.ok ? (
          <div className="flex flex-col gap-3">
            <DataTable
              caption={t('appointments.heading')}
              empty={t('appointments.empty')}
              columns={[
                { key: 'when', header: t('appointments.when') },
                { key: 'status', header: t('leads.status') },
                { key: 'note', header: t('appointments.note') },
                { key: 'lead', header: t('appointments.lead') },
                { key: 'actions', header: '' },
              ]}
              rows={list.data.items.map((item) => ({
                key: item.id,
                cells: {
                  when: `${format.dateTime(new Date(item.startsAt), {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                    timeZone,
                  })} – ${format.dateTime(new Date(item.endsAt), { timeStyle: 'short', timeZone })}`,
                  status: (
                    <Badge
                      size="sm"
                      data-testid={`appointment-status-${item.id}`}
                      data-status={item.status}
                    >
                      {t(`appointmentStatuses.${item.status}`)}
                    </Badge>
                  ),
                  note: item.note ?? '—',
                  lead:
                    item.leadId === null ? (
                      '—'
                    ) : (
                      <Link
                        href={quotesLeadPath(businessId, item.leadId) as Route}
                        prefetch={false}
                        className="text-link underline underline-offset-2"
                      >
                        {t('appointments.openLead')}
                      </Link>
                    ),
                  actions: (
                    <AppointmentActions
                      businessId={businessId}
                      appointmentId={item.id}
                      offered={appointmentDecisionsFor(item.status)}
                      csrfField={csrf}
                    />
                  ),
                },
              }))}
            />
            {list.data.total === 0 ? null : (
              <div className="flex flex-wrap items-center gap-3 text-sm text-foreground-muted">
                <span>
                  {pageSummary(list.data.items.length, list.data.total, t('pager.appointments'))}
                </span>
                {offset > 0 ? (
                  <Link
                    href={href({ status, offset: offset - QUOTES_PAGE_SIZE })}
                    className="text-link underline"
                  >
                    {t('pager.previous')}
                  </Link>
                ) : null}
                {offset + list.data.items.length < list.data.total ? (
                  <Link
                    href={href({ status, offset: offset + QUOTES_PAGE_SIZE })}
                    className="text-link underline"
                  >
                    {t('pager.next')}
                  </Link>
                ) : null}
              </div>
            )}
          </div>
        ) : (
          <ReadNotice reason={list.reason} />
        )}
      </Panel>
    </div>
  );
}
