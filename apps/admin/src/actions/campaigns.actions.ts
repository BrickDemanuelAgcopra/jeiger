'use server';

/**
 * Notifications ▸ Campaigns' two writes-shaped calls (P90e · TASK-090e;
 * ADR-117; PRD §12 q731, q740–q742).
 *
 * ## The count is an action because the composer keeps what was typed
 *
 * `GET /admin/campaigns/audience` is a read, but the place is chosen inside a
 * form somebody is writing in, and a navigation to re-read the count would take
 * their words with it. So the composer asks this action whenever the place
 * changes and when it previews. It is still a read: it asks
 * `permission.notification.read`, the route's own, and changes nothing.
 *
 * ## One Idempotency-Key per message
 *
 * The composer mints the key and keeps it while the words, the channels and the
 * place stay the same, so a retry after a timeout — the one case where "did it
 * go?" has no answer — is the same campaign rather than a second one to
 * everybody in a city. The action only checks its shape; minting it here would
 * be the same as having none (P56).
 *
 * ## A success navigates
 *
 * The composer is gone once the campaign exists, so the send `redirect()`s to
 * the campaign's own page with the closed outcome `?sent=sent`, which that page
 * renders (P52, P83d).
 */

import { redirect } from 'next/navigation';
import {
  MarketingAudiencePreviewSchema,
  MarketingCampaignRequestSchema,
  MarketingCampaignSchema,
  fieldErrorsFromZod,
  marketingAudienceQuery,
  marketingCampaignFieldErrorsOf,
  type FieldError,
  type MarketingAudiencePreview,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  CAMPAIGNS_READ,
  CAMPAIGNS_SEND,
  CAMPAIGN_FIELDS,
  audienceOfChoice,
  campaignPath,
  campaignRefusalMessage,
  controlOfPath,
  readCampaignForm,
} from '@/lib/campaigns';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

/** What the API's idempotency interceptor accepts. */
const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{8,255}$/u);

const NO_PLACE: FieldError = {
  path: CAMPAIGN_FIELDS.place,
  code: 'invalid',
  message: 'Choose a country or a city.',
};

/** How many consenting accounts the chosen place holds now. */
export async function previewCampaignAudienceAction(
  _previous: ActionResult<MarketingAudiencePreview> | undefined,
  form: FormData,
): Promise<ActionResult<MarketingAudiencePreview>> {
  const guard = await authorise(form, CAMPAIGNS_READ);
  if (!guard.ok) return guard;

  const audience = audienceOfChoice(form.get(CAMPAIGN_FIELDS.place) as string | null);
  if (audience === undefined) {
    return failure('Choose a country or a city.', { fieldErrors: [NO_PLACE] });
  }

  try {
    const preview = MarketingAudiencePreviewSchema.parse(
      await apiFetch<unknown>({
        path: `/admin/campaigns/audience${marketingAudienceQuery(audience)}`,
        accessToken: guard.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    return success(preview);
  } catch (error) {
    if (error instanceof ApiError && error.status === 422) {
      return failure('There is no such country or city.', {
        fieldErrors: [{ ...NO_PLACE, message: 'There is no such country or city.' }],
      });
    }
    if (error instanceof ApiError) return failure(error.envelope.message, { code: error.code });
    return failure('The audience could not be counted.');
  }
}

/** `POST /admin/campaigns`, then the campaign's own page. */
export async function sendCampaignAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, CAMPAIGNS_SEND);
  if (!guard.ok) return guard;

  const values = readCampaignForm(form);
  const key = IdempotencyKeySchema.safeParse(values.idempotencyKey);
  if (!key.success) {
    // Only a tampered or script-free submission lacks one; nothing is sent without it.
    return failure('This form is missing its send key. Reload the page and try again.');
  }

  const parsed = MarketingCampaignRequestSchema.safeParse({
    title: values.title,
    body: values.body,
    channels: values.channels,
    audience: audienceOfChoice(values.place),
  });
  if (!parsed.success) {
    return failure('The campaign could not be sent as written. Nothing was sent.', {
      fieldErrors: onControls(fieldErrorsFromZod(parsed.error)),
      code: 'validation_failed',
    });
  }

  let campaignId: string;
  try {
    const campaign = MarketingCampaignSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: '/admin/campaigns',
        body: parsed.data,
        accessToken: guard.auth.token,
        forward: await forwardedFromHeaders(),
        idempotencyKey: key.data,
      }),
    );
    campaignId = campaign.id;
  } catch (error) {
    if (!(error instanceof ApiError)) {
      return failure(
        'The campaign could not be sent. Sending again is safe: the same message is sent at most once.',
      );
    }
    const details = error.envelope.details;
    return failure(
      campaignRefusalMessage(error.status, details, error.envelope.message, new Date()),
      {
        fieldErrors: onControls([...error.fieldErrors, ...marketingCampaignFieldErrorsOf(details)]),
        code: error.code,
      },
    );
  }

  redirect(`${campaignPath(campaignId)}?sent=sent`);
}

/** The request's paths as the composer's control names (`audience` → the place select). */
function onControls(errors: readonly FieldError[]): readonly FieldError[] {
  return errors.map((error) => ({ ...error, path: controlOfPath(error.path) }));
}
