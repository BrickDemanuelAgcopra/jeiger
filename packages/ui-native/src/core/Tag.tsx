import { useState, type ReactNode } from 'react';
import { Pressable, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { Icon } from './Icon';

export interface TagProps {
  children: string;
  /** Controlled selection. Omit for an uncontrolled chip. */
  selected?: boolean;
  defaultSelected?: boolean;
  onToggle?: (selected: boolean) => void;
  icon?: ReactNode;
  /** Show a remove affordance. Renders a *sibling* control, never a nested one. */
  removable?: boolean;
  onRemove?: () => void;
  /** Names the remove control, e.g. `Remove Food filter`. */
  removeLabel?: string;
  size?: 'sm' | 'md';
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * A selectable chip: search filters, topics, interests, event theme products.
 *
 * Selected chips invert rather than tint — at chip size a tint is too weak to
 * read as "on", and inversion holds up in both themes without a second colour.
 *
 * The imported kit nested the remove control **inside** the chip's `Pressable`.
 * Nested pressables on Android give the inner one an unpredictable share of the
 * touch, and a screen reader reaches only the outer. Here they are siblings
 * inside a row, each with its own role and name.
 */
export function Tag({
  children,
  selected,
  defaultSelected = false,
  onToggle,
  icon,
  removable,
  onRemove,
  removeLabel,
  size = 'md',
  style,
  testID,
}: TagProps) {
  const theme = useTheme();
  const [uncontrolled, setUncontrolled] = useState(defaultSelected);
  const on = selected ?? uncontrolled;

  const height =
    size === 'sm' ? theme.space[6] + theme.space[1] : theme.space[8] + theme.space[1] / 2;
  const padding =
    size === 'sm' ? theme.space[2] + theme.space[1] / 2 : theme.space[3] + theme.space[1] / 2;
  const foreground = on ? theme.colors.foregroundInverse : theme.colors.foreground;

  const chip = (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      accessibilityLabel={children}
      hitSlop={Math.max(0, (theme.control.hitTarget - height) / 2)}
      onPress={() => {
        if (selected === undefined) setUncontrolled(!on);
        onToggle?.(!on);
      }}
      style={({ pressed }) => [
        {
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.space[2] - theme.space[1] / 2,
          height,
          paddingHorizontal: padding,
          borderRadius: theme.radius.pill,
          backgroundColor: on
            ? theme.colors.foreground
            : pressed
              ? theme.colors.surfaceSunken
              : theme.colors.surfaceMuted,
          borderWidth: 1,
          borderColor: on ? theme.colors.foreground : theme.colors.border,
          alignSelf: 'flex-start',
        },
        removable
          ? { borderTopRightRadius: 0, borderBottomRightRadius: 0, borderRightWidth: 0 }
          : null,
        removable ? null : style,
      ]}
    >
      {icon}
      <Text
        style={{
          ...theme.type.bodySm,
          fontFamily: theme.fonts.body.medium,
          fontSize: size === 'sm' ? theme.type.caption.fontSize : theme.type.bodySm.fontSize,
          color: foreground,
        }}
      >
        {children}
      </Text>
    </Pressable>
  );

  if (!removable) return chip;

  return (
    <View style={[{ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start' }, style]}>
      {chip}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={removeLabel ?? `Remove ${children}`}
        hitSlop={theme.space[2]}
        onPress={onRemove}
        style={({ pressed }) => ({
          height,
          justifyContent: 'center',
          paddingHorizontal: theme.space[2],
          borderTopRightRadius: theme.radius.pill,
          borderBottomRightRadius: theme.radius.pill,
          backgroundColor: on
            ? theme.colors.foreground
            : pressed
              ? theme.colors.surfaceSunken
              : theme.colors.surfaceMuted,
          borderWidth: 1,
          borderLeftWidth: 0,
          borderColor: on ? theme.colors.foreground : theme.colors.border,
          opacity: theme.opacity.muted,
        })}
      >
        <Icon name="x" size={theme.space[4] - theme.space[1] / 2} color={foreground} />
      </Pressable>
    </View>
  );
}
