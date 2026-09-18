/**
 * The top card of the deck, and the gesture that likes or passes it (P73 · `DATE-1`).
 *
 * ## The gesture and the buttons are one action
 *
 * A drag right is `like`, a drag left `pass` (`swipeIntent`); the Pass and
 * Like buttons under the card call the same `onSwipe`. The buttons are not a
 * fallback — they are how a screen reader, a switch-access user and Detox's
 * `tap()` reach the deck — and a card that could only be flung would be a card
 * some people cannot answer.
 *
 * ## The card leaves only after the API answers
 *
 * A committed drag flies the card off, then `onSwipe` runs; if the write is
 * refused (the like quota, a 503 while the quota is unconfigured) the card
 * comes back, because the person has not in fact liked anybody. The deck, not
 * this component, decides what "answered" means.
 *
 * Under reduced motion the card neither tilts nor flies: it snaps home or
 * disappears, and the stamps are not drawn.
 */

import { useEffect, type ReactNode } from 'react';
import { Text, useWindowDimensions } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import type { SwipeAction } from '@jeiger/contracts';
import { useReducedMotion, useTheme } from '@jeiger/ui-native';

import { swipeIntent, swipeRotation } from '@/lib/dating/swipe-gesture';

export interface SwipeCardProps {
  children: ReactNode;
  /** Resolves `true` when the API took the swipe; `false` brings the card back. */
  onSwipe: (action: SwipeAction) => Promise<boolean>;
  /** A write is in flight: the card will not take a second one. */
  busy: boolean;
  testID?: string;
}

export function SwipeCard({ children, onSwipe, busy, testID }: SwipeCardProps) {
  const theme = useTheme();
  const reducedMotion = useReducedMotion();
  const { width } = useWindowDimensions();
  const x = useSharedValue(0);
  const y = useSharedValue(0);

  // A new card (the deck re-keys this component per person) starts centred.
  useEffect(() => {
    x.set(0);
    y.set(0);
  }, [x, y]);

  const settle = (accepted: boolean): void => {
    if (!accepted) {
      x.set(reducedMotion ? 0 : withSpring(0));
      y.set(reducedMotion ? 0 : withSpring(0));
    }
  };

  const commit = (action: SwipeAction): void => {
    void onSwipe(action).then(settle, () => settle(false));
  };

  // `Gesture.Pan` is the gesture handler's documented builder, not a component.
  // oxlint-disable-next-line react/capitalized-calls
  const pan = Gesture.Pan()
    .enabled(!busy)
    // Horizontal intent only: a vertical drag scrolls the screen underneath.
    .activeOffsetX([-12, 12])
    .failOffsetY([-24, 24])
    .onUpdate((event) => {
      x.set(event.translationX);
      y.set(event.translationY * 0.2);
    })
    .onEnd((event) => {
      const intent = swipeIntent(event.translationX, event.velocityX, width);
      if (intent === null) {
        x.set(reducedMotion ? 0 : withSpring(0));
        y.set(reducedMotion ? 0 : withSpring(0));
        return;
      }
      const off = (intent === 'like' ? 1 : -1) * width * 1.5;
      x.set(reducedMotion ? off : withTiming(off, { duration: 180 }));
      scheduleOnRN(commit, intent);
    });

  const cardStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: x.get() },
      { translateY: y.get() },
      { rotate: `${reducedMotion ? 0 : swipeRotation(x.get(), width)}deg` },
    ],
  }));
  const likeStamp = useAnimatedStyle(() => ({
    opacity: reducedMotion ? 0 : interpolate(x.get(), [0, width * 0.3], [0, 1], 'clamp'),
  }));
  const nopeStamp = useAnimatedStyle(() => ({
    opacity: reducedMotion ? 0 : interpolate(x.get(), [-width * 0.3, 0], [1, 0], 'clamp'),
  }));

  const stamp = {
    position: 'absolute' as const,
    top: theme.space[6],
    paddingHorizontal: theme.space[3],
    paddingVertical: theme.space[1],
    borderWidth: 2,
    borderRadius: theme.radius.sm,
  };

  return (
    <GestureDetector gesture={pan}>
      <Animated.View
        style={cardStyle}
        testID={testID ?? 'swipe-card'}
        // The drag is not the accessible path (the buttons are), so the card
        // announces what it is rather than an action it cannot perform.
        accessibilityHint="Swipe right to like or left to pass, or use the buttons below."
      >
        {children}
        <Animated.View
          pointerEvents="none"
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          style={[stamp, { left: theme.space[6], borderColor: theme.colors.success }, likeStamp]}
        >
          <Text style={{ ...theme.type.h3, color: theme.colors.success }}>LIKE</Text>
        </Animated.View>
        <Animated.View
          pointerEvents="none"
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          style={[stamp, { right: theme.space[6], borderColor: theme.colors.danger }, nopeStamp]}
        >
          <Text style={{ ...theme.type.h3, color: theme.colors.danger }}>NOPE</Text>
        </Animated.View>
      </Animated.View>
    </GestureDetector>
  );
}
