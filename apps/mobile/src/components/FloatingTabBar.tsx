/**
 * The tab bar (TASK-231): one floating glass capsule over the scene, the
 * current tab a pill of the brand plate holding its icon and its name, the
 * others an icon each — the floating bar most ride-hailing and delivery apps
 * use, in JEIGER's glass.
 *
 * It replaces the navigator's own bar through `tabBar`, so the screens, the
 * `tab-*` testIDs Detox taps and the inbox badge are the options the layout
 * already sets; only the drawing changed. Where the bar sits and how much a
 * screen leaves for it are still `floatingTabBar` (`src/lib/chrome.ts`).
 *
 * The pill grows into place with `LayoutAnimation` when the tab changes, and
 * snaps under Reduce Motion. Every tab is a `tab` with its name as its label
 * and `selected` when current, so a screen reader hears "Messages, tab, 2 of
 * 5, selected" though the name is only drawn on the current one.
 */

import { type ComponentProps } from 'react';
import { LayoutAnimation, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { Tabs } from 'expo-router/js-tabs';
import { GlassSurface, useReducedMotion, useTheme } from '@jeiger/ui-native';

import { floatingTabBar } from '@/lib/chrome';

/** The navigator's own bar props, read off `Tabs` (its type is not exported). */
export type FloatingTabBarProps = Parameters<NonNullable<ComponentProps<typeof Tabs>['tabBar']>>[0];

/** How much wider the current tab is than the others: room for "Messages". */
const CURRENT_GROW = 2.3;

export function FloatingTabBar({ state, descriptors, navigation }: FloatingTabBarProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const bar = floatingTabBar(theme, insets.bottom);
  const reduced = useReducedMotion();

  return (
    <View
      testID="floating-tab-bar"
      accessibilityRole="tablist"
      style={[
        styles.bar,
        {
          left: bar.side,
          right: bar.side,
          bottom: bar.bottom,
          height: bar.height,
          borderRadius: bar.radius,
          padding: theme.space[2],
          gap: theme.space[1],
        },
      ]}
    >
      <GlassSurface depth="float" padding={0} radius={bar.radius} style={StyleSheet.absoluteFill} />
      {state.routes.map((route, index) => {
        const descriptor = descriptors[route.key];
        if (descriptor === undefined) return null;
        const { options } = descriptor;
        const current = state.index === index;
        const name = options.title ?? route.name;
        const badge = options.tabBarBadge;
        const color = current ? theme.colors.brandForeground : theme.colors.foregroundMuted;

        const press = (): void => {
          const event = navigation.emit({
            type: 'tabPress',
            target: route.key,
            canPreventDefault: true,
          });
          if (current || event.defaultPrevented) return;
          if (!reduced) {
            LayoutAnimation.configureNext(LayoutAnimation.create(220, 'easeInEaseOut', 'scaleXY'));
          }
          navigation.navigate(route.name, route.params);
        };

        return (
          <Pressable
            key={route.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: current }}
            accessibilityLabel={badge === undefined ? name : `${name}, ${String(badge)} unread`}
            testID={options.tabBarButtonTestID}
            onPress={press}
            onLongPress={() => navigation.emit({ type: 'tabLongPress', target: route.key })}
            style={({ pressed }) => [
              styles.tab,
              {
                flex: current ? CURRENT_GROW : 1,
                borderRadius: bar.radius,
                gap: theme.space[2],
                paddingHorizontal: theme.space[3],
                opacity: pressed && !current ? 0.7 : 1,
              },
              current
                ? {
                    backgroundColor: theme.glass.plates.brand,
                    borderColor: theme.glass.plates.brandBorder,
                    borderWidth: StyleSheet.hairlineWidth,
                  }
                : null,
            ]}
          >
            <View>
              {options.tabBarIcon?.({ focused: current, color, size: 22 })}
              {badge === undefined ? null : (
                <View
                  style={[
                    styles.badge,
                    {
                      backgroundColor: theme.colors.danger,
                      borderColor: theme.colors.canvas,
                      paddingHorizontal: theme.space[1],
                    },
                  ]}
                >
                  <Text
                    style={{
                      ...theme.type.caption,
                      fontFamily: theme.fonts.body.semibold,
                      color: theme.colors.dangerForeground,
                    }}
                  >
                    {typeof badge === 'number' && badge > 99 ? '99+' : String(badge)}
                  </Text>
                </View>
              )}
            </View>
            {current ? (
              <Text
                numberOfLines={1}
                style={{
                  ...theme.type.bodySm,
                  fontFamily: theme.fonts.body.semibold,
                  color,
                  flexShrink: 1,
                }}
              >
                {name}
              </Text>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  tab: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  badge: {
    position: 'absolute',
    top: -6,
    right: -10,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
