/**
 * A Meetup invitation's link on the phone (TASK-174 · PRD §12 q1282): the
 * shape of its token, and the link rebuilt to hand back to the browser.
 */

import { siteBaseUrl } from './env';

/** 32 random bytes, base64url — what the API mints. */
export const INVITATION_TOKEN = /^[A-Za-z0-9_-]{43}$/u;

export function invitationLinkOf(eventId: string, token: string, site = siteBaseUrl()): string {
  return `${site}/events/${encodeURIComponent(eventId)}/rsvp?t=${encodeURIComponent(token)}`;
}
