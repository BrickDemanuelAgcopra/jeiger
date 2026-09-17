'use client';

/**
 * `prefers-reduced-motion: reduce`, as a hook (P62 · TASK-062).
 *
 * The web design system needs no such hook: `packages/config/tailwind/preset.css`
 * zeroes every duration token under the media query, so CSS motion disarms
 * itself. A 3D scene is not CSS. Choosing the 2D arena over the canvas is a
 * decision a React tree makes, and this is the one place it reads the
 * preference — the same shape as `packages/ui-native`'s `useReducedMotion`.
 *
 * The first render returns `false` on both sides so the server and the
 * client hydrate the same markup; the preference is read in an effect and the
 * tree re-renders once. A test sets `window.matchMedia` before rendering.
 */

import { useEffect, useState } from 'react';

const QUERY = '(prefers-reduced-motion: reduce)';

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(QUERY);
    const update = (): void => setReduced(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  return reduced;
}
