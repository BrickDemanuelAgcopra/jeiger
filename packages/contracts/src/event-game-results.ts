/**
 * A friendly game's scores — TASK-262 (`EVT-24`, PRD §12 q1486, after Reclub,
 * Playtomic and 18Birdies).
 *
 * After the start, anybody playing enters a result — two sides and a score —
 * and somebody else confirms it (Playtomic: the other side accepts). Rows are
 * never edited: a correction is a new result, and the confirmation is set once.
 * Only a confirmed result of a **competitive** game moves a rating (TASK-262b).
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';

export const GAME_RESULT_SIDE_MAX = 60;
export const GAME_RESULT_ROUNDS_MAX = 50;

const SideSchema = z
  .object({
    /** "Ana & Ben", "Shirts", "Lane 2". */
    label: z.string().trim().min(1).max(GAME_RESULT_SIDE_MAX),
    /** The accounts on that side, when they are known (a rating needs them). */
    userIds: z.array(IdSchema).max(6).default([]),
  })
  .strict();

/** `POST /events/:eventId/results`. */
export const GameResultWriteSchema = z
  .object({
    round: z.int().min(1).max(GAME_RESULT_ROUNDS_MAX),
    sides: z.tuple([SideSchema, SideSchema]),
    /** Points, games, frames or strokes, one per side, in the sides' order. */
    score: z.tuple([z.int().min(0).max(10_000), z.int().min(0).max(10_000)]),
  })
  .strict();
export type GameResultWrite = z.infer<typeof GameResultWriteSchema>;

export const GameResultSchema = z
  .object({
    id: IdSchema,
    round: z.int(),
    sides: z.tuple([SideSchema, SideSchema]),
    score: z.tuple([z.int(), z.int()]),
    enteredBy: IdSchema,
    confirmedBy: IdSchema.nullable(),
    confirmedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type GameResult = z.infer<typeof GameResultSchema>;

/** A result as one viewer reads it: may they confirm it? */
export const GameResultItemSchema = GameResultSchema.extend({ mayConfirm: z.boolean() }).strict();
export type GameResultItem = z.infer<typeof GameResultItemSchema>;

export const GameResultListSchema = z
  .object({
    items: z.array(GameResultItemSchema),
    /** Whether this viewer may enter a result now (playing, and the game has started). */
    mayEnter: z.boolean(),
  })
  .strict();
export type GameResultList = z.infer<typeof GameResultListSchema>;

/** May this person confirm that result? Somebody other than who entered it, once. */
export function mayConfirmResult(result: GameResult, viewerId: string): boolean {
  return result.confirmedAt === null && result.enteredBy !== viewerId;
}
