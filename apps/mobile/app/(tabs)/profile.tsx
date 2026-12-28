/**
 * The "You" tab: who you are, how complete it is, and where everything else is
 * (`PROF-1`, `PROF-2`).
 *
 * A hub rather than a screen of its own content. The editor, the collections,
 * the friends list and the settings are all routes; this is the one place that
 * shows the completion percentage, because that number is what makes the editor
 * worth opening.
 *
 * ## The percentage is the server's
 *
 * `GET /me/profile/completion` computes it, and the same number gates things
 * elsewhere — a profile below a threshold is not shown in dating discovery. A
 * client that computed its own would disagree with the platform about whether
 * the user is finished, which is the worst possible thing for a progress bar to
 * do.
 */

import { useCallback, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { Link, router, useFocusEffect } from 'expo-router';
import {
  dashboardPath,
  type MyBusiness,
  type ProfileCompletion,
  type ProfileView,
} from '@jeiger/contracts';
import {
  Avatar,
  Badge,
  Button,
  GlassSurface,
  Icon,
  type IconName,
  useTheme,
} from '@jeiger/ui-native';

import { CmsMenu } from '@/components/cms/CmsMenu';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { myBusinesses } from '@/lib/api/business-desk';
import { describeError } from '@/lib/api/describe';
import { forBusinessUrl, openOnSite } from '@/lib/for-business';
import { myFlagsOf } from '@/lib/api/flags';
import { logout } from '@/lib/api/identity';
import { myProfile, profileCompletion } from '@/lib/api/profile';
import { resetEntitlements } from '@/lib/can';
import { forgetSession, sessionState } from '@/lib/session/session-store';
import { useSession } from '@/lib/session/use-session';
import { tournamentCopy } from '@/lib/tournament-copy';

/**
 * Sign out.
 *
 * Revoke server-side first, then forget locally - and forget **regardless**.
 * `session-store.ts` keeps the two apart for exactly this: revoking may fail
 * (offline), and signing out must not. A user who taps Sign out and stays
 * signed in because they are on a train has been told the opposite of the
 * truth.
 *
 * At module scope because it captures nothing from a component: every function
 * it calls is a module-level one.
 */
async function signOut(): Promise<void> {
  const tokens = sessionState().tokens;

  if (tokens !== null) await logout(tokens.refreshToken).catch(() => undefined);
  resetEntitlements();
  await forgetSession();
  router.replace('/(auth)/login');
}

/** The hub's rows. One place to add a destination. */
const LINKS: readonly { href: string; label: string; icon: IconName; testID: string }[] = [
  { href: '/profile/edit', label: 'Edit your profile', icon: 'users', testID: 'link-edit-profile' },
  /*
   * Events and Groups live here rather than as tabs: the bar is full at five,
   * PDD §2 names no sixth, and both are places somebody goes deliberately
   * rather than surfaces they graze. The deep links (`jeiger://events/…`,
   * `jeiger://groups/…`) reach the same screens without passing through here.
   */
  { href: '/events', label: 'My events', icon: 'calendar', testID: 'link-my-events' },
  // `DATE-1`…`DATE-7` (P73). Each dating route answers `mode` with Date Mode
  // off, and the section says so — so the row is always here.
  { href: '/dating', label: 'Dating', icon: 'heart', testID: 'link-dating' },
  { href: '/groups', label: 'Groups', icon: 'users', testID: 'link-groups' },
  // `SOC-4` (P88g): the Talk forum. Public to read; the board asks for a session only to post.
  { href: '/talk', label: 'Talk', icon: 'message-circle', testID: 'link-talk' },
  { href: '/collections', label: 'Collections', icon: 'bookmark', testID: 'link-collections' },
  // `HOME-5`, `COL-2` (P94d): gifts sent to you and gifts you sent.
  { href: '/gifts', label: 'Gifts', icon: 'gift', testID: 'link-gifts' },
  // `RST-1` (P94e): tables booked and lines joined.
  { href: '/reservations', label: 'Your bookings', icon: 'clock', testID: 'link-bookings' },
  // `SVC-1` (P94f): jobs you asked businesses to quote for, and times you asked for.
  { href: '/projects', label: 'Quote requests', icon: 'send', testID: 'link-projects' },
  { href: '/appointments', label: 'Appointments', icon: 'calendar', testID: 'link-appointments' },
  { href: '/friends', label: 'Friends', icon: 'users', testID: 'link-friends' },
  // `RPS-7` (P64): history, record and the leaderboard.
  { href: '/games', label: 'Your games', icon: 'gamepad-2', testID: 'link-games' },
  { href: '/settings', label: 'Settings', icon: 'sliders-horizontal', testID: 'link-settings' },
];

/**
 * `TRN-4` (TASK-244g): my entries and invitations. Drawn only when the
 * `tournaments` flag answers on in my own context — off, every tournament page
 * is a 404 — and placed after Your games, the other place somebody plays.
 */
const TOURNAMENTS_LINK = {
  href: '/tournaments',
  label: tournamentCopy().profileLink,
  icon: 'flag',
  testID: 'link-tournaments',
} as const satisfies (typeof LINKS)[number];

function linksFor(tournaments: boolean): readonly (typeof LINKS)[number][] {
  if (!tournaments) return LINKS;
  const at = LINKS.findIndex((link) => link.href === '/games') + 1;
  return [...LINKS.slice(0, at), TOURNAMENTS_LINK, ...LINKS.slice(at)];
}

export default function ProfileTab() {
  const theme = useTheme();
  const { user } = useSession();
  const [profile, setProfile] = useState<ProfileView | null>(null);
  const [completion, setCompletion] = useState<ProfileCompletion | null>(null);
  const [tournaments, setTournaments] = useState(false);
  const [businesses, setBusinesses] = useState<readonly MyBusiness[]>([]);
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(async (): Promise<void> => {
    setError(null);
    try {
      // Both at once: they are two reads of one thing, and a sequential pair
      // would show the name a round trip before the progress bar.
      // The flag read never throws: unresolvable is off (`myFlagsOf`).
      const [next, progress, flags] = await Promise.all([
        myProfile(),
        profileCompletion(),
        myFlagsOf(['tournaments', 'mobile_business']),
      ]);
      setProfile(next);
      setCompletion(progress);
      setTournaments(flags.tournaments);
      // TASK-310: an extra row, so a failed read costs the row and not the tab.
      setBusinesses(flags.mobile_business ? await myBusinesses().catch(() => []) : []);
    } catch (caught) {
      setError(describeError(caught));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  if (error !== null && profile === null) {
    return (
      <Screen testID="profile-tab">
        <ScreenHeader title="You" />
        <ErrorState message={error} onRetry={() => void read()} />
      </Screen>
    );
  }

  if (profile === null) {
    return (
      <Screen testID="profile-tab">
        <ScreenHeader title="You" />
        <Loading />
      </Screen>
    );
  }

  return (
    <Screen testID="profile-tab">
      <ScreenHeader title="You" />

      <ScrollView
        testID="profile-scroll"
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[10],
          gap: theme.space[4],
        }}
      >
        <GlassSurface>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[3] }}>
            <Avatar
              name={profile.displayName ?? user?.email ?? 'You'}
              size="lg"
              verified={profile.badges.some((badge) => badge.badgeKey === 'id_verified')}
            />
            <View style={{ flex: 1, gap: theme.space[1] }}>
              <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>
                {profile.displayName ?? 'Add your name'}
              </Text>
              {profile.bio === null ? null : (
                <Text
                  numberOfLines={2}
                  style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
                >
                  {profile.bio}
                </Text>
              )}
            </View>
          </View>
        </GlassSurface>

        {completion === null ? null : (
          <GlassSurface>
            <View style={{ gap: theme.space[2] }}>
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
                  Profile completeness
                </Text>
                <Badge mono testID="completion-pct">{`${String(completion.pct)}%`}</Badge>
              </View>

              {/*
                A bar rather than a number alone, and `accessibilityValue` so a
                screen reader hears the percentage rather than "image".
              */}
              <View
                accessibilityRole="progressbar"
                accessibilityValue={{ min: 0, max: 100, now: completion.pct }}
                style={{
                  height: theme.space[2],
                  borderRadius: theme.radius.pill,
                  backgroundColor: theme.colors.surfaceSunken,
                  overflow: 'hidden',
                }}
              >
                <View
                  style={{
                    /*
                     * Interpolated bare, not through `String()`: React Native's
                     * `DimensionValue` is `number | 'auto' | \`${number}%\` | …`,
                     * and `String()` widens the literal type to `${string}%`,
                     * which that union does not accept. `completion.pct` is a
                     * number, so the template infers the accepted form.
                     */
                    width: `${completion.pct}%`,
                    height: '100%',
                    backgroundColor: theme.colors.brand,
                  }}
                />
              </View>

              {completion.missingRequired.length === 0 ? null : (
                <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                  Still needed: {completion.missingRequired.join(', ')}
                </Text>
              )}

              <Link href="/profile/edit" asChild>
                <Button variant="secondary" size="sm" testID="completion-edit">
                  Finish your profile
                </Button>
              </Link>
            </View>
          </GlassSurface>
        )}

        <GlassSurface padding={theme.space[2]}>
          {linksFor(tournaments).map((link) => (
            <Pressable
              key={link.href}
              accessibilityRole="link"
              accessibilityLabel={link.label}
              onPress={() => router.push(link.href as never)}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: theme.space[3],
                minHeight: theme.control.md,
                paddingHorizontal: theme.space[3],
                borderRadius: theme.radius.input,
                backgroundColor: pressed ? theme.colors.surfaceMuted : 'transparent',
              })}
              testID={link.testID}
            >
              <Icon name={link.icon} size={18} color={theme.colors.foregroundMuted} />
              <Text style={{ ...theme.type.body, color: theme.colors.foreground, flex: 1 }}>
                {link.label}
              </Text>
              <Icon name="chevron-right" size={18} color={theme.colors.foregroundSubtle} />
            </Pressable>
          ))}
        </GlassSurface>

        {/*
          TASK-252 (q1480): a merchant's way to business sign-up. The dashboard
          is web-only, so this opens the site's `/for-business` in the browser.
        */}
        <GlassSurface padding={theme.space[2]}>
          {/* TASK-310 · `BIZ-14`: somebody who works at a business, with the flag on. */}
          {businesses.length === 0 ? null : (
            <Pressable
              accessibilityRole="link"
              accessibilityLabel="My businesses"
              onPress={() => {
                const [only] = businesses;
                router.push(
                  (businesses.length === 1 && only !== undefined
                    ? dashboardPath(only.id)
                    : '/b') as never,
                );
              }}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: theme.space[3],
                minHeight: theme.control.md,
                paddingHorizontal: theme.space[3],
                borderRadius: theme.radius.input,
                backgroundColor: pressed ? theme.colors.surfaceMuted : 'transparent',
              })}
              testID="link-my-businesses"
            >
              <Icon name="building-2" size={18} color={theme.colors.foregroundMuted} />
              <Text style={{ ...theme.type.body, color: theme.colors.foreground, flex: 1 }}>
                My businesses
              </Text>
              <Icon name="chevron-right" size={18} color={theme.colors.foregroundSubtle} />
            </Pressable>
          )}
          <Pressable
            accessibilityRole="link"
            accessibilityLabel="JEIGER for Business, opens in the browser"
            onPress={() => void openOnSite(forBusinessUrl())}
            style={({ pressed }) => ({
              flexDirection: 'row',
              alignItems: 'center',
              gap: theme.space[3],
              minHeight: theme.control.md,
              paddingHorizontal: theme.space[3],
              borderRadius: theme.radius.input,
              backgroundColor: pressed ? theme.colors.surfaceMuted : 'transparent',
            })}
            testID="link-for-business"
          >
            <Icon name="building-2" size={18} color={theme.colors.foregroundMuted} />
            <Text style={{ ...theme.type.body, color: theme.colors.foreground, flex: 1 }}>
              JEIGER for Business
            </Text>
            <Icon name="external-link" size={18} color={theme.colors.foregroundSubtle} />
          </Pressable>
        </GlassSurface>

        {/* TASK-094h · `CMS-1`: the `mobile` menu an editor published, if any. */}
        <CmsMenu />

        <Button variant="secondary" fullWidth onPress={() => void signOut()} testID="sign-out">
          Sign out
        </Button>
      </ScrollView>
    </Screen>
  );
}
