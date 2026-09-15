'use client';

/**
 * The membership queue, the directory's organizer controls, and organizer roles
 * (`GRP-2`, `GRP-3`; feature map §10 "pending queue", "remove/ban/reinstate",
 * "custom titles", "Assign").
 *
 * ## The answers are shown beside the question that asked them
 *
 * `GroupMember.answers` is keyed by question id and filtered by the API to the
 * questions currently on the form, so each answer is rendered under its prompt.
 * An answer with no prompt would be a reply to nothing.
 *
 * ## Removing is not revoking
 *
 * Banning somebody leaves any organizer role they hold (PRD §12 q221), and the
 * directory says so beside the ban control rather than letting an organizer
 * assume otherwise. The roles section is where a grant is taken back.
 *
 * ## An account id, not an email
 *
 * Granting a role and transferring a group name an account by id — the same
 * posture the listing team form takes, because a lookup of any account by
 * address would be a directory of the platform's users.
 */

import { useTranslations } from 'next-intl';
import { Badge, Input, Select } from '@jeiger/ui';
import {
  ASSIGNABLE_GROUP_ROLES,
  PRIMARY_ORGANIZER_ROLE,
  type GroupMember,
  type GroupMembershipQuestion,
  type RoleAssignment,
} from '@jeiger/contracts';

import {
  decideMemberAction,
  grantOrganizerAction,
  revokeOrganizerAction,
  setMemberStatusAction,
  setMemberTitleAction,
} from '@/actions/group.actions';
import { ActionForm, Submit } from '@/components/groups/action-form';

function nameOf(member: GroupMember, fallback: string): string {
  return member.displayName ?? fallback;
}

/** One pending request: who, what they answered, approve or reject. */
export function PendingRequest({
  groupId,
  member,
  questions,
  csrfField,
}: {
  readonly groupId: string;
  readonly member: GroupMember;
  readonly questions: readonly GroupMembershipQuestion[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('groups.members');
  const name = nameOf(member, t('unnamed'));

  return (
    <article aria-label={t('requestFrom', { name })} className="space-y-3 py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="type-title">{name}</h3>
        <span className="font-mono text-xs text-foreground-subtle">{member.userId}</span>
      </div>

      {questions.length === 0 ? null : (
        <dl className="space-y-2 text-sm">
          {questions.map((question) => (
            <div key={question.id}>
              <dt className="text-foreground-muted">{question.prompt}</dt>
              <dd className="whitespace-pre-line">
                {member.answers?.[question.id] ?? <span className="text-foreground-subtle">—</span>}
              </dd>
            </div>
          ))}
        </dl>
      )}

      <div className="flex flex-wrap gap-2">
        <ActionForm
          action={decideMemberAction}
          csrfField={csrfField}
          hidden={{ groupId, userId: member.userId, decision: 'approve' }}
          className="inline"
        >
          <Submit size="sm">{t('approve', { name })}</Submit>
        </ActionForm>
        <ActionForm
          action={decideMemberAction}
          csrfField={csrfField}
          hidden={{ groupId, userId: member.userId, decision: 'reject' }}
          className="inline"
        >
          <Submit size="sm" variant="secondary">
            {t('reject', { name })}
          </Submit>
        </ActionForm>
      </div>
    </article>
  );
}

/** A member in the directory: title, and remove / ban / reinstate. */
export function MemberControls({
  groupId,
  member,
  csrfField,
}: {
  readonly groupId: string;
  readonly member: GroupMember;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('groups.members');
  const name = nameOf(member, t('unnamed'));

  return (
    <div className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 space-y-1">
        <p className="font-medium">{name}</p>
        <div className="flex flex-wrap gap-1.5">
          <Badge size="sm" tone={member.status === 'active' ? 'success' : 'danger'}>
            {t(`status.${member.status}`)}
          </Badge>
          {member.roles.map((role) => (
            <Badge key={role} mono size="sm" tone="neutral">
              {role}
            </Badge>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-2 sm:items-end">
        {member.status === 'active' ? (
          <ActionForm
            action={setMemberTitleAction}
            csrfField={csrfField}
            hidden={{ groupId, userId: member.userId }}
            label={t('titleFor', { name })}
            success={t('titleSaved')}
            className="flex items-end gap-2"
          >
            <Input
              name="customTitle"
              label={t('customTitle')}
              maxLength={200}
              defaultValue={member.customTitle ?? ''}
              containerClassName="w-48"
            />
            <Submit size="sm" variant="secondary">
              {t('saveTitle')}
            </Submit>
          </ActionForm>
        ) : null}

        <div className="flex flex-wrap gap-2">
          {member.status === 'active' ? (
            <>
              <StatusButton
                groupId={groupId}
                member={member}
                status="removed"
                csrfField={csrfField}
              >
                {t('remove', { name })}
              </StatusButton>
              <StatusButton groupId={groupId} member={member} status="banned" csrfField={csrfField}>
                {t('ban', { name })}
              </StatusButton>
            </>
          ) : (
            <StatusButton groupId={groupId} member={member} status="active" csrfField={csrfField}>
              {t('reinstate', { name })}
            </StatusButton>
          )}
        </div>
        {member.status === 'active' && member.roles.length > 0 ? (
          <p className="max-w-xs text-xs text-foreground-muted">{t('rolesSurviveBan')}</p>
        ) : null}
      </div>
    </div>
  );
}

function StatusButton({
  groupId,
  member,
  status,
  csrfField,
  children,
}: {
  readonly groupId: string;
  readonly member: GroupMember;
  readonly status: 'removed' | 'banned' | 'active';
  readonly csrfField: React.ReactNode;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <ActionForm
      action={setMemberStatusAction}
      csrfField={csrfField}
      hidden={{ groupId, userId: member.userId, status }}
      className="inline"
    >
      <Submit size="sm" variant={status === 'active' ? 'secondary' : 'danger'}>
        {children}
      </Submit>
    </ActionForm>
  );
}

/** Who holds which organizer role here, with a revoke control on every assignable one. */
export function OrganizerRoster({
  groupId,
  assignments,
  names,
  csrfField,
}: {
  readonly groupId: string;
  readonly assignments: readonly RoleAssignment[];
  /** Display names by user id, from the member directory. */
  readonly names: Readonly<Record<string, string>>;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('groups.organizers');

  return (
    <ul className="divide-y divide-border">
      {assignments.map((assignment) => {
        const name = names[assignment.userId] ?? assignment.userId;
        return (
          <li
            key={assignment.id}
            className="flex flex-wrap items-center justify-between gap-3 py-3"
          >
            <div className="min-w-0 space-y-0.5 text-sm">
              <p className="font-medium">{name}</p>
              <p className="font-mono text-xs text-foreground-muted">{assignment.role}</p>
            </div>
            {/* One Primary Organizer, moved by a transfer, never revoked here. */}
            {assignment.role === PRIMARY_ORGANIZER_ROLE ? (
              <span className="text-xs text-foreground-muted">{t('primaryNote')}</span>
            ) : (
              <ActionForm
                action={revokeOrganizerAction}
                csrfField={csrfField}
                hidden={{ groupId, assignmentId: assignment.id }}
                className="inline"
              >
                <Submit size="sm" variant="secondary">
                  {t('revoke', { name })}
                </Submit>
              </ActionForm>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function GrantOrganizerForm({
  groupId,
  members,
  csrfField,
}: {
  readonly groupId: string;
  /** Active members, offered by name. An organizer role goes to somebody in the group. */
  readonly members: readonly GroupMember[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('groups.organizers');

  if (members.length === 0) {
    return <p className="text-sm text-foreground-muted">{t('noMembers')}</p>;
  }

  return (
    <ActionForm
      action={grantOrganizerAction}
      csrfField={csrfField}
      hidden={{ groupId }}
      success={t('granted')}
      className="max-w-xl space-y-3"
    >
      <Select
        name="userId"
        label={t('member')}
        options={members.map((member) => ({
          value: member.userId,
          label: member.displayName ?? member.userId,
        }))}
      />
      <Select
        name="role"
        label={t('role')}
        defaultValue="group.co_organizer"
        options={ASSIGNABLE_GROUP_ROLES.map((role) => ({
          value: role,
          label: t(`roles.${role.replace('group.', '')}`),
        }))}
      />
      <Submit>{t('grant')}</Submit>
    </ActionForm>
  );
}
