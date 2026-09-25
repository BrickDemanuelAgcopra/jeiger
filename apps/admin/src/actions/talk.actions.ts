'use server';

/**
 * Content ▸ Talk's three decisions (`SOC-4`, feature map §19 "moderation", §40
 * · P88f over P88b's `/admin/forum`).
 *
 * | Action | Route | Permission |
 * | --- | --- | --- |
 * | `removeForumThreadAction` | `POST /admin/forum/threads/:id/remove` | `permission.content.moderate` |
 * | `removeForumReplyAction` | `POST /admin/forum/replies/:id/remove` | `permission.content.moderate` |
 * | `lockForumThreadAction` | `POST /admin/forum/threads/:id/lock` | `permission.content.moderate` |
 *
 * ## Removing is one way; locking is not
 *
 * A removal is `removed`, which keeps the row and its reason so `TS-1`'s appeal
 * has something to point at; an appeal that succeeds is decided in Trust &
 * Safety ▸ Appeals, not by un-pressing a button here (Q&A's arrangement). A
 * lock is a switch — the same route reopens the thread — because a lock is a
 * moderator cooling a thread down, not a finding against anybody.
 *
 * ## `applied: false` is a success
 *
 * The API answers `false` when the post was already in that state, and writes
 * no second audit row. The outcome says so rather than calling it an error.
 *
 * ## Every decision navigates
 *
 * A removed thread leaves the published list its form was drawn in, so the
 * outcome travels in the URL as a closed-list value the page renders (P52).
 * `returnTo` keeps the moderator on the filter or the thread they were on, and
 * is checked to be a path under the console (`talkReturnPath`).
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { failure, fromZod, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import {
  TALK_MODERATE,
  TALK_PATH,
  talkReturnPath,
  withTalkOutcome,
  type TalkOutcome,
} from '@/lib/talk-console';

export interface TalkDecisionResult {
  readonly applied: boolean;
}

type Result = ActionResult<TalkDecisionResult>;

const ReasonSchema = z.object({ reason: z.string().trim().min(3).max(500) });

async function decide(
  form: FormData,
  path: (id: string) => string,
  body: (form: FormData) => { ok: true; body: unknown } | { ok: false; failure: Result },
  outcomeOf: (applied: boolean, form: FormData) => TalkOutcome,
): Promise<Result> {
  const guard = await authorise(form, TALK_MODERATE);
  if (!guard.ok) return guard;

  const id = z.uuid().safeParse(form.get('postId'));
  if (!id.success) return failure('That post could not be identified.');

  const read = body(form);
  if (!read.ok) return read.failure;

  let applied: boolean;
  try {
    const result = await apiFetch<TalkDecisionResult>({
      method: 'POST',
      path: path(id.data),
      body: read.body,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    applied = result.applied;
  } catch (error) {
    if (error instanceof ApiError) {
      return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
    }
    return failure('That decision could not be made.');
  }

  const back = talkReturnPath(form.get('returnTo'));
  revalidatePath(TALK_PATH);
  revalidatePath(back.split('?')[0] ?? TALK_PATH);
  // Outside the `try`: `redirect()` throws.
  redirect(withTalkOutcome(back, outcomeOf(applied, form)));
}

function reasonBody(form: FormData): { ok: true; body: unknown } | { ok: false; failure: Result } {
  const parsed = ReasonSchema.safeParse({ reason: String(form.get('reason') ?? '') });
  return parsed.success
    ? { ok: true, body: parsed.data }
    : {
        ok: false,
        failure: fromZod(
          parsed.error,
          'Taking a post down needs a reason — an appeal has to point at something.',
        ),
      };
}

const removed = (applied: boolean): TalkOutcome => (applied ? 'removed' : 'already-removed');

export async function removeForumThreadAction(
  _previous: Result | undefined,
  form: FormData,
): Promise<Result> {
  return decide(form, (id) => `/admin/forum/threads/${id}/remove`, reasonBody, removed);
}

export async function removeForumReplyAction(
  _previous: Result | undefined,
  form: FormData,
): Promise<Result> {
  return decide(form, (id) => `/admin/forum/replies/${id}/remove`, reasonBody, removed);
}

export async function lockForumThreadAction(
  _previous: Result | undefined,
  form: FormData,
): Promise<Result> {
  return decide(
    form,
    (id) => `/admin/forum/threads/${id}/lock`,
    (data) => {
      const locked = data.get('locked');
      return locked === 'true' || locked === 'false'
        ? { ok: true, body: { locked: locked === 'true' } }
        : { ok: false, failure: failure('That lock could not be read.') };
    },
    (applied, data) =>
      applied ? (data.get('locked') === 'true' ? 'locked' : 'unlocked') : 'unchanged',
  );
}
