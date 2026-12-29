'use server';

/**
 * The inbox's writes (`INB-1`, feature map §24).
 *
 * ## Replying goes through the *conversation* route
 *
 * `POST /conversations/:id/messages` is the same route the consumer app posts
 * to, because a message is a message. The business-scoped half is the thread
 * *list* and its lead status; a second messaging API for this side would be two
 * Cassandra write paths with one chance of agreeing about what a message is.
 *
 * Membership in the conversation is what authorises the post at the API — the
 * team's participant rows are re-synced when the thread is opened — so the
 * permission checked here is about reaching the screen rather than about the
 * write.
 *
 * ## `replied` is set by the platform, never by this
 *
 * `PATCH /inbox/:id/status` takes four values and not five. A team that could
 * mark a thread replied by hand would be a team whose "unanswered leads" number
 * means nothing, which is the number the whole status field exists for.
 *
 * ## Attachments are media ids, never files
 *
 * The file went through `POST /media` first (the BFF route at
 * `/api/media`), which validated its magic bytes, stripped EXIF and re-encoded
 * it. What travels here is the id that came back. A message that carried bytes
 * would be a second upload path with none of that.
 */

import { revalidatePath } from 'next/cache';
import { InboxAutomationRulesSchema, ReplyDraftSchema } from '@jeiger/contracts';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { apiFailure } from '@/lib/server/api-failure';
import { readAutomationForm } from '@/lib/inbox-automation-form';
import { businessPath } from '@/lib/routes';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const INBOX = 'permission.inbox.manage';

/** The four a business may set. `replied` is the platform's. */
const ASSIGNABLE_STATUSES = ['new', 'open', 'archived', 'spam'] as const;

export async function setThreadStatusAction(
  _previous: ActionResult<{ status: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ status: string }>> {
  const businessId = String(form.get('businessId') ?? '');
  const conversationId = String(form.get('conversationId') ?? '');
  const status = String(form.get('status') ?? '');
  const allowed = await authorise(form, businessId, INBOX);
  if (!allowed.ok) return allowed;

  if (!(ASSIGNABLE_STATUSES as readonly string[]).includes(status)) {
    return failure('That is not a status a business can set.', { code: 'validation_failed' });
  }

  try {
    await apiFetch({
      method: 'PATCH',
      path: `/businesses/${encodeURIComponent(businessId)}/inbox/${encodeURIComponent(conversationId)}/status`,
      body: { status },
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'inbox'));
  revalidatePath(businessPath(businessId, `inbox/${conversationId}`));
  return success({ status });
}

export async function replyAction(
  _previous: ActionResult<{ sent: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ sent: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const conversationId = String(form.get('conversationId') ?? '');
  const allowed = await authorise(form, businessId, INBOX);
  if (!allowed.ok) return allowed;

  const body = String(form.get('body') ?? '').trim();
  const attachmentIds = form
    .getAll('attachmentIds')
    .map((value) => String(value))
    .filter((value) => value.length > 0);

  // A message with neither words nor a file is not a message.
  if (body.length === 0 && attachmentIds.length === 0) {
    return failure('Write something, or attach a file.', {
      fieldErrors: [{ path: 'body', code: 'required', message: 'Required.' }],
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch({
      method: 'POST',
      path: `/conversations/${encodeURIComponent(conversationId)}/messages`,
      body: { body, attachmentIds },
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, `inbox/${conversationId}`));
  revalidatePath(businessPath(businessId, 'inbox'));
  return success({ sent: true });
}

/* ------------------------------------------------- automation (TASK-332) */

type Done = ActionResult<{ done: true }>;

/** Save the instant reply, the away message and the follow-ups as one document. */
export async function saveInboxAutomationAction(
  _previous: Done | undefined,
  form: FormData,
): Promise<Done> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, INBOX);
  if (!allowed.ok) return allowed;

  // The limits the page was drawn with; the API judges again with its own.
  let rules;
  try {
    rules = InboxAutomationRulesSchema.safeParse(JSON.parse(String(form.get('rules') ?? 'null')));
  } catch {
    rules = undefined;
  }
  if (rules === undefined || !rules.success) {
    return failure('Inbox automation is not available yet.', { code: 'conflict' });
  }
  const read = readAutomationForm(form, rules.data);
  if (!read.ok) {
    return failure(read.fieldErrors[0]?.message ?? 'Check the highlighted boxes.', {
      fieldErrors: [...read.fieldErrors],
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch({
      method: 'PUT',
      path: `/businesses/${encodeURIComponent(businessId)}/inbox-automation`,
      body: { settings: read.settings },
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }
  revalidatePath(businessPath(businessId, 'inbox/automation'));
  return success({ done: true });
}

function replyFields(form: FormData): { title: string; body: string } | null {
  const title = String(form.get('title') ?? '').trim();
  const body = String(form.get('replyBody') ?? '').trim();
  return title.length === 0 || body.length === 0 ? null : { title, body };
}

async function writeReply(
  form: FormData,
  method: 'POST' | 'PUT' | 'DELETE',
  withBody: boolean,
): Promise<Done> {
  const businessId = String(form.get('businessId') ?? '');
  const replyId = String(form.get('replyId') ?? '');
  const allowed = await authorise(form, businessId, INBOX);
  if (!allowed.ok) return allowed;

  const fields = withBody ? replyFields(form) : null;
  if (withBody && fields === null) {
    return failure('Give the reply a title and some words.', { code: 'validation_failed' });
  }
  const base = `/businesses/${encodeURIComponent(businessId)}/saved-replies`;
  try {
    await apiFetch({
      method,
      path: method === 'POST' ? base : `${base}/${encodeURIComponent(replyId)}`,
      ...(fields === null ? {} : { body: fields }),
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }
  revalidatePath(businessPath(businessId, 'inbox/automation'));
  return success({ done: true });
}

export async function addSavedReplyAction(
  _previous: Done | undefined,
  form: FormData,
): Promise<Done> {
  return writeReply(form, 'POST', true);
}

export async function editSavedReplyAction(
  _previous: Done | undefined,
  form: FormData,
): Promise<Done> {
  return writeReply(form, 'PUT', true);
}

export async function removeSavedReplyAction(
  _previous: Done | undefined,
  form: FormData,
): Promise<Done> {
  return writeReply(form, 'DELETE', false);
}

/* ------------------------------------------------------ AI draft (TASK-333) */

/**
 * Ask for a draft of a reply. It comes back to the reply box and is **not
 * sent**: `replyAction` is still the only thing that sends, and a person
 * presses it.
 */
export async function draftReplyAction(
  _previous: ActionResult<{ draft: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ draft: string }>> {
  const businessId = String(form.get('businessId') ?? '');
  const conversationId = String(form.get('conversationId') ?? '');
  const allowed = await authorise(form, businessId, INBOX);
  if (!allowed.ok) return allowed;

  try {
    const answer = ReplyDraftSchema.loose().safeParse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `/businesses/${encodeURIComponent(businessId)}/inbox/${encodeURIComponent(conversationId)}/reply-draft`,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    if (!answer.success || answer.data.draft === null) {
      return failure('No draft is available right now. Write your reply as usual.', {
        code: 'conflict',
      });
    }
    return success({ draft: answer.data.draft });
  } catch (error) {
    return apiFailure(error);
  }
}
