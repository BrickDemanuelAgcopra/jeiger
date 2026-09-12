'use client';

/**
 * Grant and revoke roles on one account (`CFG-2`, feature map §38).
 *
 * ## The grant form lives on a person's page, not on the matrix
 *
 * A grant form on Roles & Permissions would ask an operator to paste a user id
 * next to a role list, which is how the wrong account becomes a Super Admin.
 * Here the operator is already looking at who they are granting to.
 *
 * ## `scopeId` is required for every scope but `internal`
 *
 * `GrantRoleSchema` refines exactly that — an internal role is granted
 * platform-wide (`scope_id NULL`, which is how the Super Admin works with no
 * special case) and a business, group or network role needs the scope it
 * applies at. The field is shown for every role and the action reports the
 * refinement's own message, rather than this component trying to guess which
 * scope the chosen role belongs to from its key.
 *
 * ## A revoke names the assignment, not the role
 *
 * The same role can be held at several scopes. Revoking by role key would be
 * ambiguous; revoking by `user_roles.id` is exactly one grant, which is what
 * the audit row then says.
 */

import { useActionState } from 'react';
import type { RoleAssignment, RoleSummary } from '@jeiger/contracts';
import { Button, Input, Select } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import { grantRoleAction, revokeRoleAction, type RoleWriteResult } from '@/actions/roles.actions';
import { FormMessage } from '@/components/form-message';

export function GrantForm({
  userId,
  roles,
  assignments,
  csrfField,
}: {
  readonly userId: string;
  /** The catalogue, so the operator picks rather than types a key. */
  readonly roles: readonly RoleSummary[];
  readonly assignments: readonly RoleAssignment[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [grantState, grantAction, grantPending] = useActionState<
    ActionResult<RoleWriteResult> | undefined,
    FormData
  >(grantRoleAction, undefined);

  const [revokeState, revokeAction, revokePending] = useActionState<
    ActionResult<RoleWriteResult> | undefined,
    FormData
  >(revokeRoleAction, undefined);

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h3 className="text-sm font-medium">Current grants</h3>
        {assignments.length === 0 ? (
          <p className="text-sm text-foreground-muted">This account holds no role.</p>
        ) : (
          <ul className="space-y-2">
            {assignments.map((assignment) => (
              <li key={assignment.id} className="flex flex-wrap items-center gap-3 text-sm">
                <span className="font-mono">{assignment.role}</span>
                <span className="font-mono text-xs text-foreground-muted">
                  {assignment.scope}
                  {assignment.scopeId === null ? ' · platform-wide' : ` · ${assignment.scopeId}`}
                </span>
                <span className="text-xs text-foreground-subtle">
                  granted {assignment.grantedAt}
                  {assignment.grantedBy === null ? '' : ` by ${assignment.grantedBy}`}
                </span>
                <form action={revokeAction}>
                  {csrfField}
                  <input type="hidden" name="userId" value={userId} />
                  <input type="hidden" name="assignmentId" value={assignment.id} />
                  <input type="hidden" name="role" value={assignment.role} />
                  <Button type="submit" variant="ghost" size="sm" loading={revokePending}>
                    Revoke
                  </Button>
                </form>
              </li>
            ))}
          </ul>
        )}
        <FormMessage state={revokeState} success="Revoked, and recorded in the audit log." />
      </div>

      <form action={grantAction} className="space-y-3">
        {csrfField}
        <input type="hidden" name="userId" value={userId} />

        <Select
          name="role"
          label="Role"
          options={roles.map((role) => ({
            value: role.key,
            label: `${role.key} (${role.scope})`,
          }))}
        />

        <Input
          name="scopeId"
          label="Scope id"
          mono
          hint="Leave empty for an internal role; a business, group or network role needs the id it applies at."
          error={fieldError(grantState, 'scopeId')}
        />

        <Input
          name="jobTitle"
          label="Job title"
          hint="Feature map §38's business-team column. Optional."
        />

        <FormMessage state={grantState} success="Granted. It takes effect on their next request." />

        <Button type="submit" loading={grantPending}>
          Grant
        </Button>
      </form>
    </div>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
