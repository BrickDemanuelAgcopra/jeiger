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
 *
 * ## Call and Video (TASK-104b · `SOC-3`)
 *
 * Drawn for a `direct` or `match` thread of exactly two people where
 * `GET /calls/availability` says calling is open here (the layout asked the
 * same, and `cache()` makes it one request), Video only where the region
 * allows video. Whether *this* person may ring *that* one now — a block, the
 * reply rule, the match's own lock — is the API's at the press.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { callableCounterpartOf } from '@jeiger/contracts';
import { Button } from '@jeiger/ui';

import { CallButtons } from '@/components/calls/call-buttons';
import { ExposureBeacon } from '@/components/experiments/exposure-beacon';
import { ConversationActions } from '@/components/messaging/conversation-actions';
import { MatchChatPanel } from '@/components/messaging/match-chat-panel';
import { MessageThread } from '@/components/messaging/message-thread';
import { suggestADateOffered } from '@/lib/experiment-arms';
import { callAvailability } from '@/lib/server/calls';
import { csrfToken } from '@/lib/server/csrf';
import { isRefused, match, personCards, snoozeStatusLabels } from '@/lib/server/dating';
import { myArmOf } from '@/lib/server/experiments';
import { myFlagsOf } from '@/lib/server/flags';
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
  const [{ conversationId }, t, tDating, signedIn, csrf] = await Promise.all([
    params,
    getTranslations('messages'),
    getTranslations('dating.matches'),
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

  /*
   * P72 · a match chat. Its rules are the dating module's, so the thread asks
   * `GET /me/dating/matches/:id` (the conversation's `subjectId`) for the same
   * decision the send route makes, and draws the lock instead of a composer
   * that would refuse. The composer's extras follow this person's flags.
   */
  const [matchRead, flags, calls, suggestArm] = await Promise.all([
    thread.kind === 'match' && thread.subjectId !== null
      ? match(thread.subjectId)
      : Promise.resolve(null),
    myFlagsOf(['chat_gifs', 'question_game', 'voice_notes', 'suggest_a_date']),
    callAvailability(),
    // TASK-105c: Suggest a Date's experiment arm (`hidden` holds the button back).
    myArmOf('suggest_a_date'),
  ]);
  const datingMatch = matchRead === null || isRefused(matchRead) ? null : matchRead;
  const [counterpart] =
    datingMatch === null ? [] : await personCards([{ userId: datingMatch.otherUserId }]);
  const awayKey = datingMatch?.counterpartAway?.statusKey ?? null;
  const awayLabel = awayKey === null ? null : ((await snoozeStatusLabels()).get(awayKey) ?? null);
  const lock =
    datingMatch === null || datingMatch.chat.writable || datingMatch.chat.lock === null
      ? undefined
      : tDating(`lock.${datingMatch.chat.lock}`, {
          name: counterpart?.name ?? tDating('someone'),
        });

  const otherIds = thread.participants
    .map((participant) => participant.userId)
    .filter((id) => id !== viewerId);
  const callee = callableCounterpartOf(thread, viewerId);
  const callable = calls?.available === true && callee !== null;
  const counterpartName = callee === null ? null : (people.get(callee)?.displayName ?? null);

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="type-h1">{thread.title ?? t('heading')}</h1>
        <Button asChild variant="secondary" size="sm">
          <Link href="/messages">{t('backToList')}</Link>
        </Button>
      </div>

      {callable ? (
        <CallButtons
          conversationId={conversationId}
          counterpartName={counterpartName}
          video={calls.video}
        />
      ) : null}

      <ConversationActions
        conversationId={conversationId}
        kind={thread.kind}
        csrf={csrf}
        otherIds={otherIds}
      />

      {datingMatch === null ? null : (
        <MatchChatPanel
          match={datingMatch}
          person={counterpart ?? null}
          awayLabel={awayLabel}
          csrf={csrf}
          now={new Date().toISOString()}
          suggestable={suggestADateOffered(flags.suggest_a_date, suggestArm)}
        />
      )}
      {datingMatch?.status === 'active' && suggestArm !== null ? (
        <ExposureBeacon surface="suggest_a_date" />
      ) : null}

      <MessageThread
        lock={lock}
        extras={{
          gifs: flags.chat_gifs,
          questions: flags.question_game,
          voice: flags.voice_notes,
        }}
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
