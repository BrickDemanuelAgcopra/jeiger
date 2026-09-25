'use server';

/**
 * Send a broadcast to a group's members (`NOT-1`, `SOC-4`; P88d · TASK-088d
 * over P88a's `POST /broadcasts`; feature map §32).
 *
 * `authoriseGroup` first — same origin, CSRF, a session, and
 * `permission.group.broadcast` **at the group in the form's hidden field**,
 * re-read from `GET /me/groups` rather than trusted from the page. The API then
 * re-asks the same permission (`GroupBroadcastAudience.mayBroadcast`), the
 * flag, each person picked, the lengths and the two throttle windows.
 *
 * The subject type is not a form field: this console's composer is a
 * group's. Refusals keep the 429's wait and the 422's per-field errors (from
 * `details.fieldErrors`), and success `redirect()`s to the page with the new
 * campaign marked — revalidating first, because the destination differs from
 * this page only by its query (P85e).
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  BROADCAST_BODY_HARD_MAX,
  BROADCAST_CUSTOM_MAX,
  BROADCAST_TITLE_HARD_MAX,
  BroadcastViewSchema,
  broadcastFieldErrorsOf,
  broadcastThrottleOf,
} from '@jeiger/contracts';

import { failure, fromZod, type ActionResult } from '@/actions/action-result';
import { authoriseGroup } from '@/actions/guard';
import { GROUP_BROADCAST_FIELDS, GROUP_BROADCAST_SENT_PARAM } from '@/lib/broadcast-form';
import { groupConsolePath } from '@/lib/group-nav';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{8,255}$/u);

const SendFormSchema = z
  .object({
    audience: z.enum(['members', 'custom']),
    userIds: z.array(z.uuid()).max(BROADCAST_CUSTOM_MAX),
    title: z.string().trim().min(1, 'Give the broadcast a title.').max(BROADCAST_TITLE_HARD_MAX),
    body: z.string().trim().min(1, 'Write the message.').max(BROADCAST_BODY_HARD_MAX),
  })
  .superRefine((value, context) => {
    if (value.audience === 'custom' && value.userIds.length === 0) {
      context.addIssue({
        code: 'custom',
        path: ['audience', 'userIds'],
        message: 'Pick at least one member.',
      });
    }
  });

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function fromApi(error: unknown): ActionResult<never> {
  if (!(error instanceof ApiError)) return failure('This broadcast could not be sent.');
  const throttle = broadcastThrottleOf(error.envelope.details);
  return failure(error.envelope.message || 'This broadcast could not be sent.', {
    fieldErrors: [...error.fieldErrors, ...broadcastFieldErrorsOf(error.envelope.details)],
    code: error.denyReason ?? error.code,
    ...(throttle === undefined
      ? {}
      : {
          details: {
            scope: throttle.scope,
            resetsAt: throttle.resetsAt,
            max: String(throttle.max),
            windowHours: String(throttle.windowHours),
          },
        }),
  });
}

export async function sendGroupBroadcastAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const groupId = text(form, GROUP_BROADCAST_FIELDS.groupId);
  const allowed = await authoriseGroup(form, groupId, 'permission.group.broadcast');
  if (!allowed.ok) return allowed;

  const key = IdempotencyKeySchema.safeParse(text(form, GROUP_BROADCAST_FIELDS.idempotencyKey));
  if (!key.success) {
    return failure('This broadcast could not be sent. Reload the page and try again.');
  }

  const parsed = SendFormSchema.safeParse({
    audience: text(form, GROUP_BROADCAST_FIELDS.audience),
    userIds: form
      .getAll(GROUP_BROADCAST_FIELDS.userIds)
      .filter((value): value is string => typeof value === 'string'),
    title: text(form, GROUP_BROADCAST_FIELDS.title),
    body: text(form, GROUP_BROADCAST_FIELDS.body),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the broadcast before sending it.');
  const { audience, userIds, title, body } = parsed.data;

  let sentId: string;
  try {
    const sent = BroadcastViewSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: '/broadcasts',
        body: {
          subjectType: 'group',
          subjectId: groupId,
          audience: audience === 'custom' ? { kind: 'custom', userIds } : { kind: 'members' },
          title,
          body,
        },
        accessToken: allowed.token,
        forward: await forwardedFromHeaders(),
        idempotencyKey: key.data,
      }),
    );
    sentId = sent.id;
  } catch (error) {
    return fromApi(error);
  }

  const href = groupConsolePath(groupId, 'broadcasts');
  revalidatePath(href);
  redirect(`${href}?${GROUP_BROADCAST_SENT_PARAM}=${encodeURIComponent(sentId)}`);
}
