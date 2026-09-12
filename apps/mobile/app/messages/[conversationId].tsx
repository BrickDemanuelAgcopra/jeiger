/**
 * One conversation, over the WebSocket (`SOC-1`, `INB-1`).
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
 * ## The socket is joined per screen and left on unmount
 *
 * `join` enters the conversation's room; without it the socket is connected and
 * silent, which is the failure that looks like "messages arrive when I reopen
 * the app". `leave` on unmount keeps a user who has read fifty threads from
 * holding fifty rooms.
 *
 * ## The list is inverted, and that is not cosmetic
 *
 * `GET /conversations/:id/messages` is Cassandra-backed and newest-first (PDD
 * §5.1 puts messages in the high-write time series), so there is no offset and
 * no total. An inverted list means "load older" is the *end* of the list, which
 * is what `onEndReached` already means — and it starts scrolled to the newest
 * message without a programmatic jump.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import type { Message } from '@jeiger/contracts';
import { Badge, Button, Input, useTheme } from '@jeiger/ui-native';

import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { conversation, markConversationRead, messages, sendMessage } from '@/lib/api/social';
import { connectChat, type ChatConnection, type ChatHandlers } from '@/lib/chat-socket';
import { useSession } from '@/lib/session/use-session';

export default function ConversationScreen() {
  const theme = useTheme();
  const { conversationId } = useLocalSearchParams<{ conversationId: string }>();
  const { user } = useSession();

  const [title, setTitle] = useState('Conversation');
  const [items, setItems] = useState<readonly Message[]>([]);
  const [draft, setDraft] = useState('');
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [typingBy, setTypingBy] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const socket = useRef<ChatConnection | null>(null);
  const token = useRef<string>(newClientToken());

  const read = useCallback(async (): Promise<void> => {
    if (conversationId === undefined) return;

    try {
      const [meta, page] = await Promise.all([
        conversation(conversationId),
        messages(conversationId, { limit: 50 }),
      ]);
      setTitle(meta.title ?? 'Conversation');
      setItems(page.items);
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
  }, [conversationId]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- see above
    void read();
  }, [read]);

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
      },
      onTyping: (event) => {
        if (event.conversationId !== conversationId || event.userId === user?.id) return;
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
  }, [conversationId, user?.id]);

  const send = async (): Promise<void> => {
    if (conversationId === undefined || draft.trim() === '') return;
    setSending(true);

    try {
      /*
       * `clientToken` is this client's own dedupe token.
       *
       * `SendMessageInput`'s note: a message is not a payment or an invitation
       * so it carries no `Idempotency-Key`, but a client that retries after a
       * timeout would double-post. One token per composed message, regenerated
       * only when the box is cleared.
       */
      const message = await sendMessage(conversationId, {
        body: draft.trim(),
        clientToken: token.current,
      });
      token.current = newClientToken();
      setItems((previous) =>
        previous.some((entry) => entry.id === message.id) ? previous : [message, ...previous],
      );
      setDraft('');
    } catch (caught) {
      setError(describeError(caught));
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
        renderItem={({ item }) => <Bubble message={item} mine={item.senderId === user?.id} />}
        testID="message-list"
      />

      {typingBy === null ? null : (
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
          onPress={() => void send()}
          testID="message-send"
        >
          Send
        </Button>
      </View>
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
        padding: theme.space[3],
        borderRadius: theme.radius.card,
        backgroundColor: mine ? theme.colors.brandSoft : theme.colors.surface,
      }}
      testID={`message-${message.id}`}
    >
      <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>{message.body}</Text>
    </View>
  );
}
