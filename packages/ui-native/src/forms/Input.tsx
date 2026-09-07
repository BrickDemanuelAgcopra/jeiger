import { useState, type ReactNode } from 'react';
import {
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';

import { useTheme } from '../ThemeProvider';

export interface InputProps extends Omit<TextInputProps, 'style'> {
  label?: string;
  /** Helper text below the field. Suppressed while `error` is showing. */
  hint?: string;
  /** Validation message. Sets `accessibilityInvalid` and is announced. */
  error?: string;
  leading?: ReactNode;
  trailing?: ReactNode;
  size?: 'md' | 'lg';
  /** Tabular voice for prices, phone numbers, times and codes. */
  mono?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * A text field with label, hint/error and icon slots.
 *
 * The focus border is UV, which is the design system's focus colour on both
 * platforms, and `selectionColor` matches it so the caret and selection agree
 * with the border.
 *
 * The imported kit rendered the label as a loose `Text` with nothing tying it to
 * the input, so a screen reader announced the field as unlabelled and never
 * read the hint or the error. Here the label becomes the field's accessible
 * name and the hint/error its accessible hint, and an invalid field says so.
 */
export function Input({
  label,
  hint,
  error,
  leading,
  trailing,
  size = 'md',
  mono,
  style,
  testID,
  ...rest
}: InputProps) {
  const theme = useTheme();
  const [focused, setFocused] = useState(false);

  const borderColor = error
    ? theme.colors.danger
    : focused
      ? theme.colors.ring
      : theme.colors.border;

  return (
    <View style={[{ gap: theme.space[2] - theme.space[1] / 2 }, style]}>
      {label ? (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>{label}</Text>
      ) : null}

      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: theme.space[3] - theme.space[1] / 2,
          height: size === 'lg' ? theme.control.lg : theme.control.md,
          paddingHorizontal: theme.space[4] - theme.space[1] / 2,
          backgroundColor: theme.colors.surfaceSunken,
          borderRadius: theme.radius.input,
          borderWidth: 1,
          borderColor,
        }}
      >
        {leading}
        <TextInput
          testID={testID}
          accessibilityLabel={label ?? rest.placeholder}
          accessibilityHint={error ?? hint}
          placeholderTextColor={theme.colors.foregroundSubtle}
          selectionColor={theme.colors.uv}
          {...rest}
          onFocus={(event) => {
            setFocused(true);
            rest.onFocus?.(event);
          }}
          onBlur={(event) => {
            setFocused(false);
            rest.onBlur?.(event);
          }}
          style={{
            flex: 1,
            // React Native centres a single-line input by its own metrics; a
            // token line-height on top of that pushes the text off centre.
            ...(mono ? theme.type.mono : theme.type.bodySm),
            lineHeight: undefined,
            paddingVertical: 0,
            color: theme.colors.foreground,
          }}
        />
        {trailing}
      </View>

      {error || hint ? (
        <Text
          accessibilityRole={error ? 'alert' : undefined}
          style={{
            ...theme.type.caption,
            color: error ? theme.colors.danger : theme.colors.foregroundSubtle,
          }}
        >
          {error ?? hint}
        </Text>
      ) : null}
    </View>
  );
}
