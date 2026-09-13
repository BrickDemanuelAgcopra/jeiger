'use client';

import { useActionState, useEffect, useId, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input, MessageBubble } from '@jeiger/ui';
import type { Message, ProfilePreview } from '@jeiger/contracts';

import { sendMessage } from '@/actions/messaging.actions';
import { CsrfField } from '@/components/forms/form-parts';
import { useChatStream } from '@/components/messaging/use-chat-stream';

export interface MessageThreadProps {
  readonly conversationId: string;
  readonly viewerId: string;
  /** Server-rendered, oldest first. The stream appends to it. */
  readonly initial: readonly Message[];
  /** Participant names, resolved on the server. Ids the map misses fall back. */
  readonly people: Readonly<Record<string, Pick<ProfilePreview, 'displayName'>>>;
  readonly csrf: string;
}

/**
 * A conversation, live (`SOC-1`, feature map §19).
 *
 * ## The first page is server-rendered; the stream only appends
 *
 * The thread is readable with no JavaScript at all, which is what makes it
 * testable without a socket and usable on a slow connection. `useChatStream`
 * adds what arrives after render — it never re-fetches the page it was given.
 *
 * ## A message is added optimistically and reconciled by id
 *
 * The sender sees their own message immediately and the relay delivers the same
 * message a moment later; `byId` is what stops it appearing twice. The optimistic
 * copy carries the `clientToken` as its id, so the reconciliation works even
 * when the server's id is one this client has never seen.
 *
 * ## The list is an `<ol>` and the live region is separate
 *
 * Announcing the whole thread on every arrival would read the entire
 * conversation out again. The live region says only what just came in, which is
 * what `aria-live="polite"` is for.
 */
export function MessageThread({
  conversationId,
  viewerId,
  initial,
  people,
  csrf,
}: MessageThreadProps): React.JSX.Element {
  const t = useTranslations('messages.thread');
  /*
   * `someone` is at `messages.someone`, not `messages.thread.someone` — it is
   * the shared fallback for a sender whose display name did not resolve, and
   * the list view at `(consumer)/messages/page.tsx` reads it from the parent
   * namespace too.
   *
   * The three call sites below used `t('someone')`, which resolved
   * `messages.thread.someone` and raised `MISSING_MESSAGE: messages.thread.
   * someone (en)` on every incoming message from an unknown sender. next-intl
   * renders the key itself rather than throwing, so the thread showed a person
   * called "messages.thread.someone" and nothing failed. Found by the P41b
   * Playwright run against staging: the suite passed and the web server logged
   * it, which is how a missing string usually surfaces — never as a test.
   */
  const shared = useTranslations('messages');
  const bodyId = useId();

  const [messages, setMessages] = useState<readonly Message[]>(initial);
  const [typingBy, setTypingBy] = useState<ReadonlySet<string>>(new Set());
  const [announcement, setAnnouncement] = useState('');
  const endRef = useRef<HTMLDivElement | null>(null);

  const { connected } = useChatStream(
    {
      onMessage: (message) => {
        if (message.conversationId !== conversationId) return;
        setMessages((current) => merge(current, message));
        if (message.senderId !== viewerId) {
          setAnnouncement(
            t('announce', { name: nameOf(message.senderId, people, shared('someone')) }),
          );
        }
      },
      onMessageUpdated: (message) => {
        if (message.conversationId !== conversationId) return;
        setMessages((current) => merge(current, message));
      },
      onTyping: (event) => {
        if (event.conversationId !== conversationId || event.userId === viewerId) return;
        setTypingBy((current) => {
          const next = new Set(current);
          if (event.typing) next.add(event.userId);
          else next.delete(event.userId);
          return next;
        });
      },
    },
    conversationId,
  );

  const [result, formAction, pending] = useActionState(
    async (previous: Awaited<ReturnType<typeof sendMessage>> | undefined, form: FormData) => {
      const body = form.get('body');
      const clientToken = crypto.randomUUID();
      form.set('clientToken', clientToken);

      // Optimistic: the sender sees it before the round trip. Reverted below
      // if the send is refused, which is the only case where a message that
      // was never delivered must not stay on screen.
      if (typeof body === 'string' && body.trim().length > 0) {
        setMessages((current) => [
          ...current,
          {
            id: clientToken,
            conversationId,
            senderId: viewerId,
            kind: 'text',
            body: body.trim(),
            attachmentIds: [],
            sentAt: new Date().toISOString(),
            editedAt: null,
            deletedAt: null,
          },
        ]);
      }

      const outcome = await sendMessage(previous, form);
      if (outcome.ok) {
        setMessages((current) => merge(current, outcome.data, clientToken));
      } else {
        setMessages((current) => current.filter((message) => message.id !== clientToken));
      }
      return outcome;
    },
    undefined,
  );

  /*
   * Follow the conversation as it grows.
   *
   * `block: 'nearest'` rather than a smooth scroll: a thread that animates on
   * every arrival is unusable while somebody is reading further up, and
   * `prefers-reduced-motion` would have to be honoured separately.
   *
   * The count is read *inside* the effect as well as being its dependency —
   * an effect whose body uses none of its dependencies is one the linter
   * cannot distinguish from a mistake, and it would be right to ask.
   */
  const messageCount = messages.length;
  useEffect(() => {
    if (messageCount === 0) return;
    endRef.current?.scrollIntoView({ block: 'nearest' });
  }, [messageCount]);

  const typingNames = [...typingBy].map((id) => nameOf(id, people, shared('someone')));

  return (
    <div className="flex flex-col gap-4">
      <ol className="flex flex-col gap-3" aria-label={t('listLabel')}>
        {messages.map((message) => (
          <MessageBubble
            key={message.id}
            body={message.body}
            mine={message.senderId === viewerId}
            author={
              message.senderId === viewerId
                ? undefined
                : nameOf(message.senderId, people, shared('someone'))
            }
            sentAt={formatTime(message.sentAt)}
            sentAtIso={message.sentAt}
            deleted={message.deletedAt !== null}
            deletedLabel={t('deleted')}
          />
        ))}
      </ol>
      <div ref={endRef} aria-hidden="true" />

      {typingNames.length > 0 ? (
        <p className="type-caption text-foreground-subtle">
          {t('typing', { names: typingNames.join(', ') })}
        </p>
      ) : null}

      <form action={formAction} className="flex items-end gap-2">
        <CsrfField token={csrf} />
        <input type="hidden" name="conversationId" value={conversationId} />

        <Input
          id={bodyId}
          name="body"
          label={t('composerLabel')}
          placeholder={t('composerPlaceholder')}
          autoComplete="off"
          className="flex-1"
          {...(result?.ok === false ? { error: result.message } : {})}
        />
        <Button type="submit" disabled={pending}>
          {pending ? t('sending') : t('send')}
        </Button>
      </form>

      {/*
        Only what just arrived, never the whole thread. `polite` so it waits for
        a pause rather than interrupting whatever is being read.
      */}
      <output aria-live="polite" className="sr-only">
        {announcement}
      </output>

      {connected ? null : (
        <p className="type-caption text-foreground-subtle">{t('reconnecting')}</p>
      )}
    </div>
  );
}

/**
 * Add or replace a message, keeping the list in `sentAt` order.
 *
 * `replacing` is the optimistic id the server's message supersedes. Without it
 * a sender sees their own message twice: once from the optimistic insert and
 * once from the relay.
 */
function merge(
  current: readonly Message[],
  message: Message,
  replacing?: string,
): readonly Message[] {
  const without = current.filter(
    (entry) => entry.id !== message.id && entry.id !== (replacing ?? ''),
  );
  return [...without, message].toSorted((left, right) => left.sentAt.localeCompare(right.sentAt));
}

function nameOf(
  userId: string | null,
  people: Readonly<Record<string, Pick<ProfilePreview, 'displayName'>>>,
  fallback: string,
): string {
  if (userId === null) return fallback;
  return people[userId]?.displayName ?? fallback;
}

/**
 * The time of day, in the reader's own locale.
 *
 * `undefined` as the locale means "whatever the browser is set to", which is
 * right here: this is a timestamp on the reader's screen, not a listing's
 * opening hours in its own timezone.
 */
function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
