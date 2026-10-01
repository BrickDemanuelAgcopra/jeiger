'use client';

/**
 * A Pro Network's admins and its local organizers (P100f · `NET-1`; feature
 * map §27 row 2 "network admins, local organizers").
 *
 * **Admins** are `network.admin` grants at the network, bounded by
 * `network.admins_max` and never fewer than one — both the API's refusals
 * (`too_many_admins`, `last_admin`), which arrive as sentences on the form.
 * The roster draws no "remove" on the only admin, because the API would refuse
 * it and a button that always fails is not a control.
 *
 * **Local organizers** are derived, not granted (q908): each active group's
 * own organizer grants. The list is read-only here — a group's roles are its
 * Primary Organizer's to assign — and doubles as the suggestions for a new
 * admin, since the people a network promotes are usually the ones already
 * running its groups.
 */

import { useTranslations } from 'next-intl';
import { Input } from '@jeiger/ui';
import type { NetworkLocalOrganizer, RoleAssignment } from '@jeiger/contracts';

import { addNetworkAdminAction, removeNetworkAdminAction } from '@/actions/network.actions';
import { ActionForm, Submit } from '@/components/action-form';

export function NetworkAdminRoster({
  networkId,
  admins,
  csrfField,
}: {
  readonly networkId: string;
  readonly admins: readonly RoleAssignment[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('networks.admins');
  const lastOne = admins.length <= 1;

  return (
    <ul className="divide-y divide-border" data-testid="network-admins">
      {admins.map((admin) => (
        <li
          key={admin.id}
          className="flex flex-wrap items-center justify-between gap-3 py-3"
          data-testid="network-admin"
        >
          <div className="min-w-0 space-y-0.5 text-sm">
            <p className="font-mono">{admin.userId}</p>
          </div>
          {lastOne ? (
            <span className="text-xs text-foreground-muted">{t('lastNote')}</span>
          ) : (
            <ActionForm
              action={removeNetworkAdminAction}
              csrfField={csrfField}
              hidden={{ networkId, assignmentId: admin.id }}
              className="inline"
            >
              <Submit size="sm" variant="secondary">
                {t('remove', { id: admin.userId })}
              </Submit>
            </ActionForm>
          )}
        </li>
      ))}
    </ul>
  );
}

export function AddNetworkAdminForm({
  networkId,
  candidates,
  csrfField,
}: {
  readonly networkId: string;
  readonly candidates: readonly NetworkLocalOrganizer[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('networks.admins');
  const unique = [...new Map(candidates.map((entry) => [entry.userId, entry])).values()];

  return (
    <ActionForm
      action={addNetworkAdminAction}
      csrfField={csrfField}
      hidden={{ networkId }}
      success={t('added')}
      label={t('addTitle')}
      className="max-w-xl space-y-3"
    >
      <p className="text-sm text-foreground-muted">{t('addHint')}</p>
      <Input
        name="userId"
        label={t('account')}
        mono
        required
        list="network-admin-candidates"
        hint={t('accountHint')}
      />
      <datalist id="network-admin-candidates">
        {unique.map((entry) => (
          <option key={entry.userId} value={entry.userId}>
            {entry.groupName}
          </option>
        ))}
      </datalist>
      <Submit>{t('add')}</Submit>
    </ActionForm>
  );
}

export function LocalOrganizerTable({
  organizers,
}: {
  readonly organizers: readonly NetworkLocalOrganizer[];
}): React.JSX.Element {
  const t = useTranslations('networks.organizers');

  if (organizers.length === 0) {
    return <p className="text-sm text-foreground-muted">{t('empty')}</p>;
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm" data-testid="network-organizers">
        <caption className="sr-only">{t('caption')}</caption>
        <thead>
          <tr className="border-b border-border text-foreground-muted">
            <th scope="col" className="py-2 pr-4 font-medium">
              {t('group')}
            </th>
            <th scope="col" className="py-2 pr-4 font-medium">
              {t('account')}
            </th>
            <th scope="col" className="py-2 font-medium">
              {t('role')}
            </th>
          </tr>
        </thead>
        <tbody>
          {organizers.map((entry) => (
            <tr
              key={`${entry.groupId}:${entry.userId}:${entry.role}`}
              className="border-b border-border"
            >
              <td className="py-2 pr-4">{entry.groupName}</td>
              <td className="py-2 pr-4 font-mono text-xs">{entry.userId}</td>
              <td className="py-2 font-mono text-xs">{entry.role}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
