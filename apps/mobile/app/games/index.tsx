/**
 * `/games` — this player's record, badges and history (`RPS-7`; feature map
 * §13; P64 · TASK-064). The phone half of the web's `/games`: the same three
 * reads, the same `historyEntryToViewState` projection into the native
 * `RpsHistoryRow`, and "older games" is the API's cursor carried in state.
 */

import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import {
  historyEntryToViewState,
  RPS_BADGE_KEYS,
  type ProfileView,
  type RpsHistoryEntry,
  type RpsPlayerStats,
} from '@jeiger/contracts';
import {
  Badge,
  Button,
  GlassSurface,
  RpsHistoryRow,
  RpsStatsGrid,
  useTheme,
} from '@jeiger/ui-native';

import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { gameHistory, myGameStats } from '@/lib/api/games';
import { myFlagsOf } from '@/lib/api/flags';
import { myProfile } from '@/lib/api/profile';

export const STAT_LABELS = {
  played: 'Played',
  wins: 'Wins',
  losses: 'Losses',
  forfeitsGiven: 'Forfeits given',
  forfeitsTaken: 'Forfeits taken',
  fallbacks: 'Split by fallback',
  currentStreak: 'Current streak',
  bestStreak: 'Best streak',
} as const;

const RPS_BADGES: readonly string[] = RPS_BADGE_KEYS;

const when = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });

export default function GamesScreen() {
  const theme = useTheme();
  const [profile, setProfile] = useState<ProfileView | null>(null);
  const [stats, setStats] = useState<RpsPlayerStats | null>(null);
  const [items, setItems] = useState<readonly RpsHistoryEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  // P102c: the shop is linked only where the economy is on for this viewer.
  const [economy, setEconomy] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    try {
      const [me, record, page, flags] = await Promise.all([
        myProfile(),
        myGameStats(),
        gameHistory(),
        myFlagsOf(['virtual_goods']),
      ]);
      setEconomy(flags.virtual_goods);
      setProfile(me);
      setStats(record);
      setItems(page.items);
      setNextCursor(page.nextCursor);
      setFailure(null);
    } catch (caught) {
      setFailure(describeError(caught));
    } finally {
      setLoaded(true);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  const more = useCallback(async (): Promise<void> => {
    if (nextCursor === null) return;
    setLoadingMore(true);
    try {
      const page = await gameHistory(nextCursor);
      setItems((current) => [...current, ...page.items]);
      setNextCursor(page.nextCursor);
    } catch (caught) {
      setFailure(describeError(caught));
    } finally {
      setLoadingMore(false);
    }
  }, [nextCursor]);

  const badges = (profile?.badges ?? []).filter(
    (badge) => badge.status === 'active' && RPS_BADGES.includes(badge.badgeKey),
  );
  const me = { name: profile?.displayName ?? 'You' };

  return (
    <Screen scroll testID="games-screen">
      <ScreenHeader
        title="Your games"
        right={
          <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
            <Button size="sm" variant="secondary" onPress={() => router.push('/games/leaderboard')}>
              Leaderboard
            </Button>
            {economy ? (
              <Button
                size="sm"
                variant="secondary"
                onPress={() => router.push('/games/shop')}
                testID="games-shop-link"
              >
                Shop
              </Button>
            ) : null}
          </View>
        }
      />

      {!loaded ? (
        <Loading />
      ) : failure !== null && stats === null ? (
        <ErrorState message={failure} onRetry={() => void read()} />
      ) : (
        <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[4] }}>
          {stats !== null ? (
            <View style={{ gap: theme.space[2] }}>
              <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>Your record</Text>
              <RpsStatsGrid stats={stats} labels={STAT_LABELS} testID="stats" />
            </View>
          ) : null}

          <View style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>Badges</Text>
            {badges.length === 0 ? (
              <Text
                style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
                testID="no-badges"
              >
                No RPS badge yet. The first win earns one.
              </Text>
            ) : (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
                {badges.map((badge) => (
                  <Badge key={badge.badgeKey} tone="ember" testID={`badge-${badge.badgeKey}`}>
                    {badge.label}
                  </Badge>
                ))}
              </View>
            )}
          </View>

          <View style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>History</Text>
            {items.length === 0 ? (
              <EmptyState
                icon="gamepad-2"
                title="Nothing here yet"
                message="Challenges you finish show up here."
              />
            ) : (
              <GlassSurface padding={0}>
                {items.map((entry) => (
                  <RpsHistoryRow
                    key={entry.gameId}
                    state={historyEntryToViewState(entry, { me })}
                    when={
                      entry.decidedAt === null ? undefined : when.format(new Date(entry.decidedAt))
                    }
                    testID={`history-row-${entry.gameId}`}
                  />
                ))}
              </GlassSurface>
            )}
            {nextCursor !== null ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={loadingMore}
                onPress={() => void more()}
                testID="history-more"
              >
                {loadingMore ? 'Loading…' : 'Show older games'}
              </Button>
            ) : null}
            {failure !== null ? (
              <Text style={{ ...theme.type.caption, color: theme.colors.danger }}>{failure}</Text>
            ) : null}
          </View>
        </View>
      )}
    </Screen>
  );
}
