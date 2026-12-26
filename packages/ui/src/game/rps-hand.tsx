'use client';

import { useEffect, useRef, type CSSProperties } from 'react';
import type { RpsHandKind } from '@jeiger/contracts';
import { cn } from '../lib/cn.js';
import { RpsBurst, RpsCharacter, type RpsCharacterMood } from './rps-character.js';
import { runRig, RpsRig, type RpsRigAct } from './rps-rig.js';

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
   * and its character breathes, blinks and follows the pointer, crouches when
   * hovered, and swells with a burst when chosen while the
   * others doze (TASK-154, TASK-298; PRD §12 q1251, q1502). Reduced motion
   * keeps the poses, not the moves.
   */
  order?: number;
  /** Another tile in the row is the chosen one: this one dozes. */
  passedOver?: boolean;
  className?: string;
  'data-testid'?: string;
}

/**
 * The panel behind each character: a tint of its colour, not the colour
 * itself — a rock character on a solid rock square would vanish (TASK-154).
 */
const FACE: Readonly<Record<RpsHandKind, string>> = {
  rock: 'bg-linear-to-b from-ember-500/25 to-ember-500/5',
  paper: 'bg-linear-to-b from-regolith-800/25 to-regolith-800/5',
  scissors: 'bg-linear-to-b from-uv-500/25 to-uv-500/5',
};

/** A chosen tile's edge, in its sign's colour. */
const EDGE: Readonly<Record<RpsHandKind, string>> = {
  rock: 'border-ember-300',
  paper: 'border-bone',
  scissors: 'border-uv-300',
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
  passedOver = false,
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
      passedOver={passedOver}
    />
  );

  const captionNode =
    caption === null ? null : (
      <span
        className={cn(
          'type-body-sm font-medium capitalize',
          selected ? 'text-foreground' : 'text-foreground-muted',
        )}
      >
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
      data-pickable={order === undefined ? undefined : ''}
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

/**
 * The tile itself — the same art whether or not it is a control: one dark face
 * with a hairline edge, lit faintly from above in its sign's colour. Chosen, the
 * edge and a glow say so (TASK-300 took away the slabs stacked behind it).
 */
function Tile({
  kind,
  size,
  selected,
  locked,
  hidden,
  animated,
  passedOver,
}: Pick<RpsHandProps, 'kind' | 'selected' | 'locked' | 'hidden'> & {
  size: number;
  animated: boolean;
  passedOver: boolean;
}) {
  const character = useTileRig(kind, animated, selected === true, passedOver, locked === true);

  return (
    <span
      aria-hidden
      data-part="tile"
      className={cn(
        'relative block rounded-[24%] transition-transform duration-(--dur-fast) group-active:scale-(--press-scale) motion-reduce:transition-none',
        /* Its own layer: a character redrawn every frame would otherwise make the
           browser repaint the page around it, and any glass over that page. */
        animated ? 'origin-bottom animate-tile-build will-change-transform' : '',
        // A swollen character stands in front of its neighbours.
        animated && selected ? 'z-1' : '',
      )}
      style={{ width: size, height: size }}
    >
      <span
        className={cn(
          'absolute inset-0 grid place-items-center rounded-[24%] border bg-surface transition-[border-color,box-shadow,opacity] duration-(--dur-base)',
          hidden ? 'border-border-strong bg-surface-muted text-foreground-subtle' : '',
          selected ? EDGE[kind] : 'border-border',
          selected ? (kind === 'scissors' ? 'shadow-glow-uv' : 'shadow-glow-ember') : 'shadow-md',
          locked && !selected ? 'opacity-40' : '',
        )}
      >
        {hidden ? (
          <span className="type-label">locked</span>
        ) : (
          <>
            <span className={cn('absolute inset-0 rounded-[24%]', FACE[kind])} />
            {/* TASK-154: the hand is a character, moved by its rig (TASK-298);
                the burst plays once each time this tile becomes the chosen one. */}
            <RpsCharacter
              ref={character}
              kind={kind}
              size={Math.round(size * 0.9)}
              mood={selected ? 'happy' : passedOver ? 'asleep' : 'idle'}
              still={!animated}
              className="relative origin-[50%_95%]"
            />
            {animated && selected ? <RpsBurst key={kind} /> : null}
          </>
        )}
      </span>
    </span>
  );
}

/** Whether this browser wants spatial motion; `false` where it cannot say. */
function motionWelcome(): boolean {
  return (
    typeof globalThis.matchMedia === 'function' &&
    globalThis.matchMedia('(prefers-reduced-motion: no-preference)').matches
  );
}

/**
 * Gives a pick tile's character its motion, and the tile's state as acts.
 *
 * The rig writes to the drawing, never to React state, and only while the tile
 * is a control in a row. It is not created under reduced motion, where the
 * drawing keeps the mood React gave it.
 */
function useTileRig(
  kind: RpsHandKind,
  animated: boolean,
  selected: boolean,
  passedOver: boolean,
  locked: boolean,
): React.RefObject<SVGSVGElement | null> {
  const svg = useRef<SVGSVGElement>(null);
  const rig = useRef<RpsRig | null>(null);
  const perked = useRef(false);

  const act: RpsRigAct = selected ? 'swell' : passedOver ? 'doze' : 'rest';
  const mood: RpsCharacterMood = selected ? 'happy' : passedOver ? 'asleep' : 'idle';

  // What the tile is doing now, for a rig made after it began.
  const now = useRef({ act, mood });
  useEffect(() => {
    now.current = { act, mood };
    perked.current = false;
    rig.current?.set(act, mood);
  }, [act, mood]);

  useEffect(() => {
    const el = svg.current;
    if (!animated || el === null || !motionWelcome()) return;
    const made = new RpsRig(el, kind, { tile: true });
    made.set(now.current.act, now.current.mood);
    rig.current = made;
    const stop = runRig(made);
    return () => {
      stop();
      rig.current = null;
    };
  }, [animated, kind]);

  useEffect(() => {
    const el = svg.current;
    const tile = el?.closest('[data-slot="rps-hand"]');
    if (!animated || el === null || !(tile instanceof HTMLElement)) return;
    const perk = (): void => {
      if (selected || locked || perked.current) return;
      perked.current = true;
      rig.current?.set('hop', 'happy');
    };
    const settle = (): void => {
      if (!perked.current) return;
      perked.current = false;
      rig.current?.set(act, mood);
    };
    const follow = (event: PointerEvent): void => {
      const box = el.getBoundingClientRect();
      const x = event.clientX - (box.x + box.width / 2);
      const y = event.clientY - (box.y + box.height / 2);
      const far = Math.max(1, Math.hypot(x, y));
      const much = Math.min(1, far / 110) / far;
      rig.current?.lookAt([x * much, y * much]);
    };
    const away = (): void => {
      settle();
      rig.current?.lookAt(null);
    };
    tile.addEventListener('pointerenter', perk);
    tile.addEventListener('pointermove', follow, { passive: true });
    tile.addEventListener('pointerleave', away);
    tile.addEventListener('focusin', perk);
    tile.addEventListener('focusout', settle);
    return () => {
      tile.removeEventListener('pointerenter', perk);
      tile.removeEventListener('pointermove', follow);
      tile.removeEventListener('pointerleave', away);
      tile.removeEventListener('focusin', perk);
      tile.removeEventListener('focusout', settle);
    };
  }, [animated, selected, locked, act, mood]);

  return svg;
}
