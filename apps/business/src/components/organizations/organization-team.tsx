'use client';

/**
 * The organization's team (P101e · ADR-141): business-ladder roles granted
 * at the whole organization or at one location group, optionally narrowed to
 * dashboard sections. People are shown by account id — no route resolves
 * another account's name for a business (the team page's rule, q937).
 */

import { useFormatter, useTranslations } from 'next-intl';
import { Checkbox, Input, Select } from '@jeiger/ui';
import type { OrganizationLocationGroup, OrganizationTeamGrant } from '@jeiger/contracts';

import {
  grantOrganizationRoleAction,
  revokeOrganizationRoleAction,
} from '@/actions/organization.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { BUSINESS_MODULES, BUSINESS_ROLES, roleOption } from '@/lib/team-form';

export function GrantOrganizationRoleForm({
  organizationId,
  groups,
  csrfField,
}: {
  readonly organizationId: string;
  readonly groups: readonly OrganizationLocationGroup[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('organizations.team');
  return (
    <ActionForm
      action={grantOrganizationRoleAction}
      csrfField={csrfField}
      hidden={{ organizationId }}
      success={t('granted')}
      label={t('grantTitle')}
      className="max-w-2xl space-y-4"
    >
      <Input name="userId" label={t('userId')} mono required hint={t('userIdHint')} />
      <Select
        name="role"
        label={t('role')}
        defaultValue="business.manager"
        options={BUSINESS_ROLES.map((role) => ({
          value: role.key,
          label: `${role.label} — ${role.description}`,
        }))}
      />
      <Select
        name="locationGroupId"
        label={t('scope')}
        defaultValue=""
        options={[
          { value: '', label: t('scopeOrganization') },
          ...groups.map((group) => ({
            value: group.id,
            label: t('scopeGroup', { name: group.name }),
          })),
        ]}
      />
      <fieldset className="space-y-2">
        <legend className="type-label">{t('modules')}</legend>
        <p className="text-sm text-foreground-muted">{t('modulesHint')}</p>
        <div className="grid gap-2 sm:grid-cols-3">
          {BUSINESS_MODULES.map((module) => (
            <Checkbox key={module} name="modules" value={module} label={module} />
          ))}
        </div>
      </fieldset>
      <Submit>{t('grant')}</Submit>
    </ActionForm>
  );
}

export function OrganizationTeamRoster({
  organizationId,
  grants,
  groups,
  csrfField,
}: {
  readonly organizationId: string;
  readonly grants: readonly OrganizationTeamGrant[];
  readonly groups: readonly OrganizationLocationGroup[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('organizations.team');
  const format = useFormatter();
  const groupName = new Map(groups.map((group) => [group.id, group.name]));
  const owners = grants.filter(
    (grant) => grant.role === 'business.owner' && grant.locationGroupId === null,
  ).length;

  if (grants.length === 0) return <p className="text-sm text-foreground-muted">{t('empty')}</p>;

  return (
    <ul className="divide-y divide-border" data-testid="organization-team">
      {grants.map((grant) => {
        const label = roleOption(grant.role)?.label ?? grant.role;
        // The API keeps the last Owner at the organization (`last_owner`); say so instead of a button that is refused.
        const lastOwner =
          grant.role === 'business.owner' && grant.locationGroupId === null && owners <= 1;
        return (
          <li
            key={grant.id}
            className="flex flex-wrap items-center justify-between gap-3 py-3"
            data-testid="organization-grant"
          >
            <div className="min-w-0 space-y-0.5 text-sm">
              <p className="font-mono text-xs text-foreground-subtle">{grant.userId}</p>
              <p>
                {label} —{' '}
                {grant.locationGroupId === null
                  ? t('scopeOrganization')
                  : t('scopeGroup', {
                      name: groupName.get(grant.locationGroupId) ?? t('unknownGroup'),
                    })}
              </p>
              {grant.modules.length === 0 ? null : (
                <p className="text-xs text-foreground-muted">{grant.modules.join(', ')}</p>
              )}
              <p className="text-xs text-foreground-muted">
                {t('since', { date: format.dateTime(new Date(grant.grantedAt), 'short') })}
              </p>
            </div>
            {lastOwner ? (
              <span className="max-w-xs text-xs text-foreground-muted">{t('lastOwner')}</span>
            ) : (
              <ActionForm
                action={revokeOrganizationRoleAction}
                csrfField={csrfField}
                hidden={{ organizationId, assignmentId: grant.id }}
                className="inline"
              >
                <Submit size="sm" variant="ghost">
                  {t('revoke', { role: label, user: grant.userId })}
                </Submit>
              </ActionForm>
            )}
          </li>
        );
      })}
    </ul>
  );
}
