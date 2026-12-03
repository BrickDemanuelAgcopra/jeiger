'use server';

/**
 * The Businesses console's writes (`BIZ-1`–`BIZ-7`, feature map §7, §8, §40).
 *
 * Every one of these takes `permission.business.verify`, which is a *mutating*
 * permission and therefore outside the Read-only Auditor's derived grant.
 * Reading the queues takes `permission.business.read`, which is inside it — so
 * an auditor sees every decision and can make none, by construction rather than
 * by a list of what they may not do.
 *
 * ## Approving a submission is this task's second acceptance criterion
 *
 * `POST /admin/business-submissions/:id/decision` with `approved` on an `add`
 * creates a **published** listing, grants `business.owner` at its scope and
 * publishes `business.claimed` — all in one transaction, because an approved
 * claim that wrote `claimed_at` but lost its grant would leave a listing
 * claimed by somebody who cannot open it. The public `GET /businesses/:slug`
 * answers for it immediately afterwards, which is what the spec asserts.
 *
 * ## `outcome` overrides what the submitter asked for
 *
 * Feature map §8's "new-listing vs existing decision". A rebrand submitted as
 * "rename my listing" can be decided as "this is a new business", and the two
 * are separate fields precisely so the decision is visible as a decision.
 *
 * ## A name is not edited here
 *
 * `UpdateBusinessDto` has no `name`, deliberately: §7 puts "approve name
 * changes" in the Super Admin column, so a rename is a `name_change`
 * submission. A `name` field on the moderation form would be that approval step
 * with the approval taken out of it.
 */

import { revalidatePath } from 'next/cache';
import { BUSINESS_STATUSES, REBRAND_OUTCOMES, VenueModeWriteSchema } from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const LISTINGS_PATH = '/businesses/all-pending-claimed';
const QUEUE_PATH = '/businesses/duplicates-edits';
const VERIFICATIONS_PATH = '/businesses/verification-licenses';
const PRODUCTS_PATH = '/businesses/products';

/* --------------------------------------------------------------- listings */

const SetStatusSchema = z.object({
  status: z.enum(BUSINESS_STATUSES),
  note: z.string().trim().min(1).max(2000).optional(),
});

export interface BusinessWriteResult {
  readonly id: string;
  readonly status: string;
}

/**
 * Publish, suspend or remove a listing.
 *
 * Never deletes the row: the reviews, products and bookings that hang off it
 * have to keep resolving, and a suspended listing's product disappearing from
 * the masonry is the enforcement — not the row vanishing.
 */
export async function setBusinessStatusAction(
  _previous: ActionResult<BusinessWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<BusinessWriteResult>> {
  const guard = await authorise(form, 'permission.business.verify');
  if (!guard.ok) return guard;

  const id = String(form.get('businessId') ?? '');
  if (id.length === 0) return failure('That listing could not be identified.');

  const parsed = SetStatusSchema.safeParse({
    status: form.get('status'),
    note: text(form, 'note'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That listing could not be changed.');

  try {
    const result = await apiFetch<BusinessWriteResult>({
      method: 'PATCH',
      path: `/admin/businesses/${encodeURIComponent(id)}/status`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(LISTINGS_PATH);
    revalidatePath(`${LISTINGS_PATH}/${id}`);
    return success(result);
  } catch (error) {
    return apiFailure(error, 'That listing could not be changed.');
  }
}

const ModerateBusinessSchema = z.object({
  description: z.string().max(20_000).nullish(),
  history: z.string().max(20_000).nullish(),
  specialties: z.array(z.string().trim().min(1).max(80)).max(100).optional(),
  phone: z.string().trim().max(32).nullish(),
  website: z.string().trim().max(2000).nullish(),
  email: z.string().trim().max(320).nullish(),
});

/**
 * Edit a listing's moderated fields (feature map §7's "Moderate").
 *
 * Written to `admin_audit` with a before-and-after by the service, in the same
 * transaction. `name` is absent — see the module header.
 */
export async function moderateBusinessAction(
  _previous: ActionResult<{ readonly id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly id: string }>> {
  const guard = await authorise(form, 'permission.business.verify');
  if (!guard.ok) return guard;

  const id = String(form.get('businessId') ?? '');
  if (id.length === 0) return failure('That listing could not be identified.');

  const parsed = ModerateBusinessSchema.safeParse({
    description: text(form, 'description') ?? null,
    history: text(form, 'history') ?? null,
    specialties: list(form, 'specialties'),
    phone: text(form, 'phone') ?? null,
    website: text(form, 'website') ?? null,
    email: text(form, 'email') ?? null,
  });
  if (!parsed.success) return fromZod(parsed.error, 'That listing could not be saved.');

  try {
    await apiFetch({
      method: 'PATCH',
      path: `/admin/businesses/${encodeURIComponent(id)}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(`${LISTINGS_PATH}/${id}`);
    return success({ id });
  } catch (error) {
    return apiFailure(error, 'That listing could not be saved.');
  }
}

/* ------------------------------------------------------------ submissions */

const DecideSubmissionSchema = z.object({
  status: z.enum(['approved', 'rejected', 'needs_info']),
  note: z.string().trim().min(1).max(2000).optional(),
  outcome: z.enum(REBRAND_OUTCOMES).optional(),
  duplicateOfId: z.uuid().optional(),
});

export interface SubmissionWriteResult {
  readonly id: string;
  readonly status: string;
  readonly businessId: string | null;
  /** Set when Approve was pressed before the address was proven (TASK-254). */
  readonly approvalHeldAt?: string | null;
}

export async function decideSubmissionAction(
  _previous: ActionResult<SubmissionWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<SubmissionWriteResult>> {
  const guard = await authorise(form, 'permission.business.verify');
  if (!guard.ok) return guard;

  const id = String(form.get('submissionId') ?? '');
  if (id.length === 0) return failure('That submission could not be identified.');

  const parsed = DecideSubmissionSchema.safeParse({
    status: form.get('status'),
    note: text(form, 'note'),
    outcome: text(form, 'outcome'),
    duplicateOfId: text(form, 'duplicateOfId'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That decision could not be recorded.');

  if (parsed.data.status !== 'approved' && parsed.data.note === undefined) {
    return failure(
      'A rejection or a request for more needs a note — the submitter sees it, and a refusal ' +
        'with no reason produces a support ticket per decision.',
      {
        fieldErrors: [{ path: 'note', code: 'required', message: 'Say why.' }],
        code: 'validation_failed',
      },
    );
  }

  try {
    const result = await apiFetch<SubmissionWriteResult>({
      method: 'POST',
      path: `/admin/business-submissions/${encodeURIComponent(id)}/decision`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(QUEUE_PATH);
    revalidatePath(`${QUEUE_PATH}/${id}`);
    revalidatePath(LISTINGS_PATH);
    return success(result);
  } catch (error) {
    return apiFailure(error, 'That decision could not be recorded.');
  }
}

/* ----------------------------------------------------------- verifications */

const DecideVerificationSchema = z.object({
  status: z.enum(['approved', 'rejected']),
  note: z.string().trim().min(1).max(2000).optional(),
  expiresAt: z.string().trim().min(1).optional(),
});

/**
 * Approve or reject a verification, and set the badge.
 *
 * An approval writes `verified_at` or `license_verified_at` on the listing in
 * the same transaction, so the badge and the evidence cannot disagree — which
 * is the failure a two-step version of this would produce.
 */
export async function decideVerificationAction(
  _previous: ActionResult<{ readonly id: string; readonly status: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly id: string; readonly status: string }>> {
  const guard = await authorise(form, 'permission.business.verify');
  if (!guard.ok) return guard;

  const id = String(form.get('verificationId') ?? '');
  if (id.length === 0) return failure('That verification could not be identified.');

  const parsed = DecideVerificationSchema.safeParse({
    status: form.get('status'),
    note: text(form, 'note'),
    expiresAt: text(form, 'expiresAt'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That decision could not be recorded.');

  try {
    const result = await apiFetch<{ id: string; status: string }>({
      method: 'POST',
      path: `/admin/verifications/${encodeURIComponent(id)}/decision`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(VERIFICATIONS_PATH);
    return success(result);
  } catch (error) {
    return apiFailure(error, 'That decision could not be recorded.');
  }
}

/**
 * Run the licence expiry sweep now.
 *
 * A route as well as a scheduled job, because "the licence lapsed last night
 * and the badge is still showing" is something somebody notices before the next
 * run.
 */
export async function expireVerificationsAction(
  _previous: ActionResult<{ readonly expired: number }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly expired: number }>> {
  const guard = await authorise(form, 'permission.business.verify');
  if (!guard.ok) return guard;

  try {
    const result = await apiFetch<{ expired: number }>({
      method: 'POST',
      path: '/admin/verifications/expire',
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(VERIFICATIONS_PATH);
    return success(result);
  } catch (error) {
    return apiFailure(error, 'The sweep could not be run.');
  }
}

/* ---------------------------------------------------------------- reports */

/**
 * Apply a suggested edit to the listing it proposes changing (`BIZ-7`).
 *
 * Runs through the same `BusinessService.update` an owner uses, so a
 * stranger's proposal is held to the same lengths, limits and coordinate checks
 * — which is why "apply" can be one button rather than a form somebody retypes.
 */
export async function applyBusinessEditAction(
  _previous: ActionResult<{ readonly id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly id: string }>> {
  const guard = await authorise(form, 'permission.business.verify');
  if (!guard.ok) return guard;

  const id = String(form.get('reportId') ?? '');
  if (id.length === 0) return failure('That report could not be identified.');

  try {
    await apiFetch({
      method: 'POST',
      path: `/admin/businesses/reports/${encodeURIComponent(id)}/apply`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(QUEUE_PATH);
    return success({ id });
  } catch (error) {
    return apiFailure(error, 'That edit could not be applied.');
  }
}

const ResolveReportSchema = z.object({
  status: z.enum(['investigating', 'actioned', 'dismissed']),
  resolution: z.string().trim().min(1).max(2000).nullish(),
});

export async function resolveBusinessReportAction(
  _previous: ActionResult<{ readonly id: string; readonly status: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly id: string; readonly status: string }>> {
  const guard = await authorise(form, 'permission.business.verify');
  if (!guard.ok) return guard;

  const id = String(form.get('reportId') ?? '');
  if (id.length === 0) return failure('That report could not be identified.');

  const parsed = ResolveReportSchema.safeParse({
    status: form.get('status'),
    resolution: text(form, 'resolution') ?? null,
  });
  if (!parsed.success) return fromZod(parsed.error, 'That report could not be resolved.');

  try {
    const result = await apiFetch<{ id: string; status: string }>({
      method: 'POST',
      path: `/admin/businesses/reports/${encodeURIComponent(id)}/resolution`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(QUEUE_PATH);
    return success(result);
  } catch (error) {
    return apiFailure(error, 'That report could not be resolved.');
  }
}

/* --------------------------------------------------------------- products */

const DecideProductSchema = z.object({
  status: z.enum(['active', 'rejected']),
  note: z.string().trim().min(1).max(2000).optional(),
});

/**
 * Decide a product in the moderation queue.
 *
 * A rejection carries a note, which the owner sees on their own dashboard — a
 * queue that refuses things without saying why produces a support ticket per
 * decision. The note is stored on the row rather than only in `admin_audit`,
 * because the audit trail is for auditors and this is for the person who has to
 * fix the product.
 */
export async function decideProductAction(
  _previous: ActionResult<{ readonly id: string; readonly status: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly id: string; readonly status: string }>> {
  const guard = await authorise(form, 'permission.business.verify');
  if (!guard.ok) return guard;

  const id = String(form.get('productId') ?? '');
  if (id.length === 0) return failure('That product could not be identified.');

  const parsed = DecideProductSchema.safeParse({
    status: form.get('status'),
    note: text(form, 'note'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That decision could not be recorded.');

  if (parsed.data.status === 'rejected' && parsed.data.note === undefined) {
    return failure('A rejection needs a note — the owner sees it and has to act on it.', {
      fieldErrors: [{ path: 'note', code: 'required', message: 'Say what is wrong.' }],
      code: 'validation_failed',
    });
  }

  try {
    const result = await apiFetch<{ id: string; status: string }>({
      method: 'PATCH',
      path: `/admin/products/${encodeURIComponent(id)}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(PRODUCTS_PATH);
    return success(result);
  } catch (error) {
    return apiFailure(error, 'That decision could not be recorded.');
  }
}

/* ----------------------------------------------------------------- shared */

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function list(form: FormData, name: string): string[] | undefined {
  const value = text(form, name);
  if (value === undefined) return undefined;
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}

/**
 * TASK-241f (`BIZ-10`, ADR-180 §6): mark any listing a bookable venue or a
 * location-only place. Audited by the service; refused while the
 * `venue_location_only` flag is off.
 */
export async function setBusinessVenueModeAction(
  _previous: ActionResult<{ mode: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ mode: string }>> {
  const guard = await authorise(form, 'permission.business.verify');
  if (!guard.ok) return guard;
  const id = String(form.get('businessId') ?? '');
  if (id.length === 0) return failure('That listing could not be identified.');
  const parsed = VenueModeWriteSchema.safeParse({ mode: form.get('mode') });
  if (!parsed.success) return failure('Choose bookable or location only.');
  try {
    const result = await apiFetch<{ mode: string }>({
      method: 'PUT',
      path: `/admin/businesses/${encodeURIComponent(id)}/venue-mode`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(`${LISTINGS_PATH}/${id}`);
    return success(result);
  } catch (error) {
    return apiFailure(error, 'The booking mode could not be changed.');
  }
}
