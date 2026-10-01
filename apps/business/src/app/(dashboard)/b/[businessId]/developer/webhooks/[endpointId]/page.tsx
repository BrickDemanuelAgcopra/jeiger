/**
 * One webhook endpoint (P93c; P91c): its settings, switching it on and off,
 * rotating its signing secret, deleting it, and what was sent to it.
 *
 * None of these is gated by `outbound_webhooks` — the service asks the flag
 * at the create alone, so a switch turned off stops new endpoints and never
 * strands one somebody's integration depends on.
 *
 * The deliveries are newest first, filtered by `?status=` and paged by the
 * API's opaque `?cursor=` (both read against closed shapes here).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, cn } from '@jeiger/ui';
import { WEBHOOK_DELIVERY_STATUSES } from '@jeiger/contracts';

import { deleteWebhook, updateWebhook } from '@/actions/developer.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { CsrfField } from '@/components/csrf-field';
import { DeveloperHeader } from '@/components/developer/developer-header';
import { RotateSecret } from '@/components/developer/rotate-secret';
import { WebhookForm } from '@/components/developer/webhook-form';
import { Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { Dash, DataTable } from '@/components/table';
import {
  DEVELOPER_PERMISSION,
  businessDeveloper,
  developerDeliveryPath,
  developerWebhookPath,
} from '@/lib/developer-nav';
import { deliveryCursorOf, deliveryStatusOf, formatInstant } from '@/lib/developer-view';
import { can } from '@/lib/membership';
import { webhook, webhookDeliveries, webhookTopics } from '@/lib/server/developer';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('developer');
  return { title: t('webhooks.one') };
}

export default async function DeveloperWebhookPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; endpointId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, endpointId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, DEVELOPER_PERMISSION)) {
    return <PermissionRequired permission={DEVELOPER_PERMISSION} />;
  }

  const status = deliveryStatusOf(query['status']);
  const cursor = deliveryCursorOf(query['cursor']);
  const [t, locale, endpoint, topics, deliveries] = await Promise.all([
    getTranslations('developer'),
    getLocale(),
    webhook(businessId, endpointId),
    webhookTopics(businessId),
    webhookDeliveries(businessId, endpointId, { status, cursor }),
  ]);
  if (!endpoint.ok && endpoint.reason === 'not_found') notFound();

  const header = (
    <DeveloperHeader
      owner={businessDeveloper(businessId)}
      permissions={mine.permissions}
      active="webhooks"
      done={query['done']}
    />
  );
  if (!endpoint.ok) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <ReadNotice reason={endpoint.reason} />
      </div>
    );
  }

  const csrf = <CsrfField />;
  const self = developerWebhookPath(businessId, endpointId);
  const filterHref = (value: string | undefined): Route =>
    (value === undefined ? self : `${self}?status=${value}`) as Route;
  const on = endpoint.data.status === 'active';

  return (
    <div className="flex flex-col gap-6">
      {header}

      <Panel
        title={endpoint.data.url}
        description={endpoint.data.description ?? undefined}
        actions={
          <Badge size="sm" data-testid="webhook-status" data-status={endpoint.data.status}>
            {t(`endpointStatuses.${endpoint.data.status}`)}
          </Badge>
        }
      >
        <div className="flex flex-col gap-4">
          <p className="text-sm text-foreground-muted">
            {t('webhooks.secretHint', { hint: endpoint.data.secretHint })}
          </p>
          {!topics.ok ? (
            <ReadNotice reason={topics.reason} />
          ) : (
            <WebhookForm
              key={endpoint.data.updatedAt}
              businessId={businessId}
              topics={topics.data}
              endpoint={endpoint.data}
              csrfField={csrf}
            />
          )}
        </div>
      </Panel>

      <Panel title={t('webhooks.manage')}>
        <div className="flex flex-col gap-6">
          <ActionForm
            action={updateWebhook}
            csrfField={csrf}
            hidden={{
              businessId,
              endpointId,
              intent: 'status',
              status: on ? 'disabled' : 'active',
            }}
            className="flex flex-col gap-2"
          >
            <p className="text-sm text-foreground-muted">
              {on ? t('webhooks.disableHint') : t('webhooks.enableHint')}
            </p>
            <div>
              <Submit size="sm" variant="secondary" data-testid="webhook-toggle">
                {on ? t('webhooks.disable') : t('webhooks.enable')}
              </Submit>
            </div>
          </ActionForm>
          <RotateSecret businessId={businessId} endpointId={endpointId} csrfField={csrf} />
          <ActionForm
            action={deleteWebhook}
            csrfField={csrf}
            hidden={{ businessId, endpointId }}
            className="flex flex-col gap-2"
          >
            <p className="text-sm text-foreground-muted">{t('webhooks.deleteHint')}</p>
            <div>
              <Submit size="sm" variant="danger" data-testid="webhook-delete">
                {t('webhooks.delete')}
              </Submit>
            </div>
          </ActionForm>
        </div>
      </Panel>

      <Panel title={t('deliveries.heading')} description={t('deliveries.hint')}>
        <div className="flex flex-col gap-4">
          <nav aria-label={t('deliveries.filter')} className="flex flex-wrap gap-3 text-sm">
            {[undefined, ...WEBHOOK_DELIVERY_STATUSES].map((value) => (
              <Link
                key={value ?? 'all'}
                href={filterHref(value)}
                aria-current={value === status ? 'page' : undefined}
                className={cn(
                  'underline-offset-2',
                  value === status ? 'font-medium text-foreground' : 'text-link underline',
                )}
              >
                {value === undefined ? t('deliveries.all') : t(`deliveryStatuses.${value}`)}
              </Link>
            ))}
          </nav>
          {!deliveries.ok ? (
            <ReadNotice reason={deliveries.reason} />
          ) : (
            <>
              <DataTable
                caption={t('deliveries.heading')}
                empty={t('deliveries.empty')}
                columns={[
                  { key: 'topic', header: t('deliveries.topic'), mono: true },
                  { key: 'status', header: t('deliveries.status') },
                  { key: 'attempts', header: t('deliveries.attempts'), numeric: true },
                  { key: 'code', header: t('deliveries.lastResponse'), mono: true },
                  { key: 'created', header: t('deliveries.created') },
                ]}
                rows={deliveries.data.items.map((delivery) => ({
                  key: delivery.id,
                  cells: {
                    topic: (
                      <Link
                        href={developerDeliveryPath(businessId, endpointId, delivery.id) as Route}
                        className="text-link underline underline-offset-2"
                      >
                        {delivery.topic}
                      </Link>
                    ),
                    status: (
                      <Badge size="sm" data-status={delivery.status}>
                        {t(`deliveryStatuses.${delivery.status}`)}
                      </Badge>
                    ),
                    attempts: String(delivery.attempts),
                    code:
                      delivery.lastStatusCode !== null ? (
                        String(delivery.lastStatusCode)
                      ) : delivery.lastErrorCode !== null ? (
                        delivery.lastErrorCode
                      ) : (
                        <Dash />
                      ),
                    created: formatInstant(delivery.createdAt, locale),
                  },
                }))}
              />
              {deliveries.data.nextCursor === null ? null : (
                <p className="text-sm">
                  <Link
                    href={
                      `${self}?${new URLSearchParams({
                        ...(status === undefined ? {} : { status }),
                        cursor: deliveries.data.nextCursor,
                      }).toString()}` as Route
                    }
                    className="text-link underline underline-offset-2"
                  >
                    {t('deliveries.older')}
                  </Link>
                </p>
              )}
            </>
          )}
        </div>
      </Panel>
    </div>
  );
}
