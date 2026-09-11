'use client';

import { useActionState, useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';

import {
  leaveConversation,
  markConversationRead,
  setConversationArchived,
  setConversationMuted,
} from '@/actions/messaging.actions';
import { blockUser, reportUser } from '@/actions/social.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { CSRF_FIELD } from '@/lib/csrf-field';

export interface ConversationActionsProps {
  readonly conversationId: string;
  readonly kind: string;
  /** Everyone in the thread except the reader. */
  readonly otherIds: readonly string[];
  readonly csrf: string;
}

/**
 * Archive, mute, leave, block and report (`SOC-1`, feature map §19 row 3).
 *
 * ## Marking read happens here, once, on mount
 *
 * Not in the page's render: a Server Component that wrote on render would be a
 * `GET` that mutates, and a prefetch would fire it. An effect with an empty
 * dependency list runs once per thread, which is what "I opened this" means.
 *
 * ## Blocking is offered only on a direct thread
 *
 * Blocking one member of a group conversation severs a relationship and leaves
 * the thread in place, which is a coherent thing to want but not one this
 * control can express — it would have to ask *which* member. A group offers
 * leave; a direct thread offers block.
 */
export function ConversationActions({
  conversationId,
  kind,
  otherIds,
  csrf,
}: ConversationActionsProps): React.JSX.Element {
  const t = useTranslations('messages.actions');
  const [archiveResult, archiveAction] = useActionState(setConversationArchived, undefined);
  const [muteResult, muteAction] = useActionState(setConversationMuted, undefined);
  const [leaveResult, leaveAction] = useActionState(leaveConversation, undefined);
  const [blockResult, blockAction] = useActionState(blockUser, undefined);
  const [reportResult, reportAction] = useActionState(reportUser, undefined);

  useEffect(() => {
    const form = new FormData();
    form.set(CSRF_FIELD, csrf);
    form.set('conversationId', conversationId);
    void markConversationRead(undefined, form);
  }, [conversationId, csrf]);

  // `direct` is the only kind with exactly one other person in it, which is
  // what makes "block them" unambiguous.
  const other = kind === 'direct' && otherIds.length === 1 ? otherIds[0] : undefined;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <form action={archiveAction}>
          <CsrfField token={csrf} />
          <input type="hidden" name="conversationId" value={conversationId} />
          <input type="hidden" name="archived" value="true" />
          <Button type="submit" size="sm" variant="secondary">
            {t('archive')}
          </Button>
        </form>

        <form action={muteAction}>
          <CsrfField token={csrf} />
          <input type="hidden" name="conversationId" value={conversationId} />
          {/*
            An absolute instant, not a duration: a client that computed
            `now + 8h` would disagree with the server by its own clock drift.
          */}
          <input type="hidden" name="until" value={muteUntil()} />
          <Button type="submit" size="sm" variant="secondary">
            {t('mute')}
          </Button>
        </form>

        <form action={leaveAction}>
          <CsrfField token={csrf} />
          <input type="hidden" name="conversationId" value={conversationId} />
          <Button type="submit" size="sm" variant="secondary">
            {t('leave')}
          </Button>
        </form>

        {other === undefined ? null : (
          <form action={blockAction}>
            <CsrfField token={csrf} />
            <input type="hidden" name="userId" value={other} />
            <Button type="submit" size="sm" variant="ghost">
              {t('block')}
            </Button>
          </form>
        )}
      </div>

      {other === undefined ? null : (
        <form action={reportAction} className="flex flex-wrap items-end gap-2">
          <CsrfField token={csrf} />
          <input type="hidden" name="userId" value={other} />
          {/* The conversation travels with the report: a moderator needs the
              context, and asking the reporter to describe it from memory is how
              reports become unactionable. */}
          <input type="hidden" name="conversationId" value={conversationId} />

          <label className="flex flex-col gap-1 type-caption text-foreground">
            {t('reportReason')}
            <select
              name="reason"
              className="rounded-lg border border-border bg-surface px-2 py-1 type-body-sm"
              defaultValue="harassment"
            >
              {(
                [
                  'spam',
                  'harassment',
                  'impersonation',
                  'sexual_content',
                  'scam',
                  'underage',
                  'other',
                ] as const
              ).map((reason) => (
                <option key={reason} value={reason}>
                  {t(`reasons.${reason}`)}
                </option>
              ))}
            </select>
          </label>

          <Button type="submit" size="sm" variant="ghost">
            {t('report')}
          </Button>
        </form>
      )}

      <FormError result={archiveResult} />
      <FormError result={muteResult} />
      <FormError result={leaveResult} />
      <FormError result={blockResult} />
      <FormError result={reportResult} />

      {reportResult?.ok === true ? (
        <output aria-live="polite" className="type-caption text-success">
          {t('reported')}
        </output>
      ) : null}
    </div>
  );
}

/** Eight hours from now, as an instant. `messaging.*` has no mute-length key. */
function muteUntil(): string {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
}
