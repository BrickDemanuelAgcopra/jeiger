/**
 * System ▸ Health (feature map §40).
 *
 * The four store indicators `apps/api`'s `HealthController` checks —
 * PostgreSQL, Cassandra, Redis and OpenSearch — which Terminus runs
 * concurrently, so this page is one round trip rather than four.
 *
 * ## No permission
 *
 * `src/lib/nav.ts` gives this node `permission: null`. "Is the platform up" is a
 * question every internal role is entitled to ask, and a console that hid it
 * would send somebody to ask in Slack during exactly the minutes when that is
 * the most expensive thing they could do.
 *
 * ## A 503 is an answer, not an error
 *
 * `/health/ready` returns 503 with a body naming the failing indicator. This
 * screen renders that body; `lib/server/health.ts` explains why it cannot go
 * through the throwing client.
 */

import type { Metadata } from 'next';
import { Badge } from '@jeiger/ui';

import { EmptyNotice, PageHeader, Panel } from '@/components/panel';
import { readiness } from '@/lib/server/health';

export const metadata: Metadata = { title: 'Health' };

export default async function HealthPage(): Promise<React.JSX.Element> {
  const health = await readiness();

  return (
    <>
      <PageHeader
        title="Health"
        description="What /health/ready reports for the four data stores. This is the API's own readiness probe, not a separate check."
      />

      <Panel
        title="Readiness"
        description={
          health.kind === 'unreachable'
            ? 'The API did not answer.'
            : health.kind === 'ready'
              ? 'Every indicator is up.'
              : 'At least one indicator is down, so the API is answering 503 to its readiness probe and Kubernetes is holding traffic off it.'
        }
      >
        {health.kind === 'unreachable' ? (
          <p role="alert" className="text-sm text-danger">
            The console could not reach the API at all. That says nothing about whether the data
            stores are up — it says this process could not get an answer. Check that{' '}
            <code className="font-mono">api-core</code> is running and that{' '}
            <code className="font-mono">API_INTERNAL_URL</code> points at it.
          </p>
        ) : health.indicators.length === 0 ? (
          <EmptyNotice>The probe answered with no indicators.</EmptyNotice>
        ) : (
          <ul className="space-y-3">
            {health.indicators.map((indicator) => (
              <li key={indicator.name} className="space-y-1">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-mono text-sm">{indicator.name}</span>
                  <Badge tone={indicator.status === 'up' ? 'success' : 'danger'} mono size="sm">
                    {indicator.status}
                  </Badge>
                </div>
                {indicator.message === undefined ? null : (
                  <p className="font-mono text-xs text-foreground-muted">{indicator.message}</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title="What this does not cover">
        <p className="text-sm text-foreground-muted">
          Boot never depends on a store being reachable — a pod that crash-looped on a database blip
          would turn a short outage into a rolling restart — so a store being down here means
          traffic is being held off the API, not that the API has stopped. Queue depth, replication
          lag and the worker fleet are Grafana dashboards{' '}
          <span className="font-mono">TASK-040</span> builds; they are not questions this endpoint
          answers.
        </p>
      </Panel>
    </>
  );
}
