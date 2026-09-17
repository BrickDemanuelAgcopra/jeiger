/**
 * What the player-facing game routes answer (`RPS-2`, `RPS-3`, `RPS-6`; P58's
 * DTOs, parsed by the P62 web client and P63's app).
 *
 * `rps-room.ts` is what the *room* is told and shows; this file is what the
 * *API* tells a player over HTTP. A client parses every one of these with the
 * schema rather than casting (P51, P56): a shape the API changes fails a parse
 * here instead of drawing a wrong arena, and `.strict()` is what turns a
 * quietly added field into a visible failure.
 *
 * `RpsClientRulesSchema` is the one place the browser learns three PDD §21
 * rows — `rps.render_mode`, `rps.reminders`, `rps.outage_grace_minutes` — as
 * a narrow read on the module that owns them (`GET /games/:gameId`), so no
 * client holds a product rule as a constant and no other module reads `rps.*`.
 */

import { z } from 'zod';

import { EntityIdSchema, IsoDateTimeSchema } from './primitives.js';
import { RpsSeatSchema } from './rps.js';
import { RpsGameStateSchema, RpsRenderModeSchema } from './rps-view-state.js';

/** The `rps.*` rows a client renders by. Read, never assumed. */
export const RpsClientRulesSchema = z
  .object({
    /** `rps.render_mode` (PDD §9.3): the scene to draw, before any device fallback. */
    renderMode: RpsRenderModeSchema,
    /** `rps.reminders`: the countdown offsets the HUD names, in minutes. */
    reminders: z.array(z.int().positive()).readonly(),
    /** `rps.outage_grace_minutes`: how long the fallback notice's grace ring is. */
    outageGraceMinutes: z.int().positive(),
  })
  .strict();
export type RpsClientRules = z.infer<typeof RpsClientRulesSchema>;

/** One cycle from the caller's own side — never the opponent's commit. */
export const GameCycleViewSchema = z
  .object({
    cycleNo: z.int().positive(),
    opensAt: IsoDateTimeSchema,
    closesAt: IsoDateTimeSchema,
    committed: z.boolean(),
    revealed: z.boolean(),
    /** The stored resolution, once decided. Opaque here; the room view names it. */
    result: z.unknown().optional(),
  })
  .strict();
export type GameCycleView = z.infer<typeof GameCycleViewSchema>;

/** `GET /games/:gameId`. */
export const GameViewSchema = z
  .object({
    id: EntityIdSchema,
    eventId: EntityIdSchema,
    state: RpsGameStateSchema,
    /** Which seat the caller holds. */
    seat: RpsSeatSchema,
    bestOf: z.int().positive(),
    myScore: z.int().nonnegative(),
    opponentScore: z.int().nonnegative(),
    currentCycle: GameCycleViewSchema.optional(),
    /** Set once the match is decided, from the caller's side. */
    outcome: z.enum(['win', 'loss']).optional(),
    rules: RpsClientRulesSchema,
  })
  .strict();
export type GameView = z.infer<typeof GameViewSchema>;

/**
 * `GET /games/:gameId/room-token`.
 *
 * `url` is the API's own `COLYSEUS_URL` and today the in-cluster address (PRD
 * §12 q339): a browser client connects to its build-time public value and
 * treats this field as informational.
 */
export const RoomTokenSchema = z
  .object({
    token: z.string().min(1),
    expiresAt: IsoDateTimeSchema,
    url: z.string(),
  })
  .strict();
export type RoomToken = z.infer<typeof RoomTokenSchema>;

/** `POST /games/:gameId/commit`. */
export const CommitAcceptedSchema = z
  .object({ cycleNo: z.int().positive(), bothCommitted: z.boolean() })
  .strict();
export type CommitAccepted = z.infer<typeof CommitAcceptedSchema>;

/** `POST /games/:gameId/reveal`. */
export const RevealAcceptedSchema = z
  .object({ cycleNo: z.int().positive(), resolved: z.boolean() })
  .strict();
export type RevealAccepted = z.infer<typeof RevealAcceptedSchema>;
