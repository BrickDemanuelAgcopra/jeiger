'use server';

/**
 * The team roster's writes (`CFG-2`, feature map §38).
 *
 * ## Adding somebody is granting a role, not creating an account
 *
 * `POST /businesses/:id/team` takes a `userId`: the person already has a JEIGER
 * account and this gives their account a role at this listing. There is no
 * "invite by email" here, and its absence is a decision rather than an
 * omission — an invitation that created an account would be an account created
 * by somebody other than its owner, with an address only the inviter has
 * verified. PRD §12 carries what the invitation-by-email flow should look like.
 *
 * ## The three §38 columns travel with the grant
 *
 * Job title, location access and per-module access describe *this grant*, not
 * the person: the same account can be a Manager here with two locations and an
 * Analyst somewhere else. That is why they are fields on `user_roles` and why
 * the form sends them together with the role.
 *
 * ## Nobody can grant a role they do not hold the permission for
 *
 * `permission.team.manage`, scoped. The first grant at a new listing comes from
 * the claim flow or from a Super Admin, so naming an arbitrary uuid here gains
 * nothing.
 */

import { revalidatePath } from 'next/cache';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { apiFailure } from '@/lib/server/api-failure';
import { businessPath } from '@/lib/routes';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { TeamGrantSchema } from '@/lib/team-form';

const MANAGE = 'permission.team.manage';

export async function inviteTeamMemberAction(
  _previous: ActionResult<{ assignmentId: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ assignmentId: string }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  const parsed = TeamGrantSchema.safeParse({
    userId: String(form.get('userId') ?? '').trim(),
    role: String(form.get('role') ?? ''),
    jobTitle: emptyToUndefined(String(form.get('jobTitle') ?? '')),
    locationIds: form
      .getAll('locationIds')
      .map((value) => String(value))
      .filter((value) => value.length > 0),
    modules: form
      .getAll('modules')
      .map((value) => String(value))
      .filter((value) => value.length > 0),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That person could not be added.');

  try {
    const created = await apiFetch<{ id: string }>({
      method: 'POST',
      path: `/businesses/${encodeURIComponent(businessId)}/team`,
      body: parsed.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(businessPath(businessId, 'team'));
    return success({ assignmentId: created.id });
  } catch (error) {
    return apiFailure(error);
  }
}

/**
 * Remove one grant.
 *
 * The assignment id is the key and the business is a **guard**: the API refuses
 * an assignment whose `scope_id` is not this listing, so one business's manager
 * cannot delete another's by guessing a uuid.
 */
export async function removeTeamMemberAction(
  _previous: ActionResult<{ removed: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ removed: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const assignmentId = String(form.get('assignmentId') ?? '');
  const allowed = await authorise(form, businessId, MANAGE);
  if (!allowed.ok) return allowed;

  if (assignmentId.length === 0) {
    return failure('There is nothing to remove.', { code: 'validation_failed' });
  }

  try {
    await apiFetch({
      method: 'DELETE',
      path: `/businesses/${encodeURIComponent(businessId)}/team/${encodeURIComponent(assignmentId)}`,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'team'));
  return success({ removed: true });
}

function emptyToUndefined(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}
