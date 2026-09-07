import { useEffect, useState } from 'react';
import { Animated, Pressable, Text, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';

export interface SwitchProps {
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: (checked: boolean) => void;
  label?: string;
  /** `uv` is reserved for Date Mode and anything the system itself is doing. */
  tone?: 'ember' | 'uv';
  size?: 'sm' | 'md';
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * A toggle switch — Date Mode in the consumer header, feature toggles in the
 * dashboard.
 *
 * The knob springs on the native driver, so it stays smooth while the JS thread
 * is busy laying out the feed underneath it.
 */
export function Switch({
  checked,
  defaultChecked = false,
  onChange,
  label,
  tone = 'ember',
  size = 'md',
  disabled,
  style,
  testID,
}: SwitchProps) {
  const theme = useTheme();
  const [uncontrolled, setUncontrolled] = useState(defaultChecked);
  const on = checked ?? uncontrolled;

  const track =
    size === 'sm'
      ? { width: theme.space[8] + theme.space[1], height: theme.space[5] + 2 }
      : { width: theme.space[12], height: theme.space[6] + theme.space[1] };
  const knob = track.height - theme.space[2] + 2;
  const travel = track.width - knob - theme.space[1] - 2;

  const [position] = useState(() => new Animated.Value(on ? 1 : 0));

  useEffect(() => {
    Animated.spring(position, {
      toValue: on ? 1 : 0,
      useNativeDriver: true,
      speed: 20,
      bounciness: 8,
    }).start();
  }, [on, position]);

  const activeColor = tone === 'uv' ? theme.colors.uv : theme.colors.brand;

  return (
    <Pressable
      testID={testID}
      disabled={disabled}
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: on, disabled: Boolean(disabled) }}
      hitSlop={theme.space[2]}
      onPress={() => {
        if (checked === undefined) setUncontrolled(!on);
        onChange?.(!on);
      }}
      style={[
        {
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.space[3] - theme.space[1] / 2,
          minHeight: theme.control.hitTarget,
          opacity: disabled ? theme.opacity.disabled : 1,
        },
        style,
      ]}
    >
      <Animated.View
        style={[
          {
            width: track.width,
            height: track.height,
            borderRadius: track.height / 2,
            backgroundColor: on ? activeColor : theme.colors.surfaceSunken,
            borderWidth: 1,
            borderColor: on ? 'transparent' : theme.colors.borderStrong,
            justifyContent: 'center',
          },
          on ? (tone === 'uv' ? theme.shadows.glowUv : theme.shadows.glowEmber) : null,
        ]}
      >
        <Animated.View
          style={[
            {
              width: knob,
              height: knob,
              borderRadius: knob / 2,
              backgroundColor: theme.palette.bone,
              marginLeft: theme.space[1] / 2,
              transform: [
                {
                  translateX: position.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0, travel],
                  }),
                },
              ],
            },
            theme.shadows.sm,
          ]}
        />
      </Animated.View>

      {label ? (
        <Text
          style={{
            ...theme.type.bodySm,
            fontFamily: theme.fonts.body.medium,
            color: theme.colors.foreground,
          }}
        >
          {label}
        </Text>
      ) : null}
    </Pressable>
  );
}
