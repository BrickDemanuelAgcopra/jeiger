'use client';

import type { CSSProperties } from 'react';
import type { RpsHandKind } from '@jeiger/contracts';
import { cn } from '../lib/cn.js';
import { Icon, type IconName } from '../components/icon.js';

export interface RpsHandProps {
  kind: RpsHandKind;
  size?: number;
  selected?: boolean;
  /** The pick is committed; the tile no longer responds. */
  locked?: boolean;
  /** The opponent's tile before the reveal — a face-down slab. */
  hidden?: boolean;
  /**
   * Makes the tile part of a radio group.
   *
   * Supplying `onSelect` and `name` is what turns it into a control; without
   * them it is a rendered hand — the reveal pair and the opponent's sealed slab
   * are not things anyone can click, and giving them a disabled button would put
   * three dead controls in the tab order.
   */
  onSelect?: (kind: RpsHandKind) => void;
  name?: string;
  /** Caption under the tile. `null` hides it. */
  label?: string | null;
  /**
   * Where the tile sits in its pick row (0, 1, 2). A control with an `order`
   * builds in one after the other — a line that snaps open into its panel —
   * and its hand bursts out of the frame on hover, focus or selection
   * (TASK-154, PRD §12 q1251). Reduced motion lands every one at rest.
   */
  order?: number;
  className?: string;
  'data-testid'?: string;
}

const ICON: Readonly<Record<RpsHandKind, IconName>> = {
  rock: 'grab',
  paper: 'hand',
  scissors: 'scissors',
};

/** The burst's outline: the tile's own glow (`shadow-glow-uv` on scissors). */
const BOLT: Readonly<Record<RpsHandKind, string>> = {
  rock: 'text-ember-300',
  paper: 'text-ember-300',
  scissors: 'text-uv',
};

/**
 * A jagged ring, as points on a 100 × 100 box: sixteen spikes alternating
 * between two radii, so the burst reads as an electric outline, not a halo.
 */
const BOLT_POINTS = Array.from({ length: 32 }, (_, i) => {
  const angle = (i / 32) * Math.PI * 2;
  const radius = i % 2 === 0 ? 49 : 40;
  return `${(50 + Math.cos(angle) * radius).toFixed(1)},${(50 + Math.sin(angle) * radius).toFixed(1)}`;
}).join(' ');

const FACE: Readonly<Record<RpsHandKind, string>> = {
  rock: 'bg-rps-rock text-bone',
  paper: 'bg-rps-paper text-regolith-0',
  scissors: 'bg-rps-scissors text-bone',
};

/**
 * A pick tile for the 2D Rock-Paper-Scissors fallback.
 *
 * The web half of `packages/ui-native/src/game/RpsHand.tsx` — same props, same
 * colours, so P62's `rps.render_mode = "2d"` fallback and P63's are the same
 * design. The 3D mode is a React Three Fiber scene; the fallback exists so a
 * low-end device, a GL failure or an accessibility preference never blocks a
 * game that money depends on (PDD §9.3).
 *
 * ## It is a real radio, not a button with `role="radio"`
 *
 * The three tiles are one choice among three, which is what a radio group is.
 * Using `<input type="radio">` inside a `<fieldset>` — the input visually
 * hidden, the tile art as its label — means the browser supplies arrow-key
 * roving focus, the "3 of 3" announcement and the tab-stop semantics, instead
 * of this package reimplementing them and getting one of them subtly wrong.
 * `RpsArena2D` supplies the `<fieldset>` and the shared `name`.
 *
 * (jsdom does not implement radio arrow-key navigation, so the unit tests cover
 * focus and selection; the arrow keys themselves are the browser's, and P62's
 * Playwright run is where they are exercised for real.)
 *
 * **The tile never decides anything.** Selecting one is a local intent; the
 * commit-reveal handshake and the result are the server's.
 */
export function RpsHand({
  kind,
  size = 104,
  selected,
  locked,
  hidden,
  onSelect,
  name,
  label,
  order,
  className,
  'data-testid': testId,
}: RpsHandProps) {
  const caption = label === undefined ? kind : label;
  const interactive = Boolean(onSelect && name);

  const art = (
    <Tile
      kind={kind}
      size={size}
      selected={selected}
      locked={locked}
      hidden={hidden}
      animated={interactive && order !== undefined}
    />
  );

  const captionNode =
    caption === null ? null : (
      <span className={cn('type-label', selected ? 'text-foreground' : 'text-foreground-subtle')}>
        {caption}
      </span>
    );

  if (!interactive) {
    return (
      <div
        data-slot="rps-hand"
        data-testid={testId}
        aria-label={hidden ? 'Opponent pick, hidden' : `${kind}`}
        className={cn('grid justify-items-center gap-2 p-1', className)}
      >
        {art}
        {captionNode}
      </div>
    );
  }

  return (
    <label
      data-slot="rps-hand"
      data-testid={testId}
      className={cn(
        'group grid justify-items-center gap-2 rounded-lg p-1',
        'has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring',
        locked ? 'cursor-default' : 'cursor-pointer',
        className,
      )}
      style={order === undefined ? undefined : ({ '--jg-order': order } as CSSProperties)}
    >
      <input
        type="radio"
        name={name}
        value={kind}
        checked={Boolean(selected)}
        disabled={Boolean(locked)}
        onChange={() => onSelect?.(kind)}
        aria-label={`Pick ${kind}`}
        className="sr-only"
      />
      {art}
      {captionNode}
    </label>
  );
}

/** The extruded slab itself — the same art whether or not it is a control. */
function Tile({
  kind,
  size,
  selected,
  locked,
  hidden,
  animated,
}: Pick<RpsHandProps, 'kind' | 'selected' | 'locked' | 'hidden'> & {
  size: number;
  animated: boolean;
}) {
  const depth = Math.round(size * 0.1);
  /*
   * TASK-154: a pick control's hand bursts out of its frame while it is
   * hovered or focused, and stays out once chosen. A locked, unchosen tile
   * keeps still — it is no longer a choice.
   */
  const bursts = animated && !hidden && !(locked && !selected);

  return (
    <span
      aria-hidden
      className={cn(
        'relative block transition-transform duration-(--dur-fast) group-active:scale-(--press-scale) motion-reduce:transition-none',
        animated ? 'origin-bottom animate-tile-build' : '',
      )}
      style={{ width: size + depth, height: size + depth }}
    >
      {/* Two offset slabs read as an extruded edge — the flat stand-in for the
          3D mode's actual geometry. */}
      <span
        className="jg-tile-shadow absolute rounded-[22%]"
        style={{ left: depth * 0.6, top: depth, width: size, height: size }}
      />
      <span
        className={cn('absolute rounded-[22%] opacity-55', FACE[kind])}
        style={{ left: depth * 0.4, top: depth * 0.7, width: size, height: size }}
      />

      <span
        className={cn(
          'absolute left-0 top-0 grid place-items-center rounded-[22%] border',
          hidden ? 'border-border-strong bg-surface-muted text-foreground-subtle' : FACE[kind],
          selected ? 'border-bone' : 'border-border-strong',
          selected ? (kind === 'scissors' ? 'shadow-glow-uv' : 'shadow-glow-ember') : 'shadow-lg',
          locked && !selected ? 'opacity-40' : '',
        )}
        style={{ width: size, height: size }}
      >
        {hidden ? (
          <span className="type-label">locked</span>
        ) : (
          <span
            data-slot="rps-hand-glyph"
            className={cn(
              'relative grid place-items-center',
              bursts && selected ? 'animate-tile-burst' : '',
              bursts && !selected
                ? 'group-hover:animate-tile-burst group-has-[:focus-visible]:animate-tile-burst'
                : '',
            )}
          >
            {bursts ? (
              <svg
                viewBox="0 0 100 100"
                className={cn(
                  'pointer-events-none absolute -inset-[45%] opacity-0',
                  'group-hover:animate-tile-bolt group-has-[:focus-visible]:animate-tile-bolt',
                  BOLT[kind],
                )}
              >
                <polygon
                  points={BOLT_POINTS}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={3}
                  strokeLinejoin="miter"
                />
              </svg>
            ) : null}
            <Icon name={ICON[kind]} size={size * 0.46} strokeWidth={1.6} />
          </span>
        )}
      </span>
    </span>
  );
}
