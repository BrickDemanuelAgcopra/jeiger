/**
 * The AI Receptionist's call log (P99c · `AIP-1`; feature map §23 "message
 * taking", "lead qualification"; the API is P99a's): newest first, filtered by
 * outcome, paged by the start of the last call shown (`?before=`, the API's
 * keyset — so a call arriving while somebody reads never shifts a page).
 *
 * The caller's number is a `tel:` link, because a message is useless without
 * a number to call back; a withheld number, and one past retention, is a
 * sentence rather than a blank. The address bar is narrowed to the closed
 * outcome list (`callQueryOf`): anything else is no filter.
 *
 * This is the page the seeded `business.receptionist_message` copy names
 * ("AI Receptionist ▸ Calls"). The notice itself carries no deep link: a deep
 * link is a path the phone and the consumer web prefix with their own origin,
 * and neither serves the dashboard (q834, q901).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { RECEPTIONIST_OUTCOMES, type ReceptionistCallSummary } from '@jeiger/contracts';
import { Badge, cn } from '@jeiger/ui';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { ReceptionistTabs } from '@/components/receptionist/receptionist-tabs';
import { PermissionRequired } from '@/components/section';
import { DataTable, Dash } from '@/components/table';
import { can } from '@/lib/membership';
import {
  RECEPTIONIST_PERMISSION,
  callListHref,
  callPath,
  callQueryOf,
  telHref,
} from '@/lib/receptionist';
import { membership } from '@/lib/server/memberships';
import { receptionistCalls } from '@/lib/server/receptionist';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('receptionist');
  return { title: t('tabs.calls') };
}

export default async function ReceptionistCallsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, raw, t, format] = await Promise.all([
    params,
    searchParams,
    getTranslations('receptionist'),
    getFormatter(),
  ]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, RECEPTIONIST_PERMISSION)) {
    return <PermissionRequired permission={RECEPTIONIST_PERMISSION} />;
  }

  const query = callQueryOf(raw);
  const list = await receptionistCalls(businessId, query);

  const caller = (call: ReceptionistCallSummary): React.ReactNode => {
    const href = telHref(call.callerNumber);
    return (
      <div className="space-y-0.5">
        {href === null ? (
          <span className="text-foreground-muted">{t('calls.noNumber')}</span>
        ) : (
          <a href={href} className="text-link underline underline-offset-2">
            {call.callerNumber}
          </a>
        )}
        {call.callerName === null ? null : <p className="text-xs">{call.callerName}</p>}
        {call.blocked ? (
          <Badge size="sm" tone="danger">
            {t('calls.blocked')}
          </Badge>
        ) : null}
      </div>
    );
  };

  return (
    <>
      <PageHeader title={t('title')} description={t('calls.subtitle')} />
      <ReceptionistTabs businessId={businessId} active="calls" />

      <nav aria-label={t('calls.filterLabel')}>
        <ul className="flex flex-wrap gap-2 text-sm">
          {[undefined, ...RECEPTIONIST_OUTCOMES].map((value) => (
            <li key={value ?? 'all'}>
              <Link
                href={
                  callListHref(businessId, value === undefined ? {} : { outcome: value }) as Route
                }
                prefetch={false}
                aria-current={value === query.outcome ? 'page' : undefined}
                data-testid={`calls-filter-${value ?? 'all'}`}
                className={cn(
                  'rounded-full border px-3 py-1',
                  value === query.outcome
                    ? 'border-primary text-foreground'
                    : 'border-border text-foreground-muted hover:text-foreground',
                )}
              >
                {value === undefined ? t('calls.all') : t(`outcomes.${value}`)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <Panel title={t('calls.heading')} description={t('calls.hint')}>
        {!list.ok ? (
          <ReadNotice reason={list.reason} />
        ) : (
          <div className="flex flex-col gap-3" data-testid="receptionist-calls">
            <DataTable
              caption={t('calls.heading')}
              empty={query.outcome === undefined ? t('calls.empty') : t('calls.emptyFiltered')}
              columns={[
                { key: 'when', header: t('calls.when') },
                { key: 'caller', header: t('calls.caller') },
                { key: 'outcome', header: t('calls.outcome') },
                { key: 'duration', header: t('calls.duration') },
                { key: 'language', header: t('calls.language') },
                { key: 'open', header: t('calls.open') },
              ]}
              rows={list.data.calls.map((call) => ({
                key: call.id,
                cells: {
                  when: format.dateTime(new Date(call.startedAt), {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  }),
                  caller: caller(call),
                  outcome:
                    call.outcome === null ? (
                      <span className="text-foreground-muted">{t('calls.inProgress')}</span>
                    ) : (
                      <Badge
                        size="sm"
                        data-testid={`call-outcome-${call.id}`}
                        data-outcome={call.outcome}
                      >
                        {t(`outcomes.${call.outcome}`)}
                      </Badge>
                    ),
                  duration:
                    call.durationSeconds === null ? (
                      <Dash />
                    ) : (
                      t('calls.seconds', {
                        minutes: Math.floor(call.durationSeconds / 60),
                        seconds: call.durationSeconds % 60,
                      })
                    ),
                  language: call.language,
                  open: (
                    <Link
                      href={callPath(businessId, call.id) as Route}
                      prefetch={false}
                      className="text-link underline underline-offset-2"
                      data-testid={`call-link-${call.id}`}
                    >
                      {call.hasMessage ? t('calls.readMessage') : t('calls.view')}
                    </Link>
                  ),
                },
              }))}
            />
            <div className="flex flex-wrap gap-3 text-sm">
              {query.before === undefined ? null : (
                <Link
                  href={callListHref(businessId, { ...query, before: undefined }) as Route}
                  prefetch={false}
                  className="text-link underline underline-offset-2"
                >
                  {t('calls.newest')}
                </Link>
              )}
              {list.data.next === null ? null : (
                <Link
                  href={callListHref(businessId, { ...query, before: list.data.next }) as Route}
                  prefetch={false}
                  className="text-link underline underline-offset-2"
                  data-testid="calls-older"
                >
                  {t('calls.older')}
                </Link>
              )}
            </div>
          </div>
        )}
      </Panel>
    </>
  );
}
