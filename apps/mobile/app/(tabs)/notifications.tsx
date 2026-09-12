/**
 * The in-app inbox — `NOT-1`'s fourth channel.
 *
 * ## An inbox item is not deletable, and that is the product decision
 *
 * `/me/notifications` has three routes: list, mark one read, mark all read.
 * There is no delete, because an inbox item is the record of something the
 * product told the user — and "delete" on that is either a hidden read receipt
 * or a hole in a history somebody will later ask about. Retention removes read
 * items after `notification.inbox_retention_days`.
 *
 * ## The stored text is what the user was shown
 *
 * `title` and `body` are rendered at dispatch and stored, not re-rendered from
 * a template. So an administrator editing copy cannot rewrite what somebody was
 * already told, and an item whose template was later deleted still says what it
 * said.
 *
 * ## Tapping one opens the same destination a push would
 *
 * `linkApp` is the `jeiger://…` half of the one stored path (`buildDeepLinks`),
 * so the inbox row and the push notification for the same event land on the
 * same screen. That is the point of the item carrying both links rather than a
 * screen name.
 */

import { useCallback, useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { Link, router } from 'expo-router';
import type { InboxItem } from '@jeiger/contracts';
import { Badge, Button, useTheme } from '@jeiger/ui-native';

import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { inbox, markAllNotificationsRead, markNotificationRead } from '@/lib/api/social';
import { connectNotifications } from '@/lib/chat-socket';
import { pathFromDeepLink } from '@/lib/deep-links';

export default function NotificationsScreen() {
  const theme = useTheme();
  const [items, setItems] = useState<readonly InboxItem[]>([]);
  const [unread, setUnread] = useState(0);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    try {
      const page = await inbox();
      setItems(page.items);
      setUnread(page.unread);
      setPhase('ready');
    } catch (caught) {
      setError(describeError(caught));
      setPhase('failed');
    }
  }, []);

  /*
   * `set-state-in-effect` is disabled here, and for the same reason every time
   * it appears in this app: **this is the fetch-on-mount pattern**, and the
   * rule's suggested alternatives do not apply to it. The value cannot be
   * derived during render (it comes from the network), it cannot be state's
   * initial value (there is none yet), and there is no earlier event to update
   * it from — opening the screen *is* the event.
   *
   * The rule is right about what it is actually warning against: a cascading
   * render from state that could have been computed. What would silence it
   * properly is a data-fetching library, which this app deliberately does not
   * have (`api/client.ts` explains why there is no cache here). So the rule
   * stays on for the rest of the file, and each fetch says so.
   */
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- see above
    void read();
  }, [read]);

  // The socket is the nudge, the list is the truth: a frame says "re-read it",
  // and a missed frame costs a stale list until the next pull rather than a
  // lost notification.
  useEffect(() => {
    let cancelled = false;
    let disconnect: (() => void) | undefined;

    const subscribe = async (): Promise<void> => {
      const close = await connectNotifications(() => void read());
      if (cancelled) close();
      else disconnect = close;
    };

    void subscribe();

    return () => {
      cancelled = true;
      disconnect?.();
    };
  }, [read]);

  const open = async (item: InboxItem): Promise<void> => {
    // Marked read before navigating, and optimistically: a tap that waits on a
    // round trip before moving feels broken, and the worst case is a badge
    // that is one too high until the next read.
    setItems((previous) =>
      previous.map((entry) =>
        entry.id === item.id ? { ...entry, readAt: new Date().toISOString() } : entry,
      ),
    );
    setUnread((previous) => Math.max(0, previous - (item.readAt === null ? 1 : 0)));
    void markNotificationRead(item.id).catch(() => undefined);

    const path = item.linkApp === null ? null : pathFromDeepLink(item.linkApp);
    if (path !== null) router.push(path as never);
  };

  const header = (
    <ScreenHeader
      title="Activity"
      {...(unread > 0 ? { subtitle: `${String(unread)} unread` } : {})}
      right={
        unread > 0 ? (
          <Button
            variant="ghost"
            size="sm"
            onPress={() => {
              setItems((previous) =>
                previous.map((entry) => ({
                  ...entry,
                  readAt: entry.readAt ?? new Date().toISOString(),
                })),
              );
              setUnread(0);
              void markAllNotificationsRead().catch(() => void read());
            }}
            testID="mark-all-read"
          >
            Mark all read
          </Button>
        ) : undefined
      }
    />
  );

  if (phase === 'loading') {
    return (
      <Screen testID="notifications-screen">
        {header}
        <Loading />
      </Screen>
    );
  }

  if (phase === 'failed') {
    return (
      <Screen testID="notifications-screen">
        {header}
        <ErrorState
          message={error ?? 'Could not load your activity.'}
          onRetry={() => void read()}
        />
      </Screen>
    );
  }

  return (
    <Screen testID="notifications-screen">
      {header}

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
        contentContainerStyle={{ paddingBottom: theme.space[8] }}
        testID="inbox-list"
      >
        {items.length === 0 ? (
          <EmptyState
            icon="bell"
            title="Nothing yet"
            message="Invitations, replies and game reminders land here."
            action={
              <Link href="/settings/notifications" asChild>
                <Button variant="secondary" size="sm">
                  Notification settings
                </Button>
              </Link>
            }
            testID="inbox-empty"
          />
        ) : (
          items.map((item) => (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={`${item.title}. ${item.body}`}
              onPress={() => void open(item)}
              style={({ pressed }) => ({
                paddingHorizontal: theme.space[4],
                paddingVertical: theme.space[3],
                gap: theme.space[1],
                borderBottomWidth: 1,
                borderBottomColor: theme.colors.border,
                backgroundColor: pressed ? theme.colors.surfaceMuted : 'transparent',
              })}
              testID={`inbox-item-${item.id}`}
            >
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: theme.space[2],
                }}
              >
                {/*
                  Unread is a labelled badge rather than bold text: bold is the
                  title's own weight, so a second use of it reads as emphasis
                  and a screen reader hears nothing at all. The row's own
                  `accessibilityLabel` carries the title and body; the badge's
                  visible "New" is what announces the state.
                */}
                {item.readAt === null ? (
                  <Badge tone="ember" dot size="sm">
                    New
                  </Badge>
                ) : null}
                <Text style={{ ...theme.type.title, color: theme.colors.foreground, flex: 1 }}>
                  {item.title}
                </Text>
              </View>
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                {item.body}
              </Text>
            </Pressable>
          ))
        )}
      </ScrollView>
    </Screen>
  );
}
