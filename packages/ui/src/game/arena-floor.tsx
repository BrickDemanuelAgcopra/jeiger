import { cn } from '../lib/cn.js';

export type ArenaTone = 'ember' | 'uv';

export interface ArenaFloorProps extends React.ComponentProps<'div'> {
  /**
   * Which glow the arena is lit by. `ember` is the default Phobos skin; `uv` is
   * what the design switches to for the waiting room and the reveal.
   */
  tone?: ArenaTone;
  /** Draw the lit horizon line where the floor meets the sky. */
  horizon?: boolean;
}

/**
 * The arena floor — a receding grid under a lit horizon.
 *
 * The web half of `packages/ui-native/src/game/ArenaFloor.tsx`. Same design,
 * different mechanism, and deliberately so: here the recession is a CSS
 * `perspective(…) rotateX(…)` over two repeating gradients, masked out toward
 * the horizon, which is exactly what the imported kit does. React Native has no
 * background image, no repeating gradient and no mask, so the native version
 * computes the perspective and draws it as SVG lines instead.
 *
 * The gradients themselves live in `src/styles/tokens.css` as `.jg-arena-grid`
 * and `.jg-arena-horizon`, next to `.jg-card-scrim` and for the same reason: a
 * multi-declaration recipe with a 3D transform and a mask is not a utility, and
 * writing it inline would put a length and a colour into a component. Its
 * colours are still `--color-brand` and `--color-uv`, so it flips with the
 * theme; `.jg-arena-uv` swaps which.
 *
 * Both halves are absolutely positioned and both are `aria-hidden`. A floor is
 * atmosphere.
 */
export function ArenaFloor({
  tone = 'ember',
  horizon = true,
  className,
  ...props
}: ArenaFloorProps) {
  const uv = tone === 'uv' ? 'jg-arena-uv' : '';

  return (
    <div
      data-slot="arena-floor"
      aria-hidden
      className={cn('pointer-events-none absolute inset-0 overflow-hidden', className)}
      {...props}
    >
      <div className={cn('jg-arena-grid absolute inset-x-[-30%] bottom-0 h-2/5', uv)} />
      {horizon ? (
        <div className={cn('jg-arena-horizon absolute inset-x-0 bottom-2/5 h-px', uv)} />
      ) : null}
    </div>
  );
}
