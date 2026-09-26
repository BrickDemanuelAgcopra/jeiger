/**
 * Integrations ▸ Webhooks (feature map §36 row 1 "webhooks (retries, logs)",
 * §40; `INT-1`; P91d · TASK-091d; ADR-120).
 *
 * Every endpoint — a business's (registered on its developer portal) and the
 * platform's (registered here, hearing its topics for every business). A
 * platform endpoint is created here; any endpoint can be edited, disabled,
 * rotated or deleted from its own page, audited by the API.
 *
 * The switch is the `outbound_webhooks` flag (off as shipped, asked only at
 * register and at fan-out, q769/q774): it is shown read-only and edited at
 * System ▸ Feature Flags. The `webhooks.*` rules — retry schedule, timeout,
 * endpoint cap, retention — are homed here.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { Badge } from '@jeiger/ui';
import type { WebhookEndpoint, WebhookOwnerType } from '@jeiger/contracts';

import { SettingsScreen } from '@/components/config/settings-screen';
import { CsrfField } from '@/components/csrf-field';
import { FlagStates } from '@/components/dating/rule-panels';
import { WebhookCreatePanel } from '@/components/integrations/webhook-forms';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Dash, DataTable } from '@/components/table';
import { INTEGRATION_OUTCOMES, integrationOutcomeOf } from '@/lib/integration-consoles';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { webhookEndpoints, webhookTopics } from '@/lib/server/integrations';
import { currentSession } from '@/lib/server/roles';
import {
  SIGNATURE_HELP,
  WEBHOOKS_PATH,
  ownerTypeParam,
  webhookEndpointPath,
} from '@/lib/webhook-consoles';

export const metadata: Metadata = { title: 'Integrations · Webhooks' };

const FILTERS: readonly { readonly label: string; readonly owner: WebhookOwnerType | null }[] = [
  { label: 'Every endpoint', owner: null },
  { label: 'Platform', owner: 'platform' },
  { label: 'Businesses', owner: 'business' },
];

export default async function WebhooksPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const query = await searchParams;
  const owner = ownerTypeParam(query['owner']);
  const outcome = integrationOutcomeOf(query['done']);
  const [session, endpoints, topics, flags, settings] = await Promise.all([
    currentSession(),
    webhookEndpoints({ ownerType: owner }),
    webhookTopics(),
    listFlags(),
    listConfig(),
  ]);
  if (session === undefined) notFound();
  const canEdit = can(session, 'permission.api.manage');

  return (
    <>
      <PageHeader
        title="Webhooks"
        description="Signed deliveries of business events to endpoints outside JEIGER, retried on a schedule and logged attempt by attempt. A business registers its own on its developer portal; a platform endpoint registered here hears its topics for every business."
      />

      {outcome === undefined ? null : (
        <output className="block text-sm text-success">{INTEGRATION_OUTCOMES[outcome]}</output>
      )}

      <Panel title="Endpoints" description="Newest first.">
        <nav aria-label="Filter endpoints" className="mb-3 flex flex-wrap gap-3 text-sm">
          {FILTERS.map((filter) => {
            const current = (filter.owner ?? undefined) === owner;
            return (
              <Link
                key={filter.label}
                href={
                  (filter.owner === null
                    ? WEBHOOKS_PATH
                    : `${WEBHOOKS_PATH}?owner=${filter.owner}`) as Route
                }
                aria-current={current ? 'page' : undefined}
                className={current ? 'font-medium' : 'underline underline-offset-4'}
              >
                {filter.label}
              </Link>
            );
          })}
        </nav>
        {endpoints.ok ? (
          <DataTable
            caption="Webhook endpoints: where each sends, whose it is, what it hears, and how its deliveries are going."
            empty={
              owner === undefined
                ? 'No endpoint is registered anywhere.'
                : `No ${owner} endpoint is registered.`
            }
            columns={[
              { key: 'url', header: 'URL' },
              { key: 'owner', header: 'Owner' },
              { key: 'topics', header: 'Topics' },
              { key: 'status', header: 'Status' },
              { key: 'secret', header: 'Secret', mono: true },
              { key: 'last', header: 'Last delivered / failed', mono: true },
            ]}
            rows={endpoints.data.map((endpoint) => ({
              key: endpoint.id,
              cells: {
                url: (
                  <Link
                    href={webhookEndpointPath(endpoint.id) as Route}
                    className="break-all font-mono text-xs underline underline-offset-4"
                  >
                    {endpoint.url}
                  </Link>
                ),
                owner: ownerOf(endpoint),
                topics: (
                  <span className="flex flex-wrap gap-1">
                    {endpoint.topics.map((topic) => (
                      <Badge key={topic} mono size="sm">
                        {topic}
                      </Badge>
                    ))}
                  </span>
                ),
                status:
                  endpoint.status === 'active' ? (
                    <Badge size="sm">active</Badge>
                  ) : (
                    <Badge size="sm" tone="warning">
                      disabled
                    </Badge>
                  ),
                secret: `${endpoint.secretHint}…`,
                last: (
                  <span className="flex flex-col">
                    <span>{endpoint.lastDeliveredAt?.slice(0, 16).replace('T', ' ') ?? '—'}</span>
                    <span className="text-foreground-muted">
                      {endpoint.lastFailedAt?.slice(0, 16).replace('T', ' ') ?? '—'}
                    </span>
                  </span>
                ),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={endpoints.reason} />
        )}
      </Panel>

      {canEdit ? (
        <Panel
          title="Register a platform endpoint"
          description="It hears the chosen topics for every business. Refused while outbound_webhooks is off, and for an address that is not public https."
        >
          {topics.ok ? (
            <WebhookCreatePanel csrfField={<CsrfField />} topics={topics.data} />
          ) : (
            <ReadNotice reason={topics.reason} />
          )}
        </Panel>
      ) : (
        <EmptyNotice>
          Registering and changing an endpoint needs permission.api.manage; you can read every one.
        </EmptyNotice>
      )}

      <Panel title="Verifying a delivery" description={`The ${SIGNATURE_HELP.header} header.`}>
        <p className="text-sm">{SIGNATURE_HELP.sentence}</p>
      </Panel>

      <FlagStates flags={['outbound_webhooks']} result={flags} title="The switch" />

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        prefixes={['webhooks.']}
        emptyMessage="No webhooks.* key is catalogued, which means the config seed has not been run against this database."
      />
    </>
  );
}

function ownerOf(endpoint: WebhookEndpoint): React.ReactNode {
  if (endpoint.ownerType === 'platform') return 'platform';
  return (
    <span className="flex flex-col">
      <span>business</span>
      <span className="font-mono text-xs text-foreground-muted">
        {endpoint.businessId ?? <Dash />}
      </span>
    </span>
  );
}
