/**
 * A hand sign struck on a glossy coin (PRD §12 q1345): the face-off's orbiting
 * ring and, at a tenth of the size, the rain over a cycle's winner.
 *
 * The character is the arena's own `RpsCharacter`, held still, on a deep face
 * of its sign's colour inside a rim of the same colour, so the three read
 * apart at any size. Decoration: the face-off around it is `aria-hidden`.
 */

import type { CSSProperties } from 'react';
import type { RpsHandKind } from '@jeiger/contracts';
import { RpsCharacter, type RpsCharacterMood } from '@jeiger/ui';

/** Each sign's rim and the deep shade its face fades from (`RpsCharacter`'s own). */
const SHADES: Readonly<Record<RpsHandKind, { rim: string; deep: string }>> = {
  rock: { rim: 'var(--color-ember-500)', deep: 'var(--color-ember-700)' },
  paper: { rim: 'var(--color-regolith-800)', deep: 'var(--color-regolith-600)' },
  scissors: { rim: 'var(--color-uv-500)', deep: 'var(--color-uv-700)' },
};

export interface SignalCoinProps {
  readonly kind: RpsHandKind;
  readonly mood?: RpsCharacterMood;
  readonly className?: string;
  readonly style?: CSSProperties;
  readonly hidden?: boolean;
  readonly 'data-ring-coin'?: string;
  readonly 'data-drop-template'?: RpsHandKind;
}

export function SignalCoin({ kind, mood = 'idle', className, style, ...props }: SignalCoinProps) {
  const { rim, deep } = SHADES[kind];
  return (
    <span
      data-slot="rps-signal-coin"
      data-kind={kind}
      className={className}
      style={{
        display: 'block',
        borderRadius: '9999px',
        background: rim,
        // In `em`: a percentage padding resolves against the container's width.
        padding: '0.5em',
        boxShadow: '0 0.4em 1em color-mix(in oklab, var(--color-regolith-0) 45%, transparent)',
        ...style,
      }}
      {...props}
    >
      <span
        className="relative block overflow-hidden rounded-full"
        style={{
          width: '100%',
          height: '100%',
          background: `radial-gradient(circle at 38% 30%, ${deep} 0%, color-mix(in oklab, ${deep} 25%, var(--color-regolith-0)) 55%, var(--color-regolith-0) 100%)`,
        }}
      >
        <RpsCharacter
          kind={kind}
          mood={mood}
          still
          style={{ position: 'absolute', left: '16%', top: '20%', width: '68%', height: '68%' }}
        />
        {/* The gloss: a light arc across the upper left. */}
        <span
          className="absolute rounded-full"
          style={{
            inset: '7%',
            borderTop: '0.35em solid color-mix(in oklab, var(--color-bone) 38%, transparent)',
            transform: 'rotate(-28deg)',
          }}
        />
      </span>
    </span>
  );
}
