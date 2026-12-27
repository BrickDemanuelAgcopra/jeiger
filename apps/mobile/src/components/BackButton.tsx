/**
 * The way back, on every screen that is not a tab (owner, 2026-12-26, TASK-304).
 *
 * `ScreenHeader` draws it by itself, so a screen cannot forget it — until this
 * task no pushed screen had one, and the only way back was the phone's own
 * gesture.
 *
 * With history it goes back one screen. With none — a link or a notification
 * opened this screen — a signed-in person goes to Home rather than nowhere, and
 * a signed-out one gets no button: there is nowhere to go but sign-in, which
 * would be a loop on the sign-in screen itself. A `floating` one is always
 * drawn: its screen is public, so sign-in is somewhere else.
 */

import { use } from 'react';
import { Pressable, type StyleProp, type ViewStyle } from 'react-native';
import { router } from 'expo-router';
import { BottomTabBarHeightContext } from 'expo-router/js-tabs';
import { Icon, useTheme } from '@jeiger/ui-native';

import { useSession } from '@/lib/session/use-session';

/** Back one screen, or Home when this screen was the first one opened. */
export function goBack(): void {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

export function BackButton({
  floating = false,
  style,
}: {
  /** Over a photograph: on its own plate, so it reads on any picture. */
  readonly floating?: boolean;
  readonly style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const { status } = useSession();
  const inTabs = use(BottomTabBarHeightContext) !== undefined;

  const nowhere = !floating && !router.canGoBack() && status !== 'signed-in';
  if (inTabs || nowhere) return null;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Back"
      onPress={goBack}
      hitSlop={theme.space[1]}
      testID="screen-back"
      style={({ pressed }) => [
        {
          width: theme.control.hitTarget,
          height: theme.control.hitTarget,
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: theme.radius.card,
          borderCurve: 'continuous',
          opacity: pressed ? theme.opacity.muted : 1,
        },
        floating ? { backgroundColor: theme.colors.glass } : { marginLeft: -theme.space[2] },
        style,
      ]}
    >
      <Icon name="chevron-left" size={theme.space[6]} color={theme.colors.foreground} />
    </Pressable>
  );
}
