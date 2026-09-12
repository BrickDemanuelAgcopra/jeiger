'use server';

/**
 * Granting and revoking roles (`CFG-2`, feature map §38 "Internal admin roles").
 *
 * ## The matrix itself is not editable, and that is the design
 *
 * `roles`, `permissions` and `role_permissions` are **upserted from
 * `packages/contracts/src/rbac.ts` on every deploy** — unlike `config` and
 * `feature_flags`, whose rows are administrator decisions. So `/admin/roles`
 * offers no write and neither does this module: an auditor with `psql` reads
 * the same matrix the code enforces, and a console that could edit it would
 * break that guarantee at the first save.
 *
 * What *is* editable is who holds which role, which is `user_roles` and is what
 * these two actions write. The Roles & Permissions screen therefore renders the
 * matrix read-only and the grants as a form — which is a distinction worth
 * making visible rather than one to hide behind a disabled button.
 *
 * ## `scopeId` is required for every scope but `internal`
 *
 * `GrantRoleSchema` refines exactly that: an internal role is granted
 * platform-wide (`scope_id NULL`, which is how the Super Admin works with no
 * special case) and a business, group or network role needs the scope it
 * applies at. Validating it here means the form says so before the API does.
 */

import { revalidatePath } from 'next/cache';
import { GrantRoleSchema, roleDefinition, type RoleKey } from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

export interface RoleWriteResult {
  readonly userId: string;
  readonly role: RoleKey;
}

/** Grant a role, at a scope when the role needs one. */
export async function grantRoleAction(
  _previous: ActionResult<RoleWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<RoleWriteResult>> {
  const guard = await authorise(form, 'permission.role.assign');
  if (!guard.ok) return guard;

  const userId = z.uuid().safeParse(form.get('userId'));
  if (!userId.success) return failure('That is not an account id.');

  const scopeId = asTrimmed(form.get('scopeId'));
  const jobTitle = asTrimmed(form.get('jobTitle'));

  const parsed = GrantRoleSchema.safeParse({
    role: form.get('role'),
    // Omitted rather than empty: the schema's refinement compares against
    // `undefined`, and an empty string would fail it for an internal role with
    // a message about a scope the operator deliberately left blank.
    ...(scopeId === undefined ? {} : { scopeId }),
    ...(jobTitle === undefined ? {} : { jobTitle }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That role could not be granted.');

  try {
    await apiFetch({
      method: 'POST',
      path: `/admin/users/${encodeURIComponent(userId.data)}/roles`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(`/users/${userId.data}`);
    revalidatePath('/system/roles-permissions');
    return success({ userId: userId.data, role: parsed.data.role });
  } catch (error) {
    return apiFailure(error, 'That role could not be granted.');
  }
}

/** Revoke one grant, by the assignment id the console read back. */
export async function revokeRoleAction(
  _previous: ActionResult<RoleWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<RoleWriteResult>> {
  const guard = await authorise(form, 'permission.role.assign');
  if (!guard.ok) return guard;

  const parsed = z
    .object({ userId: z.uuid(), assignmentId: z.uuid(), role: z.string() })
    .safeParse({
      userId: form.get('userId'),
      assignmentId: form.get('assignmentId'),
      role: form.get('role'),
    });
  if (!parsed.success) return failure('That grant could not be identified.');

  try {
    await apiFetch({
      method: 'DELETE',
      path: `/admin/users/${encodeURIComponent(parsed.data.userId)}/roles/${encodeURIComponent(
        parsed.data.assignmentId,
      )}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(`/users/${parsed.data.userId}`);
    revalidatePath('/system/roles-permissions');

    /*
     * The role key is echoed back for the confirmation message. It is typed as
     * a plain string on the way in — a `user_roles` row can hold a key the
     * catalogue has since dropped, and refusing to *revoke* such a grant would
     * leave the one kind nobody can clean up.
     */
    return success({
      userId: parsed.data.userId,
      role: (roleDefinition(parsed.data.role)?.key ?? parsed.data.role) as RoleKey,
    });
  } catch (error) {
    return apiFailure(error, 'That grant could not be revoked.');
  }
}

function asTrimmed(value: FormDataEntryValue | null): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/** An API refusal as a failure the form can render. */
function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}
