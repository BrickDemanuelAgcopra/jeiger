import { EVENT_STATE_LABELS, type EventState } from '@jeiger/contracts';
import type { ReactNode } from 'react';
import { Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import type { ColorName, Theme } from '../theme';

export type BadgeTone =
  'neutral' | 'ember' | 'uv' | 'success' | 'warning' | 'danger' | 'solid' | 'glass';

export interface BadgeProps {
  children?: ReactNode;
  tone?: BadgeTone;
  /**
   * Render an event state (PDD §8.1): a coloured dot plus the state's own
   * label. Overrides `tone`, because a state is not a decorative colour choice.
   */
  state?: EventState;
  /** Uppercase mono — the "telemetry" voice used for counts and metadata. */
  mono?: boolean;
  /** Show a leading dot on a non-state badge. */
  dot?: boolean;
  size?: 'sm' | 'md';
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

function toneColors(theme: Theme, tone: BadgeTone): { background: string; foreground: string } {
  const c = theme.colors;
  switch (tone) {
    case 'neutral':
      return { background: c.surfaceMuted, foreground: c.foregroundMuted };
    case 'ember':
      return { background: c.brandSoft, foreground: c.brand };
    case 'uv':
      return { background: c.uvSoft, foreground: c.uv };
    case 'success':
      return { background: c.successSoft, foreground: c.success };
    case 'warning':
      return { background: c.warningSoft, foreground: c.warning };
    case 'danger':
      return { background: c.dangerSoft, foreground: c.danger };
    case 'solid':
      return { background: c.brand, foreground: c.brandForeground };
    case 'glass':
      return { background: c.glass, foreground: c.foreground };
  }
}

const STATE_COLOR: Readonly<Record<EventState, ColorName>> = {
  Draft: 'stateDraft',
  Sent: 'stateSent',
  PartiallyAccepted: 'statePartial',
  Confirmed: 'stateConfirmed',
  Cancelled: 'stateCancelled',
  Expired: 'stateExpired',
};

/**
 * A status pill.
 *
 * Two jobs deliberately in one component: generic labels (`tone`) and the
 * six-state event machine (`state`). Keeping them together means a state badge
 * cannot be built out of the wrong colour by hand — and the labels come from
 * `@jeiger/contracts`, so web and native cannot disagree about what
 * `PartiallyAccepted` is called.
 *
 * The dot is decorative; the label beside it carries the meaning, so colour is
 * never the only channel (WCAG 1.4.1).
 */
export function Badge({
  children,
  tone = 'neutral',
  state,
  mono,
  dot,
  size = 'md',
  style,
  testID,
}: BadgeProps) {
  const theme = useTheme();
  const palette = toneColors(theme, tone);
  const stateColor = state ? theme.colors[STATE_COLOR[state]] : undefined;
  const content = children ?? (state ? EVENT_STATE_LABELS[state] : null);
  const dotSize = theme.space[2] - theme.space[1] / 2;
  const textColor = stateColor ? theme.colors.foreground : palette.foreground;

  return (
    <View
      testID={testID}
      style={[
        {
          flexDirection: 'row',
          alignItems: 'center',
          gap: dotSize,
          height: size === 'sm' ? theme.space[5] : theme.space[6],
          paddingHorizontal: size === 'sm' ? theme.space[2] : theme.space[3] - theme.space[1] / 2,
          borderRadius: theme.radius.pill,
          alignSelf: 'flex-start',
          backgroundColor: stateColor ? theme.colors.surfaceMuted : palette.background,
          borderWidth: tone === 'glass' ? 1 : 0,
          borderColor: theme.colors.borderStrong,
        },
        style,
      ]}
    >
      {(dot ?? Boolean(stateColor)) ? (
        <View
          style={{
            width: dotSize,
            height: dotSize,
            borderRadius: dotSize / 2,
            backgroundColor: stateColor ?? palette.foreground,
          }}
        />
      ) : null}
      <Text
        style={
          mono
            ? { ...theme.type.label, color: textColor }
            : {
                ...theme.type.caption,
                fontFamily: theme.fonts.body.semibold,
                color: textColor,
              }
        }
      >
        {content}
      </Text>
    </View>
  );
}
