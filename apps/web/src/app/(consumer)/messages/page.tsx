/**
 * `/messages` — the conversation list (`SOC-1`, feature map §19).
 *
 * ## Names come one request at a time
 *
 * A conversation carries participant **ids** and nothing else, and there is no
 * batch profile read — so a page of twenty threads resolves the handful of
 * distinct people in them concurrently, de-duplicated first. Recorded in
 * PRD §12 beside P29's batch-media gap.
 *
 * ## `?to=` opens a thread with somebody
 *
 * A public profile's "Message" button lands here with the person's id, because
 * `POST /conversations` needs a body and a CSRF token and a link cannot carry
 * either. The form below is what turns the intent into a request.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Button, ConversationRow } from '@jeiger/ui';

import { StartConversation } from '@/components/messaging/start-conversation';
import { callAvailability } from '@/lib/server/calls';
import { csrfToken } from '@/lib/server/csrf';
import { conversations, participantProfiles } from '@/lib/server/messaging';
import { hasSessionCookie } from '@/lib/server/session';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('messages');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

export default async function MessagesPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [t, signedIn, params, csrf] = await Promise.all([
    getTranslations('messages'),
    hasSessionCookie(),
    searchParams,
    csrfToken(),
  ]);

  if (!signedIn) {
    redirect(`/login?next=${encodeURIComponent('/messages')}`);
  }

  const [threads, calls] = await Promise.all([conversations({ limit: 30 }), callAvailability()]);
  const people = await participantProfiles(threads, undefined);

  const to = params['to'];
  const openWith = typeof to === 'string' && to.length > 0 ? to : undefined;

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <h1 className="type-h1">{t('heading')}</h1>

      {openWith === undefined ? null : (
        <StartConversation
          userId={openWith}
          name={people.get(openWith)?.displayName ?? t('someone')}
          csrf={csrf}
        />
      )}

      {threads.length === 0 ? (
        <p className={glassPanel('type-body-sm text-foreground-muted p-4')}>{t('none')}</p>
      ) : (
        <ul aria-label={t('listLabel')} className={glassPanel('flex flex-col gap-2 p-2')}>
          {threads.map((thread) => (
            <ConversationRow
              key={thread.id}
              title={titleOf(thread, people, t('someone'))}
              href={`/messages/${thread.id}`}
              linkComponent={Link}
              unreadCount={thread.unreadCount}
              {...(thread.lastMessageAt === null
                ? {}
                : {
                    activeAt: formatWhen(thread.lastMessageAt),
                    activeAtIso: thread.lastMessageAt,
                  })}
              labels={{
                unread: t('unread'),
                muted: t('muted'),
                archived: t('archived'),
              }}
            />
          ))}
        </ul>
      )}

      <div className="flex flex-wrap gap-2">
        <Button asChild variant="secondary">
          <Link href="/friends">{t('findPeople')}</Link>
        </Button>
        {/* TASK-104b: where calling is open here; the history page answers either way. */}
        {calls?.available === true ? (
          <Button asChild variant="secondary">
            <Link href="/messages/calls">{t('callHistory')}</Link>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * What to call a thread.
 *
 * Its own title when it has one — a group names itself — otherwise the other
 * participants. There is no viewer id to exclude here because the page has
 * none: `participantProfiles` was given `undefined`, so the caller's own
 * profile is among the resolved ones and simply renders as another name.
 */
function titleOf(
  thread: { title: string | null; participants: readonly { userId: string }[] },
  people: ReadonlyMap<string, { displayName: string | null }>,
  fallback: string,
): string {
  if (thread.title !== null) return thread.title;

  const names = thread.participants
    .map((participant) => people.get(participant.userId)?.displayName)
    .filter((name): name is string => name !== undefined && name !== null);

  return names.length === 0 ? fallback : names.join(', ');
}

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
}
