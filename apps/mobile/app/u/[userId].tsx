/**
 * `/u/:userId` — somebody else's profile (`PROF-1`, `PROF-5`, feature map §2;
 * the web twin is `apps/web`'s `(consumer)/u/[userId]/page.tsx`).
 *
 * The phone has had no screen for another person's profile: the friends list
 * showed account ids and nothing opened. P84f needed one, because feature map
 * §33 says gift ideas are "a button on somebody else's profile and never on
 * your own" — and a surface with nowhere to live is a surface nobody sees.
 *
 * ## It is the public rendering, not a second one
 *
 * `GET /profiles/:userId` answers the same shape `GET /me/profile/preview`
 * does, because the preview *is* this route run against the owner's own id.
 * `viewerRelation` is echoed so a client can tell the two apart — which is the
 * whole of the "not on your own profile" rule below.
 *
 * ## Absent, blocked, deleted and restricted are one answer
 *
 * The API gives 404 for all four deliberately: telling them apart would
 * confirm the account exists. So does this screen.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import type { ProfilePreview, TournamentRatingsResponse } from '@jeiger/contracts';
import { Avatar, Badge, GlassSurface, useTheme } from '@jeiger/ui-native';

import { GiftIdeas } from '@/components/gifts/GiftIdeas';
import { RecommendPanel } from '@/components/profile/RecommendPanel';
import { JeigerRating } from '@/components/tournaments/JeigerRating';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { publicProfile } from '@/lib/api/profile';
import { tournamentRatings } from '@/lib/api/tournament-ratings';

const NO_NAME = 'This person has not set a name';

export default function PublicProfileScreen() {
  const theme = useTheme();
  const { userId } = useLocalSearchParams<{ userId: string }>();

  const [profile, setProfile] = useState<ProfilePreview | null>(null);
  // TASK-248d (q1453): JEIGER's own rating; `null` leaves the section out.
  const [ratings, setRatings] = useState<TournamentRatingsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    if (userId === undefined) return;
    try {
      const [seen, rated] = await Promise.all([publicProfile(userId), tournamentRatings(userId)]);
      setProfile(seen);
      setRatings(rated);
      setError(null);
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setLoaded(true);
    }
  }, [userId]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  if (!loaded) {
    return (
      <Screen testID="public-profile-screen">
        <ScreenHeader title="Profile" />
        <Loading />
      </Screen>
    );
  }

  if (profile === null) {
    return (
      <Screen testID="public-profile-screen">
        <ScreenHeader title="Profile" />
        <ErrorState
          message={error ?? 'That profile could not be found.'}
          onRetry={() => void read()}
        />
      </Screen>
    );
  }

  const name = profile.displayName ?? NO_NAME;

  return (
    <Screen testID="public-profile-screen">
      <ScreenHeader title="Profile" />

      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[10],
          gap: theme.space[4],
        }}
      >
        <GlassSurface>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[3] }}>
            <Avatar
              name={name}
              size="lg"
              verified={profile.badges.some((badge) => badge.badgeKey === 'id_verified')}
            />
            <View style={{ flex: 1, gap: theme.space[1] }}>
              <Text
                accessibilityRole="header"
                style={{ ...theme.type.h3, color: theme.colors.foreground }}
                testID="public-profile-name"
              >
                {name}
              </Text>
              {profile.bio === null ? null : (
                <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                  {profile.bio}
                </Text>
              )}
            </View>
          </View>
        </GlassSurface>

        {profile.badges.length === 0 ? null : (
          <View
            accessibilityLabel="Badges"
            style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}
          >
            {profile.badges.map((badge) => (
              // The server's own label, not a key this app would have to
              // translate.
              <Badge key={badge.badgeKey} size="sm">
                {badge.label}
              </Badge>
            ))}
          </View>
        )}

        {/*
          Stats are `profile.visible_stats` on the server and `hideStats` in
          this person's own privacy block, so an empty list means "not shown"
          rather than "none" — and the screen says nothing either way.
        */}
        {profile.stats.map((stat) => (
          <View
            key={stat.key}
            accessible
            accessibilityLabel={`${stat.key}: ${stat.value}`}
            style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.space[3] }}
          >
            <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
              {stat.key}
            </Text>
            <Text style={{ ...theme.type.caption, color: theme.colors.foreground }}>
              {stat.value}
            </Text>
          </View>
        ))}

        <JeigerRating ratings={ratings} />

        {/*
          §33's gift ideas (P84a's route, P84f's surface). Not on your own
          profile: `viewerRelation` is echoed by the API for exactly this kind
          of decision, and nobody buys themselves a present.
        */}
        {profile.viewerRelation === 'self' ? null : (
          <GiftIdeas recipientUserId={profile.userId} recipientName={name} />
        )}

        {/*
          §2 row 22's "Recommend profile to a friend" (`PROF-6`, P87d's API).
          Drawn on your own profile too, with different words: §2's Consumer
          column is "Share", the sharing switch is the subject's either way, and
          q677 decided that sharing yourself is your own switch. The API answers
          `sharing_off` when the subject has turned it off — a sentence, not a
          hidden control, because the sharer can already see the profile.
        */}
        <RecommendPanel
          userId={profile.userId}
          displayName={name}
          mine={profile.viewerRelation === 'self'}
        />

        {/*
          No "Send a message" button, although the web has one. Its web twin
          carries `?to=` into a form the messages page owns, and the phone's
          messages tab reads no such parameter — a button that navigated there
          and lost the intent would be a control that does not do what it says.
          Opening a conversation from here is left to the screen that owns
          `POST /conversations`.
        */}
      </ScrollView>
    </Screen>
  );
}
