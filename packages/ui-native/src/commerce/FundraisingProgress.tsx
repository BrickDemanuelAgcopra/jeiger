import { Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';

export interface FundraisingProgressProps {
  /**
   * How full the bar is, `0`–`100` — `fundraisingBarPercent` in
   * `@jeiger/contracts`, which caps a passed goal at full.
   */
  value: number;
  /** "£420 raised", already formatted by the caller. */
  raised: string;
  /** "of £1,000 goal". */
  goal: string;
  /** The percentage as the totals say it — "140%" once the goal is passed. */
  percentLabel: string;
  /** Short facts under the bar ("12 donors", "£50 pledged"). */
  facts?: readonly string[];
  /** The bar's accessible name ("Raised towards the goal"). */
  label: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

const NO_FACTS: readonly string[] = Object.freeze([]);

/**
 * A fundraising campaign's totals bar (`RSVP-5`, feature map §14 row 6;
 * TASK-103c) — the web's `FundraisingProgress`, natively.
 *
 * Announced as a progress bar with its value (`accessibilityRole` plus
 * `accessibilityValue`), and the figures are printed as well as drawn, because
 * length alone is a single sensory characteristic. Every figure arrives
 * formatted: nothing here does arithmetic on money.
 */
export function FundraisingProgress({
  value,
  raised,
  goal,
  percentLabel,
  facts = NO_FACTS,
  label,
  style,
  testID,
}: FundraisingProgressProps) {
  const theme = useTheme();
  const pct = Math.min(100, Math.max(0, Math.trunc(value)));
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  return (
    <View style={[{ gap: theme.space[2] }, style]} testID={testID}>
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          alignItems: 'baseline',
          justifyContent: 'space-between',
          gap: theme.space[2],
        }}
      >
        <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
          {raised} <Text style={{ color: theme.colors.foregroundMuted }}>{goal}</Text>
        </Text>
        <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>{percentLabel}</Text>
      </View>
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={label}
        accessibilityValue={{ min: 0, max: 100, now: pct }}
        style={{
          height: theme.space[2],
          borderRadius: theme.radius.pill,
          backgroundColor: theme.colors.surfaceSunken,
          overflow: 'hidden',
        }}
        testID={testID === undefined ? undefined : `${testID}-bar`}
      >
        <View
          style={{
            width: `${pct}%`,
            height: '100%',
            borderRadius: theme.radius.pill,
            backgroundColor: theme.colors.brand,
          }}
        />
      </View>
      {facts.length === 0 ? null : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space[4] }}>
          {facts.map((fact) => (
            <Text key={fact} style={caption}>
              {fact}
            </Text>
          ))}
        </View>
      )}
    </View>
  );
}
