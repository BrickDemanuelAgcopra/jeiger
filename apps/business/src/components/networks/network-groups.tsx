'use client';

/**
 * Groups in a Pro Network, from both owners' sides (P100f · `NET-1`; feature
 * map §27 row 2 "unlimited groups"; PRD §12 q906, q907).
 *
 * **Joining is consented to by both owners.** The network invites; the
 * group's Primary Organizer — `permission.group.transfer` at the group, the one
 * verb only they hold — accepts or declines in **their** console. So the
 * network's list shows an invitation as waiting, with "Withdraw" as its only
 * control, and the group's Manage page carries the answer.
 *
 * Each control is drawn only where `NETWORK_GROUP_TRANSITIONS` allows the
 * move, so a declined or left row is history with no button on it.
 */

import { useTranslations } from 'next-intl';
import { Badge, Checkbox, Input } from '@jeiger/ui';
import {
  canTransitionNetworkGroup,
  type GroupNetwork,
  type NetworkGroupStatus,
  type NetworkInvitation,
  type NetworkMembership,
} from '@jeiger/contracts';

import {
  acceptNetworkInvitationAction,
  declineNetworkInvitationAction,
  inviteNetworkGroupAction,
  leaveNetworkAction,
  removeNetworkGroupAction,
} from '@/actions/network.actions';
import { ActionForm, Submit } from '@/components/action-form';

const STATUS_TONE: Readonly<Record<NetworkGroupStatus, 'success' | 'warning' | 'neutral'>> = {
  invited: 'warning',
  active: 'success',
  declined: 'neutral',
  removed: 'neutral',
  left: 'neutral',
};

export function NetworkGroupStatusBadge({
  status,
}: {
  readonly status: NetworkGroupStatus;
}): React.JSX.Element {
  const t = useTranslations('networks.groups.statuses');
  return (
    <Badge size="sm" tone={STATUS_TONE[status]}>
      {t(status)}
    </Badge>
  );
}

export function NetworkMembershipList({
  networkId,
  memberships,
  mayChange,
  csrfField,
}: {
  readonly networkId: string;
  readonly memberships: readonly NetworkMembership[];
  /** False for a closed or rejected network: the API refuses every move. */
  readonly mayChange: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('networks.groups');

  if (memberships.length === 0) {
    return <p className="text-sm text-foreground-muted">{t('empty')}</p>;
  }

  return (
    <ul className="divide-y divide-border" data-testid="network-memberships">
      {memberships.map((membership) => {
        const removable = mayChange && canTransitionNetworkGroup(membership.status, 'removed');
        return (
          <li
            key={membership.id}
            className="flex flex-wrap items-center justify-between gap-3 py-3"
            data-testid="network-membership"
          >
            <div className="min-w-0 space-y-1 text-sm">
              <p className="font-medium">{membership.groupName}</p>
              <p className="font-mono text-xs text-foreground-muted">{membership.groupSlug}</p>
              <NetworkGroupStatusBadge status={membership.status} />
            </div>
            {removable ? (
              <ActionForm
                action={removeNetworkGroupAction}
                csrfField={csrfField}
                hidden={{ networkId, groupId: membership.groupId }}
                className="inline"
              >
                <Submit size="sm" variant="secondary">
                  {membership.status === 'invited'
                    ? t('withdraw', { name: membership.groupName })
                    : t('remove', { name: membership.groupName })}
                </Submit>
              </ActionForm>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function InviteGroupForm({
  networkId,
  suggestions,
  csrfField,
}: {
  readonly networkId: string;
  /** The groups this account runs, offered as suggestions by id. */
  readonly suggestions: readonly { readonly id: string; readonly name: string }[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('networks.groups');

  return (
    <ActionForm
      action={inviteNetworkGroupAction}
      csrfField={csrfField}
      hidden={{ networkId }}
      success={t('invited')}
      label={t('inviteTitle')}
      className="max-w-xl space-y-3"
    >
      <p className="text-sm text-foreground-muted">{t('inviteHint')}</p>
      <Input
        name="group"
        label={t('group')}
        mono
        required
        list="network-group-suggestions"
        hint={t('groupHint')}
      />
      <datalist id="network-group-suggestions">
        {suggestions.map((group) => (
          <option key={group.id} value={group.id}>
            {group.name}
          </option>
        ))}
      </datalist>
      <Submit>{t('invite')}</Submit>
    </ActionForm>
  );
}

/* ----------------------------------------------- the group console's side */

/** One invitation waiting on this group, with its Primary Organizer's two answers. */
export function NetworkInvitationCard({
  invitation,
  csrfField,
}: {
  readonly invitation: NetworkInvitation;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('groups.network');
  const hidden = { groupId: invitation.groupId, invitationId: invitation.id };

  return (
    <li
      className="flex flex-wrap items-center justify-between gap-3 py-3"
      data-testid="network-invitation"
    >
      <div className="min-w-0 space-y-0.5 text-sm">
        <p className="font-medium">{invitation.networkName}</p>
        <p className="font-mono text-xs text-foreground-muted">{invitation.networkSlug}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <ActionForm
          action={acceptNetworkInvitationAction}
          csrfField={csrfField}
          hidden={hidden}
          className="inline"
        >
          <Submit size="sm">{t('accept', { name: invitation.networkName })}</Submit>
        </ActionForm>
        <ActionForm
          action={declineNetworkInvitationAction}
          csrfField={csrfField}
          hidden={hidden}
          className="inline"
        >
          <Submit size="sm" variant="secondary">
            {t('decline', { name: invitation.networkName })}
          </Submit>
        </ActionForm>
      </div>
    </li>
  );
}

export function LeaveNetworkForm({
  groupId,
  current,
  csrfField,
}: {
  readonly groupId: string;
  readonly current: NonNullable<GroupNetwork['membership']>;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('groups.network');

  return (
    <ActionForm
      action={leaveNetworkAction}
      csrfField={csrfField}
      hidden={{ groupId }}
      label={t('leaveTitle')}
      className="max-w-xl space-y-3"
    >
      <p className="text-sm" data-testid="group-network-current">
        {t('current', { name: current.networkName })}
      </p>
      <p className="text-sm text-foreground-muted">{t('leaveHint')}</p>
      <Checkbox name="confirm" label={t('confirmLeave')} />
      <Submit variant="secondary">{t('leave')}</Submit>
    </ActionForm>
  );
}
