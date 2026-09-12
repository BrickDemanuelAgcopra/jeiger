/**
 * Why a panel has no data, and what to say about it.
 *
 * This is the *pure* half of `lib/server/read.ts` — a union and a copy table,
 * with no fetch, no cookie and no environment — and it is separate for one
 * reason: `components/panel.tsx` renders `ReadNotice`, and `panel.tsx` is
 * imported by Client Components. A `server-only` module reached transitively
 * through a shared layout primitive is a build failure whose stack names the
 * primitive rather than the import that caused it, which is a bad half-hour.
 *
 * `lib/server/read.ts` re-exports both, so a screen reading through the server
 * seam still has one import.
 *
 * ## The four failures are worth telling apart
 *
 * Somebody who cannot see something needs to know whether to ask for a
 * permission, to correct what they typed, or to page whoever owns the API.
 * `not_found` is separate from `unavailable` because a support agent acts on
 * them differently: "that address does not match an account" sends them back to
 * the ticket, and "the API did not answer" sends them to Slack.
 */

export type ReadFailure = 'unauthenticated' | 'forbidden' | 'not_found' | 'unavailable';

/** Copy for each failure. One sentence, and it says what to do next. */
export function readFailureMessage(reason: ReadFailure): string {
  if (reason === 'unauthenticated') return 'Your session has ended. Sign in again to see this.';
  if (reason === 'forbidden') return 'You do not hold the permission this section reads with.';
  if (reason === 'not_found') return 'There is nothing recorded under that.';
  return 'JEIGER could not be reached, so this section has no data to show.';
}
