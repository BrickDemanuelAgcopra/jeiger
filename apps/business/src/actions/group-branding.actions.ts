'use server';

/**
 * The organizer console's Branding and Sponsors writes (P82b · `PAGE-1`;
 * feature map §25 rows 4 and 5).
 *
 * | Action | Route | Permission |
 * | --- | --- | --- |
 * | `saveGroupBrandingAction` | `PATCH /groups/:id/branding` | `permission.group.edit` |
 * | `clearGroupBrandingAction` | `DELETE /groups/:id/branding` | `permission.group.edit` |
 * | `addSponsorAction` | `POST /groups/:id/sponsors` | `permission.group.edit` |
 * | `updateSponsorAction` | `PUT /groups/:id/sponsors/:sponsorId` | `permission.group.edit` |
 * | `removeSponsorAction` | `DELETE /groups/:id/sponsors/:sponsorId` | `permission.group.edit` |
 * | `reorderSponsorsAction` | `PUT /groups/:id/sponsors/order` | `permission.group.edit` |
 *
 * One permission for both screens, because §10's `permission.group.edit` is
 * described as "Name, description, cover, logo, location, topics, category,
 * links and sponsors" in as many words. What differs is the **plan**:
 * `@Requires('branding')` on the logo and the website, `@Requires('sponsors')`
 * on adding or editing a sponsor — and neither on clearing or removing, so a
 * group whose plan lapsed can still take its own logo and its own sponsors
 * down.
 *
 * ## An edit re-queues an approved sponsor, and the screen says so
 *
 * The API moves an approved row back to `pending` when the name, the logo or
 * the link changes, because otherwise anybody running a group could swap an
 * approved logo for an unapproved one. That is not this file's rule to apply —
 * it is the API's — but it is this file's job not to hide it, which is why
 * `updateSponsorAction` revalidates the list rather than patching a row in
 * place: the status the organizer sees after saving is the one the server now
 * holds.
 */

import { revalidatePath } from 'next/cache';
import type { GroupBranding, Sponsor } from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authoriseGroup } from '@/actions/guard';
import {
  GroupBrandingWriteSchema,
  SponsorWriteSchema,
  movedByOne,
  parseGroupBrandingForm,
  parseSponsorForm,
} from '@/lib/business-page-form';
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

/* ---------------------------------------------------------------- sponsors */

export async function addSponsorAction(
  _previous: ActionResult<Sponsor> | undefined,
  form: FormData,
): Promise<ActionResult<Sponsor>> {
  const groupId = String(form.get('groupId') ?? '');
  const allowed = await authoriseGroup(form, groupId, EDIT);
  if (!allowed.ok) return allowed;

  const parsed = SponsorWriteSchema.safeParse(parseSponsorForm(form));
  if (!parsed.success) return fromZod(parsed.error, 'That sponsor could not be saved as written.');

  try {
    const saved = await call<Sponsor>(allowed.token, {
      method: 'POST',
      path: `${base(groupId)}/sponsors`,
      body: parsed.data,
    });
    revalidateSection(groupId);
    return success(saved);
  } catch (error) {
    return apiFailure(error);
  }
}

export async function updateSponsorAction(
  _previous: ActionResult<Sponsor> | undefined,
  form: FormData,
): Promise<ActionResult<Sponsor>> {
  const groupId = String(form.get('groupId') ?? '');
  const allowed = await authoriseGroup(form, groupId, EDIT);
  if (!allowed.ok) return allowed;

  const sponsorId = z.uuid().safeParse(form.get('sponsorId'));
  if (!sponsorId.success) return failure('That sponsor could not be identified.');

  const parsed = SponsorWriteSchema.safeParse(parseSponsorForm(form));
  if (!parsed.success) return fromZod(parsed.error, 'That sponsor could not be saved as written.');

  try {
    const saved = await call<Sponsor>(allowed.token, {
      method: 'PUT',
      path: `${base(groupId)}/sponsors/${sponsorId.data}`,
      body: parsed.data,
    });
    revalidateSection(groupId);
    return success(saved);
  } catch (error) {
    return apiFailure(error);
  }
}

/** Never gated, for the reason clearing the logo is not. */
export async function removeSponsorAction(
  _previous: ActionResult<{ readonly removed: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly removed: true }>> {
  const groupId = String(form.get('groupId') ?? '');
  const allowed = await authoriseGroup(form, groupId, EDIT);
  if (!allowed.ok) return allowed;

  const sponsorId = z.uuid().safeParse(form.get('sponsorId'));
  if (!sponsorId.success) return failure('That sponsor could not be identified.');

  try {
    await call(allowed.token, {
      method: 'DELETE',
      path: `${base(groupId)}/sponsors/${sponsorId.data}`,
    });
    revalidateSection(groupId);
    return success({ removed: true });
  } catch (error) {
    return apiFailure(error);
  }
}

export async function reorderSponsorsAction(
  _previous: ActionResult<{ readonly reordered: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly reordered: true }>> {
  const groupId = String(form.get('groupId') ?? '');
  const allowed = await authoriseGroup(form, groupId, EDIT);
  if (!allowed.ok) return allowed;

  const parsed = z
    .array(z.uuid())
    .min(1)
    .max(500)
    .safeParse(form.getAll('sponsorIds').map((value) => String(value)));
  if (!parsed.success) return failure('That order could not be read.');

  const ids = movedByOne(
    parsed.data,
    String(form.get('sponsorId') ?? ''),
    String(form.get('direction') ?? '') === 'up' ? -1 : 1,
  );
  if (ids === undefined) return failure('That sponsor is not in this list.');

  try {
    await call(allowed.token, {
      method: 'PUT',
      path: `${base(groupId)}/sponsors/order`,
      body: { ids },
    });
    revalidateSection(groupId);
    return success({ reordered: true });
  } catch (error) {
    return apiFailure(error);
  }
}
