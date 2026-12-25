/**
 * What colours the hall is (TASK-298, PRD §12 q1502).
 *
 * The free arena is the site's own: the viewer's half is ember, the other
 * seat's is uv, over the dark steps. An equipped `arena_theme` repaints the
 * room from its floor, grid and accent, and an equipped `skin` lights its
 * seat's half with that glow (PDD §9.4), so what somebody bought still shows.
 *
 * A canvas cannot read a CSS variable, so every colour goes through the
 * browser: written on a hidden element and read back resolved, `color-mix`
 * included.
 */

import { DEFAULT_ARENA_SKIN_ID } from '@jeiger/contracts';

import { DEFAULT_GLOW } from '@/lib/game/cosmetics';
import type { ScenePose } from '@/lib/game/scene-pose';
import type { HallLook, Shades } from '@/components/play/hall';

/** The pick window's last stretch, as the ring has always shown it. */
const DANGER = '#ef4444';
const INK = 'var(--color-regolith-0)';
const BONE = 'var(--color-bone)';

const mix = (a: string, b: string, percentOfA: number): string =>
  `color-mix(in oklab, ${a} ${percentOfA}%, ${b})`;

const own = (family: 'ember' | 'uv'): Shades => ({
  deep: `var(--color-${family}-700)`,
  low: `var(--color-${family}-600)`,
  mid: `var(--color-${family}-500)`,
  high: `var(--color-${family}-300)`,
});

/** A bought glow's four steps, darkened and lightened from the one colour it names. */
const lit = (glow: string): Shades => ({
  deep: mix(glow, INK, 58),
  low: mix(glow, INK, 78),
  mid: glow,
  high: mix(glow, BONE, 62),
});

/** The look as CSS colours, before a browser resolves them. */
export function hallColours(pose: ScenePose): HallLook {
  const { skin, hands } = pose;
  const themed = skin.id !== DEFAULT_ARENA_SKIN_ID;
  const waiting = pose.mood === 'waiting';
  return {
    me: hands.me === DEFAULT_GLOW ? own('ember') : lit(hands.me),
    opponent: hands.opponent === DEFAULT_GLOW ? own('uv') : lit(hands.opponent),
    ink: themed ? mix(skin.floor, INK, 80) : INK,
    dusk: themed
      ? mix(skin.grid, INK, 70)
      : mix('color-mix(in oklch, var(--color-ember-700), var(--color-uv-700))', INK, 52),
    light: themed ? mix(skin.accent, BONE, 35) : BONE,
    plinth: themed ? mix(skin.floor, BONE, 88) : 'var(--color-regolith-100)',
    ring: pose.ring ?? (waiting ? 1 : null),
    ringColour: pose.urgent ? DANGER : waiting ? skin.accent : skin.glow,
  };
}

/** The same look in colours a canvas takes, read back through `probe`. */
export function resolveLook(look: HallLook, probe: HTMLElement): HallLook {
  const seen = (colour: string): string => {
    probe.style.color = colour;
    return getComputedStyle(probe).color || colour;
  };
  const shades = (s: Shades): Shades => ({
    deep: seen(s.deep),
    low: seen(s.low),
    mid: seen(s.mid),
    high: seen(s.high),
  });
  return {
    ...look,
    me: shades(look.me),
    opponent: shades(look.opponent),
    ink: seen(look.ink),
    dusk: seen(look.dusk),
    light: seen(look.light),
    plinth: seen(look.plinth),
    ringColour: seen(look.ringColour),
  };
}
