/**
 * Pure helpers the dating screens share (P72 · TASK-072).
 *
 * Nothing here *decides* anything the API decides. Who may write first, whether
 * a chat is locked, whether Backtrack has something to undo — every one of those
 * arrives on the wire (`DatingMatch.firstMove`, `.chat`, `DatingSwipeStatus`).
 * What lives here is how a screen *says* them: which sentence key, how long is
 * left, which wallet row. Imported by Server and Client Components alike, so no
 * `server-only` import and no `Date.now()` — the caller passes `now`, which is
 * what lets a countdown's first paint match between server and browser.
 */

import type { OpeningMove } from '@jeiger/contracts';

/**
 * One person as a dating card draws them — hydrated on the server from the
 * public profile and gallery (`lib/server/dating.ts`), serialisable across the
 * client boundary, and carrying nothing the privacy rules did not let through.
 */
export interface PersonCard {
  readonly userId: string;
  readonly name: string | null;
  readonly bio: string | null;
  /** The server's own badge labels. */
  readonly badges: readonly string[];
  readonly verified: boolean;
  /**
   * The first approved photograph of their gallery.
   *
   * `sensitive` and `previewUrl` ride with it (`MED-1`, P85a): a card that
   * carried only the URL would draw a covered photograph uncovered, and the
   * decision is the server's — nothing here may re-derive it.
   */
  readonly photo: {
    readonly mediaId: string;
    readonly url: string;
    readonly srcSet: string;
    readonly sensitive: boolean;
    readonly previewUrl: string;
  } | null;
  readonly distanceKm: number | null;
  /** Outside the viewer's filters, shown because they ran out ("show others"). */
  readonly relaxed: boolean;
  /** The person's Opening Moves, when their profile shows them. */
  readonly openingMoves: readonly OpeningMove[];
}

/*
 * The rules that say what a match's state *means* on screen moved to
 * `@jeiger/contracts` (`dating-presentation.ts`) at P73, when the phone needed
 * the same answers — a second copy could have told the two clients different
 * things about one match. Re-exported so this app's imports did not move.
 */
export {
  creditsOf,
  firstMoveKey,
  isPipelineStep,
  minutesLeft,
  resetsAtOf,
  splitMinutes,
  timerRunning,
  type FirstMoveKey,
} from '@jeiger/contracts';
