/**
 * One business thread — `/b/:businessId/inbox/:conversationId` (TASK-310 ·
 * `INB-1`, `BIZ-14`): what a message alert opens.
 *
 * The consumer's thread screen's rules, for its reasons: a reply is a POST and
 * the socket only listens; the response is inserted, never an optimistic copy;
 * one client token per composed attempt.
 *
 * A reply may start as an AI draft (TASK-333 · `INB-2`, `AI-1`): asked for by
 * a press, put in the box below anything already typed, and never sent by
 * anything but Send.
 *
 * ## The header is read first
 *
 * It adds the business's current team to the thread, and the messages answer
 * participants only — a colleague who joined yesterday would otherwise be
 * refused the thread their alert opened.
 *
 * ## Which side a message is on is the thread's, not the reader's
 *
 * A colleague's reply is the business's, so the sides follow the participant
 * `role`, not "did I send it".
 *
 * ## What is decided elsewhere
 *
 * A venue request has its own screen here (TASK-311), for whoever runs the
 * booking book. A quote, a tournament's request, and a venue request somebody
 * may only read are the dashboard's, so the thread links there.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import {
  ASSIGNABLE_BUSINESS_THREAD_STATUSES,
  BUSINESS_THREAD_SUBJECT_TYPES,
  REVIEW_REFUSAL_CODES,
  dashboardPath,
  reviewRefusalMessage,
  type Conversation,
  type Message,
} from '@jeiger/contracts';
import { Badge, Button, GlassSurface, Input, useTheme } from '@jeiger/ui-native';

import { BusinessFrame } from '@/components/business/BusinessFrame';
import { ReplyDraft } from '@/components/business/ReplyDraft';
import { MessageBubble } from '@/components/messaging/MessageBubble';
import { Chip } from '@/components/restaurant/parts';
import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import {
  businessThread,
  setThreadStatus,
  type AssignableThreadStatus,
} from '@/lib/api/business-desk';
import { draftThreadReply } from '@/lib/api/business-drafts';
import { describeError } from '@/lib/api/describe';
import { refusalOf } from '@/lib/api/refusal';
import { markConversationRead, messages, sendMessage } from '@/lib/api/social';
import { THREAD_DRAFT_WORDS } from '@/lib/business/draft-copy';
import { THREAD_STATUS_LABELS, mayHere, threadSubjectLabel } from '@/lib/business/sections';
import { connectChat, type ChatConnection } from '@/lib/chat-socket';
import { newClientToken } from '@/lib/client-token';
import { dashboardUrl, openOnSite } from '@/lib/for-business';

export default function BusinessThreadScreen() {
  const { businessId, conversationId } = useLocalSearchParams<{
    businessId: string;
    conversationId: string;
  }>();
  return (
    <BusinessFrame
      businessId={businessId}
      path={dashboardPath(businessId, 'inbox', conversationId)}
      title="Message"
      permission="permission.inbox.manage"
    >
      {(business) => (
        <Thread
          key={conversationId}
          businessId={business.id}
          conversationId={conversationId}
          runsBookings={mayHere(business, 'permission.reservation.manage')}
        />
      )}
    </BusinessFrame>
  );
}

type Phase =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'ready'; readonly thread: Conversation };

function Thread({
  businessId,
  conversationId,
  runsBookings,
}: {
  readonly businessId: string;
  readonly conversationId: string;
  readonly runsBookings: boolean;
}) {
  const theme = useTheme();
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [items, setItems] = useState<readonly Message[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [moving, setMoving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  // Review Before You Send: these words were warned about and may be sent anyway.
  const [warned, setWarned] = useState(false);
  const token = useRef(newClientToken());

  const read = useCallback(async (): Promise<void> => {
    try {
      // In turn, not together: see the header.
      const thread = await businessThread(businessId, conversationId);
      const page = await messages(conversationId, { limit: 50 });
      setItems(page.items);
      setPhase({ kind: 'ready', thread });
      const newest = page.items[0];
      if (newest !== undefined) {
        await markConversationRead(conversationId, newest.sentAt).catch(() => undefined);
      }
    } catch (caught) {
      setPhase({ kind: 'failed', message: describeError(caught) });
    }
  }, [businessId, conversationId]);

  /** The platform moves the status itself (`replied`), so it is read, not guessed. */
  const readHeader = useCallback(async (): Promise<void> => {
    try {
      const thread = await businessThread(businessId, conversationId);
      setPhase({ kind: 'ready', thread });
    } catch {
      // What is drawn stands; the next read will say.
    }
  }, [businessId, conversationId]);

  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- the first read on mount
    void read();
  }, [read]);

  const insert = useCallback((message: Message): void => {
    setItems((previous) =>
      previous.some((entry) => entry.id === message.id) ? previous : [message, ...previous],
    );
  }, []);

  // Joined once the header has made this account a participant.
  const ready = phase.kind === 'ready';
  useEffect(() => {
    if (!ready) return undefined;
    let cancelled = false;
    let connection: ChatConnection | null = null;

    const subscribe = async (): Promise<void> => {
      const opened = await connectChat({
        onConnectionChange: setConnected,
        onMessage: (message) => {
          if (message.conversationId !== conversationId) return;
          insert(message);
          void markConversationRead(conversationId, message.sentAt).catch(() => undefined);
          void readHeader();
        },
        onTyping: () => undefined,
      });
      if (cancelled) {
        opened.close();
        return;
      }
      connection = opened;
      opened.join(conversationId);
    };
    void subscribe();

    return () => {
      cancelled = true;
      connection?.leave(conversationId);
      connection?.close();
    };
  }, [ready, conversationId, insert, readHeader]);

  /** `acknowledged` resends the same words and token after a review warning. */
  const send = async (acknowledged = false): Promise<void> => {
    setSending(true);
    setProblem(null);
    try {
      const message = await sendMessage(conversationId, {
        body: draft.trim(),
        clientToken: token.current,
        ...(acknowledged ? { reviewAcknowledged: true } : {}),
      });
      token.current = newClientToken();
      insert(message);
      setDraft('');
      setWarned(false);
      void readHeader();
    } catch (caught) {
      const refusal = refusalOf(caught, 'That reply could not be sent.');
      setWarned(refusal.code === REVIEW_REFUSAL_CODES.warn);
      setProblem(
        refusal.code === REVIEW_REFUSAL_CODES.warn
          ? reviewRefusalMessage('warn')
          : refusal.code === REVIEW_REFUSAL_CODES.require_edit
            ? reviewRefusalMessage('require_edit')
            : refusal.code === REVIEW_REFUSAL_CODES.block
              ? reviewRefusalMessage('block')
              : refusal.message,
      );
    } finally {
      setSending(false);
    }
  };

  const move = async (status: AssignableThreadStatus): Promise<void> => {
    setMoving(true);
    setProblem(null);
    setWarned(false);
    try {
      setPhase({
        kind: 'ready',
        thread: await setThreadStatus(businessId, conversationId, status),
      });
    } catch (caught) {
      setProblem(refusalOf(caught, 'The status could not be changed.').message);
    } finally {
      setMoving(false);
    }
  };

  if (phase.kind !== 'ready') {
    return (
      <Screen testID="business-thread">
        <ScreenHeader title="Message" />
        {phase.kind === 'loading' ? (
          <Loading />
        ) : (
          <ErrorState message={phase.message} onRetry={() => void read()} />
        )}
      </Screen>
    );
  }

  const { thread } = phase;
  const status = thread.status ?? 'new';
  const elsewhere = decidedElsewhere(businessId, thread, runsBookings);
  const ours = new Set(
    thread.participants.filter((one) => one.role === 'business').map((one) => one.userId),
  );

  return (
    <Screen insetBottom testID="business-thread">
      <ScreenHeader
        title={thread.title ?? threadSubjectLabel(thread.subjectType)}
        right={
          connected ? undefined : (
            <Badge tone="warning" size="sm" testID="chat-offline">
              Reconnecting
            </Badge>
          )
        }
      />

      <View
        style={{
          paddingHorizontal: theme.space[3],
          paddingBottom: theme.space[2],
          gap: theme.space[2],
        }}
      >
        <View
          accessibilityLabel={`Status: ${THREAD_STATUS_LABELS[status]}`}
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: theme.space[2],
          }}
        >
          {status === 'replied' ? (
            <Badge size="sm" testID="thread-replied">
              {THREAD_STATUS_LABELS.replied}
            </Badge>
          ) : null}
          {ASSIGNABLE_BUSINESS_THREAD_STATUSES.map((value) => (
            <Chip
              key={value}
              label={THREAD_STATUS_LABELS[value]}
              selected={status === value}
              onPress={() => {
                if (!moving && status !== value) void move(value);
              }}
              accessibilityLabel={`Mark as ${THREAD_STATUS_LABELS[value]}`}
              testID={`thread-status-${value}`}
            />
          ))}
        </View>

        {thread.aiSummary === null ? null : (
          <GlassSurface padding={theme.space[3]}>
            <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
              What they asked for
            </Text>
            <Text
              style={{ ...theme.type.bodySm, color: theme.colors.foreground }}
              testID="lead-ai-summary"
            >
              {thread.aiSummary}
            </Text>
            <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
              Summarised by AI. Read the messages before you quote.
            </Text>
          </GlassSurface>
        )}

        {thread.subjectType === BUSINESS_THREAD_SUBJECT_TYPES.themeNotice ? (
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
            One of your products is the theme of an event. There is nothing to accept or decline.
          </Text>
        ) : null}

        {elsewhere === null ? null : (
          <Button
            size="sm"
            variant="secondary"
            accessibilityLabel={
              elsewhere.native ? elsewhere.label : `${elsewhere.label}, opens in the browser`
            }
            onPress={() =>
              elsewhere.native
                ? router.push(elsewhere.path as never)
                : void openOnSite(dashboardUrl(elsewhere.path))
            }
            testID={elsewhere.native ? 'thread-booking' : 'thread-dashboard'}
          >
            {elsewhere.label}
          </Button>
        )}
      </View>

      <FlatList
        data={items}
        // Newest first from the API, drawn bottom-up.
        inverted
        style={{ flex: 1 }}
        keyExtractor={(message) => message.id}
        contentContainerStyle={{ paddingHorizontal: theme.space[4], gap: theme.space[2] }}
        ListEmptyComponent={<EmptyState icon="message-circle" title="No messages yet" />}
        renderItem={({ item }) => (
          <MessageBubble message={item} mine={item.senderId !== null && ours.has(item.senderId)} />
        )}
        testID="business-thread-messages"
      />

      {problem === null ? null : (
        <View
          accessibilityRole="alert"
          style={{ paddingHorizontal: theme.space[4], gap: theme.space[2] }}
          testID="thread-problem"
        >
          <Text style={{ ...theme.type.caption, color: theme.colors.danger }}>{problem}</Text>
          {warned ? (
            <Button
              size="sm"
              variant="outline"
              loading={sending}
              onPress={() => void send(true)}
              testID="thread-send-anyway"
            >
              Send anyway
            </Button>
          ) : null}
        </View>
      )}

      {/* TASK-333: a draft fills the box below; only Send sends anything. */}
      <View style={{ paddingHorizontal: theme.space[4], paddingTop: theme.space[2] }}>
        <ReplyDraft
          ask={() => draftThreadReply(businessId, conversationId)}
          current={draft}
          onDraft={(text) => {
            setDraft(text);
            // New words are a new attempt: a warning was about the old ones.
            setWarned(false);
            setProblem(null);
          }}
          words={THREAD_DRAFT_WORDS}
          disabled={sending}
          testID="thread-draft"
        />
      </View>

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
              if (warned) {
                setWarned(false);
                setProblem(null);
              }
            }}
            placeholder="Reply"
            accessibilityLabel="Reply"
            multiline
            testID="thread-reply"
          />
        </View>
        <Button
          loading={sending}
          disabled={draft.trim() === ''}
          onPress={() => void send()}
          testID="thread-send"
        >
          Send
        </Button>
      </View>
    </Screen>
  );
}

/** Where what this thread asks for is answered, or `null` for a plain message. */
function decidedElsewhere(
  businessId: string,
  thread: Conversation,
  runsBookings: boolean,
): { readonly label: string; readonly path: string; readonly native: boolean } | null {
  switch (thread.subjectType) {
    case BUSINESS_THREAD_SUBJECT_TYPES.serviceLead:
      return thread.subjectId === null
        ? null
        : {
            label: 'Send a quote',
            path: dashboardPath(businessId, 'quotes', thread.subjectId),
            native: false,
          };
    case BUSINESS_THREAD_SUBJECT_TYPES.venueBooking:
      return runsBookings && thread.subjectId !== null
        ? {
            label: 'Open the request',
            path: dashboardPath(businessId, 'bookings', thread.subjectId),
            native: true,
          }
        : {
            label: 'See the request',
            path: dashboardPath(businessId, 'inbox', thread.id),
            native: false,
          };
    case BUSINESS_THREAD_SUBJECT_TYPES.tournamentHold:
      return {
        label: 'Accept or decline',
        path: dashboardPath(businessId, 'inbox', thread.id),
        native: false,
      };
    default:
      return null;
  }
}
