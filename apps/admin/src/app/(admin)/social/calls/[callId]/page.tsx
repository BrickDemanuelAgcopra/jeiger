/**
 * Social ▸ Calls ▸ one call (`SOC-3`; TASK-104c over `GET /admin/calls/:callId`).
 *
 * The facts a moderator needs to decide a `call` case — when it rang, whether
 * and when it was answered, how and when it ended, how long it ran, the
 * caller's country at the time, the provider, and each party's own quality
 * report — and nothing that was said: nothing is recorded (PRD §12 q1059).
 *
 * Reached from a `call` case's Subject (the case page links here) or by id
 * from Social ▸ Calls. It asks `permission.case.read`, the permission a case
 * is read with; the API refuses anybody else, and the page says so rather than
 * drawing an empty call. The two parties are account ids, as on the case
 * itself — an id an erased account left behind reads "erased".
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';

import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { CALL_END_REASON_LABELS, CALL_MEDIA_LABELS, durationOf } from '@/lib/call-console';
import { adminCall } from '@/lib/server/calls';

export const metadata: Metadata = { title: 'A call' };

export default async function CallPage({
  params,
}: {
  readonly params: Promise<{ callId: string }>;
}): Promise<React.JSX.Element> {
  const { callId } = await params;
  const read = await adminCall(callId);

  return (
    <>
      <PageHeader
        title="A call"
        description="Facts about one call, for a case. What was said is never recorded."
      />
      <p className="text-sm">
        <Link href={'/social/calls' as Route} className="underline-offset-4 hover:underline">
          Back to Social ▸ Calls
        </Link>
      </p>

      {read.ok ? (
        <>
          <Panel title="The call">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-foreground-muted">Call</dt>
              <dd className="font-mono break-all">{read.data.id}</dd>
              <dt className="text-foreground-muted">Media</dt>
              <dd>{CALL_MEDIA_LABELS[read.data.media]}</dd>
              <dt className="text-foreground-muted">Status</dt>
              <dd data-testid="call-status">
                {read.data.status === 'ended' && read.data.endReason !== null
                  ? `Ended — ${CALL_END_REASON_LABELS[read.data.endReason]}`
                  : read.data.status === 'active'
                    ? 'Live'
                    : 'Ringing'}
              </dd>
              <dt className="text-foreground-muted">Caller</dt>
              <dd className="font-mono break-all">{read.data.callerId ?? 'erased'}</dd>
              <dt className="text-foreground-muted">Callee</dt>
              <dd className="font-mono break-all">{read.data.calleeId ?? 'erased'}</dd>
              <dt className="text-foreground-muted">Caller’s country</dt>
              <dd className="font-mono">{read.data.callerCountry ?? 'not known'}</dd>
              <dt className="text-foreground-muted">Provider</dt>
              <dd className="font-mono">{read.data.provider}</dd>
              <dt className="text-foreground-muted">Rang at</dt>
              <dd className="font-mono">{read.data.startedAt}</dd>
              <dt className="text-foreground-muted">Answered at</dt>
              <dd className="font-mono">{read.data.answeredAt ?? 'not answered'}</dd>
              <dt className="text-foreground-muted">Ended at</dt>
              <dd className="font-mono">{read.data.endedAt ?? 'not ended'}</dd>
              <dt className="text-foreground-muted">Length</dt>
              <dd>{durationOf(read.data.durationSeconds)}</dd>
            </dl>
          </Panel>

          <Panel
            title="Quality reports"
            description="Each party's own client's measurement at hang-up, at most one each. Empty figures were not measured."
          >
            {read.data.quality.length === 0 ? (
              <EmptyNotice>Neither party reported the call&rsquo;s quality.</EmptyNotice>
            ) : (
              <DataTable
                caption="Each party's quality report for this call"
                empty="Neither party reported the call's quality."
                columns={[
                  { key: 'party', header: 'Party', mono: true },
                  { key: 'setup', header: 'Setup (ms)', numeric: true },
                  { key: 'relayed', header: 'Relayed' },
                  { key: 'rtt', header: 'Round trip (ms)', numeric: true },
                  { key: 'jitter', header: 'Jitter (ms)', numeric: true },
                  { key: 'loss', header: 'Loss (%)', numeric: true },
                  { key: 'at', header: 'Reported', mono: true },
                ]}
                rows={read.data.quality.map((report, index) => ({
                  key: `${report.userId ?? 'erased'}-${String(index)}`,
                  cells: {
                    party: partyOf(report.userId, read.data.callerId, read.data.calleeId),
                    setup: report.setupMs ?? '—',
                    relayed: report.relayed === null ? '—' : report.relayed ? 'Yes' : 'No',
                    rtt: report.rttMs ?? '—',
                    jitter: report.jitterMs ?? '—',
                    loss: report.packetLossPct ?? '—',
                    at: report.reportedAt.slice(0, 19).replace('T', ' '),
                  },
                }))}
              />
            )}
          </Panel>
        </>
      ) : (
        <ReadNotice reason={read.reason} />
      )}
    </>
  );
}

/** Which side a report came from; an erased account's report says so. */
function partyOf(userId: string | null, callerId: string | null, calleeId: string | null): string {
  if (userId === null) return 'erased';
  if (userId === callerId) return 'caller';
  if (userId === calleeId) return 'callee';
  return 'a party';
}
