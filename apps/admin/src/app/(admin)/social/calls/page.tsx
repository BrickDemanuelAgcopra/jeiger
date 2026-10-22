/**
 * Social ▸ Calls (`SOC-3`; feature map §19 Super Admin column "RTC provider,
 * eligibility, geo flags, analytics"; TASK-104c over TASK-104a's
 * `/admin/calls/*`).
 *
 * What an operator needs to run calls, and nothing about who called whom:
 *
 * - **Who carries calls** — the self-hosted Jitsi Meet from `/admin/calls/rules`
 *   and the first thing missing, if anything (`providerStatus`), with the web
 *   origin the consumer site must be deployed with (PRD §12 q1069).
 * - **The rules** as the API resolves them (relay-only, require-reply, the
 *   callable kinds, the global limits; a region's own `calls.limits` row is in
 *   the editor below).
 * - **Outcomes and quality** over 7, 30 or 90 days from `/admin/calls/stats`:
 *   counts, rates, percentiles — no row names anybody.
 * - **One call by id**, for a `call` case (`permission.case.read`, its own page).
 * - The `calls` flag, the open `call` cases and the six rows (`SocialConsole`).
 *
 * The daily figures (`calls.placed`, `.answered`, `.ended`, `.minutes`) are on
 * Analytics ▸ Platform, from the social source.
 */

import type { Metadata } from 'next';
import type { Route } from 'next';
import { redirect } from 'next/navigation';
import { IdSchema } from '@jeiger/contracts';

import { EditorLink, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { SocialConsole } from '@/components/social/social-console';
import { DataTable } from '@/components/table';
import {
  CALL_END_REASON_LABELS,
  CALL_MEDIA_LABELS,
  CALL_STATS_WINDOWS,
  callStatsWindowOf,
  durationOf,
  percentilesOf,
  percentOf,
  providerStatus,
} from '@/lib/call-console';
import { can } from '@/lib/operator';
import { callRules, callStats } from '@/lib/server/calls';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Calls' };

const CALLS_PATH = '/social/calls';

export default async function CallsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  // "One call" is a GET form: an id that is one opens its page.
  const asked = IdSchema.safeParse(params['callId']);
  if (asked.success) redirect(`${CALLS_PATH}/${asked.data}` as Route);
  const days = callStatsWindowOf(params['days']);
  const [session, rules, stats] = await Promise.all([
    currentSession(),
    callRules(),
    callStats(days),
  ]);

  return (
    <>
      <PageHeader
        title="Calls"
        description="Voice and video calls between two people in a direct or match conversation, carried by the deployment's own Jitsi Meet. Outcomes and quality only — no list of who called whom exists."
      />

      <Panel title="Who carries calls">
        {rules.ok ? (
          <ProviderPanel provider={rules.data.provider} />
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>

      <Panel
        title="The rules"
        description={
          <>
            Global values as the API resolves them. A region&rsquo;s own <Key>calls.limits</Key> is
            edited below; where calling is available at all is the <Key>calls</Key> flag&rsquo;s
            countries.
          </>
        }
      >
        {rules.ok ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-foreground-muted">Relay only</dt>
            <dd>
              {rules.data.relayOnly
                ? 'Yes — every call stays on the videobridge, so nobody learns the other’s address.'
                : 'No — two people may connect directly and see each other’s address.'}
            </dd>
            <dt className="text-foreground-muted">Reply first</dt>
            <dd>
              {rules.data.requireReply
                ? 'Yes — a person can be rung only after writing in the thread themselves.'
                : 'No — anybody in a callable thread may ring the other.'}
            </dd>
            <dt className="text-foreground-muted">Callable threads</dt>
            <dd className="font-mono">{rules.data.conversationKinds.join(', ') || 'none'}</dd>
            <dt className="text-foreground-muted">Rings for</dt>
            <dd>{`${String(rules.data.limits.ringTimeoutSeconds)} seconds`}</dd>
            <dt className="text-foreground-muted">Longest call</dt>
            <dd>{`${String(rules.data.limits.maxDurationMinutes)} minutes`}</dd>
            <dt className="text-foreground-muted">Calls a day</dt>
            <dd>
              {rules.data.limits.perDay === null
                ? 'No ceiling'
                : `${String(rules.data.limits.perDay)} per person`}
            </dd>
            <dt className="text-foreground-muted">Video</dt>
            <dd>{rules.data.limits.video ? 'Allowed' : 'Voice only'}</dd>
          </dl>
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>

      <Panel
        title="Outcomes"
        description="How calls placed in the window ended. A busy call is one the callee was already in another call for; it is left out of the answer rate."
      >
        <form
          method="get"
          action={CALLS_PATH}
          className="mb-4 flex flex-wrap items-end gap-2"
          aria-label="Choose the window"
        >
          <div className="space-y-1 text-sm">
            <label htmlFor="calls-window" className="block type-label">
              Window
            </label>
            <select
              id="calls-window"
              name="days"
              defaultValue={String(days)}
              className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
            >
              {CALL_STATS_WINDOWS.map((window) => (
                <option key={window} value={window}>
                  {`Last ${String(window)} days`}
                </option>
              ))}
            </select>
          </div>
          <button type="submit" className="rounded-md border border-border px-3 py-2 text-sm">
            Show
          </button>
        </form>

        {stats.ok ? (
          <div className="space-y-4">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-foreground-muted">Placed</dt>
              <dd data-testid="calls-total">{stats.data.total}</dd>
              <dt className="text-foreground-muted">Ringing or live now</dt>
              <dd>{stats.data.live}</dd>
              <dt className="text-foreground-muted">Answer rate</dt>
              <dd>{percentOf(stats.data.answerRate)}</dd>
              <dt className="text-foreground-muted">Median length</dt>
              <dd>{durationOf(stats.data.medianDurationSeconds)}</dd>
            </dl>
            <DataTable
              caption="Calls placed in the window by how they ended"
              empty="No call ended in this window."
              columns={[
                { key: 'reason', header: 'How it ended' },
                { key: 'count', header: 'Calls', numeric: true },
              ]}
              rows={stats.data.byEndReason.map((row) => ({
                key: row.endReason,
                cells: { reason: CALL_END_REASON_LABELS[row.endReason], count: row.count },
              }))}
            />
            <DataTable
              caption="Calls placed in the window by media"
              empty="No call was placed in this window."
              columns={[
                { key: 'media', header: 'Media' },
                { key: 'count', header: 'Calls', numeric: true },
              ]}
              rows={stats.data.byMedia.map((row) => ({
                key: row.media,
                cells: { media: CALL_MEDIA_LABELS[row.media], count: row.count },
              }))}
            />
            <DataTable
              caption="Calls placed in the window by the caller's country at the time"
              empty="No call was placed in this window."
              columns={[
                { key: 'country', header: 'Caller’s country', mono: true },
                { key: 'count', header: 'Calls', numeric: true },
              ]}
              rows={stats.data.byCountry.map((row) => ({
                key: row.country ?? 'none',
                cells: { country: row.country ?? 'not known', count: row.count },
              }))}
            />
          </div>
        ) : (
          <ReadNotice reason={stats.reason} />
        )}
      </Panel>

      <Panel
        title="Quality"
        description="What each party's own client measured at hang-up, at most one report each per call. A browser over Jitsi reports only its setup time and whether the call stayed relayed (PRD §12 q1067), so round-trip, jitter and loss stay empty until a client measures them."
      >
        {stats.ok ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-foreground-muted">Reports</dt>
            <dd>{stats.data.quality.reports}</dd>
            <dt className="text-foreground-muted">Stayed relayed</dt>
            <dd>{percentOf(stats.data.quality.relayedShare)}</dd>
            <dt className="text-foreground-muted">Round trip (p50 / p95)</dt>
            <dd>{percentilesOf(stats.data.quality.rttMs, 'ms')}</dd>
            <dt className="text-foreground-muted">Jitter (p50 / p95)</dt>
            <dd>{percentilesOf(stats.data.quality.jitterMs, 'ms')}</dd>
            <dt className="text-foreground-muted">Packet loss (p50 / p95)</dt>
            <dd>{percentilesOf(stats.data.quality.packetLossPct, '%')}</dd>
          </dl>
        ) : (
          <ReadNotice reason={stats.reason} />
        )}
      </Panel>

      {can(session, 'permission.case.read') ? (
        <Panel
          title="One call"
          description="For a call somebody reported: the id is on its case. Shows when it rang, how it ended and both parties' quality reports — never what was said."
        >
          <form
            method="get"
            action={CALLS_PATH}
            className="flex flex-wrap items-end gap-2"
            aria-label="Find a call by id"
          >
            <div className="space-y-1 text-sm">
              <label htmlFor="call-id" className="block type-label">
                Call id
              </label>
              <input
                id="call-id"
                name="callId"
                required
                pattern="[0-9a-fA-F-]{36}"
                className="w-96 max-w-full rounded-md border border-border bg-surface px-3 py-2 font-mono text-sm"
              />
            </div>
            <button type="submit" className="rounded-md border border-border px-3 py-2 text-sm">
              Open
            </button>
          </form>
        </Panel>
      ) : null}

      <Panel title="Where else">
        <p className="text-sm text-foreground-muted">
          The daily figures — calls placed, answered, ended and their minutes — are on{' '}
          <EditorLink href="/analytics/platform">Analytics ▸ Platform</EditorLink>. A report about a
          call is decided on the{' '}
          <EditorLink href="/trust-safety/moderation-queue">Moderation Queue</EditorLink>.
        </p>
      </Panel>

      <SocialConsole name="calls" />
    </>
  );
}

function ProviderPanel({
  provider,
}: {
  readonly provider: Parameters<typeof providerStatus>[0];
}): React.JSX.Element {
  const status = providerStatus(provider);
  return (
    <div className="space-y-3 text-sm">
      <output className="block" data-testid="provider-status">
        {status.ready
          ? 'Ready — the API can sign room tokens for this deployment.'
          : `Calls are unavailable. ${status.missing}`}
      </output>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-foreground-muted">Provider</dt>
        <dd className="font-mono">{provider.name}</dd>
        <dt className="text-foreground-muted">Jitsi domain</dt>
        <dd className="font-mono">{provider.domain ?? 'not set'}</dd>
        <dt className="text-foreground-muted">App id</dt>
        <dd className="font-mono">{provider.appId ?? 'not set'}</dd>
        <dt className="text-foreground-muted">Audience</dt>
        <dd className="font-mono">{provider.audience}</dd>
        <dt className="text-foreground-muted">Secret and app id present</dt>
        <dd>{provider.configured ? 'Yes' : 'No'}</dd>
      </dl>
      {status.ready ? (
        <p className="text-foreground-muted">
          The consumer site must be deployed with <Key>CALLS_JITSI_ORIGIN</Key> ={' '}
          <span className="font-mono">{status.origin}</span>, or calls there join with neither
          camera nor microphone (PRD §12 q1069). That value is the web&rsquo;s environment, which no
          API reads, so this page cannot check it.
        </p>
      ) : null}
    </div>
  );
}
