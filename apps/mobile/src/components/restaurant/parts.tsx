/**
 * The two small controls the Reserve and Join Waitlist screens share (P94e).
 *
 * Chips rather than the design system's `Select` sheet: a day, a time and an
 * area are each one tap from a short visible list, and a sheet per choice
 * would be three extra screens to reach a table. Each chip is a real button
 * with its selected state exposed, so a screen reader and Detox both drive it.
 *
 * Both are the design system's glass now (TASK-117u4): a chip is a `Tag`, a
 * stepper button an `IconButton`.
 */

import { Text, View } from 'react-native';
import { Icon, IconButton, Tag, iconButtonColor, useTheme } from '@jeiger/ui-native';

export function Chip({
  label,
  selected = false,
  onPress,
  accessibilityLabel,
  testID,
}: {
  readonly label: string;
  readonly selected?: boolean;
  readonly onPress: () => void;
  readonly accessibilityLabel?: string;
  readonly testID?: string;
}): React.JSX.Element {
  return (
    <Tag
      accessibilityLabel={accessibilityLabel ?? label}
      selected={selected}
      onToggle={onPress}
      {...(testID === undefined ? {} : { testID })}
    >
      {label}
    </Tag>
  );
}

/**
 * "How many of you", bounded by the restaurant's own terms.
 *
 * A stepper rather than a list: `maxParty` may be a hundred, and the common
 * answer is two. The buttons disable at each end rather than clamping silently.
 */
export function PartyStepper({
  value,
  min,
  max,
  onChange,
  testID,
}: {
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly onChange: (next: number) => void;
  readonly testID: string;
}): React.JSX.Element {
  const theme = useTheme();
  const step = (delta: number, label: string, icon: 'x' | 'plus', enabled: boolean) => (
    <IconButton
      label={label}
      disabled={!enabled}
      onPress={() => onChange(value + delta)}
      testID={`${testID}-${delta < 0 ? 'less' : 'more'}`}
    >
      {icon === 'plus' ? (
        <Icon name="plus" size={16} color={iconButtonColor(theme)} />
      ) : (
        <Text style={{ ...theme.type.body, color: iconButtonColor(theme) }}>−</Text>
      )}
    </IconButton>
  );

  return (
    <View style={{ gap: theme.space[1] }}>
      <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
        How many of you
      </Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[3] }}>
        {step(-1, 'One fewer', 'x', value > min)}
        <Text
          accessibilityLiveRegion="polite"
          accessibilityLabel={`${String(value)} ${value === 1 ? 'person' : 'people'}`}
          style={{ ...theme.type.price, color: theme.colors.foreground, minWidth: 32 }}
          testID={testID}
        >
          {String(value)}
        </Text>
        {step(1, 'One more', 'plus', value < max)}
      </View>
    </View>
  );
}
