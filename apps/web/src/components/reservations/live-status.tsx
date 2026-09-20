'use client';

/**
 * A party's live place in line (`RST-1`, feature map §22 "live status, place in
 * line, table-ready"; P81b).
 *
 * One component for both doors — the signed-in page and the texted link — with
 * `mode` picking which action leaves the line. The two differ only in what
 * authenticates them, and the thing a guest is looking at is the same: how many
 * are ahead, roughly how long, and whether the table is ready.
 *
 * ## It polls, and that is the design
 *
 * PRD §12 q540: the queue changes when a host acts, not continuously, so a
 * socket per waiting guest would be a connection held open for a number that
 * moves a handful of times an hour. `router.refresh()` re-runs the server
 * read, so the page stays server-rendered and nothing here holds a copy of the
 * API's answer.
 *
 * Polling **stops** once the party is no longer active: a seated party's page
 * left open on a table would otherwise keep asking all evening.
 *
 * ## "Your table is ready" is the one thing announced
 *
 * `role="status"` on the notified state only. A position that ticks from 4 to
 * 3 is not worth interrupting somebody for; a table that is ready, with a
 * claim window running, is.
 */

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { isActiveWaitlistStatus, type WaitlistParty } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { leaveWaitlist, leaveWaitlistByToken } from '@/actions/waitlist.actions';
import { CsrfField, FormError, SubmitButton } from '@/components/forms/form-parts';

/** How often the place in line is re-read. */
const POLL_MS = 20_000;

export interface LiveStatusCopy {
  readonly waiting: string;
  readonly ready: string;
  readonly readyBody: string;
  readonly position: string;
  readonly ahead: string;
  readonly wait: string;
  readonly leave: string;
  readonly leaving: string;
  readonly gone: Readonly<Record<string, string>>;
}

export function LiveStatus({
  party,
  csrf,
  mode,
  token,
  copy,
}: {
  readonly party: WaitlistParty;
  readonly csrf: string;
  /** `app` is session-authenticated; `link` carries the token in its body. */
  readonly mode: 'app' | 'link';
  readonly token?: string | undefined;
  readonly copy: LiveStatusCopy;
}): React.JSX.Element {
  const router = useRouter();
  const active = isActiveWaitlistStatus(party.status);

  const [state, action] = useActionState<ActionResult<WaitlistParty> | undefined, FormData>(
    mode === 'link' ? leaveWaitlistByToken : leaveWaitlist,
    IDLE,
  );

  useEffect(() => {
    if (!active) return undefined;
    const tick = setInterval(() => router.refresh(), POLL_MS);
    return () => clearInterval(tick);
  }, [active, router]);

  if (!active) {
    return (
      <p className="text-sm" data-testid="waitlist-gone" data-status={party.status}>
        {copy.gone[party.status] ?? party.status}
      </p>
    );
  }

  const notified = party.status === 'notified';

  return (
    <div className="space-y-3" data-testid="waitlist-status" data-status={party.status}>
      {notified ? (
        <output className="block space-y-1">
          <p className="type-h3" data-testid="waitlist-ready">
            {copy.ready}
          </p>
          <p className="text-sm">{copy.readyBody}</p>
        </output>
      ) : (
        <div className="space-y-1">
          <p className="type-h3" data-testid="waitlist-waiting">
            {copy.waiting}
          </p>
          <p className="text-sm">
            {party.position === null ? null : (
              <span data-testid="waitlist-position">
                {copy.position} {party.position}
              </span>
            )}
            {party.partiesAhead === null ? null : (
              <>
                {party.position === null ? '' : ' · '}
                <span data-testid="waitlist-ahead">
                  {copy.ahead} {party.partiesAhead}
                </span>
              </>
            )}
            {/*
              The **live** heuristic from the current place in line, which is
              not the same number as the quote given at joining — a screen that
              showed the old quote as the line moved would be stale on purpose.
            */}
            {party.estimatedWaitMinutes === null ? null : (
              <>
                {' · '}
                <span data-testid="waitlist-estimate">
                  {copy.wait} {party.estimatedWaitMinutes}
                </span>
              </>
            )}
          </p>
        </div>
      )}

      <form action={action}>
        <CsrfField token={csrf} />
        {mode === 'link' ? (
          // In the body, never a query string: a token in a URL lands in the
          // browser's history and in every proxy's log on the way.
          <input type="hidden" name="t" value={token ?? ''} />
        ) : (
          <input type="hidden" name="partyId" value={party.id} />
        )}
        <FormError result={state} />
        <SubmitButton pendingLabel={copy.leaving}>{copy.leave}</SubmitButton>
      </form>
    </div>
  );
}
