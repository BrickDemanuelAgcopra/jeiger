/**
 * The Developer portal's form readers (P93c): `FormData` in, the contracts
 * write schema's shape out — the same schema the API applies, so a body this
 * reader accepts is one the service parses, and a field error names the
 * control that holds it.
 *
 * Pure and free of `server-only`: the Server Actions call these, and a unit
 * test holds each one to its contracts schema.
 */

import {
  ApiApplicationInputSchema,
  ApiKeyInputSchema,
  ApiOauthClientInputSchema,
  WEBHOOK_TOPICS,
  WebhookTopicSchema,
  fieldErrorsFromZod,
  type ApiApplicationInput,
  type ApiKeyInput,
  type ApiOauthClientInput,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, type ActionFailure } from '@/actions/action-result';
import type { DeveloperOwner } from '@/lib/developer-nav';

/** Control names — one place, read by the forms and by the readers. */
export const DEVELOPER_FIELDS = {
  name: 'name',
  description: 'description',
  apiPlanId: 'apiPlanId',
  apiVersion: 'apiVersion',
  scopes: 'scopes',
  allowedCidrs: 'allowedCidrs',
  url: 'url',
  topics: 'topics',
  status: 'status',
} as const;

const F = DEVELOPER_FIELDS;

/**
 * The hidden field each owner's id is posted in (P100i): a form bound to a
 * listing is never read as a network's, and one naming both, or neither,
 * names nobody.
 */
export const DEVELOPER_OWNER_FIELD: Readonly<Record<DeveloperOwner['type'], string>> = {
  business: 'businessId',
  network: 'networkId',
};

export function developerOwnerOf(form: FormData): DeveloperOwner | undefined {
  const named = (['business', 'network'] as const).flatMap((type) => {
    const value = form.get(DEVELOPER_OWNER_FIELD[type]);
    return typeof value === 'string' && value.length > 0 ? [{ type, id: value }] : [];
  });
  return named.length === 1 ? named[0] : undefined;
}

/** The owner's `hidden` field, for an `ActionForm`. */
export function developerOwnerHidden(owner: DeveloperOwner): Readonly<Record<string, string>> {
  return { [DEVELOPER_OWNER_FIELD[owner.type]]: owner.id };
}

/** The API's portal routes for the owner (`DeveloperController` and its network twin). */
export function developerApiBase(owner: DeveloperOwner): string {
  const root = owner.type === 'business' ? 'businesses' : 'networks';
  return `/${root}/${encodeURIComponent(owner.id)}/developer`;
}

/**
 * The control an API or schema path belongs to: `scopes.2` is the scope
 * boxes as a whole, `allowedCidrs.0` the ranges box, `topics.1` the topic
 * boxes. Anything else is its own name.
 */
export function controlOf(path: string): string {
  const head = path.split('.')[0] ?? path;
  return head === F.scopes || head === F.allowedCidrs || head === F.topics ? head : path;
}

export type Parsed<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly failure: ActionFailure };

function text(form: FormData, name: string): string {
  return String(form.get(name) ?? '').trim();
}

function all(form: FormData, name: string): string[] {
  return form
    .getAll(name)
    .map((value) => String(value).trim())
    .filter((value) => value.length > 0);
}

function refused(error: z.ZodError): { readonly ok: false; readonly failure: ActionFailure } {
  return {
    ok: false,
    failure: failure('Check the highlighted fields.', {
      code: 'validation_failed',
      fieldErrors: fieldErrorsFromZod(error),
    }),
  };
}

export function parseApplicationForm(form: FormData): Parsed<ApiApplicationInput> {
  const description = text(form, F.description);
  const parsed = ApiApplicationInputSchema.safeParse({
    name: text(form, F.name),
    description: description.length === 0 ? null : description,
    apiPlanId: text(form, F.apiPlanId),
    apiVersion: text(form, F.apiVersion),
  });
  return parsed.success ? { ok: true, data: parsed.data } : refused(parsed.error);
}

/** Address ranges typed one per line (commas accepted), blanks dropped, duplicates kept once. */
export function cidrsOf(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[\n,]/u)
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0),
    ),
  ];
}

export function parseKeyForm(form: FormData): Parsed<ApiKeyInput> {
  const parsed = ApiKeyInputSchema.safeParse({
    name: text(form, F.name),
    scopes: all(form, F.scopes),
    allowedCidrs: cidrsOf(String(form.get(F.allowedCidrs) ?? '')),
  });
  return parsed.success ? { ok: true, data: parsed.data } : refused(parsed.error);
}

export function parseClientForm(form: FormData): Parsed<ApiOauthClientInput> {
  const parsed = ApiOauthClientInputSchema.safeParse({
    name: text(form, F.name),
    scopes: all(form, F.scopes),
  });
  return parsed.success ? { ok: true, data: parsed.data } : refused(parsed.error);
}

/**
 * A webhook endpoint as the create and update routes take it.
 *
 * The **shape** only — an `https` URL of sane length, a description of at
 * most 200 characters, at least one topic. Whether the URL may be reached
 * (a private address, a port, DNS) is the service's to say, after it resolves
 * the name, and it answers under `url` with a code the form words.
 */
const WebhookFormSchema = z
  .object({
    url: z.url({ protocol: /^https?$/u }).max(2_048),
    description: z.string().max(200).nullable(),
    topics: z
      .array(WebhookTopicSchema)
      .min(1, 'Choose at least one topic.')
      .max(WEBHOOK_TOPICS.length),
  })
  .strict();
export type WebhookForm = z.infer<typeof WebhookFormSchema>;

export function parseWebhookForm(form: FormData): Parsed<WebhookForm> {
  const description = text(form, F.description);
  const parsed = WebhookFormSchema.safeParse({
    url: text(form, F.url),
    description: description.length === 0 ? null : description,
    topics: [...new Set(all(form, F.topics))],
  });
  return parsed.success ? { ok: true, data: parsed.data } : refused(parsed.error);
}
