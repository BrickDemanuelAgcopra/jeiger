import type { ComponentProps, CSSProperties } from 'react';
import type { RpsHandKind } from '@jeiger/contracts';

import { cn } from '../lib/cn.js';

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
  /** No idle loops (breathing, blinking): for a row of small chips. */
  still?: boolean;
}

/*
 * Theme-independent, like the tile's extruded shadow: a hand is lit by the
 * arena, not by the surface under it, and its face stays legible on either.
 */
const INK = 'var(--color-regolith-0)';
const COLOR = {
  rock: {
    body: 'var(--color-ember-500)',
    lite: 'var(--color-ember-300)',
    deep: 'var(--color-ember-700)',
  },
  paper: {
    body: 'var(--color-regolith-800)',
    lite: 'var(--color-regolith-900)',
    deep: 'var(--color-regolith-600)',
  },
  scissors: {
    body: 'var(--color-uv-500)',
    lite: 'var(--color-uv-300)',
    deep: 'var(--color-uv-700)',
  },
} as const;

function Shine({ x, y, rx, ry }: { x: number; y: number; rx: number; ry: number }) {
  return (
    <ellipse
      cx={x}
      cy={y}
      rx={rx}
      ry={ry}
      fill="var(--color-bone)"
      opacity={0.28}
      transform={`rotate(-25 ${x} ${y})`}
    />
  );
}

/** Eyes (open, shut, crossed), cheeks and three mouths; CSS shows the mood's. */
function Face({
  x,
  y,
  gap = 32,
  brow = false,
  cheeks = true,
}: {
  x: number;
  y: number;
  gap?: number;
  brow?: boolean;
  cheeks?: boolean;
}) {
  const left = x - gap / 2;
  const right = x + gap / 2;
  const stroke = { stroke: INK, strokeWidth: 4.5, strokeLinecap: 'round' as const, fill: 'none' };
  return (
    <>
      {brow ? (
        <>
          <path d={`M${left - 9} ${y - 17} L${left + 7} ${y - 11}`} {...stroke} />
          <path d={`M${right + 9} ${y - 17} L${right - 7} ${y - 11}`} {...stroke} />
        </>
      ) : null}
      <g data-part="eyes">
        <g data-part="eyes-open">
          <ellipse cx={left} cy={y} rx={6} ry={8.5} fill={INK} />
          <ellipse cx={right} cy={y} rx={6} ry={8.5} fill={INK} />
          <circle cx={left + 2} cy={y - 3} r={2.2} fill="var(--color-bone)" />
          <circle cx={right + 2} cy={y - 3} r={2.2} fill="var(--color-bone)" />
        </g>
      </g>
      <g data-part="eyes-shut" {...stroke} strokeWidth={4}>
        <path d={`M${left - 7} ${y + 1} Q${left} ${y + 6} ${left + 7} ${y + 1}`} />
        <path d={`M${right - 7} ${y + 1} Q${right} ${y + 6} ${right + 7} ${y + 1}`} />
      </g>
      <g data-part="eyes-x" {...stroke} strokeWidth={4}>
        <path
          d={`M${left - 6} ${y - 6} L${left + 6} ${y + 6} M${left + 6} ${y - 6} L${left - 6} ${y + 6}`}
        />
        <path
          d={`M${right - 6} ${y - 6} L${right + 6} ${y + 6} M${right + 6} ${y - 6} L${right - 6} ${y + 6}`}
        />
      </g>
      {cheeks ? (
        <>
          <ellipse
            cx={left - 10}
            cy={y + 13}
            rx={7}
            ry={4.5}
            fill="var(--color-ember-300)"
            opacity={0.6}
          />
          <ellipse
            cx={right + 10}
            cy={y + 13}
            rx={7}
            ry={4.5}
            fill="var(--color-ember-300)"
            opacity={0.6}
          />
        </>
      ) : null}
      <path
        data-part="mouth-smile"
        d={`M${x - 13} ${y + 15} Q${x} ${y + 27} ${x + 13} ${y + 15}`}
        {...stroke}
      />
      <path
        data-part="mouth-sad"
        d={`M${x - 12} ${y + 24} Q${x - 6} ${y + 17} ${x} ${y + 22} Q${x + 6} ${y + 27} ${x + 12} ${y + 20}`}
        {...stroke}
      />
      <g data-part="mouth-open">
        <path
          d={`M${x - 17} ${y + 13} Q${x} ${y + 15} ${x + 17} ${y + 13} Q${x + 15} ${y + 38} ${x} ${y + 38} Q${x - 15} ${y + 38} ${x - 17} ${y + 13} Z`}
          fill={INK}
        />
        <ellipse cx={x} cy={y + 32} rx={9} ry={5.5} fill="var(--color-ember-300)" />
      </g>
    </>
  );
}

function Rock() {
  const c = COLOR.rock;
  return (
    <>
      <g data-part="body">
        <rect x={76} y={168} width={48} height={22} rx={10} fill={c.deep} />
        <g data-part="flex">
          <rect x={38} y={66} width={124} height={112} rx={40} fill={c.body} />
          <circle cx={60} cy={72} r={20} fill={c.body} />
          <circle cx={88} cy={64} r={21} fill={c.body} />
          <circle cx={117} cy={64} r={21} fill={c.body} />
          <circle cx={143} cy={73} r={19} fill={c.body} />
          <path
            d="M74 60 Q78 74 74 84 M103 56 Q107 70 103 82 M131 60 Q134 72 131 84"
            stroke={c.deep}
            strokeWidth={4}
            fill="none"
            strokeLinecap="round"
            opacity={0.55}
          />
          <Shine x={66} y={86} rx={14} ry={8} />
          <rect x={46} y={140} width={88} height={34} rx={17} fill={c.lite} />
          <path
            d="M60 150 Q90 146 120 150"
            stroke={c.deep}
            strokeWidth={3}
            fill="none"
            strokeLinecap="round"
            opacity={0.35}
          />
          <Face x={100} y={104} gap={36} brow cheeks={false} />
        </g>
      </g>
      <g data-part="bang" fill={c.lite}>
        <rect x={160} y={18} width={10} height={30} rx={5} transform="rotate(14 165 33)" />
        <circle cx={160} cy={58} r={6} />
      </g>
    </>
  );
}

function Paper() {
  const c = COLOR.paper;
  return (
    <>
      <g data-part="body">
        <rect x={78} y={172} width={44} height={20} rx={10} fill={c.deep} />
        <g data-part="wave">
          <rect
            x={48}
            y={26}
            width={25}
            height={86}
            rx={12.5}
            fill={c.body}
            transform="rotate(-10 60 110)"
          />
          <rect
            x={77}
            y={12}
            width={25}
            height={96}
            rx={12.5}
            fill={c.body}
            transform="rotate(-3 89 108)"
          />
          <rect
            x={106}
            y={16}
            width={25}
            height={92}
            rx={12.5}
            fill={c.body}
            transform="rotate(4 118 108)"
          />
          <rect
            x={133}
            y={36}
            width={23}
            height={76}
            rx={11.5}
            fill={c.body}
            transform="rotate(12 144 112)"
          />
        </g>
        <rect
          x={16}
          y={104}
          width={26}
          height={62}
          rx={13}
          fill={c.body}
          transform="rotate(-42 29 135)"
        />
        <rect x={42} y={88} width={118} height={96} rx={42} fill={c.body} />
        <path
          d="M64 100 L64 108 M92 94 L92 104 M120 96 L120 106 M144 104 L144 112"
          stroke={c.deep}
          strokeWidth={4}
          strokeLinecap="round"
        />
        <Shine x={70} y={118} rx={14} ry={8} />
        <Face x={101} y={134} gap={34} />
      </g>
      <g data-part="bang">
        <path d="M164 22 l5 12 13 1 -10 8 3 13 -11 -7 -11 7 3 -13 -10 -8 13 -1z" fill={c.lite} />
      </g>
    </>
  );
}

function Scissors() {
  const c = COLOR.scissors;
  return (
    <>
      <g data-part="body">
        <rect x={78} y={170} width={44} height={22} rx={10} fill={c.deep} />
        <g data-part="snip-a">
          <rect
            x={64}
            y={12}
            width={27}
            height={104}
            rx={13.5}
            fill={c.body}
            transform="rotate(-15 78 112)"
          />
          <Shine x={66} y={34} rx={6} ry={12} />
        </g>
        <g data-part="snip-b">
          <rect
            x={104}
            y={10}
            width={27}
            height={106}
            rx={13.5}
            fill={c.body}
            transform="rotate(15 118 112)"
          />
          <Shine x={118} y={32} rx={6} ry={12} />
        </g>
        <rect x={44} y={94} width={118} height={88} rx={38} fill={c.body} />
        <circle cx={146} cy={104} r={17} fill={c.body} />
        <circle cx={156} cy={128} r={15} fill={c.body} />
        <path
          d="M140 116 Q148 120 152 114 M148 140 Q156 142 160 136"
          stroke={c.deep}
          strokeWidth={3.5}
          fill="none"
          strokeLinecap="round"
          opacity={0.6}
        />
        <rect
          x={30}
          y={122}
          width={44}
          height={26}
          rx={13}
          fill={c.lite}
          transform="rotate(-12 52 135)"
        />
        <Shine x={70} y={112} rx={13} ry={7} />
        <Face x={104} y={132} gap={34} />
      </g>
      <g data-part="bang">
        <path
          d="M28 30 q8 10 0 20 q-8 10 0 20"
          stroke={c.lite}
          strokeWidth={5}
          fill="none"
          strokeLinecap="round"
        />
        <circle cx={44} cy={22} r={5} fill={c.lite} />
      </g>
    </>
  );
}

const DRAW = { rock: Rock, paper: Paper, scissors: Scissors } as const;

/**
 * Rock, paper and scissors as cartoon characters (TASK-154, PRD §12 q1251).
 *
 * The owner's call after the 3D hands: drawn hands with faces, in the
 * arena's colours, carried by their motion. This component only draws; every
 * movement is CSS in `styles/tokens.css`, keyed to the `data-part`s here and
 * to its ancestors' state — a hovered or chosen pick tile, an arena seat that
 * pumps, wins or loses — so the same character serves the pick row, the 2D
 * arena, the result sheet and the 3D arena's face-off.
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
  ...props
}: RpsCharacterProps) {
  const Drawing = DRAW[kind];
  return (
    <svg
      data-slot="rps-character"
      data-kind={kind}
      data-mood={mood}
      data-still={still ? '' : undefined}
      viewBox="0 0 200 200"
      width={size}
      height={size}
      aria-hidden
      focusable={false}
      className={cn('shrink-0 overflow-visible', className)}
      {...props}
    >
      <Drawing />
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
