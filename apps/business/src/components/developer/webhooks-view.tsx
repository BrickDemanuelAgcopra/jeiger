/**
 * Outbound webhooks, for either owner (P93c's listing webhooks; P101h's
 * organization **data feeds** over P101b — feature map §27 row 1 "data feeds",
 * ADR-142 §2).
 *
 * The P100i rule for a second owner of an existing section: the page bodies
 * live here and each console's route is its own gate plus one of these views.
 * A listing's pages draw them under the Developer header; an organization's
 * under its own console. The routes, the signature, the retries and the log are
 * P91c's for both — only the base path and who may register differ.
 *
 * ## Registering is the one gated act
 *
 * Whether the form is drawn is the page's to decide (`registration`): a
 * listing's register follows `outbound_webhooks`, an organization's also
 * `@Requires('enterprise.feeds')`. Editing, switching off, rotating, deleting
 * and redelivering are never gated, so a lapse stops new endpoints and strands
 * none.
 *
 * ## The signature is explained with code that is tested
 *
 * `VERIFY_SNIPPET` is run against `signWebhookPayload` by a unit test, so the
 * check this page teaches is the check `api-worker` signs for.
 */

import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, cn } from '@jeiger/ui';
import {
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_ID_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_SIGNATURE_TOLERANCE_SECONDS,
  WEBHOOK_TOPIC_HEADER,
} from '@jeiger/contracts';

import { deleteWebhook, redeliverWebhook, updateWebhook } from '@/actions/developer.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { CsrfField } from '@/components/csrf-field';
import { RotateSecret } from '@/components/developer/rotate-secret';
import { WebhookForm } from '@/components/developer/webhook-form';
import { Panel, ReadNotice } from '@/components/panel';
import { Dash, DataTable } from '@/components/table';
import {
  canRedeliver,
  deliveryCursorOf,
  deliveryStatusOf,
  formatInstant,
  VERIFY_SNIPPET,
  VERIFY_SNIPPET_IMPORT,
} from '@/lib/developer-view';
import {
  webhook,
  webhookDeliveries,
  webhookDelivery,
  webhooks,
  webhookTopics,
} from '@/lib/server/developer';
import {
  webhookDeliveryPath,
  webhookOwnerHidden,
  webhookPath,
  type WebhookOwner,
} from '@/lib/webhook-owner';

/** Whether the register form is drawn, and the sentence instead when it is not. */
export type WebhookRegistration =
  { readonly open: true } | { readonly open: false; readonly sentence: string };

type Query = Record<string, string | string[] | undefined>;

/* ------------------------------------------------------------------ the list */

export async function WebhooksView({
  owner,
  header,
  registration,
}: {
  readonly owner: WebhookOwner;
  /** The console's own heading (the Developer tabs, or the organization's page header). */
  readonly header: React.ReactNode;
  readonly registration: WebhookRegistration;
}): Promise<React.JSX.Element> {
  const [t, locale, endpoints, topics] = await Promise.all([
    getTranslations('developer'),
    getLocale(),
    webhooks(owner),
    webhookTopics(owner),
  ]);

  return (
    <div className="flex flex-col gap-6">
      {header}

      <Panel title={t('webhooks.heading')} description={t('webhooks.hint')}>
        {!endpoints.ok ? (
          <ReadNotice reason={endpoints.reason} />
        ) : (
          <DataTable
            caption={t('webhooks.heading')}
            empty={t('webhooks.empty')}
            columns={[
              { key: 'url', header: t('webhooks.url'), mono: true },
              { key: 'topics', header: t('webhooks.topics'), numeric: true },
              { key: 'status', header: t('webhooks.status') },
              { key: 'delivered', header: t('webhooks.lastDelivered') },
              { key: 'failed', header: t('webhooks.lastFailed') },
            ]}
            rows={endpoints.data.map((endpoint) => ({
              key: endpoint.id,
              cells: {
                url: (
                  <Link
                    href={webhookPath(owner, endpoint.id) as Route}
                    className="text-link underline underline-offset-2"
                    data-testid={`webhook-link-${endpoint.id}`}
                  >
                    {endpoint.url}
                  </Link>
                ),
                topics: String(endpoint.topics.length),
                status: (
                  <Badge size="sm" data-status={endpoint.status}>
                    {t(`endpointStatuses.${endpoint.status}`)}
                  </Badge>
                ),
                delivered:
                  endpoint.lastDeliveredAt === null ? (
                    <Dash />
                  ) : (
                    formatInstant(endpoint.lastDeliveredAt, locale)
                  ),
                failed:
                  endpoint.lastFailedAt === null ? (
                    <Dash />
                  ) : (
                    formatInstant(endpoint.lastFailedAt, locale)
                  ),
              },
            }))}
          />
        )}
      </Panel>

      <Panel title={t('webhooks.new')} description={t('webhooks.newHint')}>
        {!registration.open ? (
          <p className="text-sm text-foreground-muted" data-testid="webhook-register-off">
            {registration.sentence}
          </p>
        ) : !topics.ok ? (
          <ReadNotice reason={topics.reason} />
        ) : (
          <WebhookForm owner={owner} topics={topics.data} csrfField={<CsrfField />} />
        )}
      </Panel>

      <Panel title={t('verify.heading')} description={t('verify.hint')}>
        <div className="flex flex-col gap-3 text-sm">
          <ul className="list-disc space-y-1 pl-5">
            <li>
              {t('verify.header', { header: WEBHOOK_SIGNATURE_HEADER })}{' '}
              <code className="font-mono text-xs">t=…,v1=…</code>
            </li>
            <li>{t('verify.mac')}</li>
            <li>{t('verify.tolerance', { seconds: WEBHOOK_SIGNATURE_TOLERANCE_SECONDS })}</li>
            <li>
              {t('verify.dedupe', {
                idHeader: WEBHOOK_ID_HEADER,
                topicHeader: WEBHOOK_TOPIC_HEADER,
              })}
            </li>
          </ul>
          <pre
            className="overflow-x-auto rounded-md border border-border bg-surface-muted p-3 font-mono text-xs"
            data-testid="webhook-verify-snippet"
          >
            {`${VERIFY_SNIPPET_IMPORT}\n\n${VERIFY_SNIPPET}`}
          </pre>
        </div>
      </Panel>
    </div>
  );
}

/* -------------------------------------------------------------- one endpoint */

/**
 * One endpoint: its settings, switching it on and off, rotating its signing
 * secret, deleting it, and what was sent to it — newest first, filtered by
 * `?status=` and paged by the API's opaque `?cursor=` (both read against
 * closed shapes here).
 */
export async function WebhookView({
  owner,
  endpointId,
  header,
  query,
}: {
  readonly owner: WebhookOwner;
  readonly endpointId: string;
  readonly header: React.ReactNode;
  readonly query: Query;
}): Promise<React.JSX.Element> {
  const status = deliveryStatusOf(query['status']);
  const cursor = deliveryCursorOf(query['cursor']);
  const [t, locale, endpoint, topics, deliveries] = await Promise.all([
    getTranslations('developer'),
    getLocale(),
    webhook(owner, endpointId),
    webhookTopics(owner),
    webhookDeliveries(owner, endpointId, { status, cursor }),
  ]);
  if (!endpoint.ok && endpoint.reason === 'not_found') notFound();
  if (!endpoint.ok) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <ReadNotice reason={endpoint.reason} />
      </div>
    );
  }

  const csrf = <CsrfField />;
  const self = webhookPath(owner, endpointId);
  const filterHref = (value: string | undefined): Route =>
    (value === undefined ? self : `${self}?status=${value}`) as Route;
  const on = endpoint.data.status === 'active';
  const ownerField = webhookOwnerHidden(owner);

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
              owner={owner}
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
              ...ownerField,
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
          <RotateSecret owner={owner} endpointId={endpointId} csrfField={csrf} />
          <ActionForm
            action={deleteWebhook}
            csrfField={csrf}
            hidden={{ ...ownerField, endpointId }}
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
                        href={webhookDeliveryPath(owner, endpointId, delivery.id) as Route}
                        className="text-link underline underline-offset-2"
                        data-testid={`delivery-link-${delivery.id}`}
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

/* -------------------------------------------------------------- one delivery */

/**
 * One delivery: the document that was sent — so an integrator can compare it
 * with what arrived — every attempt, and sending it again. Redeliver is drawn
 * by `canRedeliver`: a delivery still `pending` has a retry already scheduled,
 * and a disabled endpoint would send nothing — the service's `wrong_state`
 * rule, read the other way round.
 */
export async function WebhookDeliveryView({
  owner,
  endpointId,
  deliveryId,
  header,
}: {
  readonly owner: WebhookOwner;
  readonly endpointId: string;
  readonly deliveryId: string;
  readonly header: React.ReactNode;
}): Promise<React.JSX.Element> {
  const [t, locale, endpoint, detail] = await Promise.all([
    getTranslations('developer'),
    getLocale(),
    webhook(owner, endpointId),
    webhookDelivery(owner, endpointId, deliveryId),
  ]);
  if (!detail.ok && detail.reason === 'not_found') notFound();

  return (
    <div className="flex flex-col gap-6">
      {header}
      <p className="text-sm">
        <Link
          href={webhookPath(owner, endpointId) as Route}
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
                  hidden={{ ...webhookOwnerHidden(owner), endpointId, deliveryId }}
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
