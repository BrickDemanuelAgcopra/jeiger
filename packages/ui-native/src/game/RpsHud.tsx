import type { RpsViewState } from '@jeiger/contracts';
import { Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { Avatar } from '../core/Avatar';
import { Badge } from '../core/Badge';
import type { Theme } from '../theme';

export interface RpsHudProps {
  state: RpsViewState;
  /**
   * The countdown-reminder offsets in minutes before the window closes —
   * `rps.reminders` (PDD §21, default `[10, 1]`), passed in because it is a
   * config row and a component that listed `T-10 · T-1` would be holding a
   * product rule. Omit to leave the strip off.
   */
  reminders?: readonly number[];
  /** In the flow, above an arena, instead of laid over one. */
  bar?: boolean;
  /** Slot for room controls (sound, leave). Kept a slot so the HUD owns no navigation. */
  actions?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * The heads-up display over the arena — scoreboard, cycle counter, both
 * players' status, and whether the opponent is still connected.
 *
 * ## Over the 2D arena, above the 3D one
 *
 * `rps.render_mode` (PDD §21) picks the arena, and **the HUD is the same in
 * both**. Over the 2D tile grid it is laid absolutely, paints no background,
 * and `pointerEvents="box-none"` lets a touch fall through. The 3D arena is
 * full of people up to its top edge, so there it is a `bar` above the scene
 * (PRD §12 q1503 (5), q1505), as on the website.
 *
 * ## Everything on it comes from the server
 *
 * The score, the cycle number and both commit states are `RpsViewState` fields.
 * `bestOf` is `rps.best_of`, never assumed to be 3. Nothing here is derived from
 * a previous render, because a reconnect (`allowReconnection`, PDD §9.2)
 * rehydrates the room from the database and the HUD has to agree with it
 * immediately.
 *
 * The connection state is announced as text as well as coloured, because a grey
 * dot is not a message (WCAG 1.4.1).
 */
export function RpsHud({ state, reminders, bar = false, actions, style, testID }: RpsHudProps) {
  const theme = useTheme();

  const connection = connectionLabel(state);
  const cycleLine =
    state.cycleNo > 0
      ? `best of ${state.bestOf} · cycle ${state.cycleNo}`
      : `best of ${state.bestOf}`;

  return (
    <View
      testID={testID}
      pointerEvents="box-none"
      style={[
        bar ? undefined : { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
        style,
      ]}
    >
      {bar ? null : <CornerBrackets />}

      <View
        pointerEvents="box-none"
        style={{
          paddingHorizontal: theme.space[4],
          paddingTop: bar ? theme.space[2] : theme.space[4],
          paddingBottom: bar ? theme.space[3] : 0,
          gap: theme.space[3],
        }}
      >
        <View
          pointerEvents="box-none"
          style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}
        >
          <Badge tone={state.opponentConnected ? 'uv' : 'warning'} mono dot size="sm">
            {connection}
          </Badge>
          <View style={{ flex: 1 }} />
          {actions}
        </View>

        <View
          pointerEvents="box-none"
          style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}
        >
          <PlayerTag
            theme={theme}
            name={state.me.name}
            avatarUrl={state.me.avatarUrl}
            verified={state.me.verified}
            badge={state.me.badge}
            status={myStatus(state)}
            you
          />

          <View style={{ flex: 1, alignItems: 'center' }}>
            <Text
              accessibilityRole="header"
              accessibilityLabel={`${cycleLine}. You ${state.scores.me}, ${state.opponent.name} ${state.scores.opponent}.`}
              style={{ ...theme.type.label, color: theme.colors.foregroundSubtle }}
            >
              {cycleLine}
            </Text>
            <Text
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={{
                ...theme.type.h2,
                color: theme.colors.foreground,
                marginTop: theme.space[1],
              }}
            >
              {`${state.scores.me} – ${state.scores.opponent}`}
            </Text>
          </View>

          <PlayerTag
            theme={theme}
            name={state.opponent.name}
            avatarUrl={state.opponent.avatarUrl}
            verified={state.opponent.verified}
            badge={state.opponent.badge}
            status={opponentStatus(state)}
            align="end"
          />
        </View>

        {reminders && reminders.length > 0 ? (
          <Text
            style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}
            accessibilityLabel={remindersLabel(reminders)}
          >
            {reminders.map((minutes) => `T-${minutes}`).join(' · ')}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function PlayerTag({
  theme,
  name,
  avatarUrl,
  verified,
  badge,
  status,
  you,
  align = 'start',
}: {
  theme: Theme;
  name: string;
  avatarUrl?: string;
  verified?: boolean;
  /** An equipped badge (P102c): its glyph drawn, its name spoken. */
  badge?: { readonly glyph: string; readonly label: string };
  status: string;
  you?: boolean;
  align?: 'start' | 'end';
}) {
  const avatar = <Avatar name={name} src={avatarUrl} size="sm" verified={verified} />;
  const text = (
    <View style={{ alignItems: align === 'end' ? 'flex-end' : 'flex-start', minWidth: 0 }}>
      <Text
        numberOfLines={1}
        style={{
          ...theme.type.bodySm,
          fontFamily: theme.fonts.body.semibold,
          color: theme.colors.foreground,
        }}
      >
        {you ? `${name} · you` : name}
        {badge === undefined ? '' : ` ${badge.glyph}`}
      </Text>
      <Text style={{ ...theme.type.label, color: theme.colors.foregroundSubtle }}>{status}</Text>
    </View>
  );

  return (
    <View
      accessible
      accessibilityLabel={`${you ? `${name}, you` : name}${
        badge === undefined ? '' : `, badge: ${badge.label}`
      }: ${status}`}
      style={{
        flexDirection: align === 'end' ? 'row-reverse' : 'row',
        alignItems: 'center',
        gap: theme.space[2],
      }}
    >
      {avatar}
      {text}
    </View>
  );
}

/** Four ember L-brackets — the design's frame around the arena. */
function CornerBrackets() {
  const theme = useTheme();
  const inset = theme.space[3];
  const arm = theme.space[5];

  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}
    >
      {CORNERS.map((corner) => (
        <View
          key={corner.key}
          style={{
            position: 'absolute',
            width: arm,
            height: arm,
            borderColor: theme.colors.brand,
            borderStyle: 'solid',
            ...corner.position(inset),
            ...corner.borders,
          }}
        />
      ))}
    </View>
  );
}

const CORNERS = [
  {
    key: 'tl',
    position: (i: number) => ({ left: i, top: i }),
    borders: { borderTopWidth: 1, borderLeftWidth: 1 },
  },
  {
    key: 'tr',
    position: (i: number) => ({ right: i, top: i }),
    borders: { borderTopWidth: 1, borderRightWidth: 1 },
  },
  {
    key: 'bl',
    position: (i: number) => ({ left: i, bottom: i }),
    borders: { borderBottomWidth: 1, borderLeftWidth: 1 },
  },
  {
    key: 'br',
    position: (i: number) => ({ right: i, bottom: i }),
    borders: { borderBottomWidth: 1, borderRightWidth: 1 },
  },
] as const;

/**
 * What this viewer has done in the current cycle.
 *
 * `revealed` is a distinct state from `committed` because the reveal is what
 * the server verifies against the hash (PDD §9.2) — a screen that showed the
 * same thing for both would hide the moment the pick became provable.
 */
function myStatus(state: RpsViewState): string {
  if (state.myCommit === 'revealed') return 'revealed';
  if (state.myCommit === 'committed') return 'committed';
  return state.phase === 'commit' ? 'picking…' : 'ready';
}

function opponentStatus(state: RpsViewState): string {
  if (!state.opponentConnected) return state.phase === 'waiting' ? 'connecting…' : 'reconnecting…';
  if (state.opponentCommitted) return 'committed';
  return state.phase === 'commit' ? 'picking…' : 'ready';
}

function connectionLabel(state: RpsViewState): string {
  return state.opponentConnected ? 'connected' : 'reconnecting';
}

function remindersLabel(reminders: readonly number[]): string {
  const list = reminders.map((minutes) => `${minutes} minute${minutes === 1 ? '' : 's'}`);
  return `Reminders before the window closes: ${list.join(', ')}.`;
}
