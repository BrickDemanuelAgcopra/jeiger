'use server';

/**
 * The Developer portal's writes (P93c · `INT-1`, `MON-3`; P91a/b/c's routes).
 *
 * Every action runs `authorise` first — same origin, CSRF, a session, and the
 * permission **at this business**, re-read from `/me/businesses` — and the API
 * asks the same question under `RolesGuard`. The permission each action names
 * is the one its route asks: everything `permission.developer.manage`, except
 * choosing the payer and paying an invoice, `permission.billing.manage`.
 *
 * The applications, credentials and billing actions serve a **Pro Network**
 * too (P100i over P100h): the form names its owner (`developerOwnerOf`), and a
 * network is authorised by `authoriseNetwork` with `permission.network.manage`
 * — every network developer route's key (ADR-138 §3). Webhooks are a
 * listing's and an organization's (its data feeds, P101h): the form names its
 * owner (`webhookOwnerOf`) and each is authorised by its own guard.
 *
 * ## A secret is answered once, and this is that once
 *
 * Creating a key or an OAuth client, registering a webhook and rotating its
 * secret each answer the secret **in that response and never again** — the
 * API stores a hash (keys, clients) or a sealed value it never reads back out
 * (webhooks). So those four actions **return** it for the form to render
 * (P81b's kiosk rule) and refresh the page's lists with `refresh()`, which
 * re-reads the current route without remounting the form holding the answer;
 * a redirect would drop it, and it must never ride a query string. It is not
 * logged, revalidated into a list, or put anywhere else on the way.
 *
 * ## A refusal carries its code, and the screen words it
 *
 * Both modules answer `{ message, reason, … }` in the envelope's `details`; a
 * 5xx carries only the envelope code (PRD §12 q680). The failure keeps
 * whichever it got as `code`, `access_denied`'s step as `details.denied`, and
 * the modules' own `fieldErrors` (`details.fieldErrors`, `field` → `path`) —
 * so `scopes.1 not_in_plan` and `url forbidden_address` land on their control.
 *
 * ## Everything else navigates
 *
 * A write whose result the page it lands on draws `revalidatePath` +
 * `redirect()`s with a closed-list `?done=` (`DEVELOPER_OUTCOMES`) — both,
 * because on a dynamic page either alone refreshes nothing (P85e).
 */

import { refresh, revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  ApiApplicationSchema,
  ApiInvoicePaymentSchema,
  ApiKeyCreatedSchema,
  ApiOauthClientCreatedSchema,
  WebhookEndpointWithSecretSchema,
  detailFieldErrorsOf,
  type ApiApplication,
  type ApiInvoicePayment,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, type ActionFailure, type ActionResult } from '@/actions/action-result';
import { authorise, authoriseNetwork, authoriseOrganization } from '@/actions/guard';
import {
  developerApiBase,
  developerOwnerOf,
  parseApplicationForm,
  parseClientForm,
  parseKeyForm,
  parseWebhookForm,
} from '@/lib/developer-form';
import {
  DEVELOPER_PAYER_PERMISSION,
  DEVELOPER_STANDING_PERMISSION,
  businessDeveloper,
  developerApplicationPath,
  developerTabPath,
  type DeveloperOwner,
} from '@/lib/developer-nav';
import type { DeveloperOutcome } from '@/lib/developer-view';
import { apiFetch, ApiError } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import {
  WEBHOOK_PERMISSION,
  webhookApiBase,
  webhookDeliveryPath,
  webhookOwnerOf,
  webhookPath,
  webhooksPath,
  type WebhookOwner,
} from '@/lib/webhook-owner';

const IdSchema = z.uuid();
const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{8,255}$/u);

function field(form: FormData, name: string): string {
  return String(form.get(name) ?? '').trim();
}

/** The failure for a refused call: the module's reason if it gave one, else the envelope code. */
function refused(error: unknown): ActionResult<never> {
  if (!(error instanceof ApiError)) {
    return failure('That could not be saved. Please try again.', { code: 'unavailable' });
  }
  const details = error.envelope.details;
  const reason = details?.['reason'];
  const denied = details?.['denied'];
  const code = typeof reason === 'string' ? reason : error.code;
  return failure(error.envelope.message, {
    code,
    fieldErrors: [...error.fieldErrors, ...detailFieldErrorsOf(details)],
    ...(typeof denied === 'string' ? { details: { denied } } : {}),
  });
}

function landed(path: string, outcome: DeveloperOutcome): never {
  redirect(`${path}?done=${outcome}`);
}

function notFound(what: string): ActionResult<never> {
  return failure(`That ${what} could not be found.`, { code: 'not_found' });
}

function revalidateDeveloper(owner: DeveloperOwner, extra: readonly string[] = []): void {
  const segments =
    owner.type === 'business' ? ['', 'webhooks', 'plans', 'billing'] : ['', 'plans', 'billing'];
  for (const segment of segments) revalidatePath(developerTabPath(owner, segment));
  for (const path of extra) revalidatePath(path);
}

/**
 * The owner the form names, authorised at its own scope for one half of the
 * portal: `standing` (everything a developer does) or `payer` (choosing who
 * pays, paying an invoice) — `DEVELOPER_STANDING_PERMISSION` and
 * `DEVELOPER_PAYER_PERMISSION` name the key per owner.
 */
async function authoriseOwner(
  form: FormData,
  half: 'standing' | 'payer',
): Promise<
  { readonly ok: true; readonly token: string; readonly owner: DeveloperOwner } | ActionFailure
> {
  const owner = developerOwnerOf(form);
  if (owner === undefined) {
    return failure('Whose portal this is could not be identified.', { code: 'not_found' });
  }
  const permission = (
    half === 'standing' ? DEVELOPER_STANDING_PERMISSION : DEVELOPER_PAYER_PERMISSION
  )[owner.type];
  if (owner.type === 'network') {
    const allowed = await authoriseNetwork(form, owner.id, permission);
    return allowed.ok ? { ok: true, token: allowed.token, owner } : allowed;
  }
  const allowed = await authorise(form, owner.id, permission);
  return allowed.ok ? { ok: true, token: allowed.auth.token, owner } : allowed;
}

/** What a create or rotate answers, for the one render that may show it. */
export interface SecretShown {
  /** What the secret belongs to, in the person's own words (the key's or client's name, the URL). */
  readonly subject: string;
  readonly secret: string;
  /** An OAuth client's public id, shown beside its secret. */
  readonly clientId?: string;
}

/* ----------------------------------------------------------- applications */

/**
 * Create an application, or rename it / move it to another tier or version.
 *
 * `PUT` takes the whole body, so the edit form posts every field it drew.
 */
export async function saveApplication(
  _previous: ActionResult<ApiApplication> | undefined,
  form: FormData,
): Promise<ActionResult<ApiApplication>> {
  const allowed = await authoriseOwner(form, 'standing');
  if (!allowed.ok) return allowed;
  const { owner } = allowed;

  const applicationId = field(form, 'applicationId');
  if (applicationId.length > 0 && !IdSchema.safeParse(applicationId).success) {
    return notFound('application');
  }
  const parsed = parseApplicationForm(form);
  if (!parsed.ok) return parsed.failure;

  let saved: ApiApplication;
  try {
    saved = ApiApplicationSchema.parse(
      await apiFetch<unknown>({
        method: applicationId.length === 0 ? 'POST' : 'PUT',
        path:
          applicationId.length === 0
            ? `${developerApiBase(owner)}/applications`
            : `${developerApiBase(owner)}/applications/${encodeURIComponent(applicationId)}`,
        body: parsed.data,
        accessToken: allowed.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return refused(error);
  }

  const path = developerApplicationPath(owner, saved.id);
  revalidateDeveloper(owner, [path]);
  landed(path, applicationId.length === 0 ? 'application_created' : 'application_saved');
}

/* ------------------------------------------------------------ credentials */

const CredentialKindSchema = z.enum(['key', 'client']);

/** Create a key or an OAuth client. Answers its secret, once. */
export async function createCredential(
  _previous: ActionResult<SecretShown> | undefined,
  form: FormData,
): Promise<ActionResult<SecretShown>> {
  const allowed = await authoriseOwner(form, 'standing');
  if (!allowed.ok) return allowed;

  const applicationId = field(form, 'applicationId');
  if (!IdSchema.safeParse(applicationId).success) return notFound('application');
  const kind = CredentialKindSchema.safeParse(field(form, 'kind'));
  if (!kind.success) return failure('Reload the page and try again.', { code: 'invalid' });

  const path = `${developerApiBase(allowed.owner)}/applications/${encodeURIComponent(applicationId)}`;
  let shown: SecretShown;
  try {
    if (kind.data === 'key') {
      const parsed = parseKeyForm(form);
      if (!parsed.ok) return parsed.failure;
      const created = ApiKeyCreatedSchema.parse(
        await apiFetch<unknown>({
          method: 'POST',
          path: `${path}/keys`,
          body: parsed.data,
          accessToken: allowed.token,
          forward: await forwardedFromHeaders(),
        }),
      );
      shown = { subject: created.key.name, secret: created.secret };
    } else {
      const parsed = parseClientForm(form);
      if (!parsed.ok) return parsed.failure;
      const created = ApiOauthClientCreatedSchema.parse(
        await apiFetch<unknown>({
          method: 'POST',
          path: `${path}/oauth-clients`,
          body: parsed.data,
          accessToken: allowed.token,
          forward: await forwardedFromHeaders(),
        }),
      );
      shown = {
        subject: created.client.name,
        secret: created.clientSecret,
        clientId: created.client.clientId,
      };
    }
  } catch (error) {
    return refused(error);
  }

  refresh();
  return { ok: true, data: shown };
}

/** Revoke a key or an OAuth client. Never gated: a lapsed plan must not strand a leaked key. */
export async function revokeCredential(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const allowed = await authoriseOwner(form, 'standing');
  if (!allowed.ok) return allowed;
  const { owner } = allowed;

  const applicationId = field(form, 'applicationId');
  const credentialId = field(form, 'credentialId');
  if (!IdSchema.safeParse(applicationId).success || !IdSchema.safeParse(credentialId).success) {
    return notFound('credential');
  }
  const kind = CredentialKindSchema.safeParse(field(form, 'kind'));
  if (!kind.success) return failure('Reload the page and try again.', { code: 'invalid' });

  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `${developerApiBase(owner)}/applications/${encodeURIComponent(applicationId)}/${
        kind.data === 'key' ? 'keys' : 'oauth-clients'
      }/${encodeURIComponent(credentialId)}`,
      accessToken: allowed.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refused(error);
  }

  const path = developerApplicationPath(owner, applicationId);
  revalidateDeveloper(owner, [path]);
  landed(path, kind.data === 'key' ? 'key_revoked' : 'client_revoked');
}

/* --------------------------------------------------------------- webhooks */

/**
 * The webhook owner the form names, authorised at its own scope with the key
 * every webhook route asks there: a listing through `/me/businesses`, an
 * organization (its data feeds, P101h) through `/me/organizations`.
 */
async function authoriseWebhookOwner(
  form: FormData,
): Promise<
  { readonly ok: true; readonly token: string; readonly owner: WebhookOwner } | ActionFailure
> {
  const owner = webhookOwnerOf(form);
  if (owner === undefined || !IdSchema.safeParse(owner.id).success) {
    return failure('Whose webhooks these are could not be identified.', { code: 'not_found' });
  }
  const permission = WEBHOOK_PERMISSION[owner.type];
  if (owner.type === 'organization') {
    const allowed = await authoriseOrganization(form, owner.id, permission);
    return allowed.ok ? { ok: true, token: allowed.token, owner } : allowed;
  }
  const allowed = await authorise(form, owner.id, permission);
  return allowed.ok ? { ok: true, token: allowed.auth.token, owner } : allowed;
}

/**
 * An organization's register is `@Requires('enterprise.feeds')`, whose 403
 * says one generic sentence for every step — so it is worded by the step
 * (flag, then plan) and names no plan (P87b). A listing's register carries no
 * `@Requires()`, so nothing is answered for it.
 */
function feedRefusalOf(owner: WebhookOwner, error: unknown): ActionFailure | undefined {
  if (owner.type !== 'organization' || !(error instanceof ApiError)) return undefined;
  if (error.denyReason === 'flag') {
    return failure('Data feeds are not available yet.', { code: 'flag' });
  }
  if (error.denyReason === 'plan') {
    return failure(
      'Your account’s plan does not include data feeds for organizations. It needs a plan that grants them.',
      { code: 'plan' },
    );
  }
  return undefined;
}

function revalidateWebhooks(owner: WebhookOwner, extra: readonly string[] = []): void {
  revalidatePath(webhooksPath(owner));
  if (owner.type === 'business') revalidateDeveloper(businessDeveloper(owner.id));
  for (const path of extra) revalidatePath(path);
}

/** Register an endpoint. Answers its signing secret, once. */
export async function registerWebhook(
  _previous: ActionResult<SecretShown | null> | undefined,
  form: FormData,
): Promise<ActionResult<SecretShown | null>> {
  const allowed = await authoriseWebhookOwner(form);
  if (!allowed.ok) return allowed;

  const parsed = parseWebhookForm(form);
  if (!parsed.ok) return parsed.failure;

  let shown: SecretShown;
  try {
    const created = WebhookEndpointWithSecretSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${webhookApiBase(allowed.owner)}/webhooks`,
        body: parsed.data,
        accessToken: allowed.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    shown = { subject: created.endpoint.url, secret: created.secret };
  } catch (error) {
    return feedRefusalOf(allowed.owner, error) ?? refused(error);
  }

  refresh();
  return { ok: true, data: shown };
}

const WebhookStatusSchema = z.enum(['active', 'disabled']);

/**
 * Save an endpoint's URL, description and topics (`intent=save`), or switch it
 * on or off (`intent=status`) — one `PATCH`, each form sending only its fields.
 * Typed as `registerWebhook` is, so one form serves both; it never answers a
 * secret, since editing never touches it.
 */
export async function updateWebhook(
  _previous: ActionResult<SecretShown | null> | undefined,
  form: FormData,
): Promise<ActionResult<SecretShown | null>> {
  const allowed = await authoriseWebhookOwner(form);
  if (!allowed.ok) return allowed;
  const { owner } = allowed;

  const endpointId = field(form, 'endpointId');
  if (!IdSchema.safeParse(endpointId).success) return notFound('webhook');

  let body: Record<string, unknown>;
  if (field(form, 'intent') === 'status') {
    const status = WebhookStatusSchema.safeParse(field(form, 'status'));
    if (!status.success) return failure('Reload the page and try again.', { code: 'invalid' });
    body = { status: status.data };
  } else {
    const parsed = parseWebhookForm(form);
    if (!parsed.ok) return parsed.failure;
    body = parsed.data;
  }

  try {
    await apiFetch<unknown>({
      method: 'PATCH',
      path: `${webhookApiBase(owner)}/webhooks/${encodeURIComponent(endpointId)}`,
      body,
      accessToken: allowed.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refused(error);
  }

  const path = webhookPath(owner, endpointId);
  revalidateWebhooks(owner, [path]);
  landed(path, 'webhook_saved');
}

/** Replace an endpoint's signing secret. The old one stops verifying at once. */
export async function rotateWebhookSecret(
  _previous: ActionResult<SecretShown> | undefined,
  form: FormData,
): Promise<ActionResult<SecretShown>> {
  const allowed = await authoriseWebhookOwner(form);
  if (!allowed.ok) return allowed;

  const endpointId = field(form, 'endpointId');
  if (!IdSchema.safeParse(endpointId).success) return notFound('webhook');

  let shown: SecretShown;
  try {
    const rotated = WebhookEndpointWithSecretSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${webhookApiBase(allowed.owner)}/webhooks/${encodeURIComponent(endpointId)}/rotate-secret`,
        body: {},
        accessToken: allowed.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    shown = { subject: rotated.endpoint.url, secret: rotated.secret };
  } catch (error) {
    return refused(error);
  }

  refresh();
  return { ok: true, data: shown };
}

/** Delete an endpoint, its deliveries and their log. */
export async function deleteWebhook(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const allowed = await authoriseWebhookOwner(form);
  if (!allowed.ok) return allowed;
  const { owner } = allowed;

  const endpointId = field(form, 'endpointId');
  if (!IdSchema.safeParse(endpointId).success) return notFound('webhook');

  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `${webhookApiBase(owner)}/webhooks/${encodeURIComponent(endpointId)}`,
      accessToken: allowed.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refused(error);
  }

  revalidateWebhooks(owner);
  landed(webhooksPath(owner), 'webhook_deleted');
}

/** Send a finished delivery again, with a fresh retry schedule. */
export async function redeliverWebhook(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const allowed = await authoriseWebhookOwner(form);
  if (!allowed.ok) return allowed;
  const { owner } = allowed;

  const endpointId = field(form, 'endpointId');
  const deliveryId = field(form, 'deliveryId');
  if (!IdSchema.safeParse(endpointId).success || !IdSchema.safeParse(deliveryId).success) {
    return notFound('delivery');
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `${webhookApiBase(owner)}/webhooks/${encodeURIComponent(endpointId)}/deliveries/${encodeURIComponent(deliveryId)}/redeliver`,
      body: {},
      accessToken: allowed.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refused(error);
  }

  const path = webhookDeliveryPath(owner, endpointId, deliveryId);
  revalidateWebhooks(owner, [path, webhookPath(owner, endpointId)]);
  landed(path, 'redelivered');
}

/* ---------------------------------------------------------------- billing */

/** Make the signed-in member the one whose saved card every later API invoice charges. */
export async function becomeApiBillingMember(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const allowed = await authoriseOwner(form, 'payer');
  if (!allowed.ok) return allowed;
  const { owner } = allowed;

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `${developerApiBase(owner)}/billing`,
      body: {},
      accessToken: allowed.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return refused(error);
  }

  revalidateDeveloper(owner);
  landed(developerTabPath(owner, 'billing'), 'billing');
}

/**
 * Pay a failed API invoice on-session — the way out of `past_due`.
 *
 * Answers the client secret for Stripe Elements; a payment that settled with
 * no confirmation needed lands on the billing tab saying so.
 */
export async function payApiInvoice(
  _previous: ActionResult<ApiInvoicePayment> | undefined,
  form: FormData,
): Promise<ActionResult<ApiInvoicePayment>> {
  const allowed = await authoriseOwner(form, 'payer');
  if (!allowed.ok) return allowed;
  const { owner } = allowed;

  const invoiceId = field(form, 'invoiceId');
  if (!IdSchema.safeParse(invoiceId).success) return notFound('invoice');
  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!key.success) return failure('Reload the page and try again.', { code: 'validation_failed' });

  let payment: ApiInvoicePayment;
  try {
    payment = ApiInvoicePaymentSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `${developerApiBase(owner)}/invoices/${encodeURIComponent(invoiceId)}/pay`,
        body: {},
        idempotencyKey: key.data,
        accessToken: allowed.token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    return refused(error);
  }

  revalidateDeveloper(owner);
  if (payment.clientSecret === null && payment.status === 'succeeded') {
    landed(developerTabPath(owner, 'billing'), 'paid');
  }
  return { ok: true, data: payment };
}
