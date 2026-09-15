'use server';

/**
 * Answering an invitation and deciding counter-proposals — feature map §12,
 * Consumer and organizer columns (P53 · `CS-4`, `CS-5`, `CS-6`; PDD §8.2, §8.4).
 *
 * | action | API route | who | gate on the API |
 * |---|---|---|---|
 * | `answerInvitationByLink` | `POST /i/:eventId/respond` | anybody holding the link | the token + participant id; `Idempotency-Key` |
 * | `answerMyInvitation` | `POST /events/:eventId/invitation/respond` | the session's participant row | session; `Idempotency-Key` |
 * | `decideProposal` | `POST /events/:eventId/proposals/:roundId/approve\|reject` | an editor | `@Requires(event.create.<type>)`; `Idempotency-Key` |
 * | `resendInvitation` | `POST /events/:eventId/participants/:participantId/resend` | an editor | the same (q312) |
 *
 * ## The link answer has no session, and still gets CSRF
 *
 * Whoever holds the link may have no account, so `answerInvitationByLink`
 * never asks for one and never sends one — the API binds the answer to the
 * token and the participant id it was issued to. The same-origin check and
 * the double-submit token still apply: a page elsewhere must not be able to
 * spend somebody's link by posting to this origin. The token travels in the
 * form's body, never in a URL this app builds, and never in a log line here.
 *
 * ## Every key is minted when the page renders
 *
 * Each of these routes requires `Idempotency-Key`, because an answer spends a
 * single-use link and a decision can mint and send new ones. The key is minted
 * with the page and travels in the form, so a double submit replays the first
 * answer instead of spending the link twice (or getting a 409 for its own
 * first press); a later visit to the page is a new decision and a new key.
 *
 * ## Success navigates
 *
 * An answer changes what the page renders — a spent link's page is a 409, an
 * answered in-app form has no actions, a decided round's card is gone — so
 * each successful write `redirect()`s from here (the CLAUDE.md rule recorded
 * by P52): a client effect waiting on the answer would be unmounted by the
 * re-render the answer causes. The re-send is the exception, because the row
 * it was pressed on stays.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  CostShareEventTypeSchema,
  IdSchema,
  InvitationAnswerResultSchema,
  InvitationResendResultSchema,
  InvitationTokenSchema,
  ProposalDecisionKindSchema,
  ProposalDecisionResultSchema,
  type InvitationAnswer,
} from '@jeiger/contracts';

import { eventHref, isTimeZone } from '@/lib/event-form';
import {
  answeredHref,
  counterFieldErrors,
  myInvitationHref,
  readInvitationAnswer,
  responsesHref,
} from '@/lib/invitation-form';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';
import { failure, success, type ActionFailure, type ActionResult } from '@/actions/action-result';

/* ------------------------------------------------------------------ helpers */

const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{8,255}$/u);

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

async function checkOrigin(form: FormData): Promise<ActionFailure | null> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
    return null;
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
}

async function session(form: FormData): Promise<ActionFailure | { token: string }> {
  const refused = await checkOrigin(form);
  if (refused !== null) return refused;
  const token = await accessToken();
  if (token === undefined) {
    return failure('Please sign in to do that.', { code: 'unauthenticated' });
  }
  return { token };
}

function isFailure(value: ActionFailure | { token: string }): value is ActionFailure {
  return 'ok' in value;
}

/**
 * The answer the form holds, read in the event's zone. The zone comes from the
 * form (the page rendered it from the invitation); an unknown one falls back
 * to UTC rather than failing an approve that takes no time at all.
 */
function answerOf(form: FormData): ReturnType<typeof readInvitationAnswer> {
  const zone = field(form, 'timezone') ?? 'UTC';
  return readInvitationAnswer(
    {
      action: field(form, 'action'),
      pct: field(form, 'pct'),
      date: field(form, 'date'),
      time: field(form, 'time'),
      venueId: field(form, 'venueId'),
    },
    isTimeZone(zone) ? zone : 'UTC',
  );
}

/**
 * An API refusal of an answer, in the words the form shows. A 400 keeps its
 * fields (PDD §8.3); a spent link and an expired invitation are named, so the
 * form can say what happened rather than "something went wrong".
 */
function answerFailure(error: unknown): ActionFailure {
  if (!(error instanceof ApiError)) return failure('Your answer could not be sent.');
  const reason = error.envelope.details?.['reason'];
  if (error.status === 400) {
    const fieldErrors = counterFieldErrors(error.envelope.details);
    if (fieldErrors !== undefined) {
      return failure(error.envelope.message || 'Check the proposal.', {
        fieldErrors,
        code: 'counter_invalid',
      });
    }
  }
  if (error.status === 409 && reason === 'invitation_used') {
    return failure('This invitation has already been answered.', { code: 'invitation_used' });
  }
  if (error.status === 410) {
    return failure('This invitation has expired.', { code: 'invitation_expired' });
  }
  if (error.status === 404) {
    return failure('This invitation could not be found.', { code: 'not_found' });
  }
  return failure(error.envelope.message || 'Your answer could not be sent.', {
    code: error.code,
  });
}

/** A decision's or re-send's refusal. A `can()` denial is named, as the event form names it. */
function organizerFailure(error: unknown, fallback: string): ActionFailure {
  if (!(error instanceof ApiError)) return failure(fallback);
  const reason = error.envelope.details?.['reason'];
  if (error.status === 403 && typeof reason === 'string') {
    return failure(error.envelope.message || fallback, { code: `denied:${reason}` });
  }
  if (error.status === 400) {
    const fieldErrors = counterFieldErrors(error.envelope.details);
    if (fieldErrors !== undefined) {
      return failure(fieldErrors[0]?.message ?? fallback, { fieldErrors, code: 'invalid' });
    }
  }
  if (error.status === 410) {
    return failure('The invitations have expired.', { code: 'invitation_expired' });
  }
  return failure(error.envelope.message || fallback, {
    code: typeof reason === 'string' ? reason : error.code,
  });
}

/* ------------------------------------------------------------ by the link */

/**
 * `POST /i/:eventId/respond` — Approve, Reject or Counter-propose by link
 * (`CS-5`). Bound to the token and the participant id the page was rendered
 * with; lands on `/i/:eventId/answered`, which carries no token.
 */
export async function answerInvitationByLink(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const refused = await checkOrigin(form);
  if (refused !== null) return refused;

  const eventId = IdSchema.safeParse(field(form, 'eventId'));
  const participantId = IdSchema.safeParse(field(form, 'participantId'));
  const token = InvitationTokenSchema.safeParse(field(form, 'token'));
  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!eventId.success || !participantId.success || !token.success || !key.success) {
    return failure('This invitation could not be read. Open the link again.');
  }
  const read = answerOf(form);
  if (!read.ok) {
    return failure('Check your answer.', { fieldErrors: read.fieldErrors, code: 'invalid' });
  }

  let answered: z.infer<typeof InvitationAnswerResultSchema>;
  try {
    answered = InvitationAnswerResultSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `/i/${encodeURIComponent(eventId.data)}/respond`,
        body: { ...read.answer, participantId: participantId.data, token: token.data },
        forward: await forwardedFromHeaders(),
        idempotencyKey: key.data,
      }),
    );
  } catch (error) {
    return answerFailure(error);
  }
  redirect(answeredHref(eventId.data, read.answer.action, answered.state));
}

/* ------------------------------------------------------------------ in-app */

/** `POST /events/:eventId/invitation/respond` — the same answer, the session saying who. */
export async function answerMyInvitation(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await session(form);
  if (isFailure(guarded)) return guarded;

  const eventId = IdSchema.safeParse(field(form, 'eventId'));
  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!eventId.success || !key.success) return failure('This invitation could not be read.');
  const read = answerOf(form);
  if (!read.ok) {
    return failure('Check your answer.', { fieldErrors: read.fieldErrors, code: 'invalid' });
  }

  const answer: InvitationAnswer = read.answer;
  try {
    InvitationAnswerResultSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `/events/${encodeURIComponent(eventId.data)}/invitation/respond`,
        body: answer,
        accessToken: guarded.token,
        forward: await forwardedFromHeaders(),
        idempotencyKey: key.data,
      }),
    );
  } catch (error) {
    return answerFailure(error);
  }
  revalidatePath(eventHref(eventId.data));
  revalidatePath(myInvitationHref(eventId.data));
  revalidatePath('/events');
  redirect(`${myInvitationHref(eventId.data)}?answered=${answer.action}`);
}

/* -------------------------------------------------------------- organizer */

const DecisionInputSchema = z
  .object({
    eventId: IdSchema,
    roundId: IdSchema,
    decision: ProposalDecisionKindSchema,
    eventType: CostShareEventTypeSchema,
    idempotencyKey: IdempotencyKeySchema,
  })
  .strict();

/**
 * `POST /events/:eventId/proposals/:roundId/approve|reject` (`CS-6`). The two
 * buttons are one form; which was pressed is `decision`. Lands back on the
 * console with the outcome named, because the round's card is gone.
 */
export async function decideProposal(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await session(form);
  if (isFailure(guarded)) return guarded;

  const parsed = DecisionInputSchema.safeParse({
    eventId: field(form, 'eventId'),
    roundId: field(form, 'roundId'),
    decision: field(form, 'decision'),
    eventType: field(form, 'eventType'),
    idempotencyKey: field(form, 'idempotencyKey'),
  });
  if (!parsed.success) return failure('That decision could not be read.');
  const { eventId, roundId, decision, eventType, idempotencyKey } = parsed.data;

  let decided: z.infer<typeof ProposalDecisionResultSchema>;
  try {
    decided = ProposalDecisionResultSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `/events/${encodeURIComponent(eventId)}/proposals/${encodeURIComponent(roundId)}/${decision}`,
        body: { eventType },
        accessToken: guarded.token,
        forward: await forwardedFromHeaders(),
        idempotencyKey,
      }),
    );
  } catch (error) {
    return organizerFailure(error, 'That counter-proposal could not be decided.');
  }

  revalidatePath(eventHref(eventId));
  revalidatePath(responsesHref(eventId));
  revalidatePath('/events');
  const outcome =
    decision === 'approve'
      ? 'approved'
      : decided.participantStatus === 'Invited'
        ? 'rejected_new_round'
        : 'rejected_final';
  redirect(`${responsesHref(eventId)}?decided=${outcome}`);
}

const ResendInputSchema = z
  .object({
    eventId: IdSchema,
    participantId: IdSchema,
    eventType: CostShareEventTypeSchema,
    idempotencyKey: IdempotencyKeySchema,
  })
  .strict();

/** `POST /events/:eventId/participants/:participantId/resend` — a fresh link (q312). */
export async function resendInvitation(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await session(form);
  if (isFailure(guarded)) return guarded;

  const parsed = ResendInputSchema.safeParse({
    eventId: field(form, 'eventId'),
    participantId: field(form, 'participantId'),
    eventType: field(form, 'eventType'),
    idempotencyKey: field(form, 'idempotencyKey'),
  });
  if (!parsed.success) return failure('That re-send could not be read.');
  const { eventId, participantId, eventType, idempotencyKey } = parsed.data;

  try {
    InvitationResendResultSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `/events/${encodeURIComponent(eventId)}/participants/${encodeURIComponent(participantId)}/resend`,
        body: { eventType },
        accessToken: guarded.token,
        forward: await forwardedFromHeaders(),
        idempotencyKey,
      }),
    );
  } catch (error) {
    return organizerFailure(error, 'The invitation could not be sent again.');
  }
  revalidatePath(responsesHref(eventId));
  return success(null);
}
