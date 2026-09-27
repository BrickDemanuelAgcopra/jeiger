import { useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import { useTheme } from '../ThemeProvider';
import { Icon } from '../core/Icon';

export type SelectOption = string | { value: string; label: string };

export interface SelectProps {
  label?: string;
  hint?: string;
  options: readonly SelectOption[];
  value?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  size?: 'md' | 'lg';
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

function normalise(option: SelectOption): { value: string; label: string } {
  return typeof option === 'string' ? { value: option, label: option } : option;
}

/**
 * A select styled like `Input`, opening a bottom-sheet list.
 *
 * A sheet rather than a picker wheel: the list can be long (venues, timezones),
 * each row needs a 48pt target, and a sheet is the pattern both platforms use
 * for a list of choices now.
 *
 * The trigger carries `accessibilityRole="button"` with the *current value* in
 * its name, so a screen reader announces what is selected rather than just
 * "button" — the imported kit named neither the trigger nor the rows.
 */
export function Select({
  label,
  hint,
  options,
  value,
  onChange,
  placeholder = 'Select…',
  size = 'md',
  style,
  testID,
}: SelectProps) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const items = options.map(normalise);
  const current = items.find((option) => option.value === value);

  return (
    <View style={[{ gap: theme.space[2] - theme.space[1] / 2 }, style]}>
      {label ? (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>{label}</Text>
      ) : null}

      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={
          label ? `${label}: ${current?.label ?? placeholder}` : (current?.label ?? placeholder)
        }
        accessibilityHint={hint}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(true)}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          height: size === 'lg' ? theme.control.lg : theme.control.md,
          paddingHorizontal: theme.space[4] - theme.space[1] / 2,
          backgroundColor: theme.colors.surfaceSunken,
          borderRadius: theme.radius.input,
          borderWidth: 1,
          borderColor: theme.colors.border,
        }}
      >
        <Text
          style={{
            ...theme.type.bodySm,
            flex: 1,
            color: current ? theme.colors.foreground : theme.colors.foregroundSubtle,
          }}
        >
          {current?.label ?? placeholder}
        </Text>
        <Icon name="chevron-down" size={theme.space[4]} color={theme.colors.foregroundSubtle} />
      </Pressable>

      {hint ? (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>{hint}</Text>
      ) : null}

      <Modal
        visible={open}
        transparent
        animationType="slide"
        onRequestClose={() => setOpen(false)}
        statusBarTranslucent
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={() => setOpen(false)}
          style={{ flex: 1, backgroundColor: theme.colors.overlay }}
        />
        <View
          accessibilityViewIsModal
          style={{
            backgroundColor: theme.colors.surface,
            borderTopLeftRadius: theme.radius.sheet,
            borderTopRightRadius: theme.radius.sheet,
            padding: theme.space[4],
            paddingBottom: theme.space[10],
            gap: theme.space[1],
            maxHeight: '60%',
          }}
        >
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{
              width: theme.space[10],
              height: theme.space[1],
              borderRadius: theme.space[1] / 2,
              backgroundColor: theme.colors.borderStrong,
              alignSelf: 'center',
              marginBottom: theme.space[3],
            }}
          />
          {label ? (
            <Text
              style={{
                ...theme.type.title,
                color: theme.colors.foreground,
                marginBottom: theme.space[2],
              }}
            >
              {label}
            </Text>
          ) : null}
          <FlatList
            // `<testID>-list`, so a Detox spec can scroll this list rather than
            // the screen behind the sheet (TASK-094f: a city below the fold).
            {...(testID === undefined ? {} : { testID: `${testID}-list` })}
            data={items}
            keyExtractor={(option) => option.value}
            renderItem={({ item }) => {
              const selected = item.value === value;
              return (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={item.label}
                  accessibilityState={{ selected }}
                  onPress={() => {
                    onChange?.(item.value);
                    setOpen(false);
                  }}
                  style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    minHeight: theme.control.lg,
                    paddingHorizontal: theme.space[3],
                    borderRadius: theme.radius.md,
                    backgroundColor: selected
                      ? theme.colors.brandSoft
                      : pressed
                        ? theme.colors.surfaceMuted
                        : 'transparent',
                  })}
                >
                  <Text style={{ ...theme.type.body, flex: 1, color: theme.colors.foreground }}>
                    {item.label}
                  </Text>
                  {selected ? (
                    <Icon name="check" size={theme.space[5] - 2} color={theme.colors.brand} />
                  ) : null}
                </Pressable>
              );
            }}
          />
        </View>
      </Modal>
    </View>
  );
}
