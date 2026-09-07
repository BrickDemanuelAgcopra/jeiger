import type { ReactNode } from 'react';
import { Pressable, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';

export interface RadioOption<TValue extends string = string> {
  value: TValue;
  label: string;
  description?: string;
  icon?: ReactNode;
  disabled?: boolean;
}

export interface RadioProps<TValue extends string = string> {
  options: readonly RadioOption<TValue>[];
  value?: TValue;
  onChange?: (value: TValue) => void;
  /** Names the group for a screen reader, e.g. "Cost sharing". */
  label?: string;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * A radio group rendered as selectable option cards.
 *
 * This is how a cost-share scheme is chosen (PDD §8.3, feature map §12), where
 * each option needs an icon and a line of explanation — a bare radio list
 * cannot carry "Winner free, loser pays".
 *
 * The unselected well is transparent rather than filled: on a light card a
 * filled circle reads as *selected*, which is the one thing an unchecked radio
 * must never look like. The imported kit filled it with `bg4`.
 */
export function Radio<TValue extends string = string>({
  options,
  value,
  onChange,
  label,
  style,
  testID,
}: RadioProps<TValue>) {
  const theme = useTheme();
  const well = theme.space[5] - 2;
  const dot = theme.space[2];

  return (
    <View
      testID={testID}
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={[{ gap: theme.space[2] }, style]}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable
            key={option.value}
            disabled={option.disabled}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityHint={option.description}
            accessibilityState={{ selected, disabled: Boolean(option.disabled) }}
            onPress={() => onChange?.(option.value)}
            style={({ pressed }) => ({
              flexDirection: 'row',
              alignItems: 'center',
              gap: theme.space[3],
              paddingVertical: theme.space[3],
              paddingHorizontal: theme.space[4] - theme.space[1] / 2,
              minHeight: theme.control.lg,
              borderRadius: theme.radius.md,
              backgroundColor: selected
                ? theme.colors.brandSoft
                : pressed
                  ? theme.colors.surfaceSunken
                  : theme.colors.surfaceMuted,
              borderWidth: 1,
              borderColor: selected ? theme.colors.brand : theme.colors.border,
              opacity: option.disabled ? theme.opacity.disabled : 1,
            })}
          >
            <View
              style={{
                width: well,
                height: well,
                borderRadius: well / 2,
                borderWidth: 2,
                borderColor: selected ? theme.colors.brand : theme.colors.borderStrong,
                backgroundColor: 'transparent',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              {selected ? (
                <View
                  style={{
                    width: dot,
                    height: dot,
                    borderRadius: dot / 2,
                    backgroundColor: theme.colors.brand,
                  }}
                />
              ) : null}
            </View>

            {option.icon}

            <View style={{ flex: 1, gap: theme.space[1] / 2 }}>
              <Text
                style={{
                  ...theme.type.bodySm,
                  fontFamily: theme.fonts.body.semibold,
                  color: theme.colors.foreground,
                }}
              >
                {option.label}
              </Text>
              {option.description ? (
                <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                  {option.description}
                </Text>
              ) : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}
