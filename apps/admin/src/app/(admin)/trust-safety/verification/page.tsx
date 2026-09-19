/**
 * Trust & Safety ▸ Verification — the person-verification review queue (P74 ·
 * `VER-1`; feature map §30 "Console, geo rules, AI config, review queue,
 * retry/enforcement", "under-age detection"; what P70 left to this task).
 *
 * One route, one preset table (`lib/verification-queues.ts`): the review
 * queue by default, the **under-age escalations** in every status, and a tab
 * per remaining status so no attempt is unreachable. Each row opens the
 * compare view. Below the queue, the rules — `verification.*` and
 * `trust.location_spoof_rules` through the config editor, the three flags
 * read-only — because a reviewer asking "why is this here and not
 * auto-approved?" is asking about `verification.photo_rules`, whose
 * thresholds ship unset (PRD §12 q408).
 *
 * **Business** verification is not this screen; it is Businesses ▸
 * Verification & Licenses.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge } from '@jeiger/ui';

import { FlagStates, Key, RuleSettings } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, pageSummary } from '@/components/table';
import { DATING_CONSOLES } from '@/lib/dating-consoles';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { listFlags } from '@/lib/server/flags';
import { currentSession } from '@/lib/server/roles';
import { listAttempts } from '@/lib/server/verification';
import {
  offsetOf,
  VERIFICATION_PAGE_SIZE,
  VERIFICATION_QUEUE_IDS,
  VERIFICATION_QUEUES,
  verificationKindOf,
  verificationQueueOf,
} from '@/lib/verification-queues';

export const metadata: Metadata = { title: 'Verification' };

const PATH = '/trust-safety/verification';

function href(params: Record<string, string | number | undefined>): Route {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '' && value !== 0) search.set(key, String(value));
  }
  const text = search.toString();
  return (text.length === 0 ? PATH : `${PATH}?${text}`) as Route;
}

export default async function VerificationQueuePage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const pick = (name: string): string | undefined => {
    const value = params[name];
    return typeof value === 'string' ? value : undefined;
  };
  const queue = verificationQueueOf(pick('queue'));
  const kind = verificationKindOf(pick('kind'));
  const offset = offsetOf(pick('offset'));
  const screen = VERIFICATION_QUEUES[queue];

  const [session, page, settings, flags] = await Promise.all([
    currentSession(),
    listAttempts({ ...screen.query, kind, offset }),
    listConfig(),
    listFlags(),
  ]);

  return (
    <>
      <PageHeader
        title="Verification"
        description="Selfie and government-ID attempts: the ones waiting for a person, the under-age escalations, and every decision already made. Reading is permission.verification.read; deciding and asking somebody to verify again is permission.verification.review."
      />

      <Panel title="Open right now">
        {page.ok ? (
          <ul className="flex flex-wrap gap-2 text-sm">
            {(['processing', 'provider_pending', 'review'] as const).map((status) => (
              <li key={status}>
                <Badge mono size="sm" tone={status === 'review' ? 'warning' : 'neutral'}>
                  {`${status}: ${page.data.open[status] ?? 0}`}
                </Badge>
              </li>
            ))}
          </ul>
        ) : (
          <ReadNotice reason={page.reason} />
        )}
      </Panel>

      <Panel title={screen.label}>
        <nav
          aria-label="Verification queues"
          className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-sm"
        >
          {VERIFICATION_QUEUE_IDS.map((id) => (
            <Link
              key={id}
              href={href({ queue: id === 'review' ? undefined : id, kind })}
              aria-current={id === queue ? 'page' : undefined}
              className={
                id === queue
                  ? 'font-medium text-foreground'
                  : 'text-link underline underline-offset-2'
              }
            >
              {VERIFICATION_QUEUES[id].label}
            </Link>
          ))}
        </nav>
        <nav aria-label="Kind" className="mb-3 flex flex-wrap gap-x-4 text-xs">
          {([undefined, 'photo', 'id'] as const).map((value) => (
            <Link
              key={value ?? 'both'}
              href={href({ queue: queue === 'review' ? undefined : queue, kind: value })}
              aria-current={value === kind ? 'page' : undefined}
              className={
                value === kind
                  ? 'font-medium text-foreground'
                  : 'text-link underline underline-offset-2'
              }
            >
              {value === undefined ? 'Both kinds' : value === 'photo' ? 'Selfie' : 'Government ID'}
            </Link>
          ))}
        </nav>

        {page.ok ? (
          <div className="space-y-3">
            <DataTable
              caption={`${screen.label}, oldest first`}
              columns={[
                { key: 'attempt', header: 'Attempt', mono: true },
                { key: 'kind', header: 'Kind' },
                { key: 'status', header: 'Status' },
                { key: 'score', header: 'Compare score', numeric: true },
                { key: 'signals', header: 'Signals' },
                { key: 'case', header: 'Case' },
                { key: 'created', header: 'Created', mono: true },
              ]}
              rows={page.data.items.map((attempt) => ({
                key: attempt.id,
                cells: {
                  attempt: (
                    <Link
                      className="text-link underline underline-offset-2"
                      href={`${PATH}/${attempt.id}` as Route}
                    >
                      {attempt.id.slice(0, 8)}
                    </Link>
                  ),
                  kind: attempt.kind,
                  status: (
                    <Badge mono size="sm">
                      {attempt.status}
                    </Badge>
                  ),
                  score: attempt.compareScore === null ? '—' : attempt.compareScore.toFixed(2),
                  signals: (
                    <span className="flex flex-wrap gap-1">
                      {attempt.underageSuspected ? (
                        <Badge mono size="sm" tone="danger">
                          under age?
                        </Badge>
                      ) : null}
                      {attempt.signals.map((signal) => (
                        <Badge key={signal} mono size="sm">
                          {signal}
                        </Badge>
                      ))}
                    </span>
                  ),
                  case:
                    attempt.caseId === null ? (
                      '—'
                    ) : (
                      <Link
                        className="text-link underline underline-offset-2"
                        href={`/trust-safety/moderation-queue/${attempt.caseId}` as Route}
                      >
                        open case
                      </Link>
                    ),
                  created: attempt.createdAt,
                },
              }))}
              empty={
                queue === 'underage'
                  ? 'No attempt has raised an under-age signal.'
                  : 'Nothing in this queue.'
              }
            />
            <p className="text-xs text-foreground-muted">
              {pageSummary(page.data.items.length, page.data.total, 'attempts')}
            </p>
            <div className="flex gap-4 text-sm">
              {offset > 0 ? (
                <Link
                  className="text-link underline underline-offset-2"
                  href={href({
                    queue: queue === 'review' ? undefined : queue,
                    kind,
                    offset: Math.max(0, offset - VERIFICATION_PAGE_SIZE),
                  })}
                >
                  Previous
                </Link>
              ) : null}
              {offset + VERIFICATION_PAGE_SIZE < page.data.total ? (
                <Link
                  className="text-link underline underline-offset-2"
                  href={href({
                    queue: queue === 'review' ? undefined : queue,
                    kind,
                    offset: offset + VERIFICATION_PAGE_SIZE,
                  })}
                >
                  Next
                </Link>
              ) : null}
            </div>
          </div>
        ) : (
          <ReadNotice reason={page.reason} />
        )}
      </Panel>

      <Panel title="How attempts reach this queue">
        <p className="text-sm text-foreground-muted">
          A selfie is compared by <Key>verification.face_compare_provider</Key>; nothing is decided
          automatically until <Key>verification.photo_rules</Key> carries thresholds, which ship
          unset (PRD §12 q408) — so today every selfie waits for a person, with its score beside it.
          An ID attempt is decided at <Key>verification.id_provider</Key> against{' '}
          <Key>verification.id_accepted_documents</Key>. An under-age signal from either always
          opens a Trust &amp; Safety case, whatever the score. The flags are the geo rules: where
          each kind is offered, and where Date Mode needs a photo verification.
        </p>
      </Panel>
      <FlagStates flags={DATING_CONSOLES.verification.flags} result={flags} />
      <RuleSettings
        console="verification"
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
      />
    </>
  );
}
