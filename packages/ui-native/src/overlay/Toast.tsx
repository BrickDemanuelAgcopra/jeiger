import { useEffect, useState, type ReactNode } from 'react';
import { Animated, Pressable, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { Icon } from '../core/Icon';

export type ToastTone = 'neutral' | 'success' | 'warning' | 'danger' | 'uv' | 'ember';

export interface ToastProps {
  title?: string;
  message?: string;
  tone?: ToastTone;
  /** Replaces the tone dot. */
  icon?: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * A transient notification — invitation responded, RPS cycle opening, gift
 * received. Position it yourself (absolute, below the safe-area top).
 *
 * `accessibilityLiveRegion="polite"` announces it when it appears without
 * interrupting whatever the reader is currently saying: these are completions,
 * not emergencies. The imported kit used `accessibilityRole="alert"`, which
 * interrupts, and does nothing at all on Android without a live region.
 *
 * A toast is never the only place a result appears — PDD §12's notification
 * engine owns anything the user must be able to find again.
 */
export function Toast({
  title,
  message,
  tone = 'neutral',
  icon,
  action,
  onDismiss,
  style,
  testID,
}: ToastProps) {
  const theme = useTheme();

  const toneColor = {
    neutral: theme.colors.foregroundMuted,
    success: theme.colors.success,
    warning: theme.colors.warning,
    danger: theme.colors.danger,
    uv: theme.colors.uv,
    ember: theme.colors.brand,
  }[tone];

  // Lazy initializers, so the animated values are allocated once and never
  // read from a ref during render.
  const [translateY] = useState(() => new Animated.Value(theme.space[3]));
  const [opacity] = useState(() => new Animated.Value(0));

  useEffect(() => {
    // The kit left the dependency array empty while closing over `t.motion`;
    // the values are stable, but listing them is what keeps that true.
    Animated.parallel([
      Animated.timing(translateY, {
        toValue: 0,
        duration: theme.motion.base,
        useNativeDriver: true,
      }),
      Animated.timing(opacity, { toValue: 1, duration: theme.motion.base, useNativeDriver: true }),
    ]).start();
  }, [opacity, translateY, theme.motion.base]);

  const dot = theme.space[2];
  const glyph = theme.space[7];

  return (
    <Animated.View
      testID={testID}
      accessibilityLiveRegion="polite"
      accessible
      accessibilityLabel={[title, message].filter(Boolean).join('. ')}
      style={[
        {
          flexDirection: 'row',
          alignItems: 'flex-start',
          gap: theme.space[3],
          padding: theme.space[4] - theme.space[1] / 2,
          borderRadius: theme.radius.lg,
          backgroundColor: theme.colors.glass,
          borderWidth: 1,
          borderColor: theme.colors.borderStrong,
          opacity,
          transform: [{ translateY }],
        },
        theme.shadows.lg,
        style,
      ]}
    >
      <View
        style={{
          width: glyph,
          height: glyph,
          borderRadius: glyph / 2,
          backgroundColor: theme.colors.surfaceMuted,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {icon ?? (
          <View
            style={{ width: dot, height: dot, borderRadius: dot / 2, backgroundColor: toneColor }}
          />
        )}
      </View>

      <View style={{ flex: 1, gap: theme.space[1] / 2 }}>
        {title ? (
          <Text
            style={{
              ...theme.type.bodySm,
              fontFamily: theme.fonts.body.semibold,
              color: theme.colors.foreground,
            }}
          >
            {title}
          </Text>
        ) : null}
        {message ? (
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
            {message}
          </Text>
        ) : null}
        {action ? (
          <View style={{ marginTop: theme.space[2] - theme.space[1] / 2, flexDirection: 'row' }}>
            {action}
          </View>
        ) : null}
      </View>

      {onDismiss ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss notification"
          hitSlop={theme.space[3]}
          onPress={onDismiss}
        >
          <Icon name="x" size={theme.space[4]} color={theme.colors.foregroundSubtle} />
        </Pressable>
      ) : null}
    </Animated.View>
  );
}
