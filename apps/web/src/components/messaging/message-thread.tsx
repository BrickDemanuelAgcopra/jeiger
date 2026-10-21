'use client';

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input, MessageBubble } from '@jeiger/ui';
import {
  reviewRefusalMessage,
  type Message,
  type ProfilePreview,
  type SendMessageExtra,
} from '@jeiger/contracts';

import { sendMessage } from '@/actions/messaging.actions';
import type { ActionFailure } from '@/actions/action-result';
import { ComposerExtras, type ExtrasEnabled } from '@/components/messaging/composer-extras';
import { ExtraContent } from '@/components/messaging/extra-bubble';
import { useChatStream } from '@/components/messaging/use-chat-stream';
import { CSRF_FIELD } from '@/lib/csrf-field';
import { glassPanel } from '@/lib/glass';

export interface MessageThreadProps {
  readonly conversationId: string;
  readonly viewerId: string;
  /** Server-rendered, oldest first. The stream appends to it. */
  readonly initial: readonly Message[];
  /** Participant names, resolved on the server. Ids the map misses fall back. */
  readonly people: Readonly<Record<string, Pick<ProfilePreview, 'displayName'>>>;
  readonly csrf: string;
  /**
   * P72: why this viewer may not write right now — a match chat whose first
   * move is the other person's, or one that expired. The sentence is the
   * match's own (`chat.lock`), shown instead of a composer that would 403.
   */
  readonly lock?: string | undefined;
  /** P72 · `SOC-2`: which composer extras this person's flags turn on. */
  readonly extras?: ExtrasEnabled;
}

/** What the sender is asked to confirm after a `review_warn` (P71's Review Before You Send). */
interface PendingReview {
  readonly body: string | undefined;
  readonly extra: SendMessageExtra | undefined;
  readonly clientToken: string;
}

const NO_EXTRAS: ExtrasEnabled = { gifs: false, questions: false, voice: false };

/**
 * A conversation, live (`SOC-1`, feature map §19; extras and review, P72).
 *
 * ## The first page is server-rendered; the stream only appends
 *
 * The thread is readable with no JavaScript at all, which is what makes it
 * testable without a socket and usable on a slow connection. `useChatStream`
 * adds what arrives after render — it never re-fetches the page it was given.
 *
 * ## A message is added optimistically and reconciled by id
 *
 * The sender sees their own text immediately and the relay delivers the same
 * message a moment later; `merge` is what stops it appearing twice. The
 * optimistic copy carries the `clientToken` as its id. Extras are not drawn
 * optimistically: their content is whatever the server resolves.
 *
 * ## Review Before You Send (P71 · `SOC-2`)
 *
 * A send the safety model refuses answers 422 with `review_warn`,
 * `review_require_edit` or `review_block`. Only a warning can be answered: "Send
 * anyway" resends **the same attempt** — same words, same `clientToken` — with
 * `reviewAcknowledged: true`. The draft is kept in state, so an edit starts from
 * what was typed. The sentences are the contracts' own (`reviewRefusalMessage`).
 *
 * ## The list is an `<ol>` and the live region is separate
 *
 * Announcing the whole thread on every arrival would read the entire
 * conversation out again; the live region says only what just came in.
 */
export function MessageThread({
  conversationId,
  viewerId,
  initial,
  people,
  csrf,
  lock,
  extras = NO_EXTRAS,
}: MessageThreadProps): React.JSX.Element {
  const t = useTranslations('messages.thread');
  // `someone` is the shared fallback at `messages.someone` (see the P41b note in git history).
  const shared = useTranslations('messages');
  const bodyId = useId();

  const [messages, setMessages] = useState<readonly Message[]>(initial);
  const [typingBy, setTypingBy] = useState<ReadonlySet<string>>(new Set());
  const [announcement, setAnnouncement] = useState('');
  const [draft, setDraft] = useState('');
  const [failure, setFailure] = useState<ActionFailure | undefined>(undefined);
  const [review, setReview] = useState<PendingReview | null>(null);
  const [pending, startTransition] = useTransition();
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

  const send = (input: {
    readonly body?: string | undefined;
    readonly extra?: SendMessageExtra | undefined;
    readonly clientToken?: string;
    readonly acknowledged?: boolean;
  }): void => {
    const body = input.body?.trim();
    if ((body === undefined || body.length === 0) && input.extra === undefined) return;
    // Minted when the person commits and reused on a retry of the same attempt (P56).
    const clientToken = input.clientToken ?? crypto.randomUUID();

    const form = new FormData();
    form.set(CSRF_FIELD, csrf);
    form.set('conversationId', conversationId);
    form.set('clientToken', clientToken);
    if (body !== undefined && body.length > 0) form.set('body', body);
    if (input.extra !== undefined) form.set('extra', JSON.stringify(input.extra));
    if (input.acknowledged === true) form.set('reviewAcknowledged', 'true');

    if (body !== undefined && body.length > 0 && input.extra === undefined) {
      setMessages((current) => [
        ...current,
        {
          id: clientToken,
          conversationId,
          senderId: viewerId,
          kind: 'text',
          body,
          attachmentIds: [],
          sentAt: new Date().toISOString(),
          editedAt: null,
          deletedAt: null,
          payload: null,
        },
      ]);
    }

    startTransition(async () => {
      const outcome = await sendMessage(undefined, form);
      if (outcome.ok) {
        setMessages((current) => merge(current, outcome.data, clientToken));
        setFailure(undefined);
        setReview(null);
        if (input.extra === undefined) setDraft('');
        return;
      }
      // Refused: a message that was never delivered must not stay on screen.
      setMessages((current) => current.filter((message) => message.id !== clientToken));
      setFailure(outcome);
      setReview(outcome.code === 'review_warn' ? { body, extra: input.extra, clientToken } : null);
    });
  };

  /*
   * Follow the conversation as it grows. `block: 'nearest'` rather than a
   * smooth scroll: a thread that animates on every arrival is unusable while
   * somebody is reading further up.
   */
  const messageCount = messages.length;
  useEffect(() => {
    if (messageCount === 0) return;
    endRef.current?.scrollIntoView({ block: 'nearest' });
  }, [messageCount]);

  const typingNames = [...typingBy].map((id) => nameOf(id, people, shared('someone')));
  const locked = lock !== undefined;

  return (
    <div className={glassPanel('flex flex-col gap-4 p-4')}>
      <ol className="flex flex-col gap-3" aria-label={t('listLabel')}>
        {messages.map((message) => {
          const mine = message.senderId === viewerId;
          return (
            <MessageBubble
              key={message.id}
              body={message.payload === null ? message.body : ''}
              mine={mine}
              author={mine ? undefined : nameOf(message.senderId, people, shared('someone'))}
              sentAt={formatTime(message.sentAt)}
              sentAtIso={message.sentAt}
              deleted={message.deletedAt !== null}
              deletedLabel={t('deleted')}
              {...(message.payload === null || message.deletedAt !== null
                ? {}
                : { attachments: <ExtraContent payload={message.payload} mine={mine} /> })}
            />
          );
        })}
      </ol>
      <div ref={endRef} aria-hidden="true" />

      {typingNames.length > 0 ? (
        <p className="type-caption text-foreground-subtle">
          {t('typing', { names: typingNames.join(', ') })}
        </p>
      ) : null}

      {locked ? (
        <p className="rounded-md border border-border p-3 text-sm" data-testid="chat-lock">
          {lock}
        </p>
      ) : null}

      <form
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          send({ body: draft });
        }}
      >
        <Input
          id={bodyId}
          name="body"
          label={t('composerLabel')}
          placeholder={t('composerPlaceholder')}
          autoComplete="off"
          className="flex-1"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          disabled={locked}
          {...(failure === undefined || review !== null ? {} : { error: refusalText(failure) })}
        />
        <Button type="submit" disabled={pending || locked}>
          {pending ? t('sending') : t('send')}
        </Button>
      </form>

      {review === null ? null : (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-md border border-border p-3"
          data-testid="review-warn"
        >
          <p className="text-sm">{reviewRefusalMessage('warn')}</p>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={pending}
              onClick={() =>
                send({
                  body: review.body,
                  extra: review.extra,
                  clientToken: review.clientToken,
                  acknowledged: true,
                })
              }
            >
              {t('sendAnyway')}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setReview(null)}>
              {t('editFirst')}
            </Button>
          </div>
        </div>
      )}

      <ComposerExtras
        enabled={locked ? NO_EXTRAS : extras}
        conversationId={conversationId}
        disabled={pending || locked}
        onSend={(extra) => send({ extra })}
      />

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

/** A refusal as the composer says it: the review sentences are the contracts' own. */
export function refusalText(failure: ActionFailure): string {
  switch (failure.code) {
    case 'review_warn':
      return reviewRefusalMessage('warn');
    case 'review_require_edit':
      return reviewRefusalMessage('require_edit');
    case 'review_block':
      return reviewRefusalMessage('block');
    default:
      return failure.message;
  }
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
 * The time of day, in the reader's own locale — a timestamp on the reader's
 * screen, not a listing's opening hours in its own timezone.
 */
function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
