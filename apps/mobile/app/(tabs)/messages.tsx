/**
 * The conversation list (`SOC-1`, `INB-1`).
 *
 * Deliberately thin: a conversation's own screen is where the socket is joined
 * and the messages are read. This list is the durable index, refreshed on focus
 * and on a notification nudge, because a socket per row would be one connection
 * per conversation for a screen that shows a preview.
 */

import { useCallback, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import type { Conversation } from '@jeiger/contracts';
import { Avatar, Badge, Button, useTheme } from '@jeiger/ui-native';

import { useCalls } from '@/components/calls/CallProvider';
import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { CALL_COPY } from '@/lib/call-copy';
import { describeError } from '@/lib/api/describe';
import { conversations } from '@/lib/api/social';

export default function MessagesScreen() {
  const theme = useTheme();
  const [threads, setThreads] = useState<readonly Conversation[]>([]);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    try {
      setThreads(await conversations());
      setPhase('ready');
    } catch (caught) {
      setError(describeError(caught));
      setPhase('failed');
    }
  }, []);

  /*
   * Re-read on focus, not only on mount.
   *
   * Coming back from a thread should show the preview the user just sent, and
   * the thread screen has no way to reach into this list. `useFocusEffect` is
   * the navigator's own hook for it.
   */
  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  if (phase === 'loading') {
    return (
      <Screen testID="messages-screen">
        <ScreenHeader title="Messages" />
        <Loading />
      </Screen>
    );
  }

  if (phase === 'failed') {
    return (
      <Screen testID="messages-screen">
        <ScreenHeader title="Messages" />
        <ErrorState
          message={error ?? 'Could not load your messages.'}
          onRetry={() => void read()}
        />
      </Screen>
    );
  }

  return (
    <Screen testID="messages-screen">
      <ScreenHeader title="Messages" right={<CallHistoryLink />} />

      <ScrollView
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void read().finally(() => setRefreshing(false));
            }}
          />
        }
        testID="conversation-list"
      >
        {threads.length === 0 ? (
          <EmptyState
            icon="message-circle"
            title="No conversations"
            message="Messages from friends and businesses appear here."
            testID="messages-empty"
          />
        ) : (
          threads.map((thread) => (
            <Pressable
              key={thread.id}
              accessibilityRole="button"
              accessibilityLabel={thread.title ?? 'Conversation'}
              onPress={() => router.push(`/messages/${thread.id}`)}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: theme.space[3],
                paddingHorizontal: theme.space[4],
                paddingVertical: theme.space[3],
                borderBottomWidth: 1,
                borderBottomColor: theme.colors.border,
                backgroundColor: pressed ? theme.colors.surfaceMuted : 'transparent',
              })}
              testID={`conversation-${thread.id}`}
            >
              <Avatar name={thread.title ?? 'Conversation'} size="md" />
              <View style={{ flex: 1, gap: theme.space[1] }}>
                <Text style={{ ...theme.type.title, color: theme.colors.foreground }}>
                  {thread.title ?? 'Conversation'}
                </Text>
                {/*
                  The count, not a preview: `Conversation` carries
                  `messageCount` and `lastMessageAt` and deliberately not the
                  last message's text, because a preview of a message the caller
                  may not be allowed to see would be a leak the thread screen's
                  own permission check never gets to make.
                */}
                <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                  {thread.messageCount === 0
                    ? 'No messages yet'
                    : `${String(thread.messageCount)} message${thread.messageCount === 1 ? '' : 's'}`}
                </Text>
              </View>
              {thread.unreadCount > 0 ? (
                <Badge tone="ember" mono size="sm">
                  {String(thread.unreadCount)}
                </Badge>
              ) : null}
            </Pressable>
          ))
        )}
      </ScrollView>
    </Screen>
  );
}

/**
 * The call history (TASK-104d · `SOC-3`), offered where calling is open here —
 * the provider is mounted exactly then — as the web's Messages page offers it.
 * The history screen answers either way.
 */
function CallHistoryLink() {
  const calls = useCalls();
  if (calls === null) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      accessibilityLabel={CALL_COPY.history.openLabel}
      onPress={() => router.push('/messages/calls')}
      testID="open-call-history"
    >
      {CALL_COPY.history.open}
    </Button>
  );
}
