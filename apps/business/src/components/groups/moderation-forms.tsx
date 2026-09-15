'use client';

/**
 * Discussion moderation and the group's lifecycle (`GRP-4`, `GRP-1`; feature
 * map §10 "Moderate", "transfer; close").
 *
 * ## Every removal carries a reason
 *
 * `POST …/remove` and a report decision both require one (3–500 characters,
 * `ModerateDiscussionPostDto`) because it is recorded: a member whose post was
 * taken down, and Trust & Safety reading the case, both deserve to know why.
 *
 * ## The irreversible moves ask first
 *
 * A transfer hands the group to somebody else and leaves the outgoing organizer
 * with no role (q222); a delete is terminal. Both need a ticked confirmation the
 * Server Action checks — a modal would be a second place to forget it.
 */

import { useTranslations } from 'next-intl';
import { Checkbox, Input } from '@jeiger/ui';
import type { Discussion, GroupStatus } from '@jeiger/contracts';

import {
  decideReportAction,
  removeDiscussionAction,
  setDiscussionLockedAction,
  setGroupLifecycleAction,
  transferGroupAction,
} from '@/actions/group.actions';
import { ActionForm, Submit } from '@/components/groups/action-form';
import type { DiscussionReportView } from '@/lib/server/groups';

export function ReportDecision({
  groupId,
  report,
  subject,
  csrfField,
}: {
  readonly groupId: string;
  readonly report: DiscussionReportView;
  /** The reported discussion's title, when the board has it. */
  readonly subject: string | null;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('groups.moderation');

  return (
    <article
      aria-label={t('reportAbout', { subject: subject ?? report.discussionId })}
      className="space-y-3 py-4"
    >
      <div className="space-y-1 text-sm">
        <p className="font-medium">{subject ?? t('unknownSubject')}</p>
        <p>
          <span className="text-foreground-muted">{t('reason')}: </span>
          {report.reason}
        </p>
        {report.note === null ? null : <p className="text-foreground-muted">{report.note}</p>}
        {report.replyId === null ? null : (
          <p className="text-xs text-foreground-subtle">{t('aboutReply')}</p>
        )}
      </div>

      <ActionForm
        action={decideReportAction}
        csrfField={csrfField}
        hidden={{ groupId, reportId: report.id }}
        className="space-y-2"
      >
        <Input name="reason" label={t('decisionReason')} required minLength={3} maxLength={500} />
        <Checkbox name="removePost" label={t('removePost')} />
        <div className="flex flex-wrap gap-2">
          <Submit size="sm" name="decision" value="resolved">
            {t('resolve')}
          </Submit>
          <Submit size="sm" variant="secondary" name="decision" value="dismissed">
            {t('dismiss')}
          </Submit>
        </div>
      </ActionForm>
    </article>
  );
}

export function DiscussionModeration({
  groupId,
  discussion,
  csrfField,
}: {
  readonly groupId: string;
  readonly discussion: Discussion;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('groups.moderation');
  const title = discussion.title ?? t('removedTitle');
  const published = discussion.status === 'published';

  return (
    <div className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 space-y-0.5 text-sm">
        <p className="font-medium">{title}</p>
        <p className="text-foreground-muted">
          {t('meta', {
            name: discussion.author?.displayName ?? t('someone'),
            replies: discussion.replyCount,
          })}
          {discussion.locked ? ` · ${t('locked')}` : ''}
          {published ? '' : ` · ${t('removed')}`}
        </p>
      </div>

      {published ? (
        <div className="flex flex-col gap-2 sm:items-end">
          <ActionForm
            action={setDiscussionLockedAction}
            csrfField={csrfField}
            hidden={{ groupId, discussionId: discussion.id, locked: String(!discussion.locked) }}
            className="inline"
          >
            <Submit size="sm" variant="secondary">
              {discussion.locked ? t('unlock', { title }) : t('lock', { title })}
            </Submit>
          </ActionForm>
          <ActionForm
            action={removeDiscussionAction}
            csrfField={csrfField}
            hidden={{ groupId, discussionId: discussion.id }}
            label={t('removeLabel', { title })}
            className="flex items-end gap-2"
          >
            <Input
              name="reason"
              label={t('decisionReason')}
              required
              minLength={3}
              maxLength={500}
              containerClassName="w-56"
            />
            <Submit size="sm" variant="danger">
              {t('remove')}
            </Submit>
          </ActionForm>
        </div>
      ) : null}
    </div>
  );
}

export function TransferForm({
  groupId,
  candidates,
  csrfField,
}: {
  readonly groupId: string;
  readonly candidates: readonly { readonly userId: string; readonly name: string }[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('groups.manage');

  return (
    <ActionForm
      action={transferGroupAction}
      csrfField={csrfField}
      hidden={{ groupId }}
      success={t('transferred')}
      className="max-w-xl space-y-3"
    >
      <p className="text-sm text-foreground-muted">{t('transferHint')}</p>
      <Input
        name="userId"
        label={t('transferTo')}
        mono
        required
        list="transfer-candidates"
        hint={t('transferToHint')}
      />
      <datalist id="transfer-candidates">
        {candidates.map((candidate) => (
          <option key={candidate.userId} value={candidate.userId}>
            {candidate.name}
          </option>
        ))}
      </datalist>
      <Checkbox name="confirm" label={t('confirmTransfer')} />
      <Submit variant="danger">{t('transfer')}</Submit>
    </ActionForm>
  );
}

export function LifecycleForm({
  groupId,
  status,
  csrfField,
}: {
  readonly groupId: string;
  readonly status: GroupStatus;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('groups.manage');

  return (
    <div className="space-y-4">
      {status === 'approved' ? (
        <ActionForm
          action={setGroupLifecycleAction}
          csrfField={csrfField}
          hidden={{ groupId, move: 'close' }}
        >
          <p className="text-sm text-foreground-muted">{t('closeHint')}</p>
          <Submit variant="secondary">{t('close')}</Submit>
        </ActionForm>
      ) : null}
      {status === 'closed' ? (
        <ActionForm
          action={setGroupLifecycleAction}
          csrfField={csrfField}
          hidden={{ groupId, move: 'restore' }}
        >
          <p className="text-sm text-foreground-muted">{t('restoreHint')}</p>
          <Submit variant="secondary">{t('restore')}</Submit>
        </ActionForm>
      ) : null}
      {status === 'suspended' ? (
        <p className="text-sm text-foreground-muted">{t('suspendedHint')}</p>
      ) : null}
      {status === 'rejected' || status === 'deleted' ? null : (
        <ActionForm
          action={setGroupLifecycleAction}
          csrfField={csrfField}
          hidden={{ groupId, move: 'delete' }}
        >
          <p className="text-sm text-foreground-muted">{t('deleteHint')}</p>
          <Checkbox name="confirm" label={t('confirmDelete')} />
          <Submit variant="danger">{t('delete')}</Submit>
        </ActionForm>
      )}
    </div>
  );
}
