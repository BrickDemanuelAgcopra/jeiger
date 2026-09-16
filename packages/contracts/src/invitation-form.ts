/**
 * The invitation form and the organizer response console, as pure functions
 * (P53, P56 · `CS-4`, `CS-5`, `CS-6`; PDD §8.2, §8.4).
 *
 * The arrangement `event-form.ts` has, for the same reason: `apps/web`'s
 * `/i/:eventId` form and `apps/mobile`'s have to read a submitted answer the
 * same way, and two readers of a counter-proposal is two sets of rules about
 * what an empty field means. Lived in `apps/web/src/lib/invitation-form.ts`
 * until P56; that module re-exports this one and keeps its own route helpers.
 *
 * ## Nothing here decides whether an answer is allowed
 *
 * The server describes the form (`InvitationForm`: which actions are open,
 * which counter fields the scheme takes, which steps a share may be) and
 * applies every rule again when the answer arrives. What is here reads a
 * submitted form into the wire shape, places the server's refusals on the
 * fields they name, and measures the time left — never a round limit, a step or
 * a scheme rule of its own.
 */

import { CostShareFieldErrorSchema } from './cost-share.js';
import type { FieldError } from './errors.js';
import { EVENT_STATES, type EventState } from './event.js';
import {
  INVITATION_ACTIONS,
  InvitationAnswerSchema,
  type InvitationAction,
  type InvitationAnswer,
  type InvitationForm,
} from './invitation.js';
import { zonedLocalToIso } from './zoned-time.js';

export function isInvitationAction(value: unknown): value is InvitationAction {
  return typeof value === 'string' && (INVITATION_ACTIONS as readonly string[]).includes(value);
}

export function isEventState(value: unknown): value is EventState {
  return typeof value === 'string' && (EVENT_STATES as readonly string[]).includes(value);
}

/* ------------------------------------------------------------ the answer */

/** What a submitted invitation form holds, as strings — `FormData` without the class. */
export interface SubmittedAnswer {
  readonly action?: string | undefined;
  readonly pct?: string | undefined;
  readonly date?: string | undefined;
  readonly time?: string | undefined;
  readonly venueId?: string | undefined;
}

export type ReadAnswer =
  | { readonly ok: true; readonly answer: InvitationAnswer }
  | { readonly ok: false; readonly fieldErrors: readonly FieldError[] };

const blank = (value: string | undefined): boolean =>
  value === undefined || value.trim().length === 0;

/**
 * A submitted form as `InvitationAnswer` (`CS-5`: "Approve / Reject /
 * Counter-propose (new %, date, venue)").
 *
 * A counter's time is typed as a wall-clock date and time in **the event's**
 * zone — the zone the invitation states the event in — and converted to an
 * instant here, so a participant abroad proposes "19:00 where the event is",
 * not 19:00 where they happen to be. Half a time (a date without a start, or
 * the reverse) is refused on the field rather than guessed. Empty fields are
 * simply absent; an entirely empty counter-proposal is refused on `counter`,
 * with the wording the API uses for the same refusal.
 */
export function readInvitationAnswer(submitted: SubmittedAnswer, zone: string): ReadAnswer {
  if (!isInvitationAction(submitted.action)) {
    return {
      ok: false,
      fieldErrors: [{ path: 'action', code: 'invalid', message: 'Choose an answer.' }],
    };
  }
  if (submitted.action !== 'counter') {
    return { ok: true, answer: { action: submitted.action } };
  }

  const errors: FieldError[] = [];
  const body: { action: 'counter'; pct?: number; startsAt?: string; venueId?: string } = {
    action: 'counter',
  };

  if (!blank(submitted.pct)) {
    const pct = Number(submitted.pct);
    if (Number.isInteger(pct) && pct >= 0 && pct <= 100) body.pct = pct;
    else errors.push({ path: 'pct', code: 'invalid', message: 'Choose a share.' });
  }

  if (!blank(submitted.date) || !blank(submitted.time)) {
    const startsAt =
      blank(submitted.date) || blank(submitted.time)
        ? undefined
        : zonedLocalToIso({ date: submitted.date ?? '', time: submitted.time ?? '' }, zone);
    if (startsAt === undefined) {
      errors.push({
        path: 'startsAt',
        code: 'invalid',
        message: 'Give both a date and a start time.',
      });
    } else {
      body.startsAt = startsAt;
    }
  }

  if (!blank(submitted.venueId)) body.venueId = submitted.venueId?.trim() ?? '';

  if (errors.length > 0) return { ok: false, fieldErrors: errors };
  if (body.pct === undefined && body.startsAt === undefined && body.venueId === undefined) {
    return {
      ok: false,
      fieldErrors: [
        { path: 'counter', code: 'empty_proposal', message: 'Propose a share, a time or a venue.' },
      ],
    };
  }

  const parsed = InvitationAnswerSchema.safeParse(body);
  if (!parsed.success) {
    return {
      ok: false,
      fieldErrors: [{ path: 'venueId', code: 'invalid', message: 'Choose a venue from the list.' }],
    };
  }
  return { ok: true, answer: parsed.data };
}

/**
 * The API's structured refusal (PDD §8.3) as field errors on the fields it
 * names — `pct`, `startsAt`, `venueId`, `counter`. `undefined` when the body is
 * not that shape, so the caller falls back to the envelope's message.
 */
export function counterFieldErrors(details: unknown): readonly FieldError[] | undefined {
  if (typeof details !== 'object' || details === null) return undefined;
  const parsed = CostShareFieldErrorSchema.array().safeParse(
    (details as Record<string, unknown>)['errors'],
  );
  if (!parsed.success) return undefined;
  return parsed.data.map((entry) => ({
    path: entry.field,
    code: entry.code,
    message: entry.message,
  }));
}

/** Whether the form should draw the percentage control (`null` steps: the scheme takes none). */
export function counterTakesPct(form: InvitationForm): boolean {
  return form.actions.includes('counter') && form.counter.pctSteps !== null;
}

/* -------------------------------------------------------------- time left */

export interface TimeLeft {
  readonly expired: boolean;
  readonly days: number;
  readonly hours: number;
  readonly minutes: number;
  readonly seconds: number;
}

/** What is left of a window, whole units, never negative. */
export function timeLeft(expiresAt: string, now: number): TimeLeft {
  const end = Date.parse(expiresAt);
  const remaining = Number.isNaN(end) ? 0 : Math.max(0, end - now);
  const totalSeconds = Math.floor(remaining / 1000);
  return {
    expired: remaining <= 0,
    days: Math.floor(totalSeconds / 86_400),
    hours: Math.floor((totalSeconds % 86_400) / 3_600),
    minutes: Math.floor((totalSeconds % 3_600) / 60),
    seconds: totalSeconds % 60,
  };
}

/**
 * Which pair of units a countdown reads in — days and hours, hours and
 * minutes, or minutes and seconds — so the text a person reads changes at a
 * pace they can follow and a day-long window does not tick every second. The
 * words are each surface's own (`invitations.countdown.<unit>` on the web).
 */
export function timeLeftUnit(left: TimeLeft): 'expired' | 'days' | 'hours' | 'minutes' {
  if (left.expired) return 'expired';
  if (left.days > 0) return 'days';
  if (left.hours > 0) return 'hours';
  return 'minutes';
}

/**
 * How often a countdown in this unit has to be redrawn, in milliseconds.
 *
 * A window measured in days does not need a tick every second — on a phone that
 * is a re-render per second for a screen that changes once an hour, and the
 * battery cost is real. P56; the web's `Countdown` keeps its own interval.
 */
export function countdownIntervalMs(unit: ReturnType<typeof timeLeftUnit>): number | null {
  switch (unit) {
    case 'expired':
      return null;
    case 'days':
      return 60_000;
    case 'hours':
      return 60_000;
    default:
      return 1_000;
  }
}

/* ----------------------------------------------------------- the console */

/**
 * Whether the organizer may re-send a participant's link (q312): somebody who
 * has not answered, on an event still taking answers. The API refuses anything
 * else; this only decides whether to draw the button.
 */
export function canResend(
  status: string,
  state: EventState,
  inviteExpiresAt: string | null,
  now: number,
): boolean {
  if (status !== 'Invited') return false;
  if (state !== 'Sent' && state !== 'PartiallyAccepted') return false;
  return inviteExpiresAt === null || !timeLeft(inviteExpiresAt, now).expired;
}
