'use server';

/**
 * A group's and a Pro Network's Sponsors writes (P82b · `PAGE-1`; the
 * network's P100i over P100b; feature map §25 row 5, §27 row 2).
 *
 * | Action | Route | Permission, at the owner |
 * | --- | --- | --- |
 * | `addSponsorAction` | `POST /{groups,networks}/:id/sponsors` | `SPONSOR_PERMISSION[owner]` |
 * | `updateSponsorAction` | `PUT …/sponsors/:sponsorId` | the same |
 * | `removeSponsorAction` | `DELETE …/sponsors/:sponsorId` | the same |
 * | `reorderSponsorsAction` | `PUT …/sponsors/order` | the same |
 *
 * The owner is read from the form (`sponsorOwnerOf`) and authorised at its own
 * scope — `authoriseGroup` with `permission.group.edit`, `authoriseNetwork`
 * with `permission.network.manage` — re-read from `/me/groups` or
 * `/me/networks`. What the plan sells is the API's `@Requires('sponsors')` on
 * adding and editing, never on removing or reordering, so an owner whose plan
 * lapsed can still take its own sponsors down.
 *
 * ## An edit re-queues an approved sponsor, and the screen says so
 *
 * The API moves an approved row back to `pending` when the name, the logo or
 * the link changes, because otherwise anybody running a group or a network
 * could swap an approved logo for an unapproved one. That is not this file's
 * rule to apply — it is the API's — but it is this file's job not to hide it,
 * which is why `updateSponsorAction` revalidates the list rather than patching
 * a row in place: the status the organizer sees after saving is the one the
 * server now holds.
 */

import { revalidatePath } from 'next/cache';
import type { Sponsor } from '@jeiger/contracts';
import { z } from 'zod';

import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';
import { authoriseGroup, authoriseNetwork } from '@/actions/guard';
import { SponsorWriteSchema, movedByOne, parseSponsorForm } from '@/lib/business-page-form';
import { groupConsolePath } from '@/lib/group-nav';
import { apiFetch } from '@/lib/server/api-client';
import { apiFailure } from '@/lib/server/api-failure';
import { forwardedFromHeaders } from '@/lib/server/bff';
import {
  SPONSOR_PERMISSION,
  sponsorOwnerOf,
  sponsorsApiPath,
  sponsorsConsolePath,
  type SponsorOwner,
} from '@/lib/sponsor-owner';

async function authoriseOwner(
  form: FormData,
): Promise<
  { readonly ok: true; readonly token: string; readonly owner: SponsorOwner } | ActionFailure
> {
  const owner = sponsorOwnerOf(form);
  if (owner === undefined) return failure('Whose sponsors these are could not be identified.');
  const allowed =
    owner.type === 'group'
      ? await authoriseGroup(form, owner.id, SPONSOR_PERMISSION.group)
      : await authoriseNetwork(form, owner.id, SPONSOR_PERMISSION.network);
  return allowed.ok ? { ok: true, token: allowed.token, owner } : allowed;
}

/** A group's Branding screen shows its sponsors too; a network has no Branding screen. */
function revalidateSection(owner: SponsorOwner): void {
  revalidatePath(sponsorsConsolePath(owner));
  if (owner.type === 'group') revalidatePath(groupConsolePath(owner.id, 'branding'));
}

async function call<T>(
  token: string,
  request: {
    readonly method: 'POST' | 'PUT' | 'DELETE';
    readonly path: string;
    readonly body?: unknown;
  },
): Promise<T> {
  return apiFetch<T>({ ...request, accessToken: token, forward: await forwardedFromHeaders() });
}

export async function addSponsorAction(
  _previous: ActionResult<Sponsor> | undefined,
  form: FormData,
): Promise<ActionResult<Sponsor>> {
  const allowed = await authoriseOwner(form);
  if (!allowed.ok) return allowed;

  const parsed = SponsorWriteSchema.safeParse(parseSponsorForm(form));
  if (!parsed.success) return fromZod(parsed.error, 'That sponsor could not be saved as written.');

  try {
    const saved = await call<Sponsor>(allowed.token, {
      method: 'POST',
      path: sponsorsApiPath(allowed.owner),
      body: parsed.data,
    });
    revalidateSection(allowed.owner);
    return success(saved);
  } catch (error) {
    return apiFailure(error);
  }
}

export async function updateSponsorAction(
  _previous: ActionResult<Sponsor> | undefined,
  form: FormData,
): Promise<ActionResult<Sponsor>> {
  const allowed = await authoriseOwner(form);
  if (!allowed.ok) return allowed;

  const sponsorId = z.uuid().safeParse(form.get('sponsorId'));
  if (!sponsorId.success) return failure('That sponsor could not be identified.');

  const parsed = SponsorWriteSchema.safeParse(parseSponsorForm(form));
  if (!parsed.success) return fromZod(parsed.error, 'That sponsor could not be saved as written.');

  try {
    const saved = await call<Sponsor>(allowed.token, {
      method: 'PUT',
      path: `${sponsorsApiPath(allowed.owner)}/${sponsorId.data}`,
      body: parsed.data,
    });
    revalidateSection(allowed.owner);
    return success(saved);
  } catch (error) {
    return apiFailure(error);
  }
}

/** Never gated by the plan, so a lapsed one can still take its sponsors down. */
export async function removeSponsorAction(
  _previous: ActionResult<{ readonly removed: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly removed: true }>> {
  const allowed = await authoriseOwner(form);
  if (!allowed.ok) return allowed;

  const sponsorId = z.uuid().safeParse(form.get('sponsorId'));
  if (!sponsorId.success) return failure('That sponsor could not be identified.');

  try {
    await call(allowed.token, {
      method: 'DELETE',
      path: `${sponsorsApiPath(allowed.owner)}/${sponsorId.data}`,
    });
    revalidateSection(allowed.owner);
    return success({ removed: true });
  } catch (error) {
    return apiFailure(error);
  }
}

export async function reorderSponsorsAction(
  _previous: ActionResult<{ readonly reordered: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly reordered: true }>> {
  const allowed = await authoriseOwner(form);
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
      path: `${sponsorsApiPath(allowed.owner)}/order`,
      body: { ids },
    });
    revalidateSection(allowed.owner);
    return success({ reordered: true });
  } catch (error) {
    return apiFailure(error);
  }
}
