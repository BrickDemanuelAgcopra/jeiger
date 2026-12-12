/**
 * A venue's own hours on its courts — TASK-284 (`EVT-25`, `BIZ-11`; PRD §12
 * q1498 (3)).
 *
 * The Halo Hub's grid marks hours "Blocked" and OpenCourt's marks Coaching,
 * Open play and Tournament (both read 2026-12-12): hours the venue keeps for
 * itself, which no organizer can book. A block names the offer, its units, a
 * half-open span and a kind; its cells are taken exactly as a booking's are,
 * so the calendar, the hold and the acceptance all see them through the one
 * read of held cells, and the calendar says which kind took a court — never a
 * booking's organizer.
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';

const MS_PER_HOUR = 3_600_000;

/** What the venue keeps the hours for; `blocked` is maintenance or private use. */
export const VENUE_BLOCK_KINDS = ['blocked', 'coaching', 'open_play', 'tournament'] as const;
export const VenueBlockKindSchema = z.enum(VENUE_BLOCK_KINDS);
export type VenueBlockKind = z.infer<typeof VenueBlockKindSchema>;

/** The longest one block may run: two weeks (a resurfacing, a tournament week). */
export const VENUE_BLOCK_HOURS_MAX = 14 * 24;
/** The most upcoming blocks one venue may keep. */
export const VENUE_BLOCKS_MAX = 500;
export const VENUE_BLOCK_NOTE_MAX = 120;

/** `POST /businesses/:businessId/venue-blocks`. */
export const VenueBlockWriteSchema = z
  .object({
    venueTypeId: IdSchema,
    unitIds: z.array(IdSchema).min(1).max(50),
    start: IsoDateTimeSchema,
    end: IsoDateTimeSchema,
    kind: VenueBlockKindSchema,
    note: z.string().trim().max(VENUE_BLOCK_NOTE_MAX).nullable().optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    const span = Date.parse(body.end) - Date.parse(body.start);
    if (!(span > 0)) {
      ctx.addIssue({ code: 'custom', path: ['end'], message: 'End after the start.' });
    } else if (span > VENUE_BLOCK_HOURS_MAX * MS_PER_HOUR) {
      ctx.addIssue({
        code: 'custom',
        path: ['end'],
        message: `A block runs at most ${String(VENUE_BLOCK_HOURS_MAX / 24)} days.`,
      });
    }
    if (new Set(body.unitIds).size !== body.unitIds.length) {
      ctx.addIssue({ code: 'custom', path: ['unitIds'], message: 'Name each unit once.' });
    }
  });
export type VenueBlockWrite = z.infer<typeof VenueBlockWriteSchema>;

export const VenueBlockSchema = z
  .object({
    id: IdSchema,
    venueTypeId: IdSchema,
    unitIds: z.array(IdSchema),
    start: IsoDateTimeSchema,
    end: IsoDateTimeSchema,
    kind: VenueBlockKindSchema,
    note: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type VenueBlock = z.infer<typeof VenueBlockSchema>;

/** `GET /businesses/:businessId/venue-blocks`: the blocks not yet over, soonest first. */
export const VenueBlockListSchema = z.object({ blocks: z.array(VenueBlockSchema) }).strict();
export type VenueBlockList = z.infer<typeof VenueBlockListSchema>;

/** Why a block was refused beyond its shape. */
export const VENUE_BLOCK_REFUSALS = [
  /** A unit is not one of the offer's active units. */
  'unknown_unit',
  /** A booking, a hold or another block already takes a cell for part of the span. */
  'unit_taken',
  /** The venue keeps `VENUE_BLOCKS_MAX` upcoming blocks already. */
  'too_many',
] as const;
export type VenueBlockRefusal = (typeof VENUE_BLOCK_REFUSALS)[number];
