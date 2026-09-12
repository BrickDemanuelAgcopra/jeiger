'use client';

/**
 * The team roster and the form that adds to it (`CFG-2`, feature map §38).
 *
 * ## The role picker explains itself
 *
 * Each option carries the catalogue's own description — "Everything except
 * billing", "The inbox and the booking book" — because §38's ladder is not
 * obviously ordered from the words alone: a Restaurant Host is not a junior
 * Manager, and "Billing Only" means only billing. A picker of eight bare nouns
 * is how somebody grants the wrong one.
 *
 * ## Per-module access narrows and never widens
 *
 * `permissionsForGrants` applies each grant's `modules` when it resolves what
 * the grant confers, so ticking "billing" for a Manager — who holds no billing
 * permission — leaves them with nothing rather than with billing. The hint says
 * so, because a control that silently does nothing is worse than one that
 * explains itself.
 */

import { useActionState } from 'react';
import { useTranslations, useFormatter } from 'next-intl';
import type { RoleAssignment } from '@jeiger/contracts';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { inviteTeamMemberAction, removeTeamMemberAction } from '@/actions/team.actions';
import { FormMessage } from '@/components/form-message';
import { EmptyNotice } from '@/components/panel';
import { BUSINESS_MODULES, BUSINESS_ROLES } from '@/lib/team-form';

export function InviteForm({
  businessId,
  csrfField,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('team');
  const [state, action, pending] = useActionState<
    ActionResult<{ assignmentId: string }> | undefined,
    FormData
  >(inviteTeamMemberAction, IDLE);

  return (
    <form action={action} className="space-y-4">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />

      <Input
        name="userId"
        label={t('userId')}
        mono
        required
        /*
         * An account id, not an email address. There is no invite-by-email
         * route: an invitation that created an account would be an account
         * created by somebody other than its owner, with an address only the
         * inviter has verified. PRD §12 carries what that flow should look
         * like.
         */
        hint="Their JEIGER account id. They need an account already."
      />

      <Select
        name="role"
        label={t('role')}
        defaultValue="business.manager"
        options={BUSINESS_ROLES.map((role) => ({
          value: role.key,
          label: `${role.label} — ${role.description}`,
        }))}
      />

      <Input name="jobTitle" label={t('jobTitle')} />

      <fieldset className="space-y-2">
        <legend className="type-label">{t('modules')}</legend>
        <p className="text-sm text-foreground-muted">{t('modulesHint')}</p>
        <div className="grid gap-2 sm:grid-cols-3">
          {BUSINESS_MODULES.map((module) => (
            <Checkbox key={module} name="modules" value={module} label={module} />
          ))}
        </div>
      </fieldset>

      <FormMessage state={state} success={t('granted')} />
      <Button type="submit" loading={pending}>
        {t('invite')}
      </Button>
    </form>
  );
}

export function TeamRoster({
  businessId,
  assignments,
  csrfField,
}: {
  readonly businessId: string;
  readonly assignments: readonly RoleAssignment[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('team');
  const format = useFormatter();

  if (assignments.length === 0) return <EmptyNotice>{t('empty')}</EmptyNotice>;

  return (
    <ul className="divide-y divide-border">
      {assignments.map((assignment) => (
        <li key={assignment.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
          <div className="min-w-0 space-y-0.5 text-sm">
            {/*
             * The account id, not a name. No route resolves another account's
             * display name for a business — `GET /admin/users/:id` is an
             * operator's — and inventing one would be a business able to look
             * up any account on the platform. PRD §12.
             */}
            <p className="font-mono text-xs text-foreground-subtle">{assignment.userId}</p>
            <p>
              {roleLabel(assignment.role)}
              {assignment.jobTitle === null ? '' : ` — ${assignment.jobTitle}`}
            </p>
            {assignment.modules.length === 0 ? null : (
              <p className="text-xs text-foreground-muted">{assignment.modules.join(', ')}</p>
            )}
            <p className="text-xs text-foreground-muted">
              {format.dateTime(new Date(assignment.grantedAt), 'short')}
            </p>
          </div>

          <RemoveButton
            businessId={businessId}
            assignmentId={assignment.id}
            csrfField={csrfField}
          />
        </li>
      ))}
    </ul>
  );
}

function RemoveButton({
  businessId,
  assignmentId,
  csrfField,
}: {
  readonly businessId: string;
  readonly assignmentId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('team');
  const tApp = useTranslations('app');
  const [state, action, pending] = useActionState<
    ActionResult<{ removed: true }> | undefined,
    FormData
  >(removeTeamMemberAction, IDLE);

  return (
    <form action={action} className="flex items-center gap-2">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="assignmentId" value={assignmentId} />
      <Button type="submit" size="sm" variant="ghost" loading={pending} title={t('removeConfirm')}>
        {tApp('remove')}
      </Button>
      <FormMessage state={state} />
    </form>
  );
}

/** The catalogue's label, or the key when the catalogue has dropped a role. */
function roleLabel(key: string): string {
  return BUSINESS_ROLES.find((role) => role.key === key)?.label ?? key;
}
