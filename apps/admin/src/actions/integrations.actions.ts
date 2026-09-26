'use server';

/**
 * Integrations — the provider registry and the platform's outbound webhooks
 * (feature map §36 row 1, §40 Integrations; `INT-1`; P91d · TASK-091d;
 * ADR-120).
 *
 * Every verb here is `permission.api.manage` and is the API's own; the API
 * writes the `admin_audit` row in the same transaction (a credential's
 * *presence*, never its value). The screens read with `permission.api.read`,
 * so the Read-only Auditor sees them and none of these forms.
 *
 * ## Which writes navigate
 *
 * A save whose form stays on screen calls `refresh()` (P88e) and reports on
 * the form. A write that removes the thing its form belongs to — deleting an
 * endpoint — `redirect()`s with a closed-list outcome (P52), after
 * `revalidatePath` (P85e: on a dynamic page each alone does nothing).
 *
 * ## A secret is shown once, from the action's own answer
 *
 * `POST …/webhooks` and `…/rotate-secret` answer the `whsec_` secret and no
 * read ever will again (P81b). So those two return it, and the form draws it
 * from its own result; a redirect would lose it.
 */

import { refresh, revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import {
  WEBHOOK_ENDPOINT_STATUSES,
  WEBHOOK_TOPICS,
  WebhookEndpointWithSecretSchema,
  detailFieldErrorsOf,
  integrationProviderDefinition,
  type IntegrationKind,
  type IntegrationSecretSource,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { readProviderForm } from '@/lib/integration-consoles';
import { webhookEndpointPath, WEBHOOKS_PATH } from '@/lib/webhook-consoles';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const MANAGE = 'permission.api.manage' as const;

/* ------------------------------------------------------------ providers */

/** `PATCH /admin/integrations/providers/:key` — the switch, the priority, the ceiling, AI models. */
export async function saveProviderAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const provider = providerOf(form);
  if (provider === undefined) return failure('That provider is not catalogued.');

  const read = readProviderForm(form, provider);
  if (!read.ok) {
    return failure('The provider could not be saved as written.', {
      fieldErrors: read.fieldErrors,
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'PATCH',
      path: `/admin/integrations/providers/${encodeURIComponent(provider.key)}`,
      body: read.body,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The provider could not be saved.');
  }
  refresh();
  return success(null);
}

/** `PUT …/credential` — sealed at rest, never returned. `vault` providers only. */
export async function setProviderCredentialAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const provider = providerOf(form);
  if (provider === undefined) return failure('That provider is not catalogued.');
  const credential = form.get('credential');
  if (typeof credential !== 'string' || credential.length === 0 || credential.length > 4_096) {
    return failure('Paste the credential — up to 4,096 characters.', {
      fieldErrors: [{ path: 'credential', code: 'invalid', message: 'Required.' }],
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/admin/integrations/providers/${encodeURIComponent(provider.key)}/credential`,
      body: { credential },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The credential could not be stored.');
  }
  refresh();
  return success(null);
}

/** `DELETE …/credential` — the provider cannot be used until another is stored. */
export async function clearProviderCredentialAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const provider = providerOf(form);
  if (provider === undefined) return failure('That provider is not catalogued.');

  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `/admin/integrations/providers/${encodeURIComponent(provider.key)}/credential`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The credential could not be removed.');
  }
  refresh();
  return success(null);
}

function providerOf(form: FormData):
  | {
      readonly key: string;
      readonly kind: IntegrationKind;
      readonly name: string;
      readonly secretSource: IntegrationSecretSource;
    }
  | undefined {
  const key = form.get('providerKey');
  return typeof key === 'string' ? integrationProviderDefinition(key) : undefined;
}

/* ------------------------------------------------------------- webhooks */

export interface WebhookSecretResult {
  readonly endpointId: string;
  /** Shown once. No read ever answers it again. */
  readonly secret: string;
}

const TopicsSchema = z.array(z.enum(WEBHOOK_TOPICS as [string, ...string[]])).min(1);

function endpointBody(form: FormData): {
  readonly url: string;
  readonly description: string | null;
  readonly topics: string[];
} {
  const description = String(form.get('description') ?? '').trim();
  return {
    url: String(form.get('url') ?? '').trim(),
    description: description.length === 0 ? null : description,
    topics: form.getAll('topics').filter((value): value is string => typeof value === 'string'),
  };
}

function checkEndpoint(body: ReturnType<typeof endpointBody>): ActionResult<never> | undefined {
  if (body.url.length === 0 || body.url.length > 2_048) {
    return failure('The endpoint could not be saved as written.', {
      fieldErrors: [{ path: 'url', code: 'invalid', message: 'An https URL is required.' }],
      code: 'validation_failed',
    });
  }
  if (body.description !== null && body.description.length > 200) {
    return failure('The endpoint could not be saved as written.', {
      fieldErrors: [{ path: 'description', code: 'too_big', message: 'At most 200 characters.' }],
      code: 'validation_failed',
    });
  }
  if (!TopicsSchema.safeParse(body.topics).success) {
    return failure('The endpoint could not be saved as written.', {
      fieldErrors: [{ path: 'topics', code: 'invalid', message: 'Choose at least one topic.' }],
      code: 'validation_failed',
    });
  }
  return undefined;
}

/** `POST /admin/integrations/webhooks` — a platform endpoint, hearing its topics for every business. */
export async function createWebhookAction(
  _previous: ActionResult<WebhookSecretResult> | undefined,
  form: FormData,
): Promise<ActionResult<WebhookSecretResult>> {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const body = endpointBody(form);
  const refused = checkEndpoint(body);
  if (refused !== undefined) return refused;

  let answer: unknown;
  try {
    answer = await apiFetch<unknown>({
      method: 'POST',
      path: '/admin/integrations/webhooks',
      body,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The endpoint could not be registered.');
  }
  const created = WebhookEndpointWithSecretSchema.safeParse(answer);
  refresh();
  if (!created.success) {
    return failure(
      'The endpoint was registered, but its secret could not be read. Rotate the secret to see a new one.',
    );
  }
  return success({ endpointId: created.data.endpoint.id, secret: created.data.secret });
}

/** `PATCH …/webhooks/:id` — URL, description, topics, and whether it is active. */
export async function updateWebhookAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const endpointId = z.uuid().safeParse(form.get('endpointId'));
  if (!endpointId.success) return failure('That endpoint could not be identified.');
  const body = endpointBody(form);
  const refused = checkEndpoint(body);
  if (refused !== undefined) return refused;
  const status = z.enum(WEBHOOK_ENDPOINT_STATUSES).safeParse(form.get('status'));
  if (!status.success) return failure('Choose whether the endpoint is active.');

  try {
    await apiFetch<unknown>({
      method: 'PATCH',
      path: `/admin/integrations/webhooks/${endpointId.data}`,
      body: { ...body, status: status.data },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The endpoint could not be saved.');
  }
  refresh();
  return success(null);
}

/** `POST …/rotate-secret` — the old secret stops verifying at once (q771). */
export async function rotateWebhookSecretAction(
  _previous: ActionResult<WebhookSecretResult> | undefined,
  form: FormData,
): Promise<ActionResult<WebhookSecretResult>> {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const endpointId = z.uuid().safeParse(form.get('endpointId'));
  if (!endpointId.success) return failure('That endpoint could not be identified.');

  let answer: unknown;
  try {
    answer = await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/integrations/webhooks/${endpointId.data}/rotate-secret`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The secret could not be rotated.');
  }
  const rotated = WebhookEndpointWithSecretSchema.safeParse(answer);
  refresh();
  if (!rotated.success) {
    return failure('The secret was rotated, but the new one could not be read. Rotate again.');
  }
  return success({ endpointId: endpointId.data, secret: rotated.data.secret });
}

/** `DELETE …/webhooks/:id` — its deliveries and their log go with it. Redirects to the list. */
export async function deleteWebhookAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const endpointId = z.uuid().safeParse(form.get('endpointId'));
  if (!endpointId.success) return failure('That endpoint could not be identified.');

  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `/admin/integrations/webhooks/${endpointId.data}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The endpoint could not be deleted.');
  }
  revalidatePath(WEBHOOKS_PATH);
  redirect(`${WEBHOOKS_PATH}?done=endpoint_deleted` as Route);
}

/** `POST …/deliveries/:id/redeliver` — a finished delivery, sent again on a fresh schedule. */
export async function redeliverWebhookAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const endpointId = z.uuid().safeParse(form.get('endpointId'));
  const deliveryId = z.uuid().safeParse(form.get('deliveryId'));
  if (!endpointId.success || !deliveryId.success) {
    return failure('That delivery could not be identified.');
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/integrations/webhooks/${endpointId.data}/deliveries/${deliveryId.data}/redeliver`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The delivery could not be sent again.');
  }
  const path = webhookEndpointPath(endpointId.data);
  revalidatePath(path);
  redirect(`${path}?delivery=${deliveryId.data}&done=redelivered` as Route);
}

/**
 * The API's refusal, with its field errors wherever it put them: validation
 * failures at the top level, a module's 422 in `details.fieldErrors` (P88d).
 */
function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (!(error instanceof ApiError)) return failure(fallback);
  return failure(error.envelope.message, {
    fieldErrors: [...error.fieldErrors, ...detailFieldErrorsOf(error.envelope.details)],
    code: error.code,
  });
}
