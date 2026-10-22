import { useState } from 'react';
import { Pressable, ScrollView, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import { glassChipRecipe, glassFill } from '../core/glassRecipe';
import { GlassMaterial, InsideGlass, frameFill, useGlassLayers } from '../surface/GlassMaterial';

export interface TabItem<TId extends string = string> {
  id: TId;
  label: string;
  count?: number;
}

export interface TabsProps<TId extends string = string> {
  items: readonly TabItem<TId>[];
  value?: TId;
  defaultValue?: TId;
  onChange?: (id: TId) => void;
  /**
   * `segmented` is a pill switcher for a small, mutually-exclusive choice —
   * Meetup / Date. `underline` is page-level sections with optional counts.
   */
  variant?: 'underline' | 'segmented';
  size?: 'sm' | 'md';
  /** Names the set, e.g. "Event type". A tab list with no name is an anonymous group. */
  label?: string;
  /** Forces the opaque fallback; left out, the device's Reduce Transparency setting decides. */
  reducedTransparency?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * Tabs.
 *
 * Segmented tabs invert when selected — the same decision `Tag` makes, for the
 * same reason: at this size a tint does not read as "on". **The segmented
 * track is glass (TASK-117u4)**: one `GlassMaterial` pill on the neutral
 * control glass, the segments drawn inside it with no blur of their own
 * (`glassChipRecipe`); reduced transparency draws the pre-glass track.
 *
 * Every tab is at least 44pt tall, and the underline variant scrolls
 * horizontally rather than squeezing labels, so a long section list stays
 * tappable.
 */
export function Tabs<TId extends string = string>({
  items,
  value,
  defaultValue,
  onChange,
  variant = 'underline',
  size = 'md',
  label,
  reducedTransparency,
  style,
  testID,
}: TabsProps<TId>) {
  const theme = useTheme();
  const layers = useGlassLayers(reducedTransparency);
  const [uncontrolled, setUncontrolled] = useState<TId | undefined>(defaultValue ?? items[0]?.id);
  const current = value ?? uncontrolled;

  const pick = (id: TId) => {
    if (value === undefined) setUncontrolled(id);
    onChange?.(id);
  };

  if (variant === 'segmented') {
    const track = glassChipRecipe(theme, false);
    const on = glassChipRecipe(theme, true);
    const trackFill = glassFill(track, layers, false);
    return (
      <View
        testID={testID}
        accessibilityRole="tablist"
        accessibilityLabel={label}
        style={[
          {
            flexDirection: 'row',
            padding: theme.space[1],
            gap: theme.space[1] / 2,
            backgroundColor: frameFill(layers, trackFill),
            borderRadius: theme.radius.pill,
            alignSelf: 'flex-start',
          },
          style,
        ]}
      >
        <GlassMaterial
          layers={layers}
          radius={theme.radius.pill}
          fill={trackFill}
          border={layers.reduced ? track.solid.border : track.border}
          compact
          intensity={theme.glass.overlayIntensity}
          {...(testID === undefined ? {} : { testID })}
        />
        <InsideGlass.Provider value>
          {items.map((item) => {
            const selected = item.id === current;
            return (
              <Pressable
                key={item.id}
                accessibilityRole="tab"
                accessibilityLabel={item.label}
                accessibilityState={{ selected }}
                hitSlop={theme.space[2]}
                onPress={() => pick(item.id)}
                style={{
                  height:
                    size === 'sm'
                      ? theme.space[6] + theme.space[1]
                      : theme.space[8] + theme.space[1] / 2,
                  paddingHorizontal: theme.space[4],
                  borderRadius: theme.radius.pill,
                  backgroundColor: selected ? on.fill : 'transparent',
                  justifyContent: 'center',
                }}
              >
                <Text
                  style={{
                    ...theme.type.bodySm,
                    fontFamily: theme.fonts.body.semibold,
                    fontSize:
                      size === 'sm' ? theme.type.caption.fontSize : theme.type.bodySm.fontSize,
                    color: selected ? on.foreground : theme.colors.foregroundMuted,
                  }}
                >
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </InsideGlass.Provider>
      </View>
    );
  }

  return (
    <ScrollView
      testID={testID}
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole="tablist"
      accessibilityLabel={label}
      style={style}
      contentContainerStyle={{
        gap: theme.space[6],
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      }}
    >
      {items.map((item) => {
        const selected = item.id === current;
        return (
          <Pressable
            key={item.id}
            accessibilityRole="tab"
            accessibilityLabel={item.label}
            accessibilityState={{ selected }}
            onPress={() => pick(item.id)}
            style={{
              height: theme.control.hitTarget,
              flexDirection: 'row',
              alignItems: 'center',
              gap: theme.space[2] - theme.space[1] / 2,
            }}
          >
            <Text
              style={{
                ...theme.type.bodySm,
                fontFamily: theme.fonts.body.semibold,
                color: selected ? theme.colors.foreground : theme.colors.foregroundSubtle,
              }}
            >
              {item.label}
            </Text>
            {item.count === undefined ? null : (
              <View
                style={{
                  paddingHorizontal: theme.space[2] - theme.space[1] / 2,
                  paddingVertical: theme.space[1] - 1,
                  borderRadius: theme.radius.xs + 2,
                  backgroundColor: theme.colors.surfaceMuted,
                }}
              >
                <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
                  {item.count}
                </Text>
              </View>
            )}
            <View
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                bottom: 0,
                height: 2,
                borderRadius: 1,
                backgroundColor: selected ? theme.colors.brand : 'transparent',
              }}
            />
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
