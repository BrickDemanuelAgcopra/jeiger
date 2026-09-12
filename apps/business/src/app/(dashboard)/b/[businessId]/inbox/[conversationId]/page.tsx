/**
 * One inbox thread (`INB-1`, feature map §24).
 *
 * ## Two reads, two routes, and the split is the API's
 *
 * The thread header and its lead status come from
 * `/businesses/:id/inbox/:conversationId`, which is business-scoped and gated
 * at `permission.inbox.manage`. The messages come from
 * `/conversations/:id/messages`, which is the same route the consumer app uses
 * — because a message is a message, and a second messaging read path would be
 * two queries over one Cassandra table with one chance of agreeing.
 *
 * Opening the thread re-syncs the participant rows with the business's current
 * team, so somebody who joined yesterday can answer today. That happens at the
 * API on the header read, which is why it is not `Promise.all`-ed with the
 * messages: the messages read has to see the participation the header read
 * establishes.
 *
 * ## Oldest first
 *
 * The API pages newest-first from a clustering key, which is how the storage is
 * ordered and how "the latest fifty" is asked for. A thread *reads* oldest
 * first, so the page reverses what it got rather than asking for an ordering
 * the table does not have.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import {
  MessageList,
  ReplyComposer,
  ThreadStatusControls,
} from '@/components/inbox/thread-view';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { messages, thread } from '@/lib/server/inbox';
import { membership, viewerId } from '@/lib/server/memberships';

const INBOX = 'permission.inbox.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('inbox');
  return { title: t('title') };
}

export default async function ThreadPage({
  params,
}: {
  readonly params: Promise<{ businessId: string; conversationId: string }>;
}): Promise<React.JSX.Element> {
  const { businessId, conversationId } = await params;
  const [mine, t] = await Promise.all([membership(businessId), getTranslations('inbox')]);
  if (mine === undefined) notFound();
  if (!can(mine, INBOX)) return <PermissionRequired permission={INBOX} />;

  // Sequential on purpose — see the header.
  const header = await thread(businessId, conversationId);
  if (!header.ok && header.reason === 'not_found') notFound();

  const [timeline, viewer] = await Promise.all([messages(conversationId), viewerId()]);

  return (
    <>
      <PageHeader
        title={header.ok ? (header.data.title ?? t('title')) : t('title')}
        description={t('subtitle')}
      />

      {header.ok ? (
        <ThreadStatusControls
          businessId={businessId}
          conversationId={conversationId}
          status={header.data.status}
          csrfField={<CsrfField />}
        />
      ) : (
        <ReadNotice reason={header.reason} />
      )}

      <Panel title={t('title')}>
        {timeline.ok ? (
          <MessageList
            // Reversed: the API pages newest-first from the clustering key.
            messages={timeline.data.items.toReversed()}
            viewerId={viewer ?? ''}
          />
        ) : (
          <ReadNotice reason={timeline.reason} />
        )}
      </Panel>

      <Panel title={t('reply')}>
        <ReplyComposer
          businessId={businessId}
          conversationId={conversationId}
          csrfField={<CsrfField />}
        />
      </Panel>
    </>
  );
}
