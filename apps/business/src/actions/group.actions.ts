'use server';

/**
 * The organizer console's writes (`GRP-1`..`GRP-4`, feature map §10
 * Business/Organizer column).
 *
 * ## Each action names the permission its route names
 *
 * The API gates every one of these with `@RequiresPermission(key, { scopeParam:
 * 'groupId' })` — or, for creation, `@Requires('groups.max')` — and this file
 * asks the same key through `authoriseGroup` first, so a refusal arrives as a
 * sentence on the form rather than a raw 403. The API's check is still the one
 * that refuses.
 *
 * | Action | Route | Permission |
 * |---|---|---|
 * | create | `POST /groups` | `groups.max` (organizer plan, `can()`) |
 * | edit, questions | `PATCH /groups/:id`, `PUT …/questions` | `permission.group.edit` |
 * | privacy | `PUT …/privacy` | `permission.group.privacy` |
 * | decide, status, title | `…/members/:userId…` | `permission.membership.manage` |
 * | grant, revoke | `…/organizers` | `permission.group.roles` |
 * | lock, remove, report decision | `…/discussions…`, `…/discussion-reports…` | `permission.discussion.moderate` |
 * | transfer | `POST …/transfer` | `permission.group.transfer` |
 * | close, restore, delete | `POST …/close`, `…/restore`, `DELETE` | `permission.group.close` |
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  GroupCreateInputSchema,
  GroupPrivacyInputSchema,
  GroupQuestionsInputSchema,
  GroupTransferInputSchema,
  GroupUpdateInputSchema,
  GROUP_HIDDEN_SECTIONS,
  GROUP_QUESTIONS_CEILING,
  IdSchema,
  MemberStatusInputSchema,
  MemberTitleInputSchema,
  MembershipDecisionInputSchema,
  OrganizerGrantInputSchema,
  COMMUNITY_REPORT_DECISIONS,
  type PermissionKey,
} from '@jeiger/contracts';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authoriseAccount, authoriseGroup } from '@/actions/guard';
import { groupConsolePath } from '@/lib/group-nav';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { apiFailure } from '@/lib/server/api-failure';
import { forwardedFromHeaders } from '@/lib/server/bff';

/* ------------------------------------------------------------------ helpers */

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function optional(form: FormData, name: string): string | undefined {
  const value = text(form, name);
  return value.length === 0 ? undefined : value;
}

/** A checkbox: present means on, whatever its value. */
function checked(form: FormData, name: string): boolean {
  return form.get(name) !== null;
}

/** Up to three label/url rows. A row with neither is not a link. */
function socialLinks(form: FormData): { label: string; url: string }[] {
  const links: { label: string; url: string }[] = [];
  for (let row = 0; row < 3; row += 1) {
    const label = text(form, `socialLabel${row}`);
    const url = text(form, `socialUrl${row}`);
    if (label.length === 0 && url.length === 0) continue;
    links.push({ label, url });
  }
  return links;
}

/** The group this form was rendered for. Validated before any permission check. */
function groupIdOf(form: FormData): string | null {
  const parsed = IdSchema.safeParse(text(form, 'groupId'));
  return parsed.success ? parsed.data : null;
}

const groupPath = (groupId: string): string => `/groups/${encodeURIComponent(groupId)}`;

/**
 * Authorise, call, revalidate the console. The shape every group write here has.
 */
async function groupWrite<T>(
  form: FormData,
  permission: PermissionKey,
  call: (groupId: string, token: string) => Promise<T>,
): Promise<ActionResult<T>> {
  const groupId = groupIdOf(form);
  if (groupId === null) return failure('That group could not be found.', { code: 'not_found' });

  const allowed = await authoriseGroup(form, groupId, permission);
  if (!allowed.ok) return allowed;

  try {
    const result = await call(groupId, allowed.token);
    revalidatePath(groupConsolePath(groupId), 'layout');
    return success(result);
  } catch (error) {
    return apiFailure(error);
  }
}

async function send(
  token: string,
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<void> {
  await apiFetch<unknown>({
    method,
    path,
    ...(body === undefined ? {} : { body }),
    accessToken: token,
    forward: await forwardedFromHeaders(),
  });
}

/* ------------------------------------------------------------------ create */

/**
 * `POST /groups` — lands `pending` for §10's approval queue (or `approved` where
 * `group.approval_required` is off), and makes the creator Primary Organizer.
 *
 * ## A `plan` refusal is explained, not relayed
 *
 * `groups.max` is an organizer-audience limit and no default organizer plan
 * exists (PRD §12 q219), so on a fresh deployment **every** create is refused
 * with reason `plan` until an administrator grants the key. The form says that
 * in words rather than showing "forbidden".
 *
 * Redirects into the new group's console on success — outside the `try`,
 * because `redirect` throws a signal a `catch` would swallow.
 */
export async function createGroupAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const allowed = await authoriseAccount(form);
  if (!allowed.ok) return allowed;

  const links = socialLinks(form);
  const parsed = GroupCreateInputSchema.safeParse({
    name: text(form, 'name'),
    slug: optional(form, 'slug'),
    description: optional(form, 'description'),
    currency: optional(form, 'currency')?.toUpperCase(),
    membershipPolicy: text(form, 'membershipPolicy'),
    photoRequired: checked(form, 'photoRequired'),
    ...(links.length === 0 ? {} : { socialLinks: links }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the highlighted fields.');

  let groupId: string;
  try {
    const created = await apiFetch<{ id: string }>({
      method: 'POST',
      path: '/groups',
      body: Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined)),
      accessToken: allowed.token,
      forward: await forwardedFromHeaders(),
    });
    groupId = created.id;
  } catch (error) {
    if (error instanceof ApiError && error.denyReason === 'plan') {
      return failure(
        'Your account’s plan does not include running groups yet. Creating a group needs an ' +
          'organizer plan that grants it.',
        { code: 'forbidden' },
      );
    }
    return apiFailure(error);
  }

  revalidatePath('/');
  redirect(groupConsolePath(groupId));
}

/* ---------------------------------------------------------------- settings */

export async function updateGroupAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const parsed = GroupUpdateInputSchema.safeParse({
    name: text(form, 'name'),
    slug: text(form, 'slug'),
    description: optional(form, 'description') ?? null,
    membershipPolicy: text(form, 'membershipPolicy'),
    photoRequired: checked(form, 'photoRequired'),
    socialLinks: socialLinks(form),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the highlighted fields.');

  return groupWrite(form, 'permission.group.edit', async (groupId, token) => {
    await send(token, 'PATCH', groupPath(groupId), parsed.data);
    return null;
  });
}

/**
 * `PUT /groups/:id/privacy`. Going private is **permanent** (§10), which the
 * form confirms with a checkbox the action requires before it sends.
 */
export async function setPrivacyAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const hidden = form
    .getAll('hidden')
    .map(String)
    .filter((value) => (GROUP_HIDDEN_SECTIONS as readonly string[]).includes(value));
  const parsed = GroupPrivacyInputSchema.safeParse({
    visibility: text(form, 'visibility'),
    hidden,
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the privacy settings.');

  if (
    parsed.data.visibility === 'private' &&
    text(form, 'currentVisibility') === 'public' &&
    !checked(form, 'confirmPermanent')
  ) {
    return failure('Confirm that making the group private cannot be undone.', {
      fieldErrors: [
        { path: 'confirmPermanent', code: 'required', message: 'This change is permanent.' },
      ],
      code: 'validation_failed',
    });
  }

  return groupWrite(form, 'permission.group.privacy', async (groupId, token) => {
    await send(token, 'PUT', `${groupPath(groupId)}/privacy`, parsed.data);
    return null;
  });
}

/** `PUT /groups/:id/questions` — the whole set, replaced. Blank rows are dropped. */
export async function setQuestionsAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const questions: { prompt: string; required: boolean }[] = [];
  for (let row = 0; row < GROUP_QUESTIONS_CEILING; row += 1) {
    const prompt = text(form, `prompt${row}`);
    if (prompt.length === 0) continue;
    questions.push({ prompt, required: checked(form, `required${row}`) });
  }
  const parsed = GroupQuestionsInputSchema.safeParse({ questions });
  if (!parsed.success) return fromZod(parsed.error, 'Check the questions.');

  return groupWrite(form, 'permission.group.edit', async (groupId, token) => {
    await send(token, 'PUT', `${groupPath(groupId)}/questions`, parsed.data);
    return null;
  });
}

/* ----------------------------------------------------------------- members */

/** Approve or reject a pending request. */
export async function decideMemberAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const parsed = MembershipDecisionInputSchema.safeParse({
    userId: text(form, 'userId'),
    decision: text(form, 'decision'),
    note: optional(form, 'note'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That request could not be answered.');
  const { userId, ...body } = parsed.data;

  return groupWrite(form, 'permission.membership.manage', async (groupId, token) => {
    await send(
      token,
      'POST',
      `${groupPath(groupId)}/members/${encodeURIComponent(userId)}/decision`,
      body,
    );
    return null;
  });
}

/** Remove, ban or reinstate. */
export async function setMemberStatusAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const parsed = MemberStatusInputSchema.safeParse({
    userId: text(form, 'userId'),
    status: text(form, 'status'),
    note: optional(form, 'note'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That change could not be made.');
  const { userId, ...body } = parsed.data;

  return groupWrite(form, 'permission.membership.manage', async (groupId, token) => {
    await send(
      token,
      'PUT',
      `${groupPath(groupId)}/members/${encodeURIComponent(userId)}/status`,
      body,
    );
    return null;
  });
}

/** §10's custom title. Blank clears it. */
export async function setMemberTitleAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const parsed = MemberTitleInputSchema.safeParse({
    userId: text(form, 'userId'),
    customTitle: optional(form, 'customTitle') ?? null,
  });
  if (!parsed.success) return fromZod(parsed.error, 'That title could not be saved.');
  const { userId, customTitle } = parsed.data;

  return groupWrite(form, 'permission.membership.manage', async (groupId, token) => {
    await send(token, 'PATCH', `${groupPath(groupId)}/members/${encodeURIComponent(userId)}`, {
      customTitle,
    });
    return null;
  });
}

/* -------------------------------------------------------------- organizers */

export async function grantOrganizerAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const parsed = OrganizerGrantInputSchema.safeParse({
    userId: text(form, 'userId'),
    role: text(form, 'role'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That role could not be granted.');

  return groupWrite(form, 'permission.group.roles', async (groupId, token) => {
    await send(token, 'POST', `${groupPath(groupId)}/organizers`, parsed.data);
    return null;
  });
}

export async function revokeOrganizerAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const assignmentId = IdSchema.safeParse(text(form, 'assignmentId'));
  if (!assignmentId.success) return failure('There is nothing to revoke.');

  return groupWrite(form, 'permission.group.roles', async (groupId, token) => {
    await send(
      token,
      'DELETE',
      `${groupPath(groupId)}/organizers/${encodeURIComponent(assignmentId.data)}`,
    );
    return null;
  });
}

/* ------------------------------------------------------------- moderation */

const MODERATE = 'permission.discussion.moderate';

/** Lock (`locked=true`) or unlock a discussion. */
export async function setDiscussionLockedAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const discussionId = IdSchema.safeParse(text(form, 'discussionId'));
  if (!discussionId.success) return failure('That discussion could not be found.');

  return groupWrite(form, MODERATE, async (groupId, token) => {
    await send(
      token,
      text(form, 'locked') === 'true' ? 'PUT' : 'DELETE',
      `${groupPath(groupId)}/discussions/${encodeURIComponent(discussionId.data)}/lock`,
    );
    return null;
  });
}

function reasonOf(form: FormData): string | ActionResult<never> {
  const reason = text(form, 'reason');
  if (reason.length < 3 || reason.length > 500) {
    return failure('Give a reason of at least three characters.', {
      fieldErrors: [{ path: 'reason', code: 'too_small', message: 'At least three characters.' }],
      code: 'validation_failed',
    });
  }
  return reason;
}

/** Take a discussion down, leaving a tombstone. The reason is recorded. */
export async function removeDiscussionAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const discussionId = IdSchema.safeParse(text(form, 'discussionId'));
  if (!discussionId.success) return failure('That discussion could not be found.');
  const reason = reasonOf(form);
  if (typeof reason !== 'string') return reason;

  return groupWrite(form, MODERATE, async (groupId, token) => {
    await send(
      token,
      'POST',
      `${groupPath(groupId)}/discussions/${encodeURIComponent(discussionId.data)}/remove`,
      { reason },
    );
    return null;
  });
}

/** Resolve (optionally removing the post) or dismiss a report. */
export async function decideReportAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const reportId = IdSchema.safeParse(text(form, 'reportId'));
  const decision = text(form, 'decision');
  if (!reportId.success || !(COMMUNITY_REPORT_DECISIONS as readonly string[]).includes(decision)) {
    return failure('That report could not be decided.');
  }
  const reason = reasonOf(form);
  if (typeof reason !== 'string') return reason;

  return groupWrite(form, MODERATE, async (groupId, token) => {
    await send(
      token,
      'POST',
      `${groupPath(groupId)}/discussion-reports/${encodeURIComponent(reportId.data)}/decision`,
      { decision, reason, removePost: decision === 'resolved' && checked(form, 'removePost') },
    );
    return null;
  });
}

/* ------------------------------------------------------------------ manage */

/** Hand primary organizership to somebody else. The outgoing organizer is not demoted (q222). */
export async function transferGroupAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const parsed = GroupTransferInputSchema.safeParse({ userId: text(form, 'userId') });
  if (!parsed.success) return fromZod(parsed.error, 'Name the account to hand the group to.');
  if (!checked(form, 'confirm')) {
    return failure('Confirm the hand-over first.', {
      fieldErrors: [{ path: 'confirm', code: 'required', message: 'Confirm the hand-over.' }],
      code: 'validation_failed',
    });
  }

  return groupWrite(form, 'permission.group.transfer', async (groupId, token) => {
    await send(token, 'POST', `${groupPath(groupId)}/transfer`, parsed.data);
    return null;
  });
}

/** Close, restore, or delete — one action, because they share a permission and a form. */
export async function setGroupLifecycleAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const move = text(form, 'move');
  if (move !== 'close' && move !== 'restore' && move !== 'delete') {
    return failure('That is not something a group can do.');
  }
  if (move === 'delete' && !checked(form, 'confirm')) {
    return failure('Deleting a group cannot be undone. Confirm it first.', {
      fieldErrors: [{ path: 'confirm', code: 'required', message: 'Confirm the deletion.' }],
      code: 'validation_failed',
    });
  }

  const result = await groupWrite(form, 'permission.group.close', async (groupId, token) => {
    if (move === 'delete') await send(token, 'DELETE', groupPath(groupId));
    else await send(token, 'POST', `${groupPath(groupId)}/${move}`);
    return null;
  });

  // A deleted group has no console to come back to; the picker is where it was listed.
  if (result.ok && move === 'delete') {
    revalidatePath('/');
    redirect('/');
  }
  return result;
}
