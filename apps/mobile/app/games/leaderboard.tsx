/**
 * `/games/leaderboard` — a board as last built (`RPS-7`; P64 · TASK-064).
 *
 * Period and board are segmented tabs; the API answers the viewer's rank,
 * whether they opted out, and which country's board is theirs. A privacy
 * decision the API made is a sentence on screen, never an absence.
 */

import { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import {
  LEADERBOARD_PERIODS,
  type LeaderboardPeriod,
  type RpsLeaderboard,
} from '@jeiger/contracts';
import { GlassSurface, RpsLeaderboardRow, Tabs, useTheme } from '@jeiger/ui-native';

import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { leaderboard } from '@/lib/api/games';
import { useSession } from '@/lib/session/use-session';

const PERIOD_LABEL: Readonly<Record<LeaderboardPeriod, string>> = {
  weekly: 'This week',
  all_time: 'All time',
};

type BoardChoice = 'global' | 'mine';

export default function LeaderboardScreen() {
  const theme = useTheme();
  const { user } = useSession();
  const [period, setPeriod] = useState<LeaderboardPeriod>('weekly');
  const [choice, setChoice] = useState<BoardChoice>('global');
  const [board, setBoard] = useState<RpsLeaderboard | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    try {
      // The viewer's own country is the API's answer, so "mine" is asked in two
      // steps: the global board first (which carries `viewer.region`), then the
      // regional one when there is a region to ask for.
      const region = choice === 'mine' ? (board?.viewer.region ?? null) : null;
      const next = await leaderboard(period, region);
      setBoard(next);
      setFailure(null);
    } catch (caught) {
      setFailure(describeError(caught));
    } finally {
      setLoaded(true);
    }
    // `board` is read for its region only; re-reading on every board change would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period, choice]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  const boardItems: { id: BoardChoice; label: string }[] = [
    { id: 'global', label: 'Everywhere' },
    ...(board?.viewer.region == null
      ? []
      : [{ id: 'mine' as const, label: `My country (${board.viewer.region})` }]),
  ];

  return (
    <Screen scroll testID="leaderboard-screen">
      <ScreenHeader
        title="Leaderboard"
        subtitle="Ranked by wins, then win rate. Rebuilt nightly."
      />

      <View style={{ paddingHorizontal: theme.space[4], gap: theme.space[3] }}>
        <Tabs
          variant="segmented"
          size="sm"
          label="Period"
          items={LEADERBOARD_PERIODS.map((id) => ({ id, label: PERIOD_LABEL[id] }))}
          value={period}
          onChange={setPeriod}
          testID="period-tabs"
        />
        {boardItems.length > 1 ? (
          <Tabs
            variant="segmented"
            size="sm"
            label="Board"
            items={boardItems}
            value={choice}
            onChange={setChoice}
            testID="board-tabs"
          />
        ) : null}

        {!loaded ? (
          <Loading />
        ) : failure !== null ? (
          <ErrorState message={failure} onRetry={() => void read()} />
        ) : board === null ? null : (
          <View style={{ gap: theme.space[3] }}>
            {board.viewer.hidden ? (
              <Text
                accessibilityRole="text"
                style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
                testID="leaderboard-hidden"
              >
                You are not shown on leaderboards, so you are not listed here. You can change that
                in Settings › Privacy.
              </Text>
            ) : board.viewer.rank !== null ? (
              <Text
                style={{ ...theme.type.bodySm, color: theme.colors.foreground }}
                testID="your-rank"
              >
                {`Your rank: ${String(board.viewer.rank)}`}
              </Text>
            ) : (
              <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
                You are not on this board yet.
              </Text>
            )}

            {board.computedAt === null ? (
              <EmptyState
                icon="gamepad-2"
                title="Not built yet"
                message="This board has not been built yet. Check back after tonight’s update."
              />
            ) : board.entries.length === 0 ? (
              <EmptyState
                icon="gamepad-2"
                title="Nobody yet"
                message="Nobody is on this board yet."
              />
            ) : (
              <GlassSurface padding={0}>
                {board.entries.map((entry) => (
                  <RpsLeaderboardRow
                    key={entry.userId}
                    entry={entry}
                    mine={user?.id === entry.userId}
                    youLabel="You"
                    labels={{ wins: 'wins', played: 'played' }}
                    testID={`board-row-${String(entry.rank)}`}
                  />
                ))}
              </GlassSurface>
            )}
          </View>
        )}
      </View>
    </Screen>
  );
}
