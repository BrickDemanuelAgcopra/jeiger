/**
 * Inbox automation (TASK-332 · `INB-2`, PRD §12 q1520).
 *
 * The instant reply, the away message, the follow-ups, and the replies a team
 * keeps to hand. While the platform has not opened the feature the API answers
 * `rules: null`, and this page says so instead of offering forms that would
 * be refused.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import {
  AutomationForm,
  SavedReplyAdder,
  SavedReplyEditor,
} from '@/components/inbox/automation-forms';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { businessPath } from '@/lib/routes';
import { inboxAutomation, savedReplies } from '@/lib/server/inbox-automation';
import { membership } from '@/lib/server/memberships';

const INBOX = 'permission.inbox.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('inboxAutomation');
  return { title: t('title') };
}

export default async function InboxAutomationPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, t] = await Promise.all([params, getTranslations('inboxAutomation')]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, INBOX)) return <PermissionRequired permission={INBOX} />;

  const [view, replies] = await Promise.all([
    inboxAutomation(businessId),
    savedReplies(businessId),
  ]);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <p className="mb-4 text-sm">
        <Link
          href={businessPath(businessId, 'inbox') as Route}
          className="text-link underline underline-offset-2"
        >
          {t('back')}
        </Link>
      </p>

      {!view.ok ? (
        <ReadNotice reason={view.reason} />
      ) : view.data.rules === null ? (
        <Panel title={t('title')}>
          <EmptyNotice data-testid="inbox-automation-closed">{t('closed')}</EmptyNotice>
        </Panel>
      ) : (
        <>
          <Panel title={t('messages')}>
            <AutomationForm
              businessId={businessId}
              rules={view.data.rules}
              settings={view.data.settings}
              csrfField={<CsrfField />}
            />
          </Panel>

          <Panel title={t('replies.title')}>
            <p className="mb-3 text-sm text-foreground-muted">
              {t('replies.hint', { max: view.data.rules.savedRepliesMax })}
            </p>
            {!replies.ok ? (
              <ReadNotice reason={replies.reason} />
            ) : (
              <>
                {replies.data.items.length === 0 ? (
                  <EmptyNotice>{t('replies.empty')}</EmptyNotice>
                ) : (
                  <ul className="mb-4 divide-y divide-border">
                    {replies.data.items.map((reply) => (
                      <SavedReplyEditor
                        key={`${reply.id}:${reply.updatedAt}`}
                        businessId={businessId}
                        reply={reply}
                        bodyMax={view.data.rules?.bodyMax ?? 2000}
                        csrfField={<CsrfField />}
                      />
                    ))}
                  </ul>
                )}
                {replies.data.items.length >= view.data.rules.savedRepliesMax ? null : (
                  <SavedReplyAdder
                    key={replies.data.items.length}
                    businessId={businessId}
                    bodyMax={view.data.rules.bodyMax}
                    csrfField={<CsrfField />}
                  />
                )}
              </>
            )}
          </Panel>
        </>
      )}
    </>
  );
}
