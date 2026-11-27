'use server';

/**
 * A course answers a tournament's request to keep a round (TASK-247c, `TRN-6`,
 * `RST-7`; PRD §12 q1412, q1417).
 *
 * `POST /businesses/:id/tournament-holds/:bookingId/accept|decline` carries
 * `@RequiresPermission('permission.reservation.manage')` and
 * `@Requires('venue.book')`, the venue-booking decisions' gates. The permission
 * is re-read here before the write (a role changed while the page was open gets
 * a sentence, not a raw 403); the entitlement only the API can answer, because
 * the listing's categories ride the write request alone.
 *
 * One action per decision, so a Decline button cannot be re-pointed at Accept by
 * editing the page. Success **redirects** back to the screen the decision was
 * taken from with a closed-list outcome (`?done=accepted|declined`): the form
 * that made it leaves the page with the request it decided (P52's rule). A
 * refusal keeps the module's reason as its `code`, which the form words in the
 * reader's language; anything else keeps the API's own sentence.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { VenueBookingNoteSchema } from '@jeiger/contracts';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { businessPath } from '@/lib/routes';
import { apiFetch, ApiError } from '@/lib/server/api-client';
import { apiFailure } from '@/lib/server/api-failure';
import { forwardedFromHeaders } from '@/lib/server/bff';
import {
  tournamentHoldLanding,
  tournamentHoldOutcomeOfDecision,
  tournamentHoldRefusalOf,
  tournamentHoldsPath,
  type TournamentHoldDecision,
} from '@/lib/tournament-holds';

const DECIDE = 'permission.reservation.manage';

export async function acceptTournamentHoldAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  return decide(form, 'accept');
}

export async function declineTournamentHoldAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  return decide(form, 'decline');
}

async function decide(
  form: FormData,
  decision: TournamentHoldDecision,
): Promise<ActionResult<null>> {
  const businessId = String(form.get('businessId') ?? '');
  const bookingId = String(form.get('bookingId') ?? '');
  const origin = String(form.get('origin') ?? '');
  const conversationId = String(form.get('conversationId') ?? '');

  // An empty box is no note, not an empty one (the schema's `min(1)` would refuse it).
  const raw = String(form.get('notes') ?? '').trim();
  const note = VenueBookingNoteSchema.safeParse(raw.length === 0 ? {} : { notes: raw });
  if (!note.success) return fromZod(note.error, 'That note could not be sent.');

  const allowed = await authorise(form, businessId, DECIDE);
  if (!allowed.ok) return allowed;

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path:
        `/businesses/${encodeURIComponent(businessId)}` +
        `/tournament-holds/${encodeURIComponent(bookingId)}/${decision}`,
      body: note.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return holdFailure(error);
  }

  revalidatePath(tournamentHoldsPath(businessId));
  revalidatePath(businessPath(businessId, 'inbox'));
  redirect(
    tournamentHoldLanding(
      businessId,
      origin,
      conversationId,
      tournamentHoldOutcomeOfDecision(decision),
    ),
  );
  /* c8 ignore next -- `redirect` throws */
  return success(null);
}

/** The module's refusal as the code the form words; anything else as the API said it. */
function holdFailure(error: unknown): ActionResult<never> {
  if (error instanceof ApiError) {
    const refusal = tournamentHoldRefusalOf(error.envelope.details?.['reason']);
    if (refusal !== undefined) return failure(error.envelope.message, { code: refusal });
  }
  return apiFailure(error);
}
