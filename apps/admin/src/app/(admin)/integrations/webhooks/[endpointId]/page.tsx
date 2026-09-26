/**
 * Integrations ▸ Webhooks ▸ one endpoint (P91d · TASK-091d; ADR-120): its
 * terms, what was sent to it, and one delivery's payload and attempts.
 *
 * `GET /admin/integrations/webhooks` is not paged and there is no single-endpoint
 * read, so the endpoint is found in the list rather than through a route the
 * API does not have. Its deliveries are paged by the API's own cursor.
 *
 * "Send again" is drawn only where `redeliver` would accept it
 * (`canRedeliver`): not while the delivery is still pending, and never for a
 * disabled endpoint.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Badge } from '@jeiger/ui';
import { WEBHOOK_DELIVERY_STATUSES } from '@jeiger/contracts';
import { z } from 'zod';

import { CsrfField } from '@/components/csrf-field';
import {
  DeleteEndpointForm,
  RedeliverForm,
  RotateSecretForm,
  WebhookEditForm,
} from '@/components/integrations/webhook-forms';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Dash, DataTable } from '@/components/table';
import { INTEGRATION_OUTCOMES, integrationOutcomeOf } from '@/lib/integration-consoles';
import { can } from '@/lib/operator';
import {
  webhookDeliveries,
  webhookDelivery,
  webhookEndpoints,
  webhookTopics,
} from '@/lib/server/integrations';
import { currentSession } from '@/lib/server/roles';
import {
  SIGNATURE_HELP,
  WEBHOOKS_PATH,
  canRedeliver,
  deliveryCursorParam,
  deliveryStatusParam,
  webhookEndpointPath,
} from '@/lib/webhook-consoles';

export const metadata: Metadata = { title: 'Integrations · Webhook endpoint' };

export default async function WebhookEndpointPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly endpointId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ endpointId }, query] = await Promise.all([params, searchParams]);
  if (!z.uuid().safeParse(endpointId).success) notFound();
  const status = deliveryStatusParam(query['status']);
  const cursor = deliveryCursorParam(query['cursor']);
  const deliveryId = z.uuid().safeParse(query['delivery']);
  const outcome = integrationOutcomeOf(query['done']);

  const [session, endpoints, topics, deliveries, detail] = await Promise.all([
    currentSession(),
    webhookEndpoints({}),
    webhookTopics(),
    webhookDeliveries(endpointId, { status, cursor }),
    deliveryId.success ? webhookDelivery(endpointId, deliveryId.data) : Promise.resolve(undefined),
  ]);
  if (session === undefined) notFound();
  if (!endpoints.ok) {
    return (
      <>
        <PageHeader title="Webhook endpoint" />
        <ReadNotice reason={endpoints.reason} />
      </>
    );
  }
  const endpoint = endpoints.data.find((entry) => entry.id === endpointId);
  if (endpoint === undefined) notFound();
  const canEdit = can(session, 'permission.api.manage');
  const path = webhookEndpointPath(endpoint.id);

  return (
    <>
      <PageHeader
        title="Webhook endpoint"
        description={
          <>
            <span className="break-all font-mono">{endpoint.url}</span> ·{' '}
            {endpoint.ownerType === 'platform'
              ? 'a platform endpoint, hearing its topics for every business'
              : `business ${endpoint.businessId ?? ''}`}{' '}
            ·{' '}
            <Link href={WEBHOOKS_PATH as Route} className="underline underline-offset-4">
              every endpoint
            </Link>
          </>
        }
      />

      {outcome === undefined ? null : (
        <output className="block text-sm text-success">{INTEGRATION_OUTCOMES[outcome]}</output>
      )}

      {detail === undefined ? null : (
        <Panel title="Delivery" description="What was sent, and every attempt to send it.">
          {detail.ok ? (
            <div className="space-y-4">
              <p className="text-sm">
                <Badge mono size="sm">
                  {detail.data.delivery.topic}
                </Badge>{' '}
                <Badge
                  size="sm"
                  tone={detail.data.delivery.status === 'failed' ? 'danger' : 'neutral'}
                >
                  {detail.data.delivery.status}
                </Badge>{' '}
                <span className="font-mono text-xs text-foreground-muted">
                  {detail.data.delivery.id}
                </span>
              </p>
              <DataTable
                caption="Every attempt at this delivery, in order."
                empty="Not attempted yet."
                columns={[
                  { key: 'attempt', header: 'Attempt', numeric: true },
                  { key: 'at', header: 'When', mono: true },
                  { key: 'status', header: 'HTTP status', numeric: true },
                  { key: 'error', header: 'Error', mono: true },
                  { key: 'duration', header: 'ms', numeric: true },
                ]}
                rows={detail.data.attempts.map((attempt) => ({
                  key: String(attempt.attempt),
                  cells: {
                    attempt: String(attempt.attempt),
                    at: attempt.attemptedAt.slice(0, 19).replace('T', ' '),
                    status: attempt.statusCode === null ? <Dash /> : String(attempt.statusCode),
                    error: attempt.errorCode ?? <Dash />,
                    duration: String(attempt.durationMs),
                  },
                }))}
              />
              <details>
                <summary className="cursor-pointer text-sm">The payload sent</summary>
                <pre className="mt-2 overflow-x-auto rounded-md bg-surface-muted p-3 font-mono text-xs">
                  {JSON.stringify(detail.data.payload, null, 2)}
                </pre>
              </details>
              {canEdit && canRedeliver(detail.data.delivery, endpoint) ? (
                <RedeliverForm
                  csrfField={<CsrfField />}
                  endpointId={endpoint.id}
                  delivery={detail.data.delivery}
                />
              ) : null}
            </div>
          ) : (
            <ReadNotice reason={detail.reason} />
          )}
        </Panel>
      )}

      <Panel
        title="Deliveries"
        description="Newest first. Retried on webhooks.retry_schedule_seconds."
      >
        <nav aria-label="Filter deliveries" className="mb-3 flex flex-wrap gap-3 text-sm">
          {[undefined, ...WEBHOOK_DELIVERY_STATUSES].map((value) => (
            <Link
              key={value ?? 'all'}
              href={(value === undefined ? path : `${path}?status=${value}`) as Route}
              aria-current={value === status ? 'page' : undefined}
              className={value === status ? 'font-medium' : 'underline underline-offset-4'}
            >
              {value ?? 'every status'}
            </Link>
          ))}
        </nav>
        {deliveries.ok ? (
          <div className="space-y-2">
            <DataTable
              caption="Deliveries to this endpoint."
              empty={cursor === undefined ? 'Nothing has been sent to it.' : 'Nothing older.'}
              columns={[
                { key: 'created', header: 'Raised', mono: true },
                { key: 'topic', header: 'Topic', mono: true },
                { key: 'status', header: 'Status' },
                { key: 'attempts', header: 'Attempts', numeric: true },
                { key: 'last', header: 'Last answer', mono: true },
                { key: 'next', header: 'Next attempt', mono: true },
              ]}
              rows={deliveries.data.items.map((delivery) => ({
                key: delivery.id,
                cells: {
                  created: (
                    <Link
                      href={`${path}?delivery=${delivery.id}` as Route}
                      className="underline underline-offset-4"
                    >
                      {delivery.createdAt.slice(0, 19).replace('T', ' ')}
                    </Link>
                  ),
                  topic: delivery.topic,
                  status: delivery.status,
                  attempts: String(delivery.attempts),
                  last:
                    delivery.lastStatusCode === null
                      ? (delivery.lastErrorCode ?? <Dash />)
                      : String(delivery.lastStatusCode),
                  next: delivery.nextAttemptAt?.slice(0, 19).replace('T', ' ') ?? <Dash />,
                },
              }))}
            />
            {deliveries.data.nextCursor === null ? null : (
              <Link
                href={
                  `${path}?${new URLSearchParams({
                    ...(status === undefined ? {} : { status }),
                    cursor: deliveries.data.nextCursor,
                  }).toString()}` as Route
                }
                className="text-sm underline underline-offset-4"
              >
                Older deliveries
              </Link>
            )}
          </div>
        ) : (
          <ReadNotice reason={deliveries.reason} />
        )}
      </Panel>

      {canEdit ? (
        <>
          <Panel
            title="Edit"
            description="Disabling it fails its pending deliveries and sends nothing new."
          >
            {topics.ok ? (
              <WebhookEditForm csrfField={<CsrfField />} topics={topics.data} endpoint={endpoint} />
            ) : (
              <ReadNotice reason={topics.reason} />
            )}
          </Panel>
          <Panel
            title="Signing secret"
            description={`Its first characters are ${endpoint.secretHint}. ${SIGNATURE_HELP.sentence}`}
          >
            <RotateSecretForm csrfField={<CsrfField />} endpointId={endpoint.id} />
          </Panel>
          <Panel title="Delete">
            <DeleteEndpointForm csrfField={<CsrfField />} endpointId={endpoint.id} />
          </Panel>
        </>
      ) : (
        <EmptyNotice>
          Editing, rotating and deleting need permission.api.manage; you can read every delivery.
        </EmptyNotice>
      )}
    </>
  );
}
