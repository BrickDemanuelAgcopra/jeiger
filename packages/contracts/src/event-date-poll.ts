/**
 * A party's date poll — TASK-260 (`EVT-24`, PRD §12 q1486, after Partiful's
 * "Poll your guests").
 *
 * Not sure of the date yet: the host offers two to five dates; the people
 * invited say which they can make (any number); the host picks one, which
 * becomes the event's start and closes the poll. Until then the event keeps
 * the first option as a provisional start, so its RSVP deadline and reminders
 * have a time to work from.
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';

export const DATE_POLL_OPTIONS_MIN = 2;
export const DATE_POLL_OPTIONS_MAX = 5;

/** `PUT /events/:eventId/date-poll`: the host's options, in order. */
export const DatePollWriteSchema = z
  .object({
    options: z
      .array(IsoDateTimeSchema)
      .min(DATE_POLL_OPTIONS_MIN)
      .max(DATE_POLL_OPTIONS_MAX)
      .refine((values) => new Set(values).size === values.length, {
        message: 'Offer each date once.',
      }),
  })
  .strict();
export type DatePollWrite = z.infer<typeof DatePollWriteSchema>;

/** `POST /events/:eventId/date-poll/vote`: the options this person can make (indexes). */
export const DatePollVoteSchema = z
  .object({
    options: z
      .array(
        z
          .int()
          .min(0)
          .max(DATE_POLL_OPTIONS_MAX - 1),
      )
      .max(DATE_POLL_OPTIONS_MAX),
  })
  .strict();
export type DatePollVote = z.infer<typeof DatePollVoteSchema>;

/** `POST /events/:eventId/date-poll/pick`: the host's choice. */
export const DatePollPickSchema = z
  .object({
    option: z
      .int()
      .min(0)
      .max(DATE_POLL_OPTIONS_MAX - 1),
  })
  .strict();
export type DatePollPick = z.infer<typeof DatePollPickSchema>;

export const DatePollViewSchema = z
  .object({
    eventId: IdSchema,
    options: z.array(
      z
        .object({
          startsAt: IsoDateTimeSchema,
          votes: z.int().min(0),
          mine: z.boolean(),
        })
        .strict(),
    ),
    /** The index the host picked, or `null` while the poll is open. */
    picked: z.int().nullable(),
    /** This viewer may vote (invited, and the poll is open). */
    mayVote: z.boolean(),
    /** This viewer may pick (a host, and the poll is open). */
    mayPick: z.boolean(),
  })
  .strict();
export type DatePollView = z.infer<typeof DatePollViewSchema>;
