/**
 * One conversation, over the WebSocket (`SOC-1`, `INB-1`; match chats and
 * extras since P73 — `DATE-4`, `SOC-2`).
 *
 * ## Messages are posted over HTTP; the socket only listens
 *
 * `CHAT_CLIENT_EVENTS` has three members — join, leave, typing — and sending is
 * not one of them. Its own comment says why: *"a message is a `POST`, so it
 * goes through the same validation pipe, the same entitlement check, the same
 * rate limiter and the same idempotency handling as every other mutation, and
 * the socket is how everyone hears about it. A socket that could write would be
 * a second, thinner write path to the same table."*
 *
 * So the composer posts and inserts the **response**, not an optimistic copy:
 * the server assigns the id and the timestamp, and a locally invented one would
 * be replaced a moment later, which is visible as a message that jumps.
 *
 * ## One send path
 *
 * Text, a GIF, a question and a voice note all go through `send()`, with the
 * same `clientToken` per composed attempt. **Review Before You Send** (P71)
 * answers a warning as a refusal with `details.reason = 'review_warn'`: the
 * screen offers "Send anyway", which resends **the same words and token** with
 * `reviewAcknowledged` — a different token would make it a second message, and
 * different words would not be the ones the person was warned about.
 * `review_require_edit` and `review_block` are sentences, not buttons.
 *
 * ## A match chat's rules are the dating module's
 *
 * A `match` conversation (`subjectId` is the match) reads its match: the panel
 * says who writes first and for how long, and when `match.chat.writable` is
 * false the composer is replaced by the lock sentence — a composer that would
 * 403 is a lie. A message from the other person, a focus, or a dating push
 * re-reads the match, which is how the lock lifts once they have written.
 *
 * ## Call and Video (TASK-104d · `SOC-3`)
 *
 * Drawn for a `direct` or `match` thread of two people (`callableCounterpartOf`)
 * where `GET /calls/availability` says calling is open here, Video only where
 * the region allows video — the web thread's rule. Whether *this* person may
 * ring *that* one now is the API's at the press, worded under the buttons.
 *
 * ## The list is inverted, and that is not cosmetic
 *
 * `GET /conversations/:id/messages` is Cassandra-backed and newest-first (PDD
 * §5.1), so there is no offset and no total. An inverted list means "load
 * older" is the *end* of the list, and it starts scrolled to the newest message.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import {
  MATCH_CHAT_SUBJECT,
  callableCounterpartOf,
  REVIEW_REFUSAL_CODES,
  reviewRefusalMessage,
  suggestADateOffered,
  type DatingMatch,
  type Message,
  type SendMessageExtra,
} from '@jeiger/contracts';
import { Badge, Button, Input, useTheme } from '@jeiger/ui-native';

import { CallButtons } from '@/components/calls/CallButtons';
import { ExposureBeacon } from '@/components/ExposureBeacon';
import { MatchChatPanel } from '@/components/messaging/MatchChatPanel';
import { ComposerExtras, type ExtrasOffered } from '@/components/messaging/ComposerExtras';
import { ExtraBubble } from '@/components/messaging/ExtraBubble';
import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import {
  isRefused,
  match as readMatch,
  personCards,
  refusalOf,
  type PersonCard,
} from '@/lib/api/dating';
import { callAvailability, callerName } from '@/lib/api/calls';
import { describeError } from '@/lib/api/describe';
import { catalogOptions } from '@/lib/api/discovery';
import { myArmOf } from '@/lib/api/experiments';
import { myFlagsOf } from '@/lib/api/flags';
import { conversation, markConversationRead, messages, sendMessage } from '@/lib/api/social';
import { connectChat, type ChatConnection, type ChatHandlers } from '@/lib/chat-socket';
import { LOCK_COPY } from '@/lib/dating/copy';
import { onDatingChanged } from '@/lib/dating/refresh';
import { myUserId } from '@/lib/session/me';

interface MatchContext {
  readonly match: DatingMatch;
  readonly person: PersonCard | null;
  readonly awayLabel: string | null;
  readonly suggestable: boolean;
  /** This person's `suggest_a_date` arm, or `null` — no exposure to post. */
  readonly suggestArm: string | null;
}

/** A warning the sender may override with the same words and token. */
interface PendingReview {
  readonly body: string;
  readonly extra: SendMessageExtra | undefined;
  readonly token: string;
}

const NO_EXTRAS: ExtrasOffered = { gifs: false, questions: false, voice: false };

/** Whom Call rings here, and whether Video is offered; `null` draws no buttons. */
interface Callable {
  readonly name: string | null;
  readonly video: boolean;
}

export default function ConversationScreen() {
  const theme = useTheme();
  const { conversationId } = useLocalSearchParams<{ conversationId: string }>();

  const [me, setMe] = useState<string | null>(null);
  const [title, setTitle] = useState('Conversation');
  const [items, setItems] = useState<readonly Message[]>([]);
  const [draft, setDraft] = useState('');
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [review, setReview] = useState<PendingReview | null>(null);
  const [connected, setConnected] = useState(false);
  const [typingBy, setTypingBy] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [matchId, setMatchId] = useState<string | null>(null);
  const [matchContext, setMatchContext] = useState<MatchContext | null>(null);
  const [extras, setExtras] = useState<ExtrasOffered>(NO_EXTRAS);
  const [callable, setCallable] = useState<Callable | null>(null);

  const socket = useRef<ChatConnection | null>(null);
  const token = useRef<string>(newClientToken());

  const readMatchContext = useCallback(async (id: string): Promise<void> => {
    const [found, flags, away, suggestArm] = await Promise.all([
      readMatch(id),
      myFlagsOf(['suggest_a_date']),
      catalogOptions('snooze_statuses').catch(() => []),
      // TASK-105e: Suggest a Date's experiment arm (`hidden` holds the button back).
      myArmOf('suggest_a_date'),
    ]);
    if (found === null || isRefused(found)) {
      setMatchContext(null);
      return;
    }
    const [person] = await personCards([{ userId: found.otherUserId }]);
    const key = found.counterpartAway?.statusKey;
    setMatchContext({
      match: found,
      person: person ?? null,
      awayLabel: key == null ? null : (away.find((item) => item.key === key)?.label ?? null),
      suggestable: suggestADateOffered(flags.suggest_a_date, suggestArm),
      suggestArm,
    });
    if (person?.name != null) setTitle(person.name);
  }, []);

  const read = useCallback(async (): Promise<void> => {
    if (conversationId === undefined) return;

    try {
      const [meta, page, self, flags, calls] = await Promise.all([
        conversation(conversationId),
        messages(conversationId, { limit: 50 }),
        myUserId(),
        myFlagsOf(['chat_gifs', 'question_game', 'voice_notes']),
        callAvailability(),
      ]);
      setMe(self);
      setTitle(meta.title ?? 'Conversation');
      setItems(page.items);
      setExtras({
        gifs: flags.chat_gifs,
        questions: flags.question_game,
        voice: flags.voice_notes,
      });
      const callee = self === null ? null : callableCounterpartOf(meta, self);
      setCallable(
        calls?.available === true && callee !== null
          ? { name: await callerName(callee), video: calls.video }
          : null,
      );
      const subject =
        meta.kind === 'match' && meta.subjectType === MATCH_CHAT_SUBJECT ? meta.subjectId : null;
      setMatchId(subject);
      if (subject !== null) await readMatchContext(subject);
      setPhase('ready');

      // Mark read up to the newest message we actually have, not to "now": a
      // read cursor ahead of what was displayed would hide a message that
      // arrived between the fetch and the write.
      const newest = page.items[0];
      if (newest !== undefined) {
        await markConversationRead(conversationId, newest.sentAt).catch(() => undefined);
      }
    } catch (caught) {
      setError(describeError(caught));
      setPhase('failed');
    }
  }, [conversationId, readMatchContext]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- the first read on mount
    void read();
  }, [read]);

  // A dating push while this chat is open (a match's message, an expiry
  // notice) re-reads the match: the lock may have lifted or the timer moved.
  useEffect(
    () =>
      onDatingChanged(() => {
        if (matchId !== null) void readMatchContext(matchId).catch(() => undefined);
      }),
    [matchId, readMatchContext],
  );

  useEffect(() => {
    if (conversationId === undefined) return undefined;
    let cancelled = false;

    const handlers: ChatHandlers = {
      onConnectionChange: setConnected,
      onMessage: (message) => {
        if (message.conversationId !== conversationId) return;
        setItems((previous) =>
          // De-duplicated by id: the sender's own POST already inserted it, and
          // the socket echoes the same message back to the room.
          previous.some((entry) => entry.id === message.id) ? previous : [message, ...previous],
        );
        // In a match chat, the other person's first message is what opens it.
        if (matchId !== null && message.senderId !== me) {
          void readMatchContext(matchId).catch(() => undefined);
        }
      },
      onTyping: (event) => {
        if (event.conversationId !== conversationId || event.userId === me) return;
        setTypingBy(event.userId);
        // Cleared on a timer rather than on a "stopped typing" event, because
        // there is no such event: the server emits a ping per keystroke burst.
        setTimeout(() => setTypingBy(null), 3_000);
      },
    };

    const subscribe = async (): Promise<void> => {
      const connection = await connectChat(handlers);

      if (cancelled) {
        // Closed at once: a socket nobody is listening to is a socket that
        // stays open.
        connection.close();
        return;
      }

      socket.current = connection;
      connection.join(conversationId);
    };

    void subscribe();

    return () => {
      cancelled = true;
      socket.current?.leave(conversationId);
      socket.current?.close();
      socket.current = null;
    };
  }, [conversationId, me, matchId, readMatchContext]);

  /**
   * The one send path. `acknowledged` is the "Send anyway" answer to a
   * warning, which reuses the words and token the warning was about.
   */
  const send = async (
    input: { body: string; extra?: SendMessageExtra; token?: string },
    acknowledged = false,
  ): Promise<void> => {
    if (conversationId === undefined) return;
    const clientToken = input.token ?? token.current;
    setSending(true);
    setSendError(null);

    try {
      /*
       * `clientToken` is this client's own dedupe token: a message is not a
       * payment or an invitation, so it carries no `Idempotency-Key`, but a
       * client that retries after a timeout would double-post. One token per
       * composed attempt, regenerated only once the attempt is stored.
       */
      const message = await sendMessage(conversationId, {
        ...(input.body === '' ? {} : { body: input.body }),
        ...(input.extra === undefined ? {} : { extra: input.extra }),
        clientToken,
        ...(acknowledged ? { reviewAcknowledged: true } : {}),
      });
      token.current = newClientToken();
      setReview(null);
      setItems((previous) =>
        previous.some((entry) => entry.id === message.id) ? previous : [message, ...previous],
      );
      if (input.extra === undefined) setDraft('');
      if (matchId !== null) void readMatchContext(matchId).catch(() => undefined);
    } catch (caught) {
      const refusal = refusalOf(caught, 'That message could not be sent.');
      if (refusal.code === REVIEW_REFUSAL_CODES.warn) {
        setReview({ body: input.body, extra: input.extra, token: clientToken });
        setSendError(reviewRefusalMessage('warn'));
      } else if (refusal.code === REVIEW_REFUSAL_CODES.require_edit) {
        setSendError(reviewRefusalMessage('require_edit'));
      } else if (refusal.code === REVIEW_REFUSAL_CODES.block) {
        setSendError(reviewRefusalMessage('block'));
      } else {
        setSendError(refusal.message);
      }
    } finally {
      setSending(false);
    }
  };

  if (phase === 'loading') {
    return (
      <Screen testID="conversation-screen">
        <ScreenHeader title={title} />
        <Loading />
      </Screen>
    );
  }

  if (phase === 'failed') {
    return (
      <Screen testID="conversation-screen">
        <ScreenHeader title={title} />
        <ErrorState
          message={error ?? 'Could not load that conversation.'}
          onRetry={() => void read()}
        />
      </Screen>
    );
  }

  const locked = matchContext !== null && !matchContext.match.chat.writable;
  const lockReason = matchContext?.match.chat.lock ?? null;
  const otherName = matchContext?.person?.name ?? 'your match';

  return (
    <Screen insetBottom testID="conversation-screen">
      <ScreenHeader
        title={title}
        right={
          // Shown only when it is *not* connected: a green dot on a working
          // connection is noise, and the thing a user needs to know is that
          // messages may be arriving late.
          connected ? undefined : (
            <Badge tone="warning" size="sm" testID="chat-offline">
              Reconnecting
            </Badge>
          )
        }
      />

      {callable === null || conversationId === undefined ? null : (
        <CallButtons
          conversationId={conversationId}
          counterpartName={callable.name ?? matchContext?.person?.name ?? null}
          video={callable.video}
        />
      )}

      {matchContext?.match.status === 'active' && matchContext.suggestArm !== null ? (
        <ExposureBeacon surface="suggest_a_date" />
      ) : null}

      {matchContext === null ? null : (
        <MatchChatPanel
          match={matchContext.match}
          person={matchContext.person}
          awayLabel={matchContext.awayLabel}
          suggestable={matchContext.suggestable}
        />
      )}

      <FlatList
        data={items}
        // Newest first, rendered bottom-up. See the header.
        inverted
        keyExtractor={(message) => message.id}
        contentContainerStyle={{ paddingHorizontal: theme.space[4], gap: theme.space[2] }}
        ListEmptyComponent={
          <EmptyState
            icon="message-circle"
            title="No messages yet"
            message="Say something."
            testID="thread-empty"
          />
        }
        renderItem={({ item }) => <Bubble message={item} mine={item.senderId === me} />}
        testID="message-list"
      />

      {typingBy === null || locked ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{
            ...theme.type.caption,
            color: theme.colors.foregroundSubtle,
            paddingHorizontal: theme.space[4],
          }}
        >
          Typing…
        </Text>
      )}

      {sendError === null ? null : (
        <View
          accessibilityRole="alert"
          style={{ paddingHorizontal: theme.space[4], gap: theme.space[2] }}
          testID="send-error"
        >
          <Text style={{ ...theme.type.caption, color: theme.colors.danger }}>{sendError}</Text>
          {review === null ? null : (
            <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
              <Button
                size="sm"
                variant="outline"
                loading={sending}
                onPress={() =>
                  void send(
                    {
                      body: review.body,
                      ...(review.extra === undefined ? {} : { extra: review.extra }),
                      token: review.token,
                    },
                    true,
                  )
                }
                testID="send-anyway"
              >
                Send anyway
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onPress={() => {
                  setReview(null);
                  setSendError(null);
                }}
              >
                Edit it first
              </Button>
            </View>
          )}
        </View>
      )}

      {locked ? (
        <Text
          accessibilityRole="text"
          style={{
            ...theme.type.bodySm,
            color: theme.colors.foregroundMuted,
            padding: theme.space[4],
            borderTopWidth: 1,
            borderTopColor: theme.colors.border,
          }}
          testID="chat-locked"
        >
          {lockReason === null ? 'This chat is closed.' : LOCK_COPY[lockReason](otherName)}
        </Text>
      ) : (
        <>
          {conversationId === undefined ? null : (
            <ComposerExtras
              conversationId={conversationId}
              offered={extras}
              disabled={sending}
              onSend={(extra) => send({ body: '', extra })}
            />
          )}
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'flex-end',
              gap: theme.space[2],
              paddingHorizontal: theme.space[4],
              paddingVertical: theme.space[3],
              borderTopWidth: 1,
              borderTopColor: theme.colors.border,
            }}
          >
            <View style={{ flex: 1 }}>
              <Input
                value={draft}
                onChangeText={(text) => {
                  setDraft(text);
                  // New words are a new attempt: a warning was about the old ones.
                  if (review !== null) {
                    setReview(null);
                    setSendError(null);
                  }
                  if (conversationId !== undefined) socket.current?.typing(conversationId);
                }}
                placeholder="Message"
                accessibilityLabel="Message"
                multiline
                testID="message-input"
              />
            </View>
            <Button
              loading={sending}
              disabled={draft.trim() === ''}
              onPress={() => void send({ body: draft.trim() })}
              testID="message-send"
            >
              Send
            </Button>
          </View>
        </>
      )}
    </Screen>
  );
}

/**
 * A dedupe token for one composed message.
 *
 * `randomUUID` is not available in Hermes, and `Crypto.randomUUID` would mean
 * pulling in `expo-crypto` for a value that needs to be *unique*, not
 * unguessable: it never leaves the conversation and the server uses it only to
 * recognise a retry. Time plus randomness is the right amount of machinery.
 */
function newClientToken(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function Bubble({ message, mine }: { message: Message; mine: boolean }) {
  const theme = useTheme();

  if (message.deletedAt !== null) {
    return (
      <Text
        style={{
          ...theme.type.caption,
          color: theme.colors.foregroundSubtle,
          alignSelf: mine ? 'flex-end' : 'flex-start',
        }}
      >
        Message deleted
      </Text>
    );
  }

  return (
    <View
      accessibilityRole="text"
      style={{
        alignSelf: mine ? 'flex-end' : 'flex-start',
        maxWidth: '80%',
        gap: theme.space[2],
        padding: theme.space[3],
        borderRadius: theme.radius.card,
        backgroundColor: mine ? theme.colors.brandSoft : theme.colors.surface,
      }}
      testID={`message-${message.id}`}
    >
      {message.payload === null ? null : <ExtraBubble payload={message.payload} mine={mine} />}
      {message.body === '' ? null : (
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>{message.body}</Text>
      )}
    </View>
  );
}
