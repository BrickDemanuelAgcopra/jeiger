'use server';

/**
 * Messaging — `SOC-1`, feature map §19.
 *
 * ## Sending is a POST, not a socket frame
 *
 * The chat gateway's client-to-server vocabulary is join, leave and typing, and
 * sending is deliberately not in it: a message goes through the same validation
 * pipe, the same entitlement check, the same rate limiter and the same
 * idempotency handling as every other mutation. A socket that could write would
 * be a second, thinner write path to the same table.
 *
 * ## `dm.unlimited` is not checked here
 *
 * `ConversationsController` carries no `@Requires`, and says why: the allowance
 * is a *quota*, so it has to be consumed by the write rather than asked about
 * beforehand — two callers who both pass a check and then both send would each
 * have spent an allowance neither was granted. The client reads the `can()`
 * decision only to explain a refusal, never to decide whether to try.
 *
 * ## A retry does not double-post
 *
 * `clientToken` makes a send idempotent for 24 hours, which matters most on the
 * flaky connection where somebody presses send twice. The composer generates
 * one per attempt and reuses it across retries.
 */

import { revalidatePath } from 'next/cache';
import {
  CreateConversationInputSchema,
  SendMessageExtraSchema,
  SendMessageInputSchema,
  type Conversation,
  type SendMessageExtra,
  type Message,
} from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';
import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';

async function guard(form: FormData): Promise<ActionFailure | { token: string }> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const token = await accessToken();
  if (token === undefined) {
    return failure('Please sign in to send a message.', { code: 'unauthenticated' });
  }
  return { token };
}

function isFailure(value: ActionFailure | { token: string }): value is ActionFailure {
  return 'ok' in value;
}

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

function fromApi(error: unknown, fallback: string): ActionFailure {
  if (error instanceof ApiError) {
    // A rule's own reason wins over the envelope's code: Review Before You Send
    // answers 422 with `details.reason` `review_warn`, and the composer branches
    // on that, not on `unprocessable_entity`.
    return failure(error.envelope.message || fallback, {
      fieldErrors: error.fieldErrors,
      code: error.denyReason ?? error.code,
    });
  }
  return failure(fallback);
}

/** `POST /conversations/:id/messages`. */
export async function sendMessage(
  _previous: ActionResult<Message> | undefined,
  form: FormData,
): Promise<ActionResult<Message>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const conversationId = field(form, 'conversationId');
  if (conversationId === undefined) return failure('That message could not be sent.');

  const body = field(form, 'body');
  const attachmentIds = form
    .getAll('attachmentIds')
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
  const clientToken = field(form, 'clientToken');
  const extra = extraOf(field(form, 'extra'));
  if (extra === INVALID) return failure('That message could not be sent.');

  const parsed = SendMessageInputSchema.safeParse({
    ...(body === undefined ? {} : { body }),
    ...(attachmentIds.length === 0 ? {} : { attachmentIds }),
    ...(clientToken === undefined ? {} : { clientToken }),
    ...(extra === undefined ? {} : { extra }),
    // P71 · Review Before You Send: the sender saw the warning and sends anyway.
    ...(form.get('reviewAcknowledged') === 'true' ? { reviewAcknowledged: true } : {}),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That message could not be sent.');

  try {
    const message = await apiFetch<Message>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/conversations/${encodeURIComponent(conversationId)}/messages`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidatePath(`/messages/${conversationId}`);
    return success(message);
  } catch (error) {
    // 429 is either a rate bucket or the free daily allowance. The API's own
    // message distinguishes them; the client branches on the code, not the text.
    return fromApi(error, 'That message could not be sent.');
  }
}

const INVALID = Symbol('invalid');

/**
 * A chat extra (P71 · `SOC-2`) as the composer posts it: one JSON field, parsed
 * with the contracts schema so the action forwards ids and keys only — never a
 * URL a client built. `SendMessageInputSchema` validates it again as a whole.
 */
function extraOf(raw: string | undefined): SendMessageExtra | undefined | typeof INVALID {
  if (raw === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return INVALID;
  }
  const parsed = SendMessageExtraSchema.safeParse(value);
  return parsed.success ? parsed.data : INVALID;
}

/** `POST /conversations` — open one, optionally with its first message. */
export async function startConversation(
  _previous: ActionResult<Conversation> | undefined,
  form: FormData,
): Promise<ActionResult<Conversation>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const participantIds = form
    .getAll('participantIds')
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
  const body = field(form, 'body');
  const title = field(form, 'title');

  const parsed = CreateConversationInputSchema.safeParse({
    kind: field(form, 'kind') ?? 'direct',
    participantIds,
    ...(body === undefined ? {} : { body }),
    ...(title === undefined ? {} : { title }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That conversation could not be started.');

  try {
    const conversation = await apiFetch<Conversation>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/conversations',
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidatePath('/messages');
    return success(conversation);
  } catch (error) {
    return fromApi(error, 'That conversation could not be started.');
  }
}

/** `POST /conversations/:id/read` — move the read cursor. */
export async function markConversationRead(
  _previous: ActionResult<{ read: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ read: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const conversationId = field(form, 'conversationId');
  if (conversationId === undefined) return failure('That could not be marked as read.');

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/conversations/${encodeURIComponent(conversationId)}/read`,
      body: {},
      accessToken: guarded.token,
    });
    revalidatePath('/messages');
    return success({ read: true });
  } catch (error) {
    return fromApi(error, 'That could not be marked as read.');
  }
}

/** `PATCH /conversations/:id/archive` — for this participant only. */
export async function setConversationArchived(
  _previous: ActionResult<{ saved: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ saved: true }>> {
  return patchConversation(form, 'archive', {
    archived: form.get('archived') !== 'false',
  });
}

/**
 * `PATCH /conversations/:id/mute`.
 *
 * `until` is absolute rather than a duration, for the reason every expiry in
 * this codebase is: a client that computes `now + 8h` disagrees with the server
 * by however far its clock has drifted. `null` un-mutes.
 */
export async function setConversationMuted(
  _previous: ActionResult<{ saved: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ saved: true }>> {
  const until = form.get('until');
  return patchConversation(form, 'mute', {
    until: typeof until === 'string' && until.length > 0 ? until : null,
  });
}

/** `DELETE /conversations/:id/participants/me` — leave a group thread. */
export async function leaveConversation(
  _previous: ActionResult<{ left: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ left: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const conversationId = field(form, 'conversationId');
  if (conversationId === undefined) return failure('You could not leave that conversation.');

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `/conversations/${encodeURIComponent(conversationId)}/participants/me`,
      accessToken: guarded.token,
    });
    revalidatePath('/messages');
    return success({ left: true });
  } catch (error) {
    return fromApi(error, 'You could not leave that conversation.');
  }
}

/** `DELETE /conversations/:id/messages/:messageId` — delete your own. */
export async function deleteMessage(
  _previous: ActionResult<{ deleted: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ deleted: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const conversationId = field(form, 'conversationId');
  const messageId = field(form, 'messageId');
  if (conversationId === undefined || messageId === undefined) {
    return failure('That message could not be deleted.');
  }

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(messageId)}`,
      accessToken: guarded.token,
    });
    revalidatePath(`/messages/${conversationId}`);
    return success({ deleted: true });
  } catch (error) {
    return fromApi(error, 'That message could not be deleted.');
  }
}

/**
 * The two `PATCH` routes that differ only in path and body.
 *
 * Both answer `204`, so there is nothing to return but the fact that it worked
 * — the page re-reads the conversation, which is what `revalidatePath` is for.
 */
async function patchConversation(
  form: FormData,
  segment: 'archive' | 'mute',
  body: Record<string, unknown>,
): Promise<ActionResult<{ saved: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const conversationId = field(form, 'conversationId');
  if (conversationId === undefined) return failure('That change could not be saved.');

  try {
    await apiFetch({
      forward: await forwardedFromHeaders(),
      method: 'PATCH',
      path: `/conversations/${encodeURIComponent(conversationId)}/${segment}`,
      body,
      accessToken: guarded.token,
    });
    revalidatePath('/messages');
    revalidatePath(`/messages/${conversationId}`);
    return success({ saved: true });
  } catch (error) {
    return fromApi(error, 'That change could not be saved.');
  }
}
