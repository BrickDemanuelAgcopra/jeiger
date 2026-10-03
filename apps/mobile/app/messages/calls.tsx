/**
 * Your calls (`SOC-3`, feature map §19 "Call"; TASK-104d — the web's
 * `/messages/calls`).
 *
 * Newest first, from `GET /me/calls`, each read from this person's side
 * (`callHistoryRows` over the contracts' `callHistoryEntryOf`): direction,
 * voice or video, and either how long it lasted or how it ended. A missed call
 * is in the danger colour — there is no push for one yet (PRD §12 q1058), so
 * this list is the missed-call record. A row opens its conversation.
 *
 * A literal route beside `[conversationId]`: Expo Router matches the static
 * segment first, so `/messages/calls` is this screen, never a thread.
 */

import { useCallback, useState } from 'react';
import { FlatList, Pressable, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import type { Call } from '@jeiger/contracts';
import { Button, Icon, useTheme } from '@jeiger/ui-native';

import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { callHistory, callerName } from '@/lib/api/calls';
import { describeError } from '@/lib/api/describe';
import { CALL_COPY } from '@/lib/call-copy';
import { appendCalls, callHistoryRows, counterpartIdsOf } from '@/lib/call-history';
import { myUserId } from '@/lib/session/me';

interface Shown {
  readonly viewerId: string;
  readonly calls: readonly Call[];
  readonly names: ReadonlyMap<string, string | null>;
  readonly nextCursor: string | null;
  /** The API refused a page (a stale cursor): said once, above the list. */
  readonly stale: boolean;
}

/** Names for the ids not already known. */
async function withNames(
  names: ReadonlyMap<string, string | null>,
  calls: readonly Call[],
  viewerId: string,
): Promise<ReadonlyMap<string, string | null>> {
  const missing = counterpartIdsOf(calls, viewerId).filter((id) => !names.has(id));
  const found = await Promise.all(missing.map(async (id) => [id, await callerName(id)] as const));
  return new Map([...names, ...found]);
}

export default function CallHistoryScreen() {
  const theme = useTheme();
  const [shown, setShown] = useState<Shown | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [more, setMore] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    try {
      const [viewerId, page] = await Promise.all([myUserId(), callHistory()]);
      const calls = page?.items ?? [];
      const id = viewerId ?? '';
      setShown({
        viewerId: id,
        calls,
        names: await withNames(new Map(), calls, id),
        nextCursor: page?.nextCursor ?? null,
        stale: page === null,
      });
      setError(null);
    } catch (caught) {
      setError(describeError(caught));
    }
  }, []);

  // Re-read on focus: a call that just ended belongs at the top.
  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const older = async (): Promise<void> => {
    if (shown?.nextCursor == null) return;
    setMore(true);
    try {
      const page = await callHistory({ cursor: shown.nextCursor });
      if (page === null) {
        setShown({ ...shown, nextCursor: null, stale: true });
        return;
      }
      const calls = appendCalls(shown.calls, page.items);
      setShown({
        ...shown,
        calls,
        names: await withNames(shown.names, page.items, shown.viewerId),
        nextCursor: page.nextCursor,
      });
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setMore(false);
    }
  };

  if (shown === null) {
    return (
      <Screen testID="call-history-screen">
        <ScreenHeader title={CALL_COPY.history.title} />
        {error === null ? <Loading /> : <ErrorState message={error} onRetry={() => void load()} />}
      </Screen>
    );
  }

  const rows = callHistoryRows(shown.calls, shown.viewerId, shown.names);

  return (
    <Screen insetBottom testID="call-history-screen">
      <ScreenHeader title={CALL_COPY.history.title} />
      {shown.stale ? (
        <Text
          accessibilityRole="alert"
          style={{
            ...theme.type.bodySm,
            color: theme.colors.danger,
            paddingHorizontal: theme.space[4],
          }}
        >
          {CALL_COPY.history.stale}
        </Text>
      ) : null}
      {error === null ? null : (
        <Text
          accessibilityRole="alert"
          style={{
            ...theme.type.bodySm,
            color: theme.colors.danger,
            paddingHorizontal: theme.space[4],
          }}
        >
          {error}
        </Text>
      )}
      <FlatList
        data={rows}
        keyExtractor={(row) => row.id}
        accessibilityLabel={CALL_COPY.history.openLabel}
        contentContainerStyle={{ padding: theme.space[4], gap: theme.space[2] }}
        ListEmptyComponent={
          <EmptyState
            icon="phone"
            title={CALL_COPY.history.empty}
            message={CALL_COPY.history.emptyHint}
            testID="call-history-empty"
          />
        }
        ListFooterComponent={
          shown.nextCursor === null ? null : (
            <Button
              variant="secondary"
              loading={more}
              onPress={() => void older()}
              testID="call-history-more"
            >
              {CALL_COPY.history.more}
            </Button>
          )
        }
        renderItem={({ item }) => {
          const tone = item.missed ? theme.colors.danger : theme.colors.foregroundMuted;
          return (
            <Pressable
              accessibilityRole="link"
              accessibilityLabel={`${item.name}, ${item.summary}. ${CALL_COPY.history.openThread(item.name)}`}
              onPress={() => router.push(`/messages/${item.conversationId}`)}
              testID={`call-row-${item.id}`}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: theme.space[3],
                padding: theme.space[3],
                borderRadius: theme.radius.card,
                borderWidth: 1,
                borderColor: theme.colors.border,
              }}
            >
              <Icon name={item.media === 'video' ? 'video' : 'phone'} size={20} color={tone} />
              <View style={{ flex: 1, gap: theme.space[1] }}>
                <Text
                  numberOfLines={1}
                  style={{ ...theme.type.label, color: theme.colors.foreground }}
                >
                  {item.name}
                </Text>
                <Text style={{ ...theme.type.caption, color: tone }}>{item.summary}</Text>
                <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                  {new Intl.DateTimeFormat(undefined, {
                    month: 'short',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: '2-digit',
                  }).format(new Date(item.startedAt))}
                </Text>
              </View>
            </Pressable>
          );
        }}
      />
    </Screen>
  );
}
