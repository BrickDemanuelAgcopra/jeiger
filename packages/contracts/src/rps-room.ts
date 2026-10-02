/**
 * The Colyseus room's contract — what `apps/api` tells the room, what the room
 * accepts from a client, and the names both sides must spell identically
 * (`RPS-2`, `RPS-6`; PDD §9.2; P59 · TASK-059, ADR-067).
 *
 * `rps.ts` is what the server **decides**; `rps-view-state.ts` is what a screen
 * **draws**. This file is the wire in between: the room is a third process that
 * must agree with both, and a name spelled twice is a name that drifts.
 *
 * ## The room is told, never asked to decide
 *
 * `RpsRoomViewSchema` is the body of `GET /internal/game/rooms/:gameId/state`.
 * It is absolute and seat-named, and it carries exactly what both players may
 * see at the same moment:
 *
 * - **no commit hash, ever** — a hash over a three-member set is three guesses
 *   from the pick it seals;
 * - **no pick of an open cycle** — one player may have revealed while the other
 *   has not, and a room that knew the first reveal could leak it;
 * - picks of **resolved** cycles only, which both players are shown anyway.
 *
 * ## Moves do not travel through the room
 *
 * A player commits and reveals on their own authenticated API routes (ADR-066
 * §7), so a compromised game server cannot pick on anybody's behalf. The room's
 * `commit` and `reveal` messages carry a cycle number and nothing else: they
 * mean "I have just moved, look again", and a client that sends one without
 * moving has only asked the room to re-read an unchanged row.
 */

import { z } from 'zod';

import { EntityIdSchema, IsoDateTimeSchema } from './primitives.js';
import { RPS_BANTER_HARD_MAX } from './rps-ai.js';
import { RpsSeatSchema } from './rps.js';
import {
  RpsCycleReasonSchema,
  RpsFallbackReasonSchema,
  RpsGameStateSchema,
  RpsHandSchema,
  type RpsCyclePhase,
  RpsCyclePhaseSchema,
  RpsEmoteIdSchema,
} from './rps-view-state.js';

/*
 * ---------------------------------------------------------------------------
 * Names three processes and an ingress must agree on
 * ---------------------------------------------------------------------------
 */

/** The room type clients match-make into. There is no other, and no lobby. */
export const RPS_ROOM_NAME = 'rps';

/**
 * The query parameter every request to the game host carries: `?game=<gameId>`.
 *
 * The ingress load-balances on it (`hash $arg_game consistent`), which is what
 * puts **both** players of one game on the same pod. A per-browser sticky
 * cookie cannot: it pins each browser to *a* pod, and two browsers pinned
 * independently are on different pods half the time. `apps/api`'s Helm test
 * asserts the annotation names this constant.
 */
export const RPS_ROOM_ROUTING_PARAM = 'game';

/**
 * The room JWT's audience and `typ` (PDD §9.2).
 *
 * `apps/api` mints with them and `apps/game` verifies with them. Written once
 * here because a verifier that spelled either differently would refuse every
 * token — or, worse, a minter that drifted would issue tokens some other
 * verifier accepts.
 */
export const RPS_ROOM_TOKEN_AUDIENCE = 'rps-room';
export const RPS_ROOM_TOKEN_TYPE = 'rps-room+jwt';

/** The HTTP header the service token travels in (`@ServiceToken()`). */
export const GAME_SERVICE_TOKEN_HEADER = 'x-jeiger-service-token';

/*
 * ---------------------------------------------------------------------------
 * The authoritative view the room is handed
 * ---------------------------------------------------------------------------
 */

/** One seat's progress in the open cycle: whether, never what. */
export const RpsRoomSeatProgressSchema = z
  .object({ committed: z.boolean(), revealed: z.boolean() })
  .strict();
export type RpsRoomSeatProgress = z.infer<typeof RpsRoomSeatProgressSchema>;

/** The cycle whose window is open. Absent once it resolves. */
export const RpsRoomOpenCycleSchema = z
  .object({
    cycleNo: z.int().positive(),
    opensAt: IsoDateTimeSchema,
    closesAt: IsoDateTimeSchema,
    challenger: RpsRoomSeatProgressSchema,
    challengee: RpsRoomSeatProgressSchema,
  })
  .strict();
export type RpsRoomOpenCycle = z.infer<typeof RpsRoomOpenCycleSchema>;

/** `RpsCycleResolution['kind']`, closed. */
export const RPS_CYCLE_RESOLUTION_KINDS = [
  'played',
  'forfeit',
  'replay',
  'cancel',
  'match_forfeit',
] as const;
export const RpsCycleResolutionKindSchema = z.enum(RPS_CYCLE_RESOLUTION_KINDS);

/** A decided cycle, absolute. Both picks are public once it is decided. */
export const RpsRoomResolvedCycleSchema = z
  .object({
    cycleNo: z.int().positive(),
    challengerPick: RpsHandSchema.nullable(),
    challengeePick: RpsHandSchema.nullable(),
    kind: RpsCycleResolutionKindSchema,
    reason: RpsCycleReasonSchema,
    /** `null` on a draw, a replay or a cancellation. */
    winner: RpsSeatSchema.nullable(),
    resolvedAt: IsoDateTimeSchema,
    /**
     * The trash-talk bot's one line about this cycle, or `null` (P84c).
     *
     * **Platform copy, addressed to both seats**, which is why it sits on the
     * cycle rather than beside the emote relay: nobody composed it and it has
     * no sender (`rps-ai.ts`). `null` is the ordinary state and is what every
     * surface renders today — the feature is off, no prompt is registered, and
     * a refusal leaves the column empty.
     *
     * It is the one field of a resolved cycle that can **arrive later**. The
     * line is written by a job after the decision committed, so a room that
     * read the cycle first sees `null` and fills it in on a later read; `null`
     * never replaces a line that was already shown.
     *
     * **`.default(null)`, and it is not decoration.** This object is two
     * things at once: the API's response, where `z.infer` keeps the field
     * required so `toRoomView` cannot forget it; and the payload of the room's
     * `cycle_resolved` **message**, which a client parses. During a rolling
     * deploy a new client joins rooms still running the old build, and on a
     * `.strict()` schema a missing field fails the **whole** parse — so the
     * resolution sheet would silently stop appearing for the length of the
     * deploy, over a line of decoration. `RpsRoomCycleSnapshotSchema` carries
     * the same allowance for the same reason.
     */
    banter: z.string().min(1).max(RPS_BANTER_HARD_MAX).nullable().default(null),
  })
  .strict();
export type RpsRoomResolvedCycle = z.infer<typeof RpsRoomResolvedCycleSchema>;

export const RpsRoomViewSchema = z
  .object({
    gameId: EntityIdSchema,
    eventId: EntityIdSchema,
    state: RpsGameStateSchema,
    bestOf: z.int().positive(),
    score: z
      .object({ challenger: z.int().nonnegative(), challengee: z.int().nonnegative() })
      .strict(),
    openCycle: RpsRoomOpenCycleSchema.nullable(),
    /** Ascending by `cycleNo`. */
    cycles: z.array(RpsRoomResolvedCycleSchema).readonly(),
    winner: RpsSeatSchema.nullable(),
    /** The seat that lost by forfeit, when the match was decided that way. */
    forfeitedBy: RpsSeatSchema.nullable(),
    fallbackReason: RpsFallbackReasonSchema.nullable(),
    decidedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type RpsRoomView = z.infer<typeof RpsRoomViewSchema>;

/**
 * PDD §9.2's three in-cycle phases, from the view alone.
 *
 * - `resolved` — the game is over (`Finished`, `Cancelled`, `Fallback`);
 * - `reveal` — both seats have committed and at least one has not revealed;
 * - `commit` — everything else, including a game whose first window has not
 *   opened yet (`cycleNo` is then 0).
 */
export function rpsRoomPhase(view: Pick<RpsRoomView, 'state' | 'openCycle'>): RpsCyclePhase {
  if (view.state === 'Finished' || view.state === 'Cancelled' || view.state === 'Fallback') {
    return 'resolved';
  }
  const open = view.openCycle;
  if (open !== null && open.challenger.committed && open.challengee.committed) return 'reveal';
  return 'commit';
}

/*
 * ---------------------------------------------------------------------------
 * What a client may send the room, and what the room broadcasts
 * ---------------------------------------------------------------------------
 */

/** `commit` and `reveal`: "I have just moved on the API — look again." */
export const RpsRoomNudgeSchema = z.object({ cycleNo: z.int().nonnegative() }).strict();
export type RpsRoomNudge = z.infer<typeof RpsRoomNudgeSchema>;

/**
 * `emote`: an emote **id**, relayed to the opponent and nowhere else.
 *
 * An identifier, not text. P12b's component contract allows any short string,
 * but a room that relayed free text would be a chat channel between two people
 * that bypasses every moderation step the messaging module applies (CLAUDE.md,
 * Media & upload safety; PRD §12 q340). The catalogue of emotes is PDD §9.4's
 * virtual goods (P102); until it exists a client renders the ids it knows and
 * ignores the rest.
 */
export const RpsRoomEmoteSchema = z.object({ emote: RpsEmoteIdSchema }).strict();
export type RpsRoomEmote = z.infer<typeof RpsRoomEmoteSchema>;

/** The three message types a client may send. Anything else is ignored. */
export const RPS_ROOM_CLIENT_MESSAGES = ['commit', 'reveal', 'emote'] as const;

/** What the room broadcasts beside its synced state. */
export const RPS_ROOM_SERVER_MESSAGES = [
  /** A cycle was decided — `RpsRoomResolvedCycle`. */
  'cycle_resolved',
  /** The match was decided — `{ winner, forfeitedBy }`. */
  'match_decided',
  /** The game ended undecided — `{ reason }` (`rps.double_no_pick = 'cancel'`). */
  'cancelled',
  /** PDD §9.2's fallback — `{ reason }`. */
  'fallback',
  /** An opponent's emote — `{ seat, emote }`. */
  'emote',
] as const;
export type RpsRoomServerMessage = (typeof RPS_ROOM_SERVER_MESSAGES)[number];

/*
 * ---------------------------------------------------------------------------
 * What a client receives (P62 · TASK-062)
 * ---------------------------------------------------------------------------
 *
 * The room's synced state is `apps/game/src/rooms/rps-state.ts`. A client
 * reads it as a plain snapshot (`JSON.parse(JSON.stringify(room.state))`) and
 * parses it here before drawing anything, so a field the room renames fails a
 * parse rather than a 3D scene. Absent values are `''` on the wire, as that
 * file documents, and are turned into `null` here. These schemas strip unknown
 * keys rather than refusing them: a snapshot is decoded by reflection on the
 * client and an extra key is a decoder detail, not a contract change.
 */

const emptyOr = <T extends z.ZodType>(schema: T) =>
  z.union([z.literal(''), schema]).transform((value) => (value === '' ? null : value));

export const RpsRoomSeatSnapshotSchema = z.object({
  connected: z.boolean(),
  committed: z.boolean(),
  revealed: z.boolean(),
  arenaSkin: z.string(),
  /*
   * P102a's equipped cosmetics, `''` for none. Optional for the rolling deploy
   * `banter` describes below: a client newer than its room still draws.
   */
  skin: emptyOr(z.string()).optional(),
  victoryAnimation: emptyOr(z.string()).optional(),
  badge: emptyOr(z.string()).optional(),
});
export type RpsRoomSeatSnapshot = z.infer<typeof RpsRoomSeatSnapshotSchema>;

export const RpsRoomCycleSnapshotSchema = z.object({
  cycleNo: z.int().positive(),
  challengerPick: emptyOr(RpsHandSchema),
  challengeePick: emptyOr(RpsHandSchema),
  kind: emptyOr(RpsCycleResolutionKindSchema),
  reason: emptyOr(RpsCycleReasonSchema),
  winner: emptyOr(RpsSeatSchema),
  resolvedAt: z.string(),
  /**
   * P84c's banter line, `null` when there is none.
   *
   * `.optional()` as well as `emptyOr`'s empty string, which the other fields
   * are not: during a rolling deploy a client that knows this field is joining
   * rooms that do not yet send it, and a required field would fail the **whole
   * snapshot** and blank an arena over a line of decoration. Absent and empty
   * are the same answer — there is no banter.
   */
  banter: z
    .string()
    .optional()
    .transform((value) => (value === undefined || value === '' ? null : value)),
});
export type RpsRoomCycleSnapshot = z.infer<typeof RpsRoomCycleSnapshotSchema>;

export const RpsRoomStateSnapshotSchema = z.object({
  gameId: z.string(),
  gameState: emptyOr(RpsGameStateSchema),
  phase: RpsCyclePhaseSchema,
  cycleNo: z.int().nonnegative(),
  bestOf: z.int().nonnegative(),
  opensAt: emptyOr(IsoDateTimeSchema),
  closesAt: emptyOr(IsoDateTimeSchema),
  challengerScore: z.int().nonnegative(),
  challengeeScore: z.int().nonnegative(),
  challenger: RpsRoomSeatSnapshotSchema,
  challengee: RpsRoomSeatSnapshotSchema,
  cycles: z.array(RpsRoomCycleSnapshotSchema).readonly(),
  winner: emptyOr(RpsSeatSchema),
  forfeitedBy: emptyOr(RpsSeatSchema),
  fallbackReason: emptyOr(RpsFallbackReasonSchema),
  syncedAt: z.string(),
});
export type RpsRoomStateSnapshot = z.infer<typeof RpsRoomStateSnapshotSchema>;

/** `match_decided`. */
export const RpsRoomMatchDecidedSchema = z
  .object({ winner: RpsSeatSchema.nullable(), forfeitedBy: RpsSeatSchema.nullable() })
  .strict();
export type RpsRoomMatchDecided = z.infer<typeof RpsRoomMatchDecidedSchema>;

/** `fallback`. `reason` is `null` while the grace period is still running. */
export const RpsRoomFallbackMessageSchema = z
  .object({ reason: RpsFallbackReasonSchema.nullable() })
  .strict();
export type RpsRoomFallbackMessage = z.infer<typeof RpsRoomFallbackMessageSchema>;

/** `emote`, as relayed to the opponent. */
export const RpsRoomEmoteRelaySchema = z
  .object({ seat: RpsSeatSchema, emote: RpsRoomEmoteSchema.shape.emote })
  .strict();
export type RpsRoomEmoteRelay = z.infer<typeof RpsRoomEmoteRelaySchema>;
