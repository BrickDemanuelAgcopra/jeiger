/**
 * The presentational contract for the Rock-Paper-Scissors game (`RPS-2`,
 * `RPS-3`, `RPS-4`, `RPS-5`, `RPS-6`; PDD §9).
 *
 * ## What this file is for
 *
 * Three things have to agree about what a game looks like on a screen: the REST
 * DTOs (P58), the Colyseus room schema (P59), and the two design-system layers
 * that draw it — `packages/ui/src/game` on the web and
 * `packages/ui-native/src/game` on iOS and Android. `RpsViewState` is that
 * agreement. A component takes it and renders; a component emits
 * `RpsClientMessage` and nothing else.
 *
 * ## The one rule everything here exists to enforce
 *
 * **The room is a view, not the truth** (CLAUDE.md → Real-time; PDD §9.2). The
 * cycle deadline lives in Postgres `rps_cycles` mirrored to a Redis TTL, and a
 * BullMQ delayed job resolves a forfeit whether or not any client is connected.
 * So:
 *
 * - `closesAt` is an **absolute instant supplied by the server**, never a
 *   duration a client counts down from its own start. A client clock that has
 *   drifted two minutes would otherwise lock a pick window early or late, and
 *   money depends on this window.
 * - **No component computes an outcome.** `lastCycleResult` and `finalResult`
 *   arrive decided. There is deliberately no beats-table in this package: a
 *   client that could name a winner is a client whose answer could differ from
 *   the server's, and `RPS-6` makes picks server-authoritative with
 *   commit-reveal precisely so that never happens.
 * - **`RPS-5`'s 0 % / 100 % arrives as data too** (`finalResult.myPercent`),
 *   because the binding to the cost share is a server decision recorded against
 *   the event, not an arithmetic identity a screen may assume.
 *
 * ## What is *not* here
 *
 * No socket, no room join, no nonce generation, no hashing. Committing is a
 * message with a finished hash in it; producing that hash is the client app's
 * job (P62, P63), not the design system's.
 */

import { z } from 'zod';

import { EntityIdSchema, IsoDateTimeSchema, MoneySchema } from './primitives.js';
import { RPS_BANTER_HARD_MAX } from './rps-ai.js';

/*
 * ---------------------------------------------------------------------------
 * PDD §9.1 — the game state machine
 *
 *   Challenge ──accept──▶ game.created ──▶ cycle 1..N ──▶ Result
 *       └─────reject──────▶ event.cancelled
 *
 *   each cycle: commit ──▶ reveal ──▶ resolved
 *   outage > rps.outage_grace_minutes ──▶ FIFTY_FIFTY fallback
 * ---------------------------------------------------------------------------
 */

/**
 * The five states a game can be in.
 *
 * `Fallback` is its own state rather than a flavour of `Cancelled` because the
 * event still confirms: PDD §9.2 has the cost share fall back to `FIFTY_FIFTY`
 * so that confirmation never blocks on the game server (NFR availability).
 * A cancelled game leaves the event with nothing decided; a fallback leaves it
 * decided by a different rule.
 */
export const RPS_GAME_STATES = [
  'Created',
  'InProgress',
  'Finished',
  'Cancelled',
  'Fallback',
] as const;
export const RpsGameStateSchema = z.enum(RPS_GAME_STATES);
export type RpsGameState = z.infer<typeof RpsGameStateSchema>;

/** The three phases within one cycle (PDD §9.1, §9.2 commit-reveal). */
export const RPS_CYCLE_PHASES = ['commit', 'reveal', 'resolved'] as const;
export const RpsCyclePhaseSchema = z.enum(RPS_CYCLE_PHASES);
export type RpsCyclePhase = z.infer<typeof RpsCyclePhaseSchema>;

/** The three signals. */
export const RPS_HANDS = ['rock', 'paper', 'scissors'] as const;
export const RpsHandSchema = z.enum(RPS_HANDS);
export type RpsHandKind = z.infer<typeof RpsHandSchema>;

/**
 * What the screen is showing — finer than the game state, because two phases
 * can share a state and need different surfaces.
 *
 * `commit`, `reveal` and `cycle_result` are all `InProgress`; `challenge` and
 * `waiting` are both `Created`. Ordered along the happy path, so a UI rendering
 * the machine as a rail can iterate rather than restate it.
 */
export const RPS_PHASES = [
  /** A challenge exists; the invitee has not accepted yet (`RPS-1`). */
  'challenge',
  /** Accepted; the room is open and waiting for both players (`RPS-2`). */
  'waiting',
  /** A cycle is open and the pick window is running (`RPS-3`). */
  'commit',
  /** Both commits are in; reveals are being verified (`RPS-6`). */
  'reveal',
  /** The cycle resolved — played, forfeited, or a draw to replay. */
  'cycle_result',
  /** The match is decided and bound to the cost share (`RPS-5`). */
  'match_result',
  /** Server outage: in grace, or fallen back to `FIFTY_FIFTY` (PDD §9.2). */
  'fallback',
  /** The game ended without a result — a rejected challenge, or `rps.double_no_pick = 'cancel'`. */
  'cancelled',
  /** The challenge was never answered inside `event.invite_expiry_hours`. */
  'expired',
] as const;
export const RpsPhaseSchema = z.enum(RPS_PHASES);
export type RpsPhase = z.infer<typeof RpsPhaseSchema>;

/**
 * Which PDD §9.1 state each phase resolves to.
 *
 * `expired` maps to `Cancelled`: PDD §9.1 names no expiry *of a game* — the
 * clock that runs out belongs to the invitation (`event.invite_expiry_hours`,
 * PDD §8.1 `Expired`). The phase exists so the screen can say "the challenge
 * expired" instead of "cancelled", while the state it resolves to stays one of
 * the five the game machine actually has.
 */
export const RPS_PHASE_GAME_STATE: Readonly<Record<RpsPhase, RpsGameState>> = {
  challenge: 'Created',
  waiting: 'Created',
  commit: 'InProgress',
  reveal: 'InProgress',
  cycle_result: 'InProgress',
  match_result: 'Finished',
  fallback: 'Fallback',
  cancelled: 'Cancelled',
  expired: 'Cancelled',
};

/** Phases after which nothing further happens in the room. */
export const TERMINAL_RPS_PHASES = [
  'match_result',
  'fallback',
  'cancelled',
  'expired',
] as const satisfies readonly RpsPhase[];

export function isTerminalRpsPhase(phase: RpsPhase): boolean {
  return (TERMINAL_RPS_PHASES as readonly RpsPhase[]).includes(phase);
}

/*
 * ---------------------------------------------------------------------------
 * Results — decided by the server, read by the client
 * ---------------------------------------------------------------------------
 */

/** A cycle outcome from *this viewer's* side. Draws replay (PDD §9.1). */
export const RPS_CYCLE_OUTCOMES = ['win', 'loss', 'draw'] as const;
export const RpsCycleOutcomeSchema = z.enum(RPS_CYCLE_OUTCOMES);
export type RpsCycleOutcome = z.infer<typeof RpsCycleOutcomeSchema>;

/**
 * How a cycle came to be decided.
 *
 * `forfeit` is one player missing the window; `double_no_pick` is neither
 * picking, which `rps.double_no_pick` (PDD §21, default `replay`) then resolves.
 * The reason is on the row because the screen says different things —
 * "Ravi didn't show" is not "scissors cut paper".
 */
export const RPS_CYCLE_REASONS = ['played', 'forfeit', 'double_no_pick'] as const;
export const RpsCycleReasonSchema = z.enum(RPS_CYCLE_REASONS);
export type RpsCycleReason = z.infer<typeof RpsCycleReasonSchema>;

/**
 * One resolved cycle.
 *
 * Both picks are nullable: a forfeited cycle has one, a double no-pick has
 * none, and a screen that assumed a hand would render an empty tile instead of
 * saying what happened.
 */
export const RpsCycleResultSchema = z
  .object({
    cycleNo: z.int().positive(),
    myPick: RpsHandSchema.nullable(),
    opponentPick: RpsHandSchema.nullable(),
    outcome: RpsCycleOutcomeSchema,
    reason: RpsCycleReasonSchema,
    /**
     * The trash-talk bot's one line about this cycle, or `null` (`AI-1`/P84c).
     *
     * **It is the one field on this row that nobody played.** Every other
     * field is a fact about two people's hands; this is platform copy shown to
     * *both* seats, which is why a surface that renders it has to say so — a
     * line attributed to the opponent would be a chat channel, and PDD §9's
     * emote relay is an id precisely so the room never becomes one (PRD §12
     * q340).
     *
     * `.optional()` as well as nullable, because `cycleResultFor` — the shared
     * projector three processes run — knows nothing about it and must not have
     * to. Absent and `null` are the same answer: there is no line, which is
     * every cycle until an operator turns `rps_trash_talk` on and registers a
     * prompt.
     *
     * Only the cycle a screen is **announcing** carries it as far as a reader:
     * the record keeps it, but a joke about a hand played an hour ago told at
     * the wrong moment is a lie about *when* (PRD §12 q595).
     */
    banter: z.string().min(1).max(RPS_BANTER_HARD_MAX).nullable().optional(),
  })
  .strict();
export type RpsCycleResult = z.infer<typeof RpsCycleResultSchema>;

/**
 * The match result and its cost-share binding (`RPS-5`).
 *
 * The percentages are the server's, not `outcome === 'win' ? 0 : 100`. PDD §8.3
 * apportionment is what actually charges a card, and a screen restating the
 * rule would show a number the ledger might not agree with.
 */
export const RpsFinalResultSchema = z
  .object({
    outcome: z.enum(['win', 'loss']),
    /** This viewer's share of the event cost, in percent. */
    myPercent: z.int().min(0).max(100),
    opponentPercent: z.int().min(0).max(100),
  })
  .strict();
export type RpsFinalResult = z.infer<typeof RpsFinalResultSchema>;

/**
 * Why the game fell back.
 *
 * One member, because PDD §9.2 names exactly one trigger: the game server
 * unavailable for `rps.outage_grace_minutes`. A second reason is a product
 * decision, not a schema gap.
 */
export const RPS_FALLBACK_REASONS = ['server_outage'] as const;
export const RpsFallbackReasonSchema = z.enum(RPS_FALLBACK_REASONS);
export type RpsFallbackReason = z.infer<typeof RpsFallbackReasonSchema>;

/*
 * ---------------------------------------------------------------------------
 * Presentation shapes
 * ---------------------------------------------------------------------------
 */

/**
 * The shape of an emote id, shared with `RpsRoomEmoteSchema` — and, since
 * P102a, of every virtual good's SKU (`VirtualGoodSkuSchema`).
 */
export const RpsEmoteIdSchema = z.string().regex(/^[a-z0-9_]{1,32}$/u, 'Expected an emote id');

/**
 * The victory animations a client knows how to draw (P102a; PRD §12 q1013).
 * Defined here rather than in `virtual-goods.ts` because that file imports
 * this one: the view state names the winner's animation, the catalogue names
 * the same list as an asset.
 */
export const RPS_VICTORY_ANIMATIONS = ['confetti', 'fireworks', 'spotlight', 'shockwave'] as const;
export const RpsVictoryAnimationSchema = z.enum(RPS_VICTORY_ANIMATIONS);
export type RpsVictoryAnimation = z.infer<typeof RpsVictoryAnimationSchema>;

/**
 * An equipped badge as a screen draws it (P102c): the catalogue's glyph and
 * the item's name, which is what a screen reader says for the glyph.
 */
export const RpsBadgeLookSchema = z
  .object({ glyph: z.string().min(1).max(8), label: z.string().min(1).max(60) })
  .strict();
export type RpsBadgeLook = z.infer<typeof RpsBadgeLookSchema>;

/**
 * A player as a screen shows one.
 *
 * Not a user id: this package is the boundary the design system renders, and a
 * component that took an id would have to fetch a name — which is exactly the
 * networking these components are forbidden from doing.
 */
export const RpsPlayerSchema = z
  .object({
    name: z.string().min(1).max(120),
    avatarUrl: z.url().optional(),
    verified: z.boolean().optional(),
    /** The badge this player has equipped (P102c), resolved by the client's catalogue. */
    badge: RpsBadgeLookSchema.optional(),
  })
  .strict();
export type RpsPlayer = z.infer<typeof RpsPlayerSchema>;

/** The running score, from this viewer's side. `bestOf` says what wins it. */
export const RpsScoresSchema = z
  .object({
    me: z.int().nonnegative(),
    opponent: z.int().nonnegative(),
  })
  .strict();
export type RpsScores = z.infer<typeof RpsScoresSchema>;

/**
 * How far this viewer has got in the current cycle.
 *
 * `committed` means the hash has been accepted; `revealed` means the pick and
 * nonce have been verified against it (PDD §9.2). The distinction is what the
 * arena draws — a sealed tile versus an open hand.
 */
export const RPS_COMMIT_STATES = ['none', 'committed', 'revealed'] as const;
export const RpsCommitStateSchema = z.enum(RPS_COMMIT_STATES);
export type RpsCommitState = z.infer<typeof RpsCommitStateSchema>;

/** `rps.render_mode` (PDD §21, §9.3): the 3D scene or its 2D fallback. */
export const RPS_RENDER_MODES = ['3d', '2d'] as const;
export const RpsRenderModeSchema = z.enum(RPS_RENDER_MODES);
export type RpsRenderMode = z.infer<typeof RpsRenderModeSchema>;

/**
 * The equipped cosmetics (PDD §9.4).
 *
 * Only the arena, because that is all a skin changes: the design's own rule is
 * "skins change floor and glow only, never the hands", and hands that varied by
 * skin would make a pick harder to read for the opponent.
 */
export const RpsSkinsSchema = z
  .object({
    /** The viewer's own `arena_theme` SKU: the floor, the grid and the accent. */
    arena: z.string().min(1).max(64),
    /**
     * Each seat's `skin` SKU (P102c) — the glow its hand is lit by — or `null`
     * for the arena's own glow. The ring is the viewer's. Absent where no
     * catalogue was read, which draws the arena's glow for both.
     */
    glow: z
      .object({ me: RpsEmoteIdSchema.nullable(), opponent: RpsEmoteIdSchema.nullable() })
      .strict()
      .optional(),
  })
  .strict();
export type RpsSkins = z.infer<typeof RpsSkinsSchema>;

/*
 * ---------------------------------------------------------------------------
 * The view state
 * ---------------------------------------------------------------------------
 */

/**
 * Everything a Rock-Paper-Scissors surface renders.
 *
 * Every component in `packages/ui/src/game` and `packages/ui-native/src/game`
 * takes this and emits only `RpsClientMessage`. P58's DTOs and P59's room
 * schema exist to satisfy it.
 *
 * ## Four fields the design needs that the state machine does not
 *
 * `me`, `opponent`, `eventTitle` and `stake` are presentation, not lifecycle.
 * They are here because every screen in the imported kit renders them — an
 * avatar and a name in the arena header, "Tonkotsu ramen set · Kōya Izakaya"
 * under the challenge, "$72.00 on the line" in the stake bar — and a component
 * that had to look them up would need the network it is forbidden.
 */
export const RpsViewStateSchema = z
  .object({
    /**
     * The game. In `challenge` this is the challenge's own id — the server owns
     * identity in both cases and the client only echoes it back.
     */
    gameId: EntityIdSchema,
    /** The Date Event the game decides the cost share for (`RPS-5`). */
    eventId: EntityIdSchema,
    /** What the event is, in words. The screens all name it. */
    eventTitle: z.string().min(1).max(200),

    phase: RpsPhaseSchema,

    /** 1-based. `0` before the first cycle opens — `challenge` and `waiting`. */
    cycleNo: z.int().nonnegative(),
    /** `rps.best_of` (PDD §21, default 3). Passed in; never assumed by a component. */
    bestOf: z.int().positive(),

    /**
     * When the clock on this phase runs out, absolute.
     *
     * `commit` — the pick window's `closes_at` from `rps_cycles`
     * (`rps.cycle_minutes`). `fallback` — the end of the outage grace
     * (`rps.outage_grace_minutes`). `challenge` — the invitation's expiry.
     *
     * `null` means no clock is running, which in `fallback` is the difference
     * between "paused, will resume" and "the fallback has been applied".
     */
    closesAt: IsoDateTimeSchema.nullable(),

    scores: RpsScoresSchema,
    myCommit: RpsCommitStateSchema,
    /** Colyseus `allowReconnection` is in flight when this is false (PDD §9.2). */
    opponentConnected: z.boolean(),
    opponentCommitted: z.boolean(),

    me: RpsPlayerSchema,
    opponent: RpsPlayerSchema,
    /** The event's estimated cost. Absent while the venue has not quoted one. */
    stake: MoneySchema.optional(),

    /**
     * The cycle the screen is announcing *now*.
     *
     * Not the same as `cycles.at(-1)`: a resolved cycle stays in the record
     * once the next one opens, but nothing is being announced any more.
     */
    lastCycleResult: RpsCycleResultSchema.optional(),
    /** Every cycle decided so far — the match-result chips and the history row. */
    cycles: z.array(RpsCycleResultSchema).max(64).readonly().optional(),

    finalResult: RpsFinalResultSchema.optional(),
    fallbackReason: RpsFallbackReasonSchema.optional(),

    renderMode: RpsRenderModeSchema,
    skins: RpsSkinsSchema,
    /**
     * The match winner's equipped victory animation (P102c), in `match_result`
     * only — whoever won, both screens play it. Absent when the winner has
     * none equipped, or the result was not decided by a winner.
     */
    victory: RpsVictoryAnimationSchema.optional(),
  })
  .strict();
export type RpsViewState = z.infer<typeof RpsViewStateSchema>;

/** The PDD §9.1 state this view is in, without a caller restating the map. */
export function rpsGameState(state: Pick<RpsViewState, 'phase'>): RpsGameState {
  return RPS_PHASE_GAME_STATE[state.phase];
}

/*
 * ---------------------------------------------------------------------------
 * What a component may send
 * ---------------------------------------------------------------------------
 */

/** A `sha256` digest, lower-case hex — `sha256(pick ‖ nonce)` (PDD §9.2). */
export const RpsCommitHashSchema = z
  .string()
  .length(64)
  .regex(/^[0-9a-f]{64}$/u, 'Expected a lower-case hex sha256 digest');

/**
 * The nonce that was hashed with the pick.
 *
 * Hex, and long enough that the commit cannot be brute-forced back to a hand:
 * there are only three picks, so a short nonce makes the commitment decorative.
 */
export const RpsNonceSchema = z
  .string()
  .min(32)
  .max(128)
  .regex(/^[0-9a-f]+$/u, 'Expected a lower-case hex nonce');

/**
 * Everything a game component is allowed to emit.
 *
 * Three members, and the list is the point: a component that could send
 * anything else would be a component making a decision the server owns.
 * Navigation ("open the event", "rematch") is a plain callback, not a message —
 * it never reaches the room.
 */
export const RpsClientMessageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('commit'), hash: RpsCommitHashSchema }).strict(),
  z.object({ type: z.literal('reveal'), pick: RpsHandSchema, nonce: RpsNonceSchema }).strict(),
  /**
   * An emote **id** — `^[a-z0-9_]{1,32}$`, the same rule the room applies
   * (`RpsRoomEmoteSchema`, PRD §12 q340). P12b allowed any short string; a
   * component that could emit free text would be a chat channel outside every
   * moderation step, so the two schemas now agree.
   */
  z.object({ type: z.literal('emote'), emote: RpsEmoteIdSchema }).strict(),
]);
export type RpsClientMessage = z.infer<typeof RpsClientMessageSchema>;

/** The `type` discriminators, for exhaustiveness checks and tests. */
export const RPS_CLIENT_MESSAGE_TYPES = ['commit', 'reveal', 'emote'] as const;
export type RpsClientMessageType = (typeof RPS_CLIENT_MESSAGE_TYPES)[number];
