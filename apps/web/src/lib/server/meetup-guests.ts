/**
 * A Meetup's RSVPs on the web (TASK-173 · `RSVP-6`–`RSVP-9`; PRD §12 q1262,
 * q1264, q1275, q1276).
 *
 * ## The guest pass (q1275)
 *
 * A visitor without an account proves an email; the API answers a guest pass
 * once, and the server keeps it in an `HttpOnly; Secure; SameSite=Lax` cookie
 * **scoped to `/events/<id>`** — so it is sent with that page and the server
 * actions it posts, and with nothing else on the site. Script never sees it;
 * the server forwards it as `x-jeiger-guest-pass` (`apiFetch`'s `guestPass`).
 */

import { cookies } from 'next/headers';
import {
  MeetupGuestListSchema,
  MeetupPublicGuestsSchema,
  MeetupRsvpSettingsViewSchema,
  MyMeetupGuestSchema,
  type MeetupGuestList,
  type MeetupPublicGuests,
  type MeetupRsvpSettingsView,
  type MyMeetupGuest,
} from '@jeiger/contracts';
import { z } from 'zod';

import { cookiesAreSecure, httpOnlyFlags } from '@/lib/cookies';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { serverEnv } from '@/lib/server/env';
import { accessToken } from '@/lib/server/session';

export const GUEST_PASS_COOKIE = 'jeiger_guest_pass';

export const guestPassPath = (eventId: string): string => `/events/${encodeURIComponent(eventId)}`;

const guestsPath = (eventId: string): string => `/events/${encodeURIComponent(eventId)}/guests`;

/** This browser's guest pass for the event, when the visitor has one. */
export async function guestPassFor(): Promise<string | undefined> {
  const value = (await cookies()).get(GUEST_PASS_COOKIE)?.value;
  return value === undefined || value.length === 0 ? undefined : value;
}

/** Keep a pass the API just answered — the one place it is written. */
export async function keepGuestPass(
  eventId: string,
  pass: string,
  expiresAt: string,
): Promise<void> {
  const secure = cookiesAreSecure(serverEnv().NEXT_PUBLIC_SITE_URL);
  const maxAge = Math.max(1, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000));
  (await cookies()).set(
    GUEST_PASS_COOKIE,
    pass,
    httpOnlyFlags({ secure, path: guestPassPath(eventId), maxAge }),
  );
}

async function readOr<T>(
  request: { path: string; guestPass?: string | undefined; signedIn?: boolean },
  schema: z.ZodType<T>,
  fallback: T,
): Promise<T> {
  const token = await accessToken();
  if (request.signedIn === true && token === undefined) return fallback;
  try {
    const payload = await apiFetch<unknown>({
      path: request.path,
      accessToken: token,
      forward: await forwardedFromHeaders(),
      ...(request.guestPass === undefined ? {} : { guestPass: request.guestPass }),
    });
    const parsed = schema.safeParse(payload);
    return parsed.success ? parsed.data : fallback;
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) return fallback;
    throw error;
  }
}

const CLOSED_PUBLIC: MeetupPublicGuests = {
  open: false,
  listHidden: false,
  countHidden: false,
  going: [],
  maybe: [],
  goingCount: null,
  maybeCount: null,
  allowMaybe: false,
  shareLinkRsvp: false,
  plusOnesMax: 0,
  plusOneNamesRequired: false,
  closesAt: null,
  questions: [],
  restrictedQuestionIds: [],
};

/** Who is going, as other guests see it. Closed for anything but a Meetup with RSVPs on. */
export async function meetupPublicGuests(eventId: string): Promise<MeetupPublicGuests> {
  return readOr({ path: `${guestsPath(eventId)}/public` }, MeetupPublicGuestsSchema, CLOSED_PUBLIC);
}

/** The caller's own answer: by session, or by this browser's guest pass. */
export async function myMeetupGuest(eventId: string): Promise<MyMeetupGuest | null> {
  return readOr(
    { path: `${guestsPath(eventId)}/me`, guestPass: await guestPassFor() },
    MyMeetupGuestSchema.nullable(),
    null,
  );
}

/** The hosts' list. Closed for anybody else. */
export async function meetupGuestList(eventId: string): Promise<MeetupGuestList | null> {
  return readOr(
    { path: guestsPath(eventId), signedIn: true },
    MeetupGuestListSchema.nullable(),
    null,
  );
}

/** The hosts' settings. `null` for anybody else. */
export async function meetupRsvpSettings(eventId: string): Promise<MeetupRsvpSettingsView | null> {
  return readOr(
    { path: `${guestsPath(eventId)}/settings`, signedIn: true },
    MeetupRsvpSettingsViewSchema.nullable(),
    null,
  );
}
