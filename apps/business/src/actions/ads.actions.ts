'use server';

/**
 * The Ads console's writes (P93a · `ADS-1`, `ADS-2`; P79's routes).
 *
 * Every action runs `authorise` first — same origin, CSRF, a session, and the
 * permission **at this business**, re-read from `/me/businesses` — and the API
 * asks the same question under `RolesGuard`. The permission each action names
 * is the one its route asks: campaigns and promotions
 * `permission.marketing.manage`, the payer and the invoices
 * `permission.billing.manage`.
 *
 * ## A refusal carries its code, and the screen words it
 *
 * `AdsRejectedError` answers `{ message, reason }` in the envelope's
 * `details`; a 5xx carries only the envelope code (PRD §12 q680). The failure
 * returned here keeps whichever it got as `code`, so the form can word it from
 * `ads.refusals.*` and keep the API's own sentence for a code it has no
 * wording for. A 400's `details.issues` (`parseOrRefuse`'s shape) become field
 * errors, bound to the same controls as the schema's own.
 *
 * ## Success navigates
 *
 * Every write whose result is drawn by the page it lands on `redirect()`s with
 * a closed-list `?done=` (`ADS_OUTCOMES`), after `revalidatePath` — the P85e
 * rule, because on a dynamic page either alone refreshes nothing. The two
 * payments are the exception: their answer is a Stripe client secret the
 * browser must confirm on this page, so they return it.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  AdCampaignSchema,
  AdPromotionPurchaseResultSchema,
  type AdCampaign,
  type AdPromotionPurchaseResult,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, type ActionFailure, type ActionResult } from '@/actions/action-result';
import { authorise, authoriseOrganization } from '@/actions/guard';
import {
  adsApiBase,
  adsCampaignConsolePath,
  adsConsolePath,
  adsInvoicesPath,
  adsOwnerOf,
  type AdsOwner,
} from '@/lib/ads-owner';
import { parseCampaignForm, parsePromotionForm } from '@/lib/ads-form';
import { adsCampaignPath, adsTabPath } from '@/lib/ads-nav';
import {
  CAMPAIGN_ACTIONS,
  CAMPAIGN_ACTION_OUTCOME,
  type AdsOutcome,
  type CampaignAction,
} from '@/lib/ads-view';
import { apiFetch, ApiError } from '@/lib/server/api-client';
import { adsRefused } from '@/lib/server/ads-refusal';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { businessDetail } from '@/lib/server/business';

const MARKETING = 'permission.marketing.manage';
const BILLING = 'permission.billing.manage';

const IdSchema = z.uuid();
const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{8,255}$/u);

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}/ads`;

function field(form: FormData, name: string): string {
  return String(form.get(name) ?? '').trim();
}

const refused = adsRefused;

/**
 * The owner the form names (P101i), authorised at its own scope: a listing
 * through `/me/businesses`, an organization through `/me/organizations` — the
 * same key at each, because the routes ask the same one.
 */
async function authoriseAdsOwner(
  form: FormData,
  permission: typeof MARKETING | typeof BILLING,
): Promise<
  { readonly ok: true; readonly token: string; readonly owner: AdsOwner } | ActionFailure
> {
  const owner = adsOwnerOf(form);
  if (owner === undefined || !IdSchema.safeParse(owner.id).success) {
    return failure('Whose advertising this is could not be identified.', { code: 'not_found' });
  }
  if (owner.type === 'organization') {
    const allowed = await authoriseOrganization(form, owner.id, permission);
    return allowed.ok ? { ok: true, token: allowed.token, owner } : allowed;
  }
  const allowed = await authorise(form, owner.id, permission);
  return allowed.ok ? { ok: true, token: allowed.auth.token, owner } : allowed;
}

/**
 * An organization's submit and resume are `@Requires('enterprise.ads')`, whose
 * 403 is one generic sentence for every step — worded by the step, naming no
 * plan (P87b). A listing's are `ads.campaigns`, worded by the shared catalogue.
 */
function enterpriseRefusalOf(owner: AdsOwner, error: unknown): ActionFailure | undefined {
  if (owner.type !== 'organization' || !(error instanceof ApiError)) return undefined;
  if (error.denyReason === 'flag') {
    return failure('Enterprise advertising is not available yet.', { code: 'flag' });
  }
  if (error.denyReason === 'plan') {
    return failure(
      'Your account’s plan does not include enterprise advertising. It needs a plan that grants it.',
      { code: 'plan' },
    );
  }
  return undefined;
}

function revalidateOwnerAds(owner: AdsOwner, campaignId?: string): void {
  if (owner.type === 'business') {
    revalidateAds(owner.id, campaignId);
    return;
  }
  for (const segment of ['', 'new', 'contracts', 'invoices'])
    revalidatePath(adsConsolePath(owner, segment));
  if (campaignId !== undefined) revalidatePath(adsCampaignConsolePath(owner, campaignId));
}

function revalidateAds(businessId: string, campaignId?: string): void {
  for (const segment of ['', 'new', 'promotions', 'billing'])
    revalidatePath(adsTabPath(businessId, segment));
  if (campaignId !== undefined) revalidatePath(adsCampaignPath(businessId, campaignId));
}

function landed(path: string, outcome: AdsOutcome): never {
  redirect(`${path}?done=${outcome}`);
}

/* ------------------------------------------------------------- campaigns */

/**
 * Create a draft, or save one — the wizard's one submit.
 *
 * The listing's timezone is **re-read here**, never taken from the form: it is
 * what turns the schedule's wall clock into instants, and a hidden field would
 * let a browser move the campaign's start by editing it.
 */
export async function saveCampaign(
  _previous: ActionResult<AdCampaign> | undefined,
  form: FormData,
): Promise<ActionResult<AdCampaign>> {
  const businessId = field(form, 'businessId');
  const allowed = await authorise(form, businessId, MARKETING);
  if (!allowed.ok) return allowed;

  const campaignId = field(form, 'campaignId');
  if (campaignId.length > 0 && !IdSchema.safeParse(campaignId).success) {
    return failure('That campaign could not be found.', { code: 'not_found' });
  }

  const detail = await businessDetail(businessId);
  const parsed = parseCampaignForm(form, detail.ok ? detail.data.timezone : null);
  if (!parsed.ok) return parsed.failure;

  let saved: AdCampaign;
  try {
    saved = AdCampaignSchema.parse(
      await apiFetch<unknown>({
        method: campaignId.length === 0 ? 'POST' : 'PUT',
        path:
          campaignId.length === 0
            ? `${base(businessId)}/campaigns`
            : `${base(businessId)}/campaigns/${encodeURIComponent(campaignId)}`,
        body: parsed.data,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return refused(error);
  }

  revalidateAds(businessId, saved.id);
  landed(adsCampaignPath(businessId, saved.id), 'saved');
}

/**
 * Submit, pause, resume or cancel — the four moves a buyer has.
 *
 * `from` says which page the button was on (`list`, `promotions` or
 * `campaign`), from a closed set, so the redirect lands there rather than on
 * whatever path a form supplied.
 */
export async function moveCampaign(
  _previous: ActionResult<AdCampaign> | undefined,
  form: FormData,
): Promise<ActionResult<AdCampaign>> {
  const allowed = await authoriseAdsOwner(form, MARKETING);
  if (!allowed.ok) return allowed;
  const { owner } = allowed;

  const campaignId = field(form, 'campaignId');
  const action = field(form, 'action');
  if (!IdSchema.safeParse(campaignId).success) {
    return failure('That campaign could not be found.', { code: 'not_found' });
  }
  if (!(CAMPAIGN_ACTIONS as readonly string[]).includes(action)) {
    return failure('That is not something a campaign can do.', { code: 'invalid_transition' });
  }
  const move = action as CampaignAction;

  try {
    AdCampaignSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${adsApiBase(owner)}/campaigns/${encodeURIComponent(campaignId)}/${move}`,
        body: {},
        accessToken: allowed.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return enterpriseRefusalOf(owner, error) ?? refused(error);
  }

  revalidateOwnerAds(owner, campaignId);
  const from = field(form, 'from');
  const back =
    from === 'list'
      ? adsConsolePath(owner)
      : from === 'promotions' && owner.type === 'business'
        ? adsConsolePath(owner, 'promotions')
        : adsCampaignConsolePath(owner, campaignId);
  landed(back, CAMPAIGN_ACTION_OUTCOME[move]);
}

/* ------------------------------------------------------------ promotions */

/**
 * Buy an Event Boost or a Featured masonry placement.
 *
 * A **payment**, so it carries an `Idempotency-Key` the form minted when the
 * person committed and reuses on a retry of the same choice (P56): a
 * double-click is one promotion. The answer is the Stripe client secret the
 * browser confirms in Stripe's iframe — returned rather than redirected.
 */
export async function buyPromotion(
  _previous: ActionResult<AdPromotionPurchaseResult> | undefined,
  form: FormData,
): Promise<ActionResult<AdPromotionPurchaseResult>> {
  const businessId = field(form, 'businessId');
  const allowed = await authorise(form, businessId, MARKETING);
  if (!allowed.ok) return allowed;

  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!key.success) return failure('Reload the page and try again.', { code: 'validation_failed' });

  const parsed = parsePromotionForm(form);
  if (!parsed.ok) return parsed.failure;

  let result: AdPromotionPurchaseResult;
  try {
    result = AdPromotionPurchaseResultSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${base(businessId)}/promotions`,
        body: parsed.data,
        idempotencyKey: key.data,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return refused(error);
  }

  revalidateAds(businessId, result.campaignId);
  return { ok: true, data: result };
}

/* --------------------------------------------------------------- billing */

/** Make the signed-in member the one whose saved card the daily invoice charges. */
export async function becomeAdBillingMember(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = field(form, 'businessId');
  const allowed = await authorise(form, businessId, BILLING);
  if (!allowed.ok) return allowed;

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `${base(businessId)}/advertiser`,
      body: {},
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refused(error);
  }

  revalidateAds(businessId);
  landed(adsTabPath(businessId, 'billing'), 'billing');
}

/** What paying a failed invoice answers — the ledger's checkout result. */
const InvoicePaymentSchema = z
  .object({
    transactionId: z.uuid(),
    status: z.enum(['pending', 'requires_action', 'succeeded', 'cancelled']),
    clientSecret: z.string().nullable(),
  })
  .strict();
export type InvoicePayment = z.infer<typeof InvoicePaymentSchema>;

/**
 * Pay a failed invoice on-session — the way out of `past_due`.
 *
 * Answers the client secret for Stripe Elements; a payment that settled with
 * no confirmation needed lands on the billing tab saying so.
 */
export async function payAdInvoice(
  _previous: ActionResult<InvoicePayment> | undefined,
  form: FormData,
): Promise<ActionResult<InvoicePayment>> {
  const allowed = await authoriseAdsOwner(form, BILLING);
  if (!allowed.ok) return allowed;
  const { owner } = allowed;

  const invoiceId = field(form, 'invoiceId');
  if (!IdSchema.safeParse(invoiceId).success) {
    return failure('That invoice could not be found.', { code: 'not_found' });
  }
  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!key.success) return failure('Reload the page and try again.', { code: 'validation_failed' });

  let payment: InvoicePayment;
  try {
    payment = InvoicePaymentSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${adsApiBase(owner)}/invoices/${encodeURIComponent(invoiceId)}/pay`,
        body: {},
        idempotencyKey: key.data,
        accessToken: allowed.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return refused(error);
  }

  revalidateOwnerAds(owner);
  if (payment.clientSecret === null && payment.status === 'succeeded') {
    landed(adsInvoicesPath(owner), 'paid');
  }
  return { ok: true, data: payment };
}
