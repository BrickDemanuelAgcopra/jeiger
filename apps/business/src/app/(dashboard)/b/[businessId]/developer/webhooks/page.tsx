/**
 * A listing's outbound webhooks (P93c · `INT-1`; feature map §36 row 1
 * "webhooks (retries, logs)"; P91c's routes): the endpoints, registering one,
 * and how a receiver checks what arrives.
 *
 * ## Registering follows a flag the service asks
 *
 * §29 sells no tier of webhooks, so `outbound_webhooks` gates no feature key
 * and no route carries `@Requires()`: the service asks the flag at the
 * create alone. The page asks it for itself (`myFlagsOf`, P87e) so a form the
 * write would refuse is not drawn; editing, rotating, deleting and
 * redelivering are never gated, because turning the switch off must stop new
 * endpoints rather than strand the ones in use.
 *
 * ## The signature is explained with code that is tested
 *
 * `VERIFY_SNIPPET` is run against `signWebhookPayload` by a unit test, so the
 * check this page teaches is the check `api-worker` signs for.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge } from '@jeiger/ui';
import {
  WEBHOOK_ID_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_SIGNATURE_TOLERANCE_SECONDS,
  WEBHOOK_TOPIC_HEADER,
} from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { DeveloperHeader } from '@/components/developer/developer-header';
import { WebhookForm } from '@/components/developer/webhook-form';
import { Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { Dash, DataTable } from '@/components/table';
import { DEVELOPER_PERMISSION, businessDeveloper, developerWebhookPath } from '@/lib/developer-nav';
import { formatInstant, VERIFY_SNIPPET, VERIFY_SNIPPET_IMPORT } from '@/lib/developer-view';
import { can } from '@/lib/membership';
import { webhooks, webhookTopics } from '@/lib/server/developer';
import { myFlagsOf } from '@/lib/server/flags';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('developer');
  return { title: t('tabs.webhooks') };
}

export default async function DeveloperWebhooksPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, DEVELOPER_PERMISSION)) {
    return <PermissionRequired permission={DEVELOPER_PERMISSION} />;
  }

  const [t, locale, endpoints, topics, flags] = await Promise.all([
    getTranslations('developer'),
    getLocale(),
    webhooks(businessId),
    webhookTopics(businessId),
    myFlagsOf(['outbound_webhooks']),
  ]);

  return (
    <div className="flex flex-col gap-6">
      <DeveloperHeader
        owner={businessDeveloper(businessId)}
        permissions={mine.permissions}
        active="webhooks"
        done={query['done']}
      />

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
                    href={developerWebhookPath(businessId, endpoint.id) as Route}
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
        {!flags.outbound_webhooks ? (
          <p className="text-sm text-foreground-muted" data-testid="webhook-register-off">
            {t('webhooks.off')}
          </p>
        ) : !topics.ok ? (
          <ReadNotice reason={topics.reason} />
        ) : (
          <WebhookForm businessId={businessId} topics={topics.data} csrfField={<CsrfField />} />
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
