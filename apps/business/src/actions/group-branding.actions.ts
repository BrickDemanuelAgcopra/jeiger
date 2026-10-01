'use server';

/**
 * The organizer console's Branding writes (P82b · `PAGE-1`; feature map §25
 * row 4). The Sponsors writes, a group's and a Pro Network's, are
 * `sponsor.actions.ts` (P100i).
 *
 * | Action | Route | Permission |
 * | --- | --- | --- |
 * | `saveGroupBrandingAction` | `PATCH /groups/:id/branding` | `permission.group.edit` |
 * | `clearGroupBrandingAction` | `DELETE /groups/:id/branding` | `permission.group.edit` |
 *
 * One permission for both screens, because §10's `permission.group.edit` is
 * described as "Name, description, cover, logo, location, topics, category,
 * links and sponsors" in as many words. What differs is the **plan**:
 * `@Requires('branding')` on the logo and the website, `@Requires('sponsors')`
 * on adding or editing a sponsor — and neither on clearing or removing, so a
 * group whose plan lapsed can still take its own logo and its own sponsors
 * down.
 */

import { revalidatePath } from 'next/cache';
import type { GroupBranding } from '@jeiger/contracts';

import { fromZod, success, type ActionResult } from '@/actions/action-result';
import { authoriseGroup } from '@/actions/guard';
import { GroupBrandingWriteSchema, parseGroupBrandingForm } from '@/lib/business-page-form';
import { groupConsolePath } from '@/lib/group-nav';
import { apiFetch } from '@/lib/server/api-client';
import { apiFailure } from '@/lib/server/api-failure';
import { forwardedFromHeaders } from '@/lib/server/bff';

const EDIT = 'permission.group.edit';

const base = (groupId: string): string => `/groups/${encodeURIComponent(groupId)}`;

/** Branding and Sponsors both change what the group's page shows. */
function revalidateSection(groupId: string): void {
  revalidatePath(groupConsolePath(groupId, 'branding'));
  revalidatePath(groupConsolePath(groupId, 'sponsors'));
}

async function call<T>(
  token: string,
  request: {
    readonly method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    readonly path: string;
    readonly body?: unknown;
  },
): Promise<T> {
  return apiFetch<T>({ ...request, accessToken: token, forward: await forwardedFromHeaders() });
}

/* ---------------------------------------------------------------- branding */

export async function saveGroupBrandingAction(
  _previous: ActionResult<GroupBranding> | undefined,
  form: FormData,
): Promise<ActionResult<GroupBranding>> {
  const groupId = String(form.get('groupId') ?? '');
  const allowed = await authoriseGroup(form, groupId, EDIT);
  if (!allowed.ok) return allowed;

  const parsed = GroupBrandingWriteSchema.safeParse(parseGroupBrandingForm(form));
  if (!parsed.success) return fromZod(parsed.error, 'That branding could not be saved as written.');

  try {
    const saved = await call<GroupBranding>(allowed.token, {
      method: 'PATCH',
      path: `${base(groupId)}/branding`,
      body: parsed.data,
    });
    revalidateSection(groupId);
    return success(saved);
  } catch (error) {
    return apiFailure(error);
  }
}

export async function clearGroupBrandingAction(
  _previous: ActionResult<{ readonly cleared: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly cleared: true }>> {
  const groupId = String(form.get('groupId') ?? '');
  const allowed = await authoriseGroup(form, groupId, EDIT);
  if (!allowed.ok) return allowed;

  try {
    await call(allowed.token, { method: 'DELETE', path: `${base(groupId)}/branding` });
    revalidateSection(groupId);
    return success({ cleared: true });
  } catch (error) {
    return apiFailure(error);
  }
}
