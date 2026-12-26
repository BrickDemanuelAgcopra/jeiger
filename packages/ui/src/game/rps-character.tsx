'use client';

import { useId, type ComponentProps, type CSSProperties } from 'react';
import type { RpsHandKind } from '@jeiger/contracts';

import { cn } from '../lib/cn.js';
import { fingerShape, palmPath, RPS_HAND_POSE, RPS_SKIN, thumbTransform } from './rps-hand-pose.js';

/**
 * How the character looks right now. Each mood only swaps parts — eyes and
 * mouths — so it reads the same with motion off.
 *
 * - `idle`: a smile.
 * - `happy`: the laugh (chosen, or the winner).
 * - `asleep`: eyes shut (a pick that was not chosen).
 * - `dizzy`: crossed eyes and a wobbly frown (the loser).
 */
export type RpsCharacterMood = 'idle' | 'happy' | 'asleep' | 'dizzy';

export interface RpsCharacterProps extends Omit<ComponentProps<'svg'>, 'children'> {
  kind: RpsHandKind;
  mood?: RpsCharacterMood;
  /** Rendered width and height in px. */
  size?: number;
  /** A small chip that never moves: the glove alone, without its legs. */
  still?: boolean;
}

/*
 * Theme-independent, like the tile's extruded shadow: a hand is lit by the
 * arena, not by the surface under it, and its face stays legible on either.
 */
const INK = 'var(--color-regolith-0)';
const BONE = 'var(--color-bone)';

/** The parts of a face that come and go, by their `data-part`. */
export type RpsFacePart =
  | 'eyes-open'
  | 'eyes-happy'
  | 'eyes-shut'
  | 'eyes-x'
  | 'mouth-smile'
  | 'mouth-open'
  | 'mouth-sad'
  | 'mouth-o';

/** Which face parts each mood shows. `RpsRig` cross-fades between the same rows. */
export const RPS_FACE: Readonly<Record<RpsCharacterMood, readonly RpsFacePart[]>> = {
  idle: ['eyes-open', 'mouth-smile'],
  happy: ['eyes-happy', 'mouth-open'],
  asleep: ['eyes-shut', 'mouth-smile'],
  dizzy: ['eyes-x', 'mouth-sad'],
};

/** A trainer's upper from the front, narrow at the ankle and widest at the toe. */
const SHOE_BODY = 'M-18.5 2 C-19.5 -12 -13 -27 -7 -28 H7 C14 -27 21.5 -12 21.5 2 Z';

const STAR_POINTS =
  'M0 -13 L3.6 -4.2 L13 -3.6 L5.8 2.4 L8.2 11.6 L0 6.4 L-8.2 11.6 L-5.8 2.4 L-13 -3.6 L-3.6 -4.2Z';

function Face({ mood }: { mood: RpsCharacterMood }) {
  const shown = (part: RpsFacePart) => (RPS_FACE[mood].includes(part) ? 1 : 0);
  const line = { fill: 'none', stroke: INK, strokeWidth: 7, strokeLinecap: 'round' } as const;
  return (
    <g data-part="face" transform="translate(0 -10)">
      <g fill="var(--c-blush)" opacity={0.5}>
        <ellipse cx={76} cy={176} rx={11} ry={7} />
        <ellipse cx={164} cy={176} rx={11} ry={7} />
      </g>
      <g data-part="eyes-open" opacity={shown('eyes-open')}>
        {[99, 141].map((x) => (
          <g key={x} data-part="eye" data-x={x} transform={`translate(${x} 148)`}>
            <ellipse rx={19} ry={22} fill={BONE} />
            <g data-part="pupil">
              <ellipse rx={12.5} ry={15} fill={INK} />
              <circle cx={4.5} cy={-6} r={5} fill={BONE} />
              <circle cx={-4} cy={6} r={2.4} fill={BONE} />
            </g>
          </g>
        ))}
      </g>
      <g data-part="eyes-happy" opacity={shown('eyes-happy')} {...line} strokeWidth={8}>
        <path d="M84 156 Q98 134 112 156 M128 156 Q142 134 156 156" />
      </g>
      <g data-part="eyes-shut" opacity={shown('eyes-shut')} {...line}>
        <path d="M85 150 Q98 162 111 150 M129 150 Q142 162 155 150" />
      </g>
      <g data-part="eyes-x" opacity={shown('eyes-x')} {...line}>
        <path d="M88 139 L108 159 M108 139 L88 159 M132 139 L152 159 M152 139 L132 159" />
      </g>
      <path
        data-part="mouth-smile"
        opacity={shown('mouth-smile')}
        d="M107 178 Q120 191 133 178"
        {...line}
      />
      <g data-part="mouth-open" opacity={shown('mouth-open')}>
        <path d="M98 173 Q120 178 142 173 Q142 204 120 204 Q98 204 98 173 Z" fill={INK} />
        <path
          d="M107 197 Q120 184 133 197 Q127 204 120 204 Q113 204 107 197Z"
          fill="var(--color-ember-500)"
        />
        <path d="M104 175.5 Q120 179 136 175.5 L135 181 Q120 184 105 181 Z" fill={BONE} />
      </g>
      <path
        data-part="mouth-sad"
        opacity={shown('mouth-sad')}
        d="M103 187 q6 -9 12 -2 t12 0 t11 -2"
        {...line}
      />
      <ellipse data-part="mouth-o" opacity={0} cx={120} cy={183} rx={7.5} ry={9} fill={INK} />
      <g data-part="shades" opacity={0}>
        <path
          d="M70 136 H170 V141 Q169 167 148 167 Q128 167 125 146 H115 Q112 167 92 167 Q71 167 70 141 Z"
          fill={INK}
        />
        <path
          d="M80 142 l14 0 l-9 17 q-6 -5 -5 -17Z M134 142 h14 l-9 17 q-6 -5 -5 -17Z"
          fill={BONE}
          opacity={0.32}
        />
      </g>
    </g>
  );
}

/**
 * The skinny legs and trainers, planted under the glove.
 *
 * The trainers face the reader, as the face above them does (owner,
 * 2026-12-25): a toe cap, a tongue and laces over the sole. Both are one
 * drawing about its own middle, mirrored, with the toes turned out a little.
 */
function Legs() {
  return (
    <>
      {[
        ['l', 96],
        ['r', 144],
      ].map(([side, x]) => (
        <path
          key={side}
          data-part="leg"
          d={`M${x} 214 L${x} 252`}
          fill="none"
          stroke="var(--c-lo)"
          strokeWidth={15}
          strokeLinecap="round"
        />
      ))}
      {[94, 146].map((x) => (
        <g key={x} data-part="shoe" transform={`translate(${x} 270)`}>
          <g transform={x < 120 ? 'scale(-1 1)' : undefined}>
            {/* Sock, then the shoe's body with its far side in shade. */}
            <rect x={-10} y={-33} width={19} height={14} rx={4.5} fill={BONE} />
            <path d={SHOE_BODY} fill="var(--c-shoe)" />
            <path
              d="M8 -26 C16 -22 22 -11 21.5 2 L13 2 C15 -9 13 -19 8 -26Z"
              fill={INK}
              opacity={0.2}
            />
            {/* The tongue, and two rows of laces across it. */}
            <path d="M-6.5 -28 Q0 -31 6.5 -28 L7.5 -13 H-6.5 Z" fill={INK} opacity={0.24} />
            <path
              d="M-7 -23 H7.5 M-7.5 -17.5 H8.5"
              stroke={BONE}
              strokeWidth={3}
              strokeLinecap="round"
            />
            <path d="M-16 1 C-16 -9 -8 -13.5 2 -13.5 C12 -13.5 19.5 -9 19.5 1 Z" fill={BONE} />
            <path
              d="M-10 -5 Q-6.5 -9.5 -0.5 -10"
              fill="none"
              stroke="var(--c-shoe)"
              strokeWidth={2}
              strokeLinecap="round"
              opacity={0.35}
            />
            <rect x={-21} y={-2} width={45} height={10} rx={5} fill={BONE} />
            <path
              d="M-17 1.2 H20"
              stroke="var(--c-shoe)"
              strokeWidth={2}
              strokeLinecap="round"
              opacity={0.75}
            />
          </g>
        </g>
      ))}
    </>
  );
}

/** The outer fingers sit behind the middle two. */
const FINGER_ORDER = [0, 3, 1, 2] as const;

/**
 * Rock, paper and scissors as cartoon gloves with a face, legs and trainers
 * (TASK-298, PRD §12 q1502; the first cast was TASK-154, q1251).
 *
 * One glove for all three signs: the same palm, four fingers and a thumb,
 * posed by `RPS_HAND_POSE`. That is what lets a fist open into paper on the
 * throw. This component only draws, in a pose that already reads; whatever
 * moves it is `RpsRig`, which writes to the `data-part`s here.
 *
 * **Decoration.** Every place it appears, the signal and the outcome are also
 * in words, so it is `aria-hidden` (WCAG 1.4.1). It never decides anything:
 * which hand and which mood are its caller's, and the caller's are the
 * server's.
 */
export function RpsCharacter({
  kind,
  mood = 'idle',
  size = 120,
  still = false,
  className,
  style,
  ...props
}: RpsCharacterProps) {
  // Gradient ids are document-wide; two gloves on a page must not share one.
  const id = `rps${useId().replace(/[^\w-]/gu, '')}`;
  const pose = RPS_HAND_POSE[kind];
  return (
    <svg
      data-slot="rps-character"
      data-kind={kind}
      data-mood={mood}
      data-still={still ? '' : undefined}
      viewBox={still ? '14 6 212 228' : '0 0 240 290'}
      width={size}
      height={size}
      aria-hidden
      focusable={false}
      className={cn('shrink-0 overflow-visible', className)}
      style={{ ...(RPS_SKIN[kind] as CSSProperties), ...style }}
      {...props}
    >
      <defs>
        <radialGradient id={`${id}b`} cx=".34" cy=".24" r=".9">
          <stop offset="0" stopColor="var(--c-hi)" />
          <stop offset=".42" stopColor="var(--c-mid)" />
          <stop offset="1" stopColor="var(--c-lo)" />
        </radialGradient>
        <linearGradient id={`${id}f`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="var(--c-hi)" />
          <stop offset=".5" stopColor="var(--c-mid)" />
          <stop offset="1" stopColor="var(--c-lo)" />
        </linearGradient>
      </defs>
      {still ? null : (
        <>
          <ellipse data-part="shadow" cx={120} cy={278} rx={62} ry={9} fill={INK} opacity={0.38} />
          <Legs />
        </>
      )}
      <g data-part="body">
        {FINGER_ORDER.map((i) => {
          const [extension, angle] = pose.fingers[i] ?? [0, 0];
          const shape = fingerShape(i, extension, angle);
          return (
            <g key={i} data-part="finger" data-i={i} transform={shape.transform}>
              <rect
                x={-16.5}
                y={shape.y}
                width={33}
                height={shape.height}
                rx={16.5}
                fill={`url(#${id}f)`}
              />
              <rect
                x={-9}
                y={shape.shineY}
                width={6.5}
                height={shape.shineHeight}
                rx={3.2}
                fill={BONE}
                opacity={0.5}
              />
            </g>
          );
        })}
        <path data-part="palm" d={palmPath(0)} fill={`url(#${id}b)`} />
        <path
          data-part="rim"
          d="M179 166 C178 200 156 216 124 217"
          fill="none"
          stroke="var(--c-hi)"
          strokeWidth={5}
          strokeLinecap="round"
          opacity={0.5}
        />
        <path
          data-part="creases"
          d="M89.5 104 v13 M120.5 102 v14 M151 104 v13"
          fill="none"
          stroke="var(--c-deep)"
          strokeWidth={4.5}
          strokeLinecap="round"
          opacity={kind === 'rock' ? 0.55 : 0.22}
        />
        <ellipse
          cx={74}
          cy={121}
          rx={13}
          ry={6.5}
          transform="rotate(-34 74 121)"
          fill={BONE}
          opacity={0.62}
        />
        <Face mood={mood} />
        <g data-part="thumb" transform={thumbTransform(pose.thumb)}>
          <rect
            x={-14}
            y={-67}
            width={34}
            height={84}
            rx={17}
            fill="var(--c-deep)"
            opacity={0.45}
          />
          <rect x={-17} y={-70} width={34} height={84} rx={17} fill={`url(#${id}f)`} />
          <rect x={-9} y={-61} width={6.5} height={22} rx={3.2} fill={BONE} opacity={0.5} />
        </g>
      </g>
      {still ? null : (
        <>
          <g data-part="stars" opacity={0}>
            {['a', 'b', 'c', 'd'].map((star, i) => (
              <path key={star} d={STAR_POINTS} fill={i % 2 ? BONE : 'var(--color-ember-300)'} />
            ))}
          </g>
          <g data-part="snore" opacity={0} fill={BONE} fontWeight={800}>
            {['a', 'b', 'c'].map((z) => (
              <text key={z}>z</text>
            ))}
          </g>
        </>
      )}
    </svg>
  );
}

/** Fourteen bits flung out of a chosen or winning hand, and a starburst behind. */
const BITS = Array.from({ length: 14 }, (_, i) => {
  const angle = (i / 14) * Math.PI * 2 + (i % 2 ? 0.2 : -0.1);
  const distance = 90 + (i % 3) * 34;
  return {
    dx: Math.round(Math.cos(angle) * distance),
    dy: Math.round(Math.sin(angle) * distance - 20),
    r: (i % 2 ? 1 : -1) * (120 + i * 20),
    size: [10, 14, 8][i % 3] ?? 10,
    color: [
      'var(--color-ember-500)',
      'var(--color-ember-300)',
      'var(--color-uv-500)',
      'var(--color-uv-300)',
      'var(--color-regolith-800)',
    ][i % 5],
    radius: ['20%', '50%', '20% 80%', '50% 0'][i % 4],
    delay: `${(i % 3) * 40}ms`,
  };
});

const STAR = Array.from({ length: 24 }, (_, i) => {
  const angle = (i / 24) * Math.PI * 2;
  const radius = i % 2 ? 50 : 88;
  return `${(90 + Math.cos(angle) * radius).toFixed(1)},${(90 + Math.sin(angle) * radius).toFixed(1)}`;
}).join(' ');

/**
 * The burst, played once when it mounts: remount it (a `key`) to play it
 * again. Not drawn under reduced motion (`styles/tokens.css`).
 */
export function RpsBurst({ className }: { className?: string }) {
  return (
    <span data-slot="rps-burst" aria-hidden className={cn('pointer-events-none', className)}>
      <svg data-part="pow" viewBox="0 0 180 180">
        <polygon points={STAR} fill="currentColor" opacity={0.35} />
      </svg>
      {BITS.map((bit) => (
        <i
          key={`${bit.dx},${bit.dy}`}
          style={
            {
              '--dx': `${bit.dx}px`,
              '--dy': `${bit.dy}px`,
              '--r': `${bit.r}deg`,
              '--s': `${bit.size}px`,
              '--c': bit.color,
              '--rad': bit.radius,
              '--jg-delay': bit.delay,
            } as CSSProperties
          }
        />
      ))}
    </span>
  );
}
