/**
 * `/messages/:conversationId` — one thread (`SOC-1`, feature map §19).
 *
 * P29 left this a placeholder and said the thread view was P30's; this is it.
 *
 * ## The first page is server-rendered, and the socket only appends
 *
 * The conversation is readable with JavaScript off, which is what makes it
 * testable without a socket and usable on a slow connection. `MessageThread`
 * subscribes to `/api/chat/stream` and adds what arrives after that.
 *
 * ## Reading it marks it read
 *
 * Opening a thread is what "I have seen these" means, and a separate button
 * would leave every thread permanently unread for anybody who does not press
 * it. The write is a Server Action from the client component rather than a side
 * effect of this render: a `GET` that mutates is a `GET` a prefetch can fire.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button } from '@jeiger/ui';

import { ConversationActions } from '@/components/messaging/conversation-actions';
import { MessageThread } from '@/components/messaging/message-thread';
import { csrfToken } from '@/lib/server/csrf';
import { conversation, messages, profilesById } from '@/lib/server/messaging';
import { myProfile } from '@/lib/server/profile';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('messages');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

export default async function ConversationPage({
  params,
}: {
  readonly params: Promise<{ conversationId: string }>;
}): Promise<React.JSX.Element> {
  const [{ conversationId }, t, signedIn, csrf] = await Promise.all([
    params,
    getTranslations('messages'),
    hasSessionCookie(),
    csrfToken(),
  ]);

  if (!signedIn) {
    redirect(`/login?next=${encodeURIComponent(`/messages/${conversationId}`)}`);
  }

  const thread = await conversation(conversationId);
  // "Not yours" and "does not exist" are the same 404 from the API, so they are
  // the same page here — telling them apart would confirm the thread exists.
  if (thread === null) notFound();

  /*
   * Which participant is the reader.
   *
   * `Conversation` does not say and there is no `GET /me` on the identity
   * module, so this asks the profile module: `GET /me/profile` answers with the
   * caller's own `userId`. One extra request, and the alternative — guessing
   * from which profile reads succeed — is not one, because every participant's
   * profile resolves for anybody in the thread with them.
   */
  const [page, people, me] = await Promise.all([
    messages(conversationId, { limit: 50 }),
    profilesById(thread.participants.map((participant) => participant.userId)),
    myProfile(),
  ]);

  const viewerId = me?.userId ?? '';

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="type-h1">{thread.title ?? t('heading')}</h1>
        <Button asChild variant="secondary" size="sm">
          <Link href="/messages">{t('backToList')}</Link>
        </Button>
      </div>

      <ConversationActions
        conversationId={conversationId}
        kind={thread.kind}
        csrf={csrf}
        otherIds={thread.participants
          .map((participant) => participant.userId)
          .filter((id) => id !== viewerId)}
      />

      <MessageThread
        conversationId={conversationId}
        viewerId={viewerId}
        initial={page}
        people={Object.fromEntries(
          [...people.entries()].map(([id, profile]) => [id, { displayName: profile.displayName }]),
        )}
        csrf={csrf}
      />
    </div>
  );
}
