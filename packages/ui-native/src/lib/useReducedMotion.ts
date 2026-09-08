import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

/**
 * Whether the device asks for reduced motion (WCAG 2.1 AA, 2.3.3).
 *
 * The web side gets this for free: `packages/config/tailwind/preset.css`
 * collapses `--dur-*`, `--tilt-max` and `--press-scale` to zero inside a
 * `prefers-reduced-motion` block, so every transition in the system is disarmed
 * at the token source. React Native has no media queries and no cascade — an
 * `Animated.spring` runs whatever the user asked for — so the preference has to
 * be read and passed to each animated component.
 *
 * Two things it does deliberately:
 *
 * - **Starts `false` and corrects itself.** `isReduceMotionEnabled()` is
 *   asynchronous, and blocking the first frame on it would flash an empty
 *   screen. An animation that plays once before the correction arrives is the
 *   smaller harm; every component here also *stops* animating when it flips.
 * - **Subscribes.** The setting can change while the app is open (iOS Control
 *   Centre, Android quick settings), and a game a user is mid-cycle in is
 *   exactly when somebody reaches for it.
 *
 * `RpsArena2D`, `RpsResultSheet` and `MechGlyph` take `reducedMotion` as a
 * **prop** rather than calling this themselves, so a test can drive both
 * variants without mocking a native module, and so an app that already knows
 * the preference does not read it twice.
 */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    let live = true;

    void (async () => {
      const enabled = await AccessibilityInfo.isReduceMotionEnabled();
      if (live) setReduced(enabled);
    })();

    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);

    return () => {
      live = false;
      subscription.remove();
    };
  }, []);

  return reduced;
}
