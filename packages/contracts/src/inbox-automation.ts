/**
 * Inbox automation for a business (TASK-332 · `INB-2`, PRD §12 q1520).
 *
 * Four things a business sets once and the inbox then does for it:
 *
 * | | When | What |
 * | --- | --- | --- |
 * | **Saved replies** | never on its own | text a team member inserts into the composer |
 * | **Instant reply** | a customer's first message in a thread | one automatic line, once per thread |
 * | **Away message** | a customer's message while the business is away | one automatic line, once per away period |
 * | **Follow-ups** | the business wrote last and the customer has not answered | up to a few lines, hours apart |
 *
 * Every automatic line is written **into the thread**, marked as automatic, so
 * the customer and the team read the same conversation. The customer is also
 * told by email and push (`business.automatic_reply`, under their own
 * notification settings; the template ships with no copy and switched off, so
 * nothing leaves until an administrator writes it). **No SMS is sent** by this feature:
 * a text needs a registered sender and quiet hours, and neither is set up
 * (PRD §12 q1340), so the channel is not offered rather than offered and
 * silently dropped.
 *
 * A follow-up sequence **stops** the moment the customer writes anything, opts
 * out (`isInboxOptOut`), books with the business (`inboxBookingOf`), or the
 * thread is closed — judged again at the instant a line is due, never only
 * when it was scheduled.
 *
 * The limits are `inbox.automation_rules`, which has **no default**: until an
 * administrator writes them the feature is closed everywhere.
 */

import { z } from 'zod';

import type { FieldError } from './errors.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';

/** `inbox.automation_rules` — the platform's limits. */
export const InboxAutomationRulesSchema = z
  .object({
    /** The most saved replies one business keeps. */
    savedRepliesMax: z.int().min(1).max(200),
    /** The most follow-ups in one sequence. */
    followUpsMax: z.int().min(0).max(10),
    /** The soonest and the latest a follow-up may be sent after the business's last message. */
    followUpMinHours: z.int().min(1).max(720),
    followUpMaxHours: z.int().min(1).max(2160),
    /** The longest an automatic line or a saved reply may be. */
    bodyMax: z.int().min(20).max(2000),
  })
  .strict()
  .refine((rules) => rules.followUpMinHours <= rules.followUpMaxHours, {
    message: 'The soonest follow-up cannot be later than the latest.',
    path: ['followUpMinHours'],
  });
export type InboxAutomationRules = z.infer<typeof InboxAutomationRulesSchema>;

const AutomaticLineSchema = z
  .object({ enabled: z.boolean(), body: z.string().trim().max(2000) })
  .strict();

/** `PUT /businesses/:id/inbox-automation`. */
export const InboxAutomationWriteSchema = z
  .object({
    instantReply: AutomaticLineSchema,
    away: AutomaticLineSchema.extend({
      /** When the business is back. `null` is "until I turn it off". */
      until: IsoDateTimeSchema.nullable(),
    }).strict(),
    followUps: z
      .array(
        z
          .object({
            /** Hours after the business's last message. */
            afterHours: z.int().min(1).max(2160),
            body: z.string().trim().min(1).max(2000),
          })
          .strict(),
      )
      .max(10),
  })
  .strict();
export type InboxAutomationWrite = z.infer<typeof InboxAutomationWriteSchema>;

/** What a business that has saved nothing has: everything off. */
export const EMPTY_INBOX_AUTOMATION: InboxAutomationWrite = {
  instantReply: { enabled: false, body: '' },
  away: { enabled: false, body: '', until: null },
  followUps: [],
};

/** `GET /businesses/:id/inbox-automation`. */
export const InboxAutomationViewSchema = z
  .object({
    /** The limits where the business is, or `null` while the feature is closed there. */
    rules: InboxAutomationRulesSchema.nullable(),
    settings: InboxAutomationWriteSchema,
  })
  .strict();
export type InboxAutomationView = z.infer<typeof InboxAutomationViewSchema>;

export const SavedReplyWriteSchema = z
  .object({
    title: z.string().trim().min(1).max(80),
    body: z.string().trim().min(1).max(2000),
  })
  .strict();
export type SavedReplyWrite = z.infer<typeof SavedReplyWriteSchema>;

export const SavedReplySchema = z
  .object({ id: IdSchema, title: z.string(), body: z.string(), updatedAt: IsoDateTimeSchema })
  .strict();
export type SavedReply = z.infer<typeof SavedReplySchema>;

export const SavedReplyListSchema = z.object({ items: z.array(SavedReplySchema) }).strict();

/**
 * What is wrong with settings under the platform's limits, box by box.
 *
 * A line that is switched on has words; a sequence is no longer than allowed,
 * each step inside the allowed hours and **later than the one before**, so two
 * lines never fall due together.
 */
export function inboxAutomationProblems(
  input: InboxAutomationWrite,
  rules: InboxAutomationRules,
): FieldError[] {
  const problems: FieldError[] = [];
  const line = (path: string, value: { enabled: boolean; body: string }): void => {
    if (value.enabled && value.body.trim().length === 0) {
      problems.push({
        path: `${path}.body`,
        code: 'required',
        message: 'Write the message first.',
      });
    } else if (value.body.length > rules.bodyMax) {
      problems.push({
        path: `${path}.body`,
        code: 'too_long',
        message: `Keep it to ${String(rules.bodyMax)} characters.`,
      });
    }
  };
  line('instantReply', input.instantReply);
  line('away', input.away);

  if (input.followUps.length > rules.followUpsMax) {
    problems.push({
      path: 'followUps',
      code: 'too_many',
      message:
        rules.followUpsMax === 0
          ? 'Follow-ups are not available here.'
          : `At most ${String(rules.followUpsMax)} follow-ups.`,
    });
  }
  let previous = 0;
  input.followUps.forEach((step, index) => {
    if (step.body.length > rules.bodyMax) {
      problems.push({
        path: `followUps.${String(index)}.body`,
        code: 'too_long',
        message: `Keep it to ${String(rules.bodyMax)} characters.`,
      });
    }
    if (step.afterHours < rules.followUpMinHours || step.afterHours > rules.followUpMaxHours) {
      problems.push({
        path: `followUps.${String(index)}.afterHours`,
        code: 'out_of_range',
        message: `Between ${String(rules.followUpMinHours)} and ${String(rules.followUpMaxHours)} hours.`,
      });
    } else if (step.afterHours <= previous) {
      problems.push({
        path: `followUps.${String(index)}.afterHours`,
        code: 'not_later',
        message: 'Each follow-up has to be later than the one before it.',
      });
    }
    previous = Math.max(previous, step.afterHours);
  });
  return problems;
}

/**
 * The words that end automatic messages in a thread, as a customer types them.
 * The carriers' own list for texts, honoured in the inbox too: somebody who
 * writes STOP means it wherever they write it.
 */
export const INBOX_OPT_OUT_WORDS = [
  'stop',
  'stopall',
  'unsubscribe',
  'cancel',
  'end',
  'quit',
] as const;

/** Whether a message is an opt-out: one of the words on its own, whatever its case or punctuation. */
export function isInboxOptOut(body: string): boolean {
  const word = body
    .trim()
    .toLowerCase()
    .replace(/[.!\s]+$/u, '');
  return (INBOX_OPT_OUT_WORDS as readonly string[]).includes(word);
}

/** Whether a business is away at an instant: switched on, with words, and not yet back. */
export function awayAt(away: InboxAutomationWrite['away'], now: Date): boolean {
  if (!away.enabled || away.body.trim().length === 0) return false;
  return away.until === null || Date.parse(away.until) > now.getTime();
}

/** What a scheduled follow-up is: waiting, sent, or stopped before it was due. */
export const INBOX_FOLLOW_UP_STATUSES = ['pending', 'sent', 'stopped'] as const;
export type InboxFollowUpStatus = (typeof INBOX_FOLLOW_UP_STATUSES)[number];

/** Why a follow-up was not sent. Kept on the row, so "why did they not hear back" has an answer. */
export const INBOX_FOLLOW_UP_STOPS = [
  'customer_replied',
  'opted_out',
  'customer_booked',
  'thread_closed',
  'business_wrote_again',
  'switched_off',
] as const;
export type InboxFollowUpStop = (typeof INBOX_FOLLOW_UP_STOPS)[number];

const HOUR_MS = 3_600_000;

/** When a step falls due: its hours after the business's message it follows. */
export function followUpDueAt(anchorAt: Date, afterHours: number): Date {
  return new Date(anchorAt.getTime() + afterHours * HOUR_MS);
}

/**
 * Whether a follow-up that has fallen due is sent, and why not — the first
 * reason in a fixed order. Asked at the instant it is due, from facts read
 * then: nothing decided when it was scheduled is trusted.
 */
export function followUpVerdict(facts: {
  /** The business's message the sequence follows. */
  readonly anchorAt: Date;
  /** The customer's newest message in the thread, if any. */
  readonly customerLastAt: Date | null;
  /** The customer's newest booking with the business that the inbox has heard of, if any. */
  readonly customerBookedAt: Date | null;
  /** The business's newest message in the thread. */
  readonly businessLastAt: Date | null;
  readonly optedOut: boolean;
  /** The thread can still be written in. */
  readonly threadOpen: boolean;
  /** The feature is open and the business still has this step. */
  readonly stillConfigured: boolean;
}): 'send' | InboxFollowUpStop {
  if (facts.optedOut) return 'opted_out';
  if (facts.customerLastAt !== null && facts.customerLastAt.getTime() > facts.anchorAt.getTime()) {
    return 'customer_replied';
  }
  // They booked: what the sequence was asking for has happened.
  if (
    facts.customerBookedAt !== null &&
    facts.customerBookedAt.getTime() > facts.anchorAt.getTime()
  ) {
    return 'customer_booked';
  }
  if (!facts.threadOpen) return 'thread_closed';
  // A newer message from the business started a new sequence of its own.
  if (facts.businessLastAt !== null && facts.businessLastAt.getTime() > facts.anchorAt.getTime()) {
    return 'business_wrote_again';
  }
  if (!facts.stillConfigured) return 'switched_off';
  return 'send';
}

/** The domain events that can say a customer booked with a business. */
export const INBOX_BOOKING_EVENTS = [
  'reservation.updated',
  'service_appointment.updated',
  'venue.booking.updated',
] as const;
export type InboxBookingEvent = (typeof INBOX_BOOKING_EVENTS)[number];

/**
 * Which state of each event is "they booked". A reservation that is only
 * `held` is a slot kept while its form is filled in, and expires on its own;
 * an appointment or a venue booking the customer has asked for is their act
 * whether or not the business has answered yet.
 */
const INBOX_BOOKING_STATES: Readonly<Record<InboxBookingEvent, readonly string[]>> = {
  'reservation.updated': ['confirmed'],
  'service_appointment.updated': ['requested', 'confirmed'],
  'venue.booking.updated': ['requested', 'accepted'],
};

/**
 * Who booked with which business, as one of the booking events says it — or
 * `null` when the event is not a booking (a cancellation, a hold, a guest with
 * no account).
 *
 * A reservation and an appointment name their customer (`userId`). A venue
 * booking names only its event, so its customer is the **person who acted**
 * (`actorId`: the organizer asking); the caller must still set aside an actor
 * who works at the business, whose "accepted" is the venue's answer.
 */
export function inboxBookingOf(
  name: InboxBookingEvent,
  payload: unknown,
  actorId: string | null,
): { readonly businessId: string; readonly userId: string } | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const fields = payload as Readonly<Record<string, unknown>>;
  const state = name === 'reservation.updated' ? fields['change'] : fields['status'];
  if (typeof state !== 'string' || !INBOX_BOOKING_STATES[name].includes(state)) return null;
  const userId = name === 'venue.booking.updated' ? actorId : fields['userId'];
  const businessId = fields['businessId'];
  if (typeof businessId !== 'string' || typeof userId !== 'string') return null;
  return { businessId, userId };
}

/** An automatic line as it is written into the thread: said to be automatic, then the words. */
export function automaticLine(kind: 'instant' | 'away' | 'follow_up', body: string): string {
  const label =
    kind === 'away'
      ? 'Automatic away message'
      : kind === 'instant'
        ? 'Automatic reply'
        : 'Automatic follow-up';
  return `${label}: ${body.trim()}`;
}
