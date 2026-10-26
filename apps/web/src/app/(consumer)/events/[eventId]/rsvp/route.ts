/**
 * `GET /events/:eventId/rsvp?t=…` — an emailed Meetup invitation's link
 * (TASK-174 · `NOT-3`; PRD §12 q1277).
 *
 * The token is the guest's pass. Nothing is checked here — the API checks the
 * pass on every read and answer, as it does for a visitor who proved their
 * email — so this only **moves the token out of the address bar**: it is
 * kept in the event's `HttpOnly` cookie (`keepGuestPass`, scoped to
 * `/events/<id>`) and the browser is sent, with a relative `303`, to the
 * event page, whose URL then carries nothing a preview, a referrer or the
 * history could leak. `Referrer-Policy: no-referrer` covers this one hop.
 *
 * A token that is not the shape the API mints sets nothing; either way the
 * visitor lands on the event page, which says what they may do.
 */

import { NextResponse } from 'next/server';
import { IdSchema } from '@jeiger/contracts';

import { keepGuestPass } from '@/lib/server/meetup-guests';

/** 32 random bytes, base64url — what `MeetupInvitationService` mints. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/u;

/**
 * How long the cookie may live. The API decides whether the pass still works
 * (`rsvp.guest_pass_days` after the event ends); the cookie only has to
 * outlast that, and a longer one answers "expired" rather than nothing.
 */
const COOKIE_DAYS = 400;

function land(path: string): NextResponse {
  return new NextResponse(null, {
    status: 303,
    headers: { Location: path, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}

export async function GET(
  request: Request,
  context: { readonly params: Promise<{ eventId: string }> },
): Promise<NextResponse> {
  const { eventId } = await context.params;
  if (!IdSchema.safeParse(eventId).success) return land('/');
  const token = new URL(request.url).searchParams.get('t');
  if (token !== null && TOKEN.test(token)) {
    await keepGuestPass(
      eventId,
      token,
      new Date(Date.now() + COOKIE_DAYS * 86_400_000).toISOString(),
    );
  }
  return land(`/events/${encodeURIComponent(eventId)}`);
}
