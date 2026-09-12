'use server';

/**
 * The template editor's writes (`NOT-1`, feature map §32, §40 Notifications).
 *
 * ## A row is addressed by key, channel **and** locale
 *
 * `PUT /admin/notifications/templates/:key/:channel/:locale` is an upsert on
 * all three, and adding a translation is therefore *adding a row* rather than
 * editing one. It bumps `version` and writes `admin_audit` in the same
 * transaction, so the copy that was sent last Tuesday is recoverable.
 *
 * ## Deleting is not disabling, and the two do different things
 *
 * `enabled: false` keeps the copy and stops the sending. `DELETE` removes the
 * row, so the next send falls **down the locale ladder** — to the default
 * locale's copy — or logs `no_template` if there is none. The second is how a
 * translation is retired; the first is how a trigger is paused.
 *
 * ## The variables are checked before a send, not here
 *
 * A trigger must supply every variable the catalogue declares, and the
 * notification engine refuses a trigger that does not — so a missing `{{code}}`
 * is a refused send rather than an email that says "Your code is .". This
 * action does warn about a body that references something the catalogue does
 * not declare, because that is the mistake an editor makes and the engine
 * cannot catch: an unknown variable renders empty.
 */

import { revalidatePath } from 'next/cache';
import { NOTIFICATION_CHANNELS, notificationTemplate } from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { unknownVariables } from '@/lib/template-variables';

const TEMPLATES_PATH = '/notifications/templates';

const SetTemplateSchema = z.object({
  key: z.string().min(1),
  channel: z.enum(NOTIFICATION_CHANNELS),
  locale: z.string().min(2).max(35),
  subject: z.string().max(500).optional(),
  body: z.string().min(1).max(100_000),
  deepLinkTpl: z.string().max(2000).nullish(),
  enabled: z.boolean(),
  sender: z.string().max(320).nullish(),
});

export interface TemplateWriteResult {
  readonly key: string;
  readonly channel: string;
  readonly locale: string;
  readonly version: number;
  /** Variables the body mentions that the catalogue does not declare. */
  readonly unknownVariables: readonly string[];
}

export async function setTemplateAction(
  _previous: ActionResult<TemplateWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<TemplateWriteResult>> {
  const guard = await authorise(form, 'permission.notification.edit');
  if (!guard.ok) return guard;

  const parsed = SetTemplateSchema.safeParse({
    key: text(form, 'key'),
    channel: form.get('channel'),
    locale: text(form, 'locale'),
    subject: text(form, 'subject'),
    body: typeof form.get('body') === 'string' ? String(form.get('body')) : '',
    deepLinkTpl: text(form, 'deepLinkTpl') ?? null,
    enabled: form.get('enabled') !== null,
    sender: text(form, 'sender') ?? null,
  });
  if (!parsed.success) return fromZod(parsed.error, 'That template could not be saved.');

  const definition = notificationTemplate(parsed.data.key);
  if (definition === undefined) {
    return failure('That is not a catalogued template key.', {
      fieldErrors: [{ path: 'key', code: 'invalid', message: 'Unknown key.' }],
      code: 'validation_failed',
    });
  }

  /*
   * The subject and the body are scanned together: a placeholder the trigger
   * does not supply is as wrong in a subject line as in a paragraph, and a
   * warning that covered only one of the two would be a warning somebody learns
   * to distrust.
   */
  const unknown = unknownVariables(
    `${parsed.data.subject ?? ''}
${parsed.data.body}`,
    definition.variables,
  );

  try {
    const stored = await apiFetch<{ version: number }>({
      method: 'PUT',
      path: templatePath(parsed.data.key, parsed.data.channel, parsed.data.locale),
      body: {
        subject: parsed.data.subject,
        body: parsed.data.body,
        deepLinkTpl: parsed.data.deepLinkTpl,
        enabled: parsed.data.enabled,
        sender: parsed.data.sender,
      },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(TEMPLATES_PATH);
    revalidatePath(`${TEMPLATES_PATH}/${parsed.data.key}`);

    return success({
      key: parsed.data.key,
      channel: parsed.data.channel,
      locale: parsed.data.locale,
      version: stored.version,
      unknownVariables: unknown,
    });
  } catch (error) {
    return apiFailure(error, 'That template could not be saved.');
  }
}

/**
 * Remove one stored row.
 *
 * The template stays catalogued — the key is code — so this means "this channel
 * and locale have no copy". The next send falls down the locale ladder or logs
 * `no_template`, which is a `notification_log` row rather than silence.
 */
export async function deleteTemplateAction(
  _previous: ActionResult<{ readonly key: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly key: string }>> {
  const guard = await authorise(form, 'permission.notification.edit');
  if (!guard.ok) return guard;

  const key = text(form, 'key');
  const channel = text(form, 'channel');
  const locale = text(form, 'locale');
  if (key === undefined || channel === undefined || locale === undefined) {
    return failure('That template row could not be identified.');
  }

  try {
    await apiFetch({
      method: 'DELETE',
      path: templatePath(key, channel, locale),
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(TEMPLATES_PATH);
    revalidatePath(`${TEMPLATES_PATH}/${key}`);
    return success({ key });
  } catch (error) {
    return apiFailure(error, 'That template row could not be removed.');
  }
}

function templatePath(key: string, channel: string, locale: string): string {
  return `/admin/notifications/templates/${encodeURIComponent(key)}/${encodeURIComponent(
    channel,
  )}/${encodeURIComponent(locale)}`;
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}
