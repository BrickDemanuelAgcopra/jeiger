'use server';

/**
 * Advertising ▸ Campaigns — the review queue's decisions (`ADS-1`, `ADS-2`;
 * feature map §26 row "Campaigns": "moderation"; P79's routes, P95 · TASK-095).
 *
 * Five verbs and a number, all `permission.ad.manage`, all audited by the API
 * (`ads.campaign.approve` … `.quality`):
 *
 * - **approve** / **reject** — `POST …/review { approve, note }`. A rejection
 *   needs its reason (the API refuses one without); a rejected *promotion* is
 *   refunded and cancelled by the system in the same decision.
 * - **suspend** / **reinstate** — each needs a note.
 * - **cancel** — `POST …/cancel { note }`, an auction campaign only (TASK-320);
 *   what it already spent is still invoiced.
 * - **quality** — `PUT …/quality`, 0.001–1, the auction's `× quality`.
 *
 * The decision offered is re-checked here against `adminCampaignDecisions`
 * for the status the page showed, so a queue left open while a colleague
 * decided says "that has moved on" rather than sending a 409.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { AD_CAMPAIGN_STATUSES, AD_REVIEW_REASONS, type AdReviewReason } from '@jeiger/contracts';
import { z } from 'zod';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { adminCampaignDecisions, AD_DECISIONS, type AdDecision } from '@/lib/ad-consoles';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const IdSchema = z.uuid();
const NoteSchema = z.string().trim().min(1).max(500);

function pathOf(campaignId: string): string {
  return `/advertising/campaigns/${campaignId}`;
}

export async function decideCampaignAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.ad.manage');
  if (!guard.ok) return guard;

  const campaignId = IdSchema.safeParse(form.get('campaignId'));
  if (!campaignId.success) return failure('That campaign could not be identified.');
  const decision = AD_DECISIONS.find((value) => value === form.get('decision'));
  if (decision === undefined) return failure('That decision could not be read.');

  const from = AD_CAMPAIGN_STATUSES.find((value) => value === form.get('from'));
  if (from !== undefined && !adminCampaignDecisions(from).includes(decision)) {
    return failure('This campaign has moved on since the page was drawn. Reload it.');
  }

  const rawNote = String(form.get('note') ?? '').trim();
  const noteRequired = decision !== 'approve';
  const note = NoteSchema.safeParse(rawNote);
  if (noteRequired && !note.success) {
    return failure('Say why — the note is recorded and shown to the advertiser.', {
      fieldErrors: [{ path: 'note', code: 'required', message: 'A note is required.' }],
      code: 'validation_failed',
    });
  }
  if (rawNote.length > 500) {
    return failure('Keep the note to 500 characters.', {
      fieldErrors: [{ path: 'note', code: 'too_long', message: 'At most 500 characters.' }],
      code: 'validation_failed',
    });
  }

  // TASK-319 · a rejection names its rule; anything not in the list is `other`.
  const reason =
    AD_REVIEW_REASONS.find((value) => value === form.get('reason')) ?? ('other' as const);
  const request = requestFor(decision, rawNote.length === 0 ? undefined : rawNote, reason);
  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/ads/campaigns/${campaignId.data}/${request.route}`,
      body: request.body,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That decision could not be recorded.');
  }

  // Both, because the redirect lands on the page it came from (P85e).
  revalidatePath(pathOf(campaignId.data));
  redirect(`${pathOf(campaignId.data)}?decided=${decision}`);
}

function requestFor(
  decision: AdDecision,
  note: string | undefined,
  reason: AdReviewReason,
): { readonly route: string; readonly body: Record<string, unknown> } {
  switch (decision) {
    case 'approve':
      return { route: 'review', body: { approve: true, ...(note === undefined ? {} : { note }) } };
    case 'reject':
      return { route: 'review', body: { approve: false, note, reason } };
    case 'suspend':
      return { route: 'suspend', body: { note } };
    case 'reinstate':
      return { route: 'reinstate', body: { note } };
    // TASK-320 · an auction campaign only; the API refuses a paid promotion.
    case 'cancel':
      return { route: 'cancel', body: { note } };
  }
}

/** `PUT …/quality` — three decimals, 0.001 to 1, as the DTO takes it. */
export async function setCampaignQualityAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.ad.manage');
  if (!guard.ok) return guard;

  const campaignId = IdSchema.safeParse(form.get('campaignId'));
  if (!campaignId.success) return failure('That campaign could not be identified.');

  const text = String(form.get('quality') ?? '').trim();
  const quality = Number(text);
  if (
    text.length === 0 ||
    !Number.isFinite(quality) ||
    quality < 0.001 ||
    quality > 1 ||
    Math.round(quality * 1000) !== quality * 1000
  ) {
    return failure('That quality could not be saved.', {
      fieldErrors: [
        {
          path: 'quality',
          code: 'out_of_range',
          message: 'A number from 0.001 to 1, with at most three decimals.',
        },
      ],
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/admin/ads/campaigns/${campaignId.data}/quality`,
      body: { quality },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That quality could not be saved.');
  }

  revalidatePath(pathOf(campaignId.data));
  redirect(`${pathOf(campaignId.data)}?decided=quality`);
}

function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}
