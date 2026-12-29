'use client';

/**
 * One inbox thread: the messages, the reply box, and the lead status
 * (`INB-1`, feature map §24).
 *
 * ## Four status buttons, not five
 *
 * `replied` is set by the platform when somebody on the business side answers.
 * A team that could set it by hand would be a team whose "unanswered leads"
 * number means nothing — which is the number the whole status field exists for.
 *
 * ## Attachments are uploaded before the message is sent
 *
 * The owner is the **conversation**, not the message, because at upload time
 * the message does not exist. The uploader returns ids, the composer holds
 * them, and the send posts the ids — so the pipeline that reads magic bytes and
 * strips EXIF has already run by the time anything is sent.
 */

import { useActionState, useState } from 'react';
import { useTranslations, useFormatter } from 'next-intl';
import type { Message } from '@jeiger/contracts';
import { Badge, Button } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { draftReplyAction, replyAction, setThreadStatusAction } from '@/actions/inbox.actions';
import { FormMessage } from '@/components/form-message';
import { MediaUploader } from '@/components/media/media-uploader';
import { EmptyNotice } from '@/components/panel';

const ASSIGNABLE = ['new', 'open', 'archived', 'spam'] as const;

export function MessageList({
  messages,
  viewerId,
}: {
  readonly messages: readonly Message[];
  readonly viewerId: string;
}): React.JSX.Element {
  const t = useTranslations('inbox');
  const format = useFormatter();

  if (messages.length === 0) return <EmptyNotice>{t('empty')}</EmptyNotice>;

  return (
    <ol className="space-y-3">
      {messages.map((message) => (
        <li
          key={message.id}
          className={[
            'max-w-2xl rounded-md border border-border px-3 py-2 text-sm',
            message.senderId === viewerId ? 'ml-auto bg-surface-muted' : 'bg-surface',
          ].join(' ')}
        >
          <p className="whitespace-pre-wrap">
            {message.deletedAt === null ? message.body : <em>—</em>}
          </p>
          {message.attachmentIds.length === 0 ? null : (
            <p className="mt-1 text-xs text-foreground-muted">
              {message.attachmentIds.length} {t('attach')}
            </p>
          )}
          <p className="mt-1 text-xs text-foreground-subtle">
            {format.dateTime(new Date(message.sentAt), 'stamp')}
          </p>
        </li>
      ))}
    </ol>
  );
}

export function ThreadStatusControls({
  businessId,
  conversationId,
  status,
  csrfField,
}: {
  readonly businessId: string;
  readonly conversationId: string;
  readonly status: string | null;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('inbox');
  const [state, action, pending] = useActionState<
    ActionResult<{ status: string }> | undefined,
    FormData
  >(setThreadStatusAction, IDLE);

  const current = state?.ok === true ? state.data.status : (status ?? 'new');

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Badge size="sm">{t(`statuses.${current}`)}</Badge>
      {ASSIGNABLE.filter((value) => value !== current).map((value) => (
        <form key={value} action={action}>
          {csrfField}
          <input type="hidden" name="businessId" value={businessId} />
          <input type="hidden" name="conversationId" value={conversationId} />
          <input type="hidden" name="status" value={value} />
          <Button type="submit" size="sm" variant="ghost" loading={pending}>
            {value === 'spam'
              ? t('markSpam')
              : value === 'archived'
                ? t('archive')
                : value === 'open'
                  ? t('reopen')
                  : t(`statuses.${value}`)}
          </Button>
        </form>
      ))}
      <FormMessage state={state} />
    </div>
  );
}

const NO_REPLIES: readonly {
  readonly id: string;
  readonly title: string;
  readonly body: string;
}[] = [];

export function ReplyComposer({
  businessId,
  conversationId,
  csrfField,
  savedReplies = NO_REPLIES,
}: {
  readonly businessId: string;
  readonly conversationId: string;
  readonly csrfField: React.ReactNode;
  /** TASK-332: replies the team keeps to hand; choosing one fills the box, nothing is sent. */
  readonly savedReplies?: readonly {
    readonly id: string;
    readonly title: string;
    readonly body: string;
  }[];
}): React.JSX.Element {
  const t = useTranslations('inbox');
  const [draft, setDraft] = useState('');
  const [state, action, pending] = useActionState<
    ActionResult<{ sent: true }> | undefined,
    FormData
  >(async (previous, form) => {
    const result = await replyAction(previous, form);
    // The box is controlled (a saved reply fills it), so a sent message clears it here.
    if (result.ok) setDraft('');
    return result;
  }, IDLE);
  const [attachments, setAttachments] = useState<readonly string[]>([]);
  // TASK-333: a draft fills the box; only the form below sends anything.
  const [drafted, askDraft, drafting] = useActionState<
    ActionResult<{ draft: string }> | undefined,
    FormData
  >(async (previous, form) => {
    const result = await draftReplyAction(previous, form);
    if (result.ok) setDraft(result.data.draft);
    return result;
  }, IDLE);

  return (
    <div className="space-y-3">
      <form action={askDraft} className="space-y-2" data-testid="reply-draft-form">
        {csrfField}
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="conversationId" value={conversationId} />
        <Button type="submit" variant="secondary" loading={drafting}>
          {t('draftWithAi')}
        </Button>
        <p className="text-sm text-foreground-muted">{t('draftHint')}</p>
        <FormMessage state={drafted} success={t('draftReady')} />
      </form>
      <form action={action} className="space-y-3">
        {csrfField}
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="conversationId" value={conversationId} />
        {attachments.map((id) => (
          <input key={id} type="hidden" name="attachmentIds" value={id} />
        ))}

        <label className="block space-y-1.5">
          <span className="type-label block">{t('reply')}</span>
          <textarea
            name="body"
            rows={4}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm"
          />
        </label>
        {savedReplies.length === 0 ? null : (
          <label className="block space-y-1.5">
            <span className="type-label block">{t('savedReply')}</span>
            <select
              value=""
              data-testid="saved-reply-picker"
              onChange={(event) => {
                const picked = savedReplies.find((reply) => reply.id === event.target.value);
                if (picked !== undefined) {
                  setDraft((current) =>
                    current.trim().length === 0 ? picked.body : `${current}\n${picked.body}`,
                  );
                }
              }}
              className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
            >
              <option value="">{t('savedReplyChoose')}</option>
              {savedReplies.map((reply) => (
                <option key={reply.id} value={reply.id}>
                  {reply.title}
                </option>
              ))}
            </select>
          </label>
        )}

        <MediaUploader
          ownerType="conversation"
          ownerId={conversationId}
          label={t('attach')}
          accept="image/*,application/pdf"
          onUploaded={(media) => setAttachments((current) => [...current, media.id])}
        />
        {attachments.length === 0 ? null : (
          <p className="text-sm text-foreground-muted">{attachments.length}</p>
        )}

        <FormMessage state={state} />
        <Button type="submit" loading={pending}>
          {t('send')}
        </Button>
      </form>
    </div>
  );
}
