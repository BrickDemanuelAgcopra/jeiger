/**
 * A broadcast somebody was sent — `/broadcasts/:broadcastId` (`NOT-1`,
 * `SOC-4`; P88g, the phone twin of P88d's web page).
 *
 * This path **is** the notification's deep link: the seeded copy writes
 * `BROADCAST_DEEP_LINK_TEMPLATE`, a push carries it as `data.deepLink`, and
 * `lib/push/handlers.ts` plus Expo Router land it here with no mapping of
 * their own — `test/talk-and-broadcasts.test.tsx` holds this file to the
 * template, so moving it breaks a test rather than every push.
 *
 * What the sender is called is what the API sent (`senderName`): a broadcast
 * about an official event already arrives as "JEIGER Community" (P88f, q703),
 * and a phone that looked anybody up would be the one surface that could name
 * the staff member who pressed Send.
 *
 * The body is plain text an organizer typed, drawn in a `<Text>` (never HTML)
 * with its line breaks kept. A 404 covers both "does not exist" and "was not
 * sent to you", and the screen says neither.
 */

import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { broadcastPath, broadcastSubjectPath, type ReceivedBroadcast } from '@jeiger/contracts';
import { Button, GlassSurface, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { receivedBroadcast } from '@/lib/api/broadcasts';
import { ApiError } from '@/lib/api/client';
import { describeError } from '@/lib/api/describe';

type Loaded =
  | { readonly kind: 'loading' }
  | { readonly kind: 'found'; readonly broadcast: ReceivedBroadcast }
  | { readonly kind: 'missing' }
  | { readonly kind: 'signedOut' }
  | { readonly kind: 'failed'; readonly message: string };

export default function ReceivedBroadcastScreen() {
  const theme = useTheme();
  const { broadcastId } = useLocalSearchParams<{ broadcastId: string }>();
  const [state, setState] = useState<Loaded>({ kind: 'loading' });

  const read = useCallback(async (): Promise<void> => {
    try {
      const found = await receivedBroadcast(broadcastId);
      setState(found === null ? { kind: 'missing' } : { kind: 'found', broadcast: found });
    } catch (caught) {
      setState(
        caught instanceof ApiError && caught.isUnauthorized
          ? { kind: 'signedOut' }
          : { kind: 'failed', message: describeError(caught) },
      );
    }
  }, [broadcastId]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  if (state.kind !== 'found') {
    return (
      <Screen testID="broadcast-screen">
        <ScreenHeader title="Broadcast" />
        {state.kind === 'loading' ? (
          <Loading />
        ) : state.kind === 'signedOut' ? (
          <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[3] }}>
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              Sign in to read this broadcast.
            </Text>
            <Button
              onPress={() =>
                router.push(
                  `/(auth)/login?next=${encodeURIComponent(broadcastPath(broadcastId))}` as never,
                )
              }
              testID="broadcast-sign-in"
            >
              Sign in
            </Button>
          </View>
        ) : (
          <ErrorState
            message={
              state.kind === 'missing'
                ? 'This broadcast could not be found, or it was not sent to you.'
                : state.message
            }
            onRetry={() => void read()}
          />
        )}
      </Screen>
    );
  }

  const { broadcast } = state;
  const event = broadcast.subjectType === 'event';
  const subjectPath = broadcastSubjectPath(broadcast);

  return (
    <Screen scroll insetBottom testID="broadcast-screen">
      <ScreenHeader
        title={broadcast.title}
        subtitle={event ? `About ${broadcast.subjectName}` : `From ${broadcast.subjectName}`}
      />
      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
        <Text
          testID="broadcast-from"
          style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
        >
          {`${broadcast.senderName} · ${new Date(broadcast.sentAt).toLocaleString()}`}
        </Text>
        <GlassSurface testID="broadcast-text">
          <Text selectable style={{ ...theme.type.body, color: theme.colors.foreground }}>
            {broadcast.body}
          </Text>
        </GlassSurface>
        {subjectPath === null ? null : (
          <Button
            variant="secondary"
            onPress={() => router.push(subjectPath as never)}
            testID="broadcast-subject-link"
          >
            {`Open ${broadcast.subjectName}`}
          </Button>
        )}
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          You received this because you are part of this group, event or network.
        </Text>
      </View>
    </Screen>
  );
}
