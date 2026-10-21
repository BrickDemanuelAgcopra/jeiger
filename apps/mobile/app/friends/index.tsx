/**
 * Friends, requests and nearby (`SOC-1`).
 *
 * ## A friendship is one row with a state, not two
 *
 * `GET /friends/requests` returns the same `Friend` shape as `GET /friends`,
 * distinguished by `state` and `requestedBy`. So "incoming" is a request
 * somebody *else* made, and that is a comparison against the signed-in id
 * rather than two endpoints — which is why the accept button appears on some
 * rows and not others.
 *
 * ## `contributors` is why the activity feed can be honestly empty
 *
 * `FriendActivityListResponse` carries it, with its own note: *"empty means the
 * feed is empty by construction rather than because these friends have been
 * quiet"*. Phase 1 has no module contributing activity yet, so the screen says
 * the first thing rather than the second — telling a user their friends have
 * been quiet when nothing can report activity at all would be a lie.
 */

import { useCallback, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import type { Friend } from '@jeiger/contracts';
import { Avatar, Badge, Button, Card, Tabs, useTheme } from '@jeiger/ui-native';

import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import {
  acceptFriend,
  declineFriend,
  friendActivity,
  friendRequests,
  friends,
  removeFriend,
} from '@/lib/api/social';
import { useSession } from '@/lib/session/use-session';

type Section = 'friends' | 'requests' | 'activity';

export default function FriendsScreen() {
  const theme = useTheme();
  const { user } = useSession();
  const [section, setSection] = useState<Section>('friends');

  const [accepted, setAccepted] = useState<readonly Friend[]>([]);
  const [pending, setPending] = useState<readonly Friend[]>([]);
  const [contributors, setContributors] = useState<readonly string[]>([]);
  const [activityCount, setActivityCount] = useState(0);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    try {
      const [list, requests, activity] = await Promise.all([
        friends(),
        friendRequests(),
        friendActivity().catch(() => ({ items: [], contributors: [] })),
      ]);
      setAccepted(list.items);
      setPending(requests.items);
      setContributors(activity.contributors);
      setActivityCount(activity.items.length);
      setPhase('ready');
    } catch (caught) {
      setError(describeError(caught));
      setPhase('failed');
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  if (phase === 'loading') {
    return (
      <Screen testID="friends-screen">
        <ScreenHeader title="Friends" />
        <Loading />
      </Screen>
    );
  }

  if (phase === 'failed') {
    return (
      <Screen testID="friends-screen">
        <ScreenHeader title="Friends" />
        <ErrorState message={error ?? 'Could not load your friends.'} onRetry={() => void read()} />
      </Screen>
    );
  }

  return (
    <Screen testID="friends-screen">
      <ScreenHeader title="Friends" />

      <View style={{ paddingHorizontal: theme.space[4] }}>
        <Tabs
          label="Friends sections"
          items={[
            { id: 'friends', label: 'Friends', count: accepted.length },
            { id: 'requests', label: 'Requests', count: pending.length },
            { id: 'activity', label: 'Activity' },
          ]}
          value={section}
          onChange={setSection}
          testID="friends-tabs"
        />
      </View>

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
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingVertical: theme.space[3],
          gap: theme.space[3],
        }}
        testID={`friends-${section}`}
      >
        {section === 'friends' ? (
          accepted.length === 0 ? (
            <EmptyState icon="users" title="No friends yet" testID="friends-empty" />
          ) : (
            accepted.map((friend) => (
              <FriendRow
                key={friend.userId}
                friend={friend}
                action={
                  <Button
                    variant="ghost"
                    size="sm"
                    onPress={() => void removeFriend(friend.userId).then(read)}
                    testID={`remove-${friend.userId}`}
                  >
                    Remove
                  </Button>
                }
              />
            ))
          )
        ) : null}

        {section === 'requests' ? (
          pending.length === 0 ? (
            <EmptyState icon="users" title="No requests" testID="requests-empty" />
          ) : (
            pending.map((friend) => {
              // Incoming means somebody else asked. Outgoing rows get no
              // accept button, because accepting your own request is not a
              // thing and offering it would be a 400 waiting to happen.
              const incoming = friend.requestedBy !== user?.id;

              return (
                <FriendRow
                  key={friend.userId}
                  friend={friend}
                  action={
                    incoming ? (
                      <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
                        <Button
                          size="sm"
                          onPress={() => void acceptFriend(friend.userId).then(read)}
                          testID={`accept-${friend.userId}`}
                        >
                          Accept
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onPress={() => void declineFriend(friend.userId).then(read)}
                          testID={`decline-${friend.userId}`}
                        >
                          Decline
                        </Button>
                      </View>
                    ) : (
                      <Badge size="sm" mono>
                        Sent
                      </Badge>
                    )
                  }
                />
              );
            })
          )
        ) : null}

        {section === 'activity' ? (
          <EmptyState
            icon="sparkles"
            title={contributors.length === 0 ? 'Nothing reports activity yet' : 'Quiet so far'}
            message={
              contributors.length === 0
                ? // The honest version: no module contributes friend activity in
                  // Phase 1, so this is empty by construction.
                  'Friend activity arrives with events and groups.'
                : `${String(activityCount)} recent updates.`
            }
            testID="activity-empty"
          />
        ) : null}
      </ScrollView>
    </Screen>
  );
}

/**
 * One row.
 *
 * The name is the account id, because `Friend` carries `userId` and no display
 * name — `social` does not read `profiles`, which is the module rule working.
 * Resolving twenty names would be twenty requests; a batch endpoint is the fix
 * and is recorded in PRD §12, alongside the same gap on the collections screen.
 */
/**
 * One person, and the way into their profile.
 *
 * `Friend` carries an account id and no name (`FriendSchema`), which is why
 * the row reads as an id: the name lives on `GET /profiles/:userId`, and a
 * batch read of it does not exist. Tapping opens that profile, which is where
 * the name, the badges and P84f's gift ideas are — so the list stays one
 * request and the screen behind it answers the question the row cannot.
 */
function FriendRow({ friend, action }: { friend: Friend; action: React.ReactNode }) {
  const theme = useTheme();

  return (
    <Card variant="glass" testID={`friend-${friend.userId}`}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[3] }}>
        <Avatar name={friend.userId} size="sm" />
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={`Open the profile of ${friend.userId}`}
          onPress={() => router.push(`/u/${encodeURIComponent(friend.userId)}` as never)}
          style={{ flex: 1 }}
          testID={`open-${friend.userId}`}
        >
          <Text
            numberOfLines={1}
            style={{ ...theme.type.mono, color: theme.colors.foregroundMuted }}
          >
            {friend.userId}
          </Text>
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
            {friend.state}
          </Text>
        </Pressable>
        {action}
      </View>
    </Card>
  );
}
