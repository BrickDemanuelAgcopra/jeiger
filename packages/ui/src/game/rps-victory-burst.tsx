import type { RpsVictoryAnimation } from '@jeiger/contracts';
import { cn } from '../lib/cn.js';

export interface RpsVictoryBurstProps extends React.ComponentProps<'div'> {
  /** The match winner's equipped animation (`RpsViewState.victory`). */
  animation: RpsVictoryAnimation;
  /**
   * WCAG 2.3.3: nothing plays. The result sheet already says who won, so the
   * burst is decoration and there is nothing to replace it with.
   */
  reducedMotion?: boolean;
}

/** Where each particle starts and how late, so every run is the same picture. */
const SPOTS = [8, 22, 35, 48, 61, 74, 87, 15, 42, 68, 29, 81] as const;

/**
 * The winner's victory animation over the arena (P102c · `RPS-8`; PDD §9.4).
 *
 * A cosmetic the winner equipped, played on both screens when the match is
 * decided. It is **decoration only**: hidden from the accessibility tree,
 * taking no clicks (it sits over the result sheet's trigger and the canvas),
 * and absent under reduced motion. The four kinds are the closed
 * `RPS_VICTORY_ANIMATIONS` list, drawn in the system's own tokens — a
 * catalogue item names which one, never a colour or an asset URL.
 *
 * The web half of `packages/ui-native/src/game/RpsVictoryBurst.tsx`.
 */
export function RpsVictoryBurst({
  animation,
  reducedMotion = false,
  className,
  ...props
}: RpsVictoryBurstProps) {
  if (reducedMotion) return null;
  return (
    <div
      aria-hidden
      data-slot="rps-victory"
      data-animation={animation}
      className={cn('pointer-events-none absolute inset-0 overflow-hidden', className)}
      {...props}
    >
      {animation === 'confetti'
        ? SPOTS.map((left, index) => (
            <span
              key={left}
              className={cn(
                'absolute top-0 size-2 rounded-xs',
                index % 3 === 0 ? 'bg-brand' : index % 3 === 1 ? 'bg-uv' : 'bg-warning',
              )}
              style={{
                left: `${left}%`,
                animation: 'var(--animate-victory-fall)',
                animationDelay: `${(index % 6) * 120}ms`,
              }}
            />
          ))
        : null}
      {animation === 'fireworks'
        ? [25, 50, 75].map((left, index) => (
            <span
              key={left}
              className="absolute top-1/4 size-24 -translate-x-1/2 rounded-pill border-4 border-dotted border-brand"
              style={{
                left: `${left}%`,
                animation: 'var(--animate-victory-pop)',
                animationDelay: `${index * 300}ms`,
              }}
            />
          ))
        : null}
      {animation === 'spotlight' ? (
        <span
          className="absolute inset-y-0 left-1/4 w-1/2 bg-[radial-gradient(closest-side,var(--color-brand),transparent)] opacity-0"
          style={{ animation: 'var(--animate-victory-sweep)' }}
        />
      ) : null}
      {animation === 'shockwave'
        ? [0, 1].map((index) => (
            <span
              key={index}
              className="absolute left-1/2 top-1/2 size-40 -translate-x-1/2 -translate-y-1/2 rounded-pill border-2 border-uv"
              style={{
                animation: 'var(--animate-victory-ring)',
                animationDelay: `${index * 400}ms`,
              }}
            />
          ))
        : null}
    </div>
  );
}
