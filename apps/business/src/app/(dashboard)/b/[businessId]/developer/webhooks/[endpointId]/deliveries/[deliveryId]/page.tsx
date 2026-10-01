/**
 * One webhook delivery (P93c; P91c): the document that was sent — so an
 * integrator can compare it with what arrived — every attempt, and sending it
 * again.
 *
 * Redeliver is drawn by `canRedeliver`: a delivery still `pending` has a
 * retry already scheduled, and a disabled endpoint would send nothing — the
 * service's `wrong_state` rule, read the other way round.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';

import { redeliverWebhook } from '@/actions/developer.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { CsrfField } from '@/components/csrf-field';
import { DeveloperHeader } from '@/components/developer/developer-header';
import { Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { Dash, DataTable } from '@/components/table';
import { DEVELOPER_PERMISSION, businessDeveloper, developerWebhookPath } from '@/lib/developer-nav';
import { canRedeliver, formatInstant } from '@/lib/developer-view';
import { can } from '@/lib/membership';
import { webhook, webhookDelivery } from '@/lib/server/developer';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('developer');
  return { title: t('deliveries.one') };
}

export default async function DeveloperDeliveryPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; endpointId: string; deliveryId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, endpointId, deliveryId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, DEVELOPER_PERMISSION)) {
    return <PermissionRequired permission={DEVELOPER_PERMISSION} />;
  }

  const [t, locale, endpoint, detail] = await Promise.all([
    getTranslations('developer'),
    getLocale(),
    webhook(businessId, endpointId),
    webhookDelivery(businessId, endpointId, deliveryId),
  ]);
  if (!detail.ok && detail.reason === 'not_found') notFound();

  return (
    <div className="flex flex-col gap-6">
      <DeveloperHeader
        owner={businessDeveloper(businessId)}
        permissions={mine.permissions}
        active="webhooks"
        done={query['done']}
      />
      <p className="text-sm">
        <Link
          href={developerWebhookPath(businessId, endpointId) as Route}
          className="text-link underline underline-offset-2"
        >
          {endpoint.ok ? endpoint.data.url : t('webhooks.one')}
        </Link>
      </p>

      {!detail.ok ? (
        <ReadNotice reason={detail.reason} />
      ) : (
        <>
          <Panel
            title={t('deliveries.one')}
            description={detail.data.delivery.topic}
            actions={
              <Badge
                size="sm"
                data-testid="delivery-status"
                data-status={detail.data.delivery.status}
              >
                {t(`deliveryStatuses.${detail.data.delivery.status}`)}
              </Badge>
            }
          >
            <div className="flex flex-col gap-4">
              <dl className="grid gap-3 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-foreground-muted">{t('deliveries.created')}</dt>
                  <dd>{formatInstant(detail.data.delivery.createdAt, locale)}</dd>
                </div>
                <div>
                  <dt className="text-foreground-muted">{t('deliveries.next')}</dt>
                  <dd>
                    {detail.data.delivery.nextAttemptAt === null ? (
                      <Dash />
                    ) : (
                      formatInstant(detail.data.delivery.nextAttemptAt, locale)
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-foreground-muted">{t('deliveries.id')}</dt>
                  <dd className="font-mono text-xs break-all">{detail.data.delivery.id}</dd>
                </div>
              </dl>
              {endpoint.ok && canRedeliver(detail.data.delivery, endpoint.data) ? (
                <ActionForm
                  action={redeliverWebhook}
                  csrfField={<CsrfField />}
                  hidden={{ businessId, endpointId, deliveryId }}
                >
                  <Submit size="sm" variant="secondary" data-testid="delivery-redeliver">
                    {t('deliveries.redeliver')}
                  </Submit>
                </ActionForm>
              ) : (
                <p className="text-sm text-foreground-muted" data-testid="delivery-no-redeliver">
                  {detail.data.delivery.status === 'pending'
                    ? t('deliveries.stillPending')
                    : t('deliveries.endpointOff')}
                </p>
              )}
            </div>
          </Panel>

          <Panel title={t('deliveries.payload')} description={t('deliveries.payloadHint')}>
            <pre className="overflow-x-auto rounded-md border border-border bg-surface-muted p-3 font-mono text-xs">
              {JSON.stringify(detail.data.payload, null, 2)}
            </pre>
          </Panel>

          <Panel title={t('deliveries.attemptsHeading')}>
            <DataTable
              caption={t('deliveries.attemptsHeading')}
              empty={t('deliveries.noAttempts')}
              columns={[
                { key: 'attempt', header: '#', numeric: true },
                { key: 'at', header: t('deliveries.at') },
                { key: 'answer', header: t('deliveries.lastResponse'), mono: true },
                { key: 'duration', header: t('deliveries.duration'), numeric: true },
              ]}
              rows={detail.data.attempts.map((attempt) => ({
                key: String(attempt.attempt),
                cells: {
                  attempt: String(attempt.attempt),
                  at: formatInstant(attempt.attemptedAt, locale),
                  answer:
                    attempt.statusCode !== null ? (
                      String(attempt.statusCode)
                    ) : attempt.errorCode !== null ? (
                      attempt.errorCode
                    ) : (
                      <Dash />
                    ),
                  duration: t('deliveries.ms', { ms: attempt.durationMs }),
                },
              }))}
            />
          </Panel>
        </>
      )}
    </div>
  );
}
