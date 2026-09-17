import type { RpsLeaderboardEntry, RpsPlayerStats } from '@jeiger/contracts';
import { Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { Badge } from '../core/Badge';

/*
 * `RPS-7`'s two read-only surfaces (P64) — the native half of
 * `packages/ui/src/game/rps-standings.tsx`. Same rule: the figures arrive
 * computed (a rank, a rounded rate, a streak) and are drawn, never derived;
 * the words come in as props.
 */

export interface RpsStatLabels {
  readonly played: string;
  readonly wins: string;
  readonly losses: string;
  readonly forfeitsGiven: string;
  readonly forfeitsTaken: string;
  readonly fallbacks: string;
  readonly currentStreak: string;
  readonly bestStreak: string;
}

export const RPS_STAT_KEYS = [
  'played',
  'wins',
  'losses',
  'currentStreak',
  'bestStreak',
  'forfeitsGiven',
  'forfeitsTaken',
  'fallbacks',
] as const satisfies readonly (keyof RpsStatLabels)[];

export interface RpsStatsGridProps {
  stats: Pick<RpsPlayerStats, (typeof RPS_STAT_KEYS)[number]>;
  labels: RpsStatLabels;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** Eight tiles, two per row; each tile is one accessible element "label, value". */
export function RpsStatsGrid({ stats, labels, style, testID }: RpsStatsGridProps) {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      style={[{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[3] }, style]}
    >
      {RPS_STAT_KEYS.map((key) => (
        <View
          key={key}
          accessible
          accessibilityLabel={`${labels[key]}, ${String(stats[key])}`}
          testID={testID ? `${testID}-${key}` : undefined}
          style={{
            flexBasis: '46%',
            flexGrow: 1,
            gap: theme.space[1],
            paddingVertical: theme.space[3],
            paddingHorizontal: theme.space[4],
            borderWidth: 1,
            borderColor: theme.colors.border,
            borderRadius: theme.radius.card,
            backgroundColor: theme.colors.surface,
          }}
        >
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
            {labels[key]}
          </Text>
          <Text style={{ ...theme.type.h2, color: theme.colors.foreground }}>
            {String(stats[key])}
          </Text>
        </View>
      ))}
    </View>
  );
}

export interface RpsLeaderboardRowProps {
  entry: RpsLeaderboardEntry;
  /** True when this row is the viewer's own. */
  mine?: boolean;
  /** The chip beside the viewer's own row. */
  youLabel: string;
  /** For the accessible name: "wins" and "played", localised. */
  labels: Pick<RpsStatLabels, 'wins' | 'played'>;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** One board row: rank, name, wins, played, rate — the viewer's own tinted. */
export function RpsLeaderboardRow({
  entry,
  mine = false,
  youLabel,
  labels,
  style,
  testID,
}: RpsLeaderboardRowProps) {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      accessible
      accessibilityLabel={`${String(entry.rank)}. ${entry.displayName}${mine ? ` (${youLabel})` : ''}. ${String(entry.wins)} ${labels.wins}, ${String(entry.played)} ${labels.played}, ${String(entry.winRatePct)}%.`}
      style={[
        {
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.space[3],
          paddingVertical: theme.space[3],
          paddingHorizontal: theme.space[4],
          borderTopWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: mine ? theme.colors.brandSoft : 'transparent',
        },
        style,
      ]}
    >
      <Text style={{ ...theme.type.mono, color: theme.colors.foreground, width: 32 }}>
        {String(entry.rank)}
      </Text>
      <View
        style={{
          flex: 1,
          minWidth: 0,
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.space[2],
        }}
      >
        <Text
          numberOfLines={1}
          style={{
            ...theme.type.bodySm,
            fontFamily: theme.fonts.body.semibold,
            color: theme.colors.foreground,
            flexShrink: 1,
          }}
        >
          {entry.displayName}
        </Text>
        {mine ? (
          <Badge tone="ember" mono size="sm">
            {youLabel}
          </Badge>
        ) : null}
      </View>
      <Text style={{ ...theme.type.mono, color: theme.colors.foreground }}>
        {String(entry.wins)}
      </Text>
      <Text
        style={{
          ...theme.type.mono,
          color: theme.colors.foregroundMuted,
          width: 36,
          textAlign: 'right',
        }}
      >
        {String(entry.played)}
      </Text>
      <Text
        style={{
          ...theme.type.mono,
          color: theme.colors.foregroundMuted,
          width: 48,
          textAlign: 'right',
        }}
      >
        {`${String(entry.winRatePct)}%`}
      </Text>
    </View>
  );
}
