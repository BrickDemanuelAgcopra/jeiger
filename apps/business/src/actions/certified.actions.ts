'use server';

/**
 * The Certified Partner section's writes (TASK-106g · `MON-3`; P106a/b's
 * routes, first called here).
 *
 * Every action runs `authorise` with `permission.billing.manage` — same
 * origin, CSRF, a session, and the permission **at this business**, re-read
 * from `/me/businesses` — and the API asks the same question under
 * `RolesGuard` (PRD §12 q1100).
 *
 * ## A refusal carries its code, and the screen words it
 *
 * `PartnerRejectedError` answers `{ message, reason }`; `switched_off` arrives
 * as `can()`'s `flag`, a 400/404 as the envelope code, and a 503 with nothing
 * else (q680). The failure keeps whichever it got as `code`, so the form
 * words it from `certified.refusals.*` (`certifiedRefusalKey`) and keeps the
 * API's own sentence for a code it has no wording for.
 *
 * ## Success navigates
 *
 * Every write whose result the landing page draws `redirect()`s with a
 * closed-list `?done=` (`CERTIFIED_OUTCOMES`) after `revalidatePath` — the
 * P85e rule. Paying is the exception: its answer may be a Stripe client
 * secret the browser must confirm on this page, so it returns it.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { PartnerStatementPaymentSchema, type PartnerStatementPayment } from '@jeiger/contracts';
import { z } from 'zod';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  CERTIFIED_PERMISSION,
  certifiedJobPath,
  certifiedStatementPath,
  certifiedTabPath,
} from '@/lib/certified-nav';
import { parseDisputeForm, parseValueForm, type CertifiedOutcome } from '@/lib/certified-view';
import { apiFetch } from '@/lib/server/api-client';
import { adsRefused as refused } from '@/lib/server/ads-refusal';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { referralJob } from '@/lib/server/certified';

const IdSchema = z.uuid();
const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{8,255}$/u);

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}`;

function field(form: FormData, name: string): string {
  return String(form.get(name) ?? '').trim();
}

function landed(path: string, outcome: CertifiedOutcome): never {
  redirect(`${path}?done=${outcome}`);
}

function revalidateCertified(businessId: string): void {
  for (const segment of ['', 'jobs', 'statements']) {
    revalidatePath(certifiedTabPath(businessId, segment));
  }
}

/** The business and one id from the form, both uuids, or a refusal naming neither. */
function idsOf(
  form: FormData,
  name: string,
): { readonly businessId: string; readonly id: string } | undefined {
  const businessId = field(form, 'businessId');
  const id = field(form, name);
  return IdSchema.safeParse(businessId).success && IdSchema.safeParse(id).success
    ? { businessId, id }
    : undefined;
}

const NOT_FOUND = 'That could not be found. Reload the page.';

/* -------------------------------------------------------------- programs */

/** Apply to an open program in one of this business's categories. */
export async function applyForCertification(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const ids = idsOf(form, 'programId');
  if (ids === undefined) return failure(NOT_FOUND, { code: 'not_found' });
  const allowed = await authorise(form, ids.businessId, CERTIFIED_PERMISSION);
  if (!allowed.ok) return allowed;

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `${base(ids.businessId)}/certifications`,
      body: { programId: ids.id },
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refused(error);
  }

  revalidateCertified(ids.businessId);
  landed(certifiedTabPath(ids.businessId, ''), 'applied');
}

/** Withdraw an application, or leave a program. Never gated. */
export async function withdrawCertification(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const ids = idsOf(form, 'certificationId');
  if (ids === undefined) return failure(NOT_FOUND, { code: 'not_found' });
  const allowed = await authorise(form, ids.businessId, CERTIFIED_PERMISSION);
  if (!allowed.ok) return allowed;

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `${base(ids.businessId)}/certifications/${encodeURIComponent(ids.id)}/withdraw`,
      body: {},
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refused(error);
  }

  revalidateCertified(ids.businessId);
  landed(certifiedTabPath(ids.businessId, ''), 'withdrawn');
}

/* ------------------------------------------------------------------ jobs */

/**
 * Report (or revise) what a referred job was worth.
 *
 * The job is **re-read here**: a revision is in the currency of the first
 * report, so the box is read in that currency's exponent whatever the form
 * sent (the P98b rule — a hidden currency field could otherwise move a yen
 * job's value by a hundred).
 */
export async function reportJobValue(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const ids = idsOf(form, 'jobId');
  if (ids === undefined) return failure(NOT_FOUND, { code: 'not_found' });
  const allowed = await authorise(form, ids.businessId, CERTIFIED_PERMISSION);
  if (!allowed.ok) return allowed;

  const job = await referralJob(ids.businessId, ids.id);
  if (!job.ok) return failure(NOT_FOUND, { code: 'not_found' });
  const parsed = parseValueForm(form, job.data);
  if (!parsed.ok) return parsed;

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `${base(ids.businessId)}/referral-jobs/${encodeURIComponent(ids.id)}/value`,
      body: parsed.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refused(error);
  }

  revalidateCertified(ids.businessId);
  revalidatePath(certifiedJobPath(ids.businessId, ids.id));
  landed(certifiedJobPath(ids.businessId, ids.id), 'reported');
}

/** Contest a reported job's commission; an administrator answers. */
export async function disputeJob(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const ids = idsOf(form, 'jobId');
  if (ids === undefined) return failure(NOT_FOUND, { code: 'not_found' });
  const allowed = await authorise(form, ids.businessId, CERTIFIED_PERMISSION);
  if (!allowed.ok) return allowed;

  const parsed = parseDisputeForm(form);
  if (!parsed.ok) return parsed;

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `${base(ids.businessId)}/referral-jobs/${encodeURIComponent(ids.id)}/dispute`,
      body: parsed.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refused(error);
  }

  revalidateCertified(ids.businessId);
  revalidatePath(certifiedJobPath(ids.businessId, ids.id));
  landed(certifiedJobPath(ids.businessId, ids.id), 'disputed');
}

/* ------------------------------------------------------------ statements */

/** Make the signed-in member the one whose default saved card pays every statement. */
export async function becomePartnerBillingMember(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = field(form, 'businessId');
  if (!IdSchema.safeParse(businessId).success) return failure(NOT_FOUND, { code: 'not_found' });
  const allowed = await authorise(form, businessId, CERTIFIED_PERMISSION);
  if (!allowed.ok) return allowed;

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `${base(businessId)}/partner-billing`,
      body: {},
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refused(error);
  }

  revalidateCertified(businessId);
  landed(certifiedTabPath(businessId, 'statements'), 'payer');
}

/**
 * Pay a failed statement on-session — the way out of `past_due`.
 *
 * Answers the client secret for Stripe Elements; a payment that settled with
 * no confirmation needed lands on the statement saying so.
 */
export async function payPartnerStatement(
  _previous: ActionResult<PartnerStatementPayment> | undefined,
  form: FormData,
): Promise<ActionResult<PartnerStatementPayment>> {
  const ids = idsOf(form, 'statementId');
  if (ids === undefined) return failure(NOT_FOUND, { code: 'not_found' });
  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!key.success) return failure('Reload the page and try again.', { code: 'validation_failed' });
  const allowed = await authorise(form, ids.businessId, CERTIFIED_PERMISSION);
  if (!allowed.ok) return allowed;

  let payment: PartnerStatementPayment;
  try {
    payment = PartnerStatementPaymentSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${base(ids.businessId)}/partner-statements/${encodeURIComponent(ids.id)}/pay`,
        body: {},
        idempotencyKey: key.data,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return refused(error);
  }

  revalidateCertified(ids.businessId);
  revalidatePath(certifiedStatementPath(ids.businessId, ids.id));
  if (payment.clientSecret === null && payment.status === 'succeeded') {
    landed(certifiedStatementPath(ids.businessId, ids.id), 'paid');
  }
  return { ok: true, data: payment };
}
