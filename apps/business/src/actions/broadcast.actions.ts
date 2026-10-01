'use server';

/**
 * Send a broadcast to a group's or a Pro Network's members (`NOT-1`, `SOC-4`;
 * P88d · TASK-088d over P88a's `POST /broadcasts`; the network's P100i over
 * P100b; feature map §32, §27 "cross-group messaging").
 *
 * `authoriseGroup` or `authoriseNetwork` first — same origin, CSRF, a session,
 * and `permission.group.broadcast` **at the subject in the form's hidden
 * field**, re-read from `GET /me/groups` or `GET /me/networks` rather than
 * trusted from the page. The API then re-asks the same permission
 * (`GroupBroadcastAudience`/`NetworkBroadcastAudience.mayBroadcast`), the flag,
 * each person picked, the lengths and the two throttle windows.
 *
 * The subject type is not a form field: each action is one subject's. A
 * network answers `members` and a saved `segment` here — the console has no
 * network-wide directory to pick people from (PRD §12 q939); a group answers
 * all three. A `segment` is P100e's saved rule (TASK-100k): the API counts it
 * at send and freezes its rules, and asks `broadcast_segments` as well as
 * `organizer_broadcasts`. Refusals keep the 429's wait
 * and the 422's per-field errors (from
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
import { authoriseGroup, authoriseNetwork } from '@/actions/guard';
import {
  BROADCAST_FIELDS,
  BROADCAST_SENT_PARAM,
  broadcastsPath,
  type ConsoleBroadcastSubject,
} from '@/lib/broadcast-form';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{8,255}$/u);

const SendFormSchema = z
  .object({
    audience: z.enum(['members', 'custom', 'segment']),
    userIds: z.array(z.uuid()).max(BROADCAST_CUSTOM_MAX),
    segmentId: z.union([z.uuid(), z.literal('')]),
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
    if (value.audience === 'segment' && value.segmentId === '') {
      context.addIssue({
        code: 'custom',
        path: ['audience', 'segmentId'],
        message: 'Pick a saved segment.',
      });
    }
  });

type SendAudience = z.infer<typeof SendFormSchema>['audience'];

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

async function send(
  subject: ConsoleBroadcastSubject,
  token: string,
  form: FormData,
  audiences: readonly SendAudience[],
): Promise<ActionResult<never>> {
  const key = IdempotencyKeySchema.safeParse(text(form, BROADCAST_FIELDS.idempotencyKey));
  if (!key.success) {
    return failure('This broadcast could not be sent. Reload the page and try again.');
  }

  const parsed = SendFormSchema.safeParse({
    audience: text(form, BROADCAST_FIELDS.audience),
    userIds: form
      .getAll(BROADCAST_FIELDS.userIds)
      .filter((value): value is string => typeof value === 'string'),
    segmentId: text(form, BROADCAST_FIELDS.segmentId),
    title: text(form, BROADCAST_FIELDS.title),
    body: text(form, BROADCAST_FIELDS.body),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the broadcast before sending it.');
  const { audience, userIds, segmentId, title, body } = parsed.data;
  if (!audiences.includes(audience)) {
    return failure('Check the broadcast before sending it.', {
      fieldErrors: [
        { path: 'audience', code: 'not_offered', message: 'That audience is not offered here.' },
      ],
    });
  }

  let sentId: string;
  try {
    const sent = BroadcastViewSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: '/broadcasts',
        body: {
          subjectType: subject.type,
          subjectId: subject.id,
          audience:
            audience === 'custom'
              ? { kind: 'custom', userIds }
              : audience === 'segment'
                ? { kind: 'segment', segmentId }
                : { kind: 'members' },
          title,
          body,
        },
        accessToken: token,
        forward: await forwardedFromHeaders(),
        idempotencyKey: key.data,
      }),
    );
    sentId = sent.id;
  } catch (error) {
    return fromApi(error);
  }

  const href = broadcastsPath(subject);
  revalidatePath(href);
  redirect(`${href}?${BROADCAST_SENT_PARAM}=${encodeURIComponent(sentId)}`);
}

export async function sendGroupBroadcastAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const groupId = text(form, BROADCAST_FIELDS.groupId);
  const allowed = await authoriseGroup(form, groupId, 'permission.group.broadcast');
  if (!allowed.ok) return allowed;
  return send({ type: 'group', id: groupId }, allowed.token, form, [
    'members',
    'custom',
    'segment',
  ]);
}

/** A network's: every active member of its approved groups, each once (P100b, q690), or a saved segment of them. */
export async function sendNetworkBroadcastAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const networkId = text(form, BROADCAST_FIELDS.networkId);
  const allowed = await authoriseNetwork(form, networkId, 'permission.group.broadcast');
  if (!allowed.ok) return allowed;
  return send({ type: 'network', id: networkId }, allowed.token, form, ['members', 'segment']);
}
