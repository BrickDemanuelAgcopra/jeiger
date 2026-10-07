'use server';

/**
 * The Data licensing section's writes (TASK-106r · `MON-3`; P106d's
 * `/businesses/:id/data-licences[/:id/{accept,withdraw,releases}]`, first
 * called here).
 *
 * Every action runs `authorise` with `permission.billing.manage` — same
 * origin, CSRF, a session, and the permission at this business, re-read from
 * `/me/businesses` — which is what each of these routes asks (PRD §12 q1121):
 * they commit the business's money. The `data_licensing` switch is asked by
 * the service on a request, an acceptance and a new release, never on a
 * withdrawal, so nothing here second-guesses it.
 *
 * A refusal keeps the module's `reason` as its code (`refused`), worded by
 * `dataLicensing.refusals.*` on the form; success redirects with a
 * closed-list `?done=` after `revalidatePath` (the P85e rule). Asking for a
 * release lands on the licence, not on the table: reading a table is a
 * recorded download, and only the person who opens it should leave one.
 *
 * TASK-106t adds the bill (P106j's `…/invoices/:id/pay` and `…/payer`, first
 * called here): paying a failed invoice by hand answers the client secret for
 * Stripe Elements (the P106b `StatementPay` shape) under an `Idempotency-Key`
 * the browser minted, and taking the bill over lands on the licence.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  DataLicenceInvoicePaymentSchema,
  DataLicenceSchema,
  DataReleaseSchema,
  type DataLicenceInvoicePayment,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  DATA_LICENSING_WRITE_PERMISSION,
  dataLicensingPath,
  datasetPath,
  isId,
  licencePath,
  parseLicenceRequestForm,
} from '@/lib/data-licensing-view';
import { adsRefused as refused } from '@/lib/server/ads-refusal';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const base = (businessId: string): string =>
  `/businesses/${encodeURIComponent(businessId)}/data-licences`;

const NOT_FOUND = 'That could not be found. Reload the page.';

/** What `IdempotencyKeyInterceptor` accepts; the browser mints a UUID. */
const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{8,255}$/u);

function field(form: FormData, name: string): string {
  return String(form.get(name) ?? '').trim();
}

function revalidateLicence(businessId: string, licenceId: string): void {
  revalidatePath(dataLicensingPath(businessId));
  revalidatePath(licencePath(businessId, licenceId));
}

/** Ask for a licence to a published dataset; JEIGER answers with terms or a decline. */
export async function requestDataLicence(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const businessId = field(form, 'businessId');
  if (!isId(businessId)) return failure(NOT_FOUND, { code: 'not_found' });
  const allowed = await authorise(form, businessId, DATA_LICENSING_WRITE_PERMISSION);
  if (!allowed.ok) return allowed;

  const request = parseLicenceRequestForm(form);
  if (!request.ok) return request;

  let licenceId: string;
  try {
    licenceId = DataLicenceSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: base(businessId),
        body: request.data,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    ).id;
  } catch (error) {
    return refused(error);
  }

  revalidatePath(datasetPath(businessId, request.data.datasetId));
  revalidateLicence(businessId, licenceId);
  redirect(`${licencePath(businessId, licenceId)}?done=requested`);
}

/** Accept the terms on offer (the agreement), or withdraw a request or an offer. */
export async function moveDataLicence(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const businessId = field(form, 'businessId');
  const licenceId = field(form, 'licenceId');
  if (!isId(businessId) || !isId(licenceId)) return failure(NOT_FOUND, { code: 'not_found' });
  const move = field(form, 'move');
  if (move !== 'accept' && move !== 'withdraw') {
    return failure('That is not something a licence can do.', { code: 'invalid_transition' });
  }
  const allowed = await authorise(form, businessId, DATA_LICENSING_WRITE_PERMISSION);
  if (!allowed.ok) return allowed;

  try {
    DataLicenceSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${base(businessId)}/${encodeURIComponent(licenceId)}/${move}`,
        body: {},
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return refused(error);
  }

  revalidateLicence(businessId, licenceId);
  redirect(
    `${licencePath(businessId, licenceId)}?done=${move === 'accept' ? 'accepted' : 'withdrawn'}`,
  );
}

/** This period's release: made by the first ask in the period, the same one after. */
export async function askForDataRelease(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const businessId = field(form, 'businessId');
  const licenceId = field(form, 'licenceId');
  if (!isId(businessId) || !isId(licenceId)) return failure(NOT_FOUND, { code: 'not_found' });
  const allowed = await authorise(form, businessId, DATA_LICENSING_WRITE_PERMISSION);
  if (!allowed.ok) return allowed;

  try {
    DataReleaseSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${base(businessId)}/${encodeURIComponent(licenceId)}/releases`,
        body: {},
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return refused(error);
  }

  revalidateLicence(businessId, licenceId);
  redirect(`${licencePath(businessId, licenceId)}?done=released`);
}

/**
 * Pay a failed invoice on-session — the way out of `past_due`. Answers the
 * client secret for Stripe Elements; a payment that settled with no
 * confirmation needed lands on the licence saying so.
 */
export async function payDataLicenceInvoice(
  _previous: ActionResult<DataLicenceInvoicePayment> | undefined,
  form: FormData,
): Promise<ActionResult<DataLicenceInvoicePayment>> {
  const businessId = field(form, 'businessId');
  const licenceId = field(form, 'licenceId');
  const invoiceId = field(form, 'invoiceId');
  if (!isId(businessId) || !isId(licenceId) || !isId(invoiceId)) {
    return failure(NOT_FOUND, { code: 'not_found' });
  }
  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!key.success) return failure('Reload the page and try again.', { code: 'validation_failed' });
  const allowed = await authorise(form, businessId, DATA_LICENSING_WRITE_PERMISSION);
  if (!allowed.ok) return allowed;

  let payment: DataLicenceInvoicePayment;
  try {
    payment = DataLicenceInvoicePaymentSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${base(businessId)}/${encodeURIComponent(licenceId)}/invoices/${encodeURIComponent(invoiceId)}/pay`,
        body: {},
        idempotencyKey: key.data,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return refused(error);
  }

  revalidateLicence(businessId, licenceId);
  if (payment.clientSecret === null && payment.status === 'succeeded') {
    redirect(`${licencePath(businessId, licenceId)}?done=paid`);
  }
  return { ok: true, data: payment };
}

/** Make the signed-in member the payer of the licence's next invoices (their saved card). */
export async function takeOverDataLicenceBill(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const businessId = field(form, 'businessId');
  const licenceId = field(form, 'licenceId');
  if (!isId(businessId) || !isId(licenceId)) return failure(NOT_FOUND, { code: 'not_found' });
  const allowed = await authorise(form, businessId, DATA_LICENSING_WRITE_PERMISSION);
  if (!allowed.ok) return allowed;

  try {
    DataLicenceSchema.parse(
      await apiFetch<unknown>({
        method: 'PUT',
        path: `${base(businessId)}/${encodeURIComponent(licenceId)}/payer`,
        body: {},
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return refused(error);
  }

  revalidateLicence(businessId, licenceId);
  redirect(`${licencePath(businessId, licenceId)}?done=payer`);
}
