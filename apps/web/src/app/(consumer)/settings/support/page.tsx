/**
 * `/settings/support` — ask for help, and see what you asked (TASK-092i over
 * TASK-092g's `/me/support-requests`; feature map §39 "support-tier routing
 * (priority queue SLA)", §38; PRD §12 q824).
 *
 * ## What the member is told, and what they are not
 *
 * A request's **status** is theirs to read (open, being looked at, closed). An
 * agent answers out of band — by email or an existing conversation — because
 * §38's console has no reply channel (PRD §12 q824), so the page says that
 * rather than implying a thread will appear here. A **priority** request says
 * so, since the plan that bought it is the member's; a deadline is shown only
 * where the queue promises one (`support.response_sla_hours` ships unset,
 * q820), because "we aim to answer by …" with no configured promise would be a
 * promise nobody made.
 *
 * ## The switch stops new requests, never the list
 *
 * `support_requests` is asked in the service, on filing only (P82b), so this
 * page asks `/flags/evaluate` for itself to decide whether to draw the form
 * (P87e) — and always draws the list: somebody waiting on an answer is still
 * waiting when the feature is switched off for new requests. The flag decides
 * what to draw; the write decides what happens, and the form words its 403.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { Badge, Button, cardVariants, cn } from '@jeiger/ui';

import { glassNotice, glassPanel } from '@/lib/glass';
import { SupportRequestForm } from '@/components/settings/support-request-form';
import { csrfToken } from '@/lib/server/csrf';
import { myFlagsOf } from '@/lib/server/flags';
import { hasSessionCookie } from '@/lib/server/session';
import { mySupportRequests } from '@/lib/server/support';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.support');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function SupportPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [query, t, signedIn] = await Promise.all([
    searchParams,
    getTranslations('settings.support'),
    hasSessionCookie(),
  ]);
  if (!signedIn) redirect(`/login?next=${encodeURIComponent('/settings/support')}`);

  const [requests, flags, csrf, format] = await Promise.all([
    mySupportRequests(),
    myFlagsOf(['support_requests']),
    csrfToken(),
    getFormatter(),
  ]);

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="type-h1">{t('title')}</h1>
        <Button asChild variant="secondary" size="sm">
          <Link href="/settings">{t('backToSettings')}</Link>
        </Button>
      </div>

      {query['filed'] === '1' ? (
        <output className={glassNotice()} data-testid="support-filed">
          {t('filed')}
        </output>
      ) : null}

      <section
        aria-labelledby="support-new-heading"
        className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      >
        <h2 id="support-new-heading" className="type-h3">
          {t('newHeading')}
        </h2>
        <p className="type-body-sm text-foreground-muted">{t('intro')}</p>
        {flags.support_requests ? (
          <SupportRequestForm csrf={csrf} />
        ) : (
          <p className="type-body-sm" data-testid="support-closed">
            {t('closed')}
          </p>
        )}
      </section>

      <section aria-labelledby="support-list-heading" className="flex flex-col gap-3">
        <h2 id="support-list-heading" className="type-h3">
          {t('listHeading')}
        </h2>
        {requests === null ? (
          <p className="type-body-sm text-foreground-muted">{t('unreadable')}</p>
        ) : requests.length === 0 ? (
          <p className="type-body-sm text-foreground-muted">{t('none')}</p>
        ) : (
          <ul className="flex flex-col gap-3" aria-label={t('listHeading')}>
            {requests.map((request) => (
              <li
                key={request.id}
                className={cn(cardVariants({ variant: 'glass' }), 'flex flex-col gap-1 px-4 py-3')}
                data-testid="support-request"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="type-body-sm font-medium">{request.subject}</span>
                  <Badge size="sm">{t(`status.${request.status}`)}</Badge>
                  {request.tier === 'priority' ? (
                    <Badge size="sm" tone="uv">
                      {t('priority')}
                    </Badge>
                  ) : null}
                </div>
                <span className="type-caption text-foreground-muted">
                  {t('sent', {
                    when: format.dateTime(new Date(request.createdAt), {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                    }),
                  })}
                  {request.dueAt === null || request.status === 'closed'
                    ? null
                    : ` · ${t('due', {
                        when: format.dateTime(new Date(request.dueAt), {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        }),
                      })}`}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="type-caption text-foreground-muted">{t('howWeAnswer')}</p>
      </section>
    </div>
  );
}
