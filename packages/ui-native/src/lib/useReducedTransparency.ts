import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

/**
 * Whether the device asks for less transparency (iOS Settings → Accessibility →
 * Display & Text Size → Reduce Transparency).
 *
 * `GlassSurface` reads it and draws the opaque surface instead of a blur: the
 * setting exists for people who cannot read text over moving, half-seen
 * content, which is exactly what a glass panel is. Android has no such setting
 * and React Native resolves `false` there.
 *
 * The same shape as `useReducedMotion`, for the same reasons: it starts
 * `false` rather than blocking the first frame on an asynchronous read, and it
 * subscribes, because the switch can be flipped while the app is open.
 */
export function useReducedTransparency(): boolean {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    let live = true;

    void (async () => {
      const enabled = await AccessibilityInfo.isReduceTransparencyEnabled();
      if (live) setReduced(enabled);
    })();

    const subscription = AccessibilityInfo.addEventListener(
      'reduceTransparencyChanged',
      setReduced,
    );

    return () => {
      live = false;
      subscription.remove();
    };
  }, []);

  return reduced;
}
