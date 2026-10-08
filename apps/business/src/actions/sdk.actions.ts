'use server';

/**
 * The SDK licences section's writes (TASK-107k · `MON-4`; TASK-107c/d's
 * `/businesses/:id/sdk/licences/:licenceId/{keys, rev-share, invoices/:id/pay,
 * payer}`, first called here).
 *
 * Each action runs `authorise` — same origin, CSRF, a session, and the
 * permission at this business, re-read from `/me/businesses` — with what its
 * route asks: minting and revoking a key `permission.developer.manage`
 * (q1189); declaring a month's gross, paying a bill and becoming the payer
 * `permission.billing.manage` (ADR-173). The `sdk_licensing` switch is asked
 * by the service on a mint alone, so nothing here second-guesses it.
 *
 * A refusal keeps the module's `reason` as its code, worded by
 * `sdk.refusals.*` on the form. **Minting answers the secret** in the result —
 * the only time it exists outside the licensee's hands — and refreshes the
 * page under the form, so the new row appears while the secret is still on
 * screen (P81b's kiosk rule). Every other success redirects with a
 * closed-list `?done=` after `revalidatePath` (P85e). Paying by hand answers
 * the client secret for Stripe Elements under an `Idempotency-Key` the
 * browser minted (the data licence invoice's shape, TASK-106t).
 */

import { refresh, revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  SdkInvoicePaymentSchema,
  SdkInvoiceSchema,
  SdkKeyCreatedSchema,
  SdkLicenceSchema,
  type SdkInvoicePayment,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  SDK_BILLING_PERMISSION,
  SDK_PERMISSION,
  isId,
  parseDeclarationForm,
  parseKeyForm,
  sdkBillsPath,
  sdkLicencePath,
  sdkPath,
  type SdkOutcome,
} from '@/lib/sdk-view';
import { adsRefused as refused } from '@/lib/server/ads-refusal';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const NOT_FOUND = 'That could not be found. Reload the page.';

/** What `IdempotencyKeyInterceptor` accepts; the browser mints a UUID. */
const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{8,255}$/u);

/** What the mint form draws, once: the key's name and its secret. */
export interface SdkSecretShown {
  readonly name: string;
  readonly secret: string;
}

const api = (businessId: string, licenceId: string): string =>
  `/businesses/${encodeURIComponent(businessId)}/sdk/licences/${encodeURIComponent(licenceId)}`;

function field(form: FormData, name: string): string {
  return String(form.get(name) ?? '').trim();
}

function ids(form: FormData): { readonly businessId: string; readonly licenceId: string } | null {
  const businessId = field(form, 'businessId');
  const licenceId = field(form, 'licenceId');
  return isId(businessId) && isId(licenceId) ? { businessId, licenceId } : null;
}

function revalidateLicence(businessId: string, licenceId: string): void {
  revalidatePath(sdkPath(businessId));
  revalidatePath(sdkLicencePath(businessId, licenceId));
  revalidatePath(sdkBillsPath(businessId, licenceId));
}

function landed(path: string, outcome: SdkOutcome): never {
  redirect(`${path}?done=${outcome}`);
}

/** Mint a `jsk_` key. The secret is in this answer and nowhere else, ever. */
export async function mintSdkKey(
  _previous: ActionResult<SdkSecretShown> | undefined,
  form: FormData,
): Promise<ActionResult<SdkSecretShown>> {
  const at = ids(form);
  if (at === null) return failure(NOT_FOUND, { code: 'not_found' });
  const input = parseKeyForm(form);
  if (!input.ok) return input;
  const allowed = await authorise(form, at.businessId, SDK_PERMISSION);
  if (!allowed.ok) return allowed;

  let shown: SdkSecretShown;
  try {
    const created = SdkKeyCreatedSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${api(at.businessId, at.licenceId)}/keys`,
        body: input.data,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    shown = { name: created.key.name, secret: created.secret };
  } catch (error) {
    return refused(error);
  }

  revalidateLicence(at.businessId, at.licenceId);
  refresh();
  return { ok: true, data: shown };
}

/** Revoke a key. Never gated: the next call with it is a 401. */
export async function revokeSdkKey(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const at = ids(form);
  const keyId = field(form, 'keyId');
  if (at === null || !isId(keyId)) return failure(NOT_FOUND, { code: 'not_found' });
  const allowed = await authorise(form, at.businessId, SDK_PERMISSION);
  if (!allowed.ok) return allowed;

  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `${api(at.businessId, at.licenceId)}/keys/${encodeURIComponent(keyId)}`,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refused(error);
  }

  revalidateLicence(at.businessId, at.licenceId);
  // The key rides the landing so the page remounts the mint form: a secret still on
  // screen from an earlier mint is gone once anything is revoked.
  redirect(`${sdkLicencePath(at.businessId, at.licenceId)}?done=revoked&key=${keyId}`);
}

/** Declare an ended month's gross — the rev-share statement. Once per month, never amended. */
export async function declareSdkRevShare(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const at = ids(form);
  if (at === null) return failure(NOT_FOUND, { code: 'not_found' });
  const input = parseDeclarationForm(form);
  if (!input.ok) return input;
  const allowed = await authorise(form, at.businessId, SDK_BILLING_PERMISSION);
  if (!allowed.ok) return allowed;

  try {
    SdkInvoiceSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${api(at.businessId, at.licenceId)}/rev-share`,
        body: input.data,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return refused(error);
  }

  revalidateLicence(at.businessId, at.licenceId);
  landed(sdkBillsPath(at.businessId, at.licenceId), 'declared');
}

/**
 * Pay a failed bill on-session — the way out of `past_due`. Answers the
 * client secret for Stripe Elements; a payment that settled with no
 * confirmation needed lands on the bills saying so.
 */
export async function paySdkInvoice(
  _previous: ActionResult<SdkInvoicePayment> | undefined,
  form: FormData,
): Promise<ActionResult<SdkInvoicePayment>> {
  const at = ids(form);
  const invoiceId = field(form, 'invoiceId');
  if (at === null || !isId(invoiceId)) return failure(NOT_FOUND, { code: 'not_found' });
  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!key.success) return failure('Reload the page and try again.', { code: 'validation_failed' });
  const allowed = await authorise(form, at.businessId, SDK_BILLING_PERMISSION);
  if (!allowed.ok) return allowed;

  let payment: SdkInvoicePayment;
  try {
    payment = SdkInvoicePaymentSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${api(at.businessId, at.licenceId)}/invoices/${encodeURIComponent(invoiceId)}/pay`,
        body: {},
        idempotencyKey: key.data,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return refused(error);
  }

  revalidateLicence(at.businessId, at.licenceId);
  if (payment.clientSecret === null && payment.status === 'succeeded') {
    landed(sdkBillsPath(at.businessId, at.licenceId), 'paid');
  }
  return { ok: true, data: payment };
}

/** Make the signed-in member the payer of the licence's next bills (their saved card). */
export async function takeOverSdkBills(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const at = ids(form);
  if (at === null) return failure(NOT_FOUND, { code: 'not_found' });
  const allowed = await authorise(form, at.businessId, SDK_BILLING_PERMISSION);
  if (!allowed.ok) return allowed;

  try {
    SdkLicenceSchema.parse(
      await apiFetch<unknown>({
        method: 'PUT',
        path: `${api(at.businessId, at.licenceId)}/payer`,
        body: {},
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return refused(error);
  }

  revalidateLicence(at.businessId, at.licenceId);
  landed(sdkBillsPath(at.businessId, at.licenceId), 'payer');
}
