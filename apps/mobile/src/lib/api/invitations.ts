/**
 * Invitations and the organizer response console (P56 · `CS-4`, `CS-5`,
 * `CS-6`; PDD §8.2, §8.4; ADR-054).
 *
 * Three reads and three answers to "who is asking", exactly as
 * `apps/web/src/lib/server/invitations.ts` has them — routes read off
 * `modules/costshare/invitations/{invitations,my-invitation}.controller.ts` and
 * `modules/costshare/proposals.controller.ts`.
 *
 * ## The link is the identity, so the session is left out of it
 *
 * `GET /i/:eventId?t=` and `POST /i/:eventId/respond` go out **without a bearer
 * token**, on a phone that may well have one. Somebody who was forwarded a link
 * is not the account signed in on the device, and the API has to judge the link
 * alone; sending the session would let the server answer about the wrong
 * person. `linkInvitation` is the only call in this app that deliberately
 * bypasses `client.ts`'s token, which is why it is the only one using
 * `fetchJson` directly.
 *
 * A token that is not even the right shape is `not_found` without a round trip,
 * and the API's refusals keep their meaning — **404 forged, 409 spent, 410
 * expired** — because the screen says something different for each. A 409 that
 * is not `invitation_used` is the same "cannot be answered" as a spent link.
 *
 * ## The token travels in the body, never in a path this app builds
 *
 * `POST /i/:eventId/respond` takes `{ token, participantId, ... }`. A secret in
 * a query string is a secret in every proxy log between here and the server;
 * the read has no choice (the link arrives that way and `t` is in
 * `SENSITIVE_KEYS` for it), and the write does.
 */

import {
  EventResponsesViewSchema,
  InvitationAnswerResultSchema,
  InvitationResendResultSchema,
  InvitationTokenSchema,
  InvitationViewSchema,
  ProposalDecisionResultSchema,
  type EventResponsesView,
  type InvitationAnswer,
  type InvitationAnswerResult,
  type InvitationResendResult,
  type InvitationView,
  type ProposalDecisionResult,
} from '@jeiger/contracts';

import { ApiError, api } from './client';
import { fetchJson } from './http';

const eventPath = (eventId: string): string => `/events/${encodeURIComponent(eventId)}`;

/**
 * What a link resolved to. A discriminated union rather than a nullable view,
 * because "this link was already used" and "this link never existed" are
 * different sentences on the screen — and answering both with "not found" is
 * how a recipient who already replied concludes the app is broken.
 */
export type LinkInvitation =
  | { readonly kind: 'ok'; readonly view: InvitationView }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'used' }
  | { readonly kind: 'expired'; readonly expiresAt: string | null };

/**
 * `GET /i/:eventId?t=` — the invitation a mailed link opens. Sends no session.
 *
 * Reading never spends the token; only the answer does. So a recipient may open
 * the link, close the app, and open it again.
 */
export async function linkInvitation(
  eventId: string,
  token: string | undefined,
): Promise<LinkInvitation> {
  if (token === undefined || !InvitationTokenSchema.safeParse(token).success) {
    return { kind: 'not_found' };
  }

  const path = `/i/${encodeURIComponent(eventId)}?t=${encodeURIComponent(token)}`;
  try {
    // `fetchJson` rather than `api`: no `Authorization` header, and no
    // refresh-and-retry, because there is no session in play.
    const view = await fetchJson({ path }, InvitationViewSchema.loose());
    return { kind: 'ok', view };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 404 || error.status === 400) return { kind: 'not_found' };
    if (error.status === 409) return { kind: 'used' };
    if (error.status === 410) {
      const expiresAt = error.envelope.details?.['expiresAt'];
      return { kind: 'expired', expiresAt: typeof expiresAt === 'string' ? expiresAt : null };
    }
    throw error;
  }
}

/**
 * `POST /i/:eventId/respond` — the answer that spends the link.
 *
 * Bound to the token **and** to the participant id it was issued to, and
 * `Idempotency-Key` is required: a double tap on a slow connection must record
 * one answer. Sends no session, for the same reason the read does not.
 */
export async function answerByLink(
  eventId: string,
  input: {
    readonly token: string;
    readonly participantId: string;
    readonly answer: InvitationAnswer;
    readonly idempotencyKey: string;
  },
): Promise<InvitationAnswerResult> {
  return fetchJson(
    {
      method: 'POST',
      path: `/i/${encodeURIComponent(eventId)}/respond`,
      body: {
        token: input.token,
        participantId: input.participantId,
        ...input.answer,
      },
      idempotencyKey: input.idempotencyKey,
    },
    InvitationAnswerResultSchema.loose(),
  );
}

/** `GET /events/:eventId/invitation` — this account's own invitation, in-app (`CS-5`). */
export async function myInvitation(eventId: string): Promise<InvitationView | null> {
  try {
    return await api({ path: `${eventPath(eventId)}/invitation` }, InvitationViewSchema.loose());
  } catch (error) {
    // Not on the list, or never sent one. Not an error state: the event page
    // simply has no invitation section for this viewer.
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return null;
    throw error;
  }
}

/** `POST /events/:eventId/invitation/respond` — the session says who is answering. */
export async function answerMyInvitation(
  eventId: string,
  answer: InvitationAnswer,
  idempotencyKey: string,
): Promise<InvitationAnswerResult> {
  return api(
    {
      method: 'POST',
      path: `${eventPath(eventId)}/invitation/respond`,
      body: answer,
      idempotencyKey,
    },
    InvitationAnswerResultSchema.loose(),
  );
}

/** `GET /events/:eventId/responses` — the organizer response console (`CS-6`). */
export async function eventResponses(eventId: string): Promise<EventResponsesView | null> {
  try {
    return await api({ path: `${eventPath(eventId)}/responses` }, EventResponsesViewSchema.loose());
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return null;
    throw error;
  }
}

/**
 * `POST /events/:eventId/proposals/:roundId/{approve,reject}` — the organizer's
 * decision on one counter-proposal round (`CS-6`).
 *
 * `eventType` restates the kind for the route's `@Requires` selector, the way
 * every other decision on this aggregate does.
 */
export async function decideProposal(
  eventId: string,
  roundId: string,
  decision: 'approve' | 'reject',
  eventType: 'meetup' | 'date',
  idempotencyKey: string,
): Promise<ProposalDecisionResult> {
  return api(
    {
      method: 'POST',
      path: `${eventPath(eventId)}/proposals/${encodeURIComponent(roundId)}/${decision}`,
      body: { eventType },
      idempotencyKey,
    },
    ProposalDecisionResultSchema.loose(),
  );
}

/**
 * `POST /events/:eventId/participants/:participantId/resend` (q312) — a fresh
 * single-use link for somebody who has not answered, replacing the old one.
 *
 * The new token never reaches this app: the route mints it, mails it and
 * answers with the window. A client that received it would be a copy of a
 * single-use secret in a place nobody audits.
 */
export async function resendInvitation(
  eventId: string,
  participantId: string,
  eventType: 'meetup' | 'date',
  idempotencyKey: string,
): Promise<InvitationResendResult> {
  return api(
    {
      method: 'POST',
      path: `${eventPath(eventId)}/participants/${encodeURIComponent(participantId)}/resend`,
      body: { eventType },
      idempotencyKey,
    },
    InvitationResendResultSchema.loose(),
  );
}
