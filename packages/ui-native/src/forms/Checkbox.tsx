import { useState } from 'react';
import { Pressable, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { Icon } from '../core/Icon';

export interface CheckboxProps {
  label?: string;
  description?: string;
  checked?: boolean;
  defaultChecked?: boolean;
  onChange?: (checked: boolean) => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * A checkbox with an optional label and description.
 *
 * The whole row is the target, so the tap area is the label rather than a 20pt
 * box, and `minHeight` holds it at the 44pt floor even when there is no
 * description (WCAG 2.5.5).
 *
 * The description is part of the accessible name rather than loose text beside
 * it, so "Otherwise the venue is asked once the event is confirmed" is actually
 * announced with the control it qualifies.
 */
export function Checkbox({
  label,
  description,
  checked,
  defaultChecked = false,
  onChange,
  disabled,
  style,
  testID,
}: CheckboxProps) {
  const theme = useTheme();
  const [uncontrolled, setUncontrolled] = useState(defaultChecked);
  const on = checked ?? uncontrolled;
  const box = theme.space[5];

  return (
    <Pressable
      testID={testID}
      disabled={disabled}
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityHint={description}
      accessibilityState={{ checked: on, disabled: Boolean(disabled) }}
      onPress={() => {
        if (checked === undefined) setUncontrolled(!on);
        onChange?.(!on);
      }}
      style={[
        {
          flexDirection: 'row',
          gap: theme.space[3],
          alignItems: 'flex-start',
          minHeight: theme.control.hitTarget,
          paddingVertical: theme.space[3] - theme.space[1] / 2,
          opacity: disabled ? theme.opacity.disabled : 1,
        },
        style,
      ]}
    >
      <View
        style={{
          width: box,
          height: box,
          borderRadius: theme.radius.xs + 2,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: on ? theme.colors.brand : theme.colors.surfaceSunken,
          borderWidth: 1,
          borderColor: on ? theme.colors.brand : theme.colors.borderStrong,
        }}
      >
        {on ? (
          <Icon
            name="check"
            size={theme.space[3]}
            strokeWidth={3.5}
            color={theme.colors.brandForeground}
          />
        ) : null}
      </View>

      {label || description ? (
        <View style={{ flex: 1, gap: theme.space[1] / 2 }}>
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
          {description ? (
            <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
              {description}
            </Text>
          ) : null}
        </View>
      ) : null}
    </Pressable>
  );
}
