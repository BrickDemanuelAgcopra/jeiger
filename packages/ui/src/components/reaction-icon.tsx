'use client';

import { useEffect, useRef, useState } from 'react';

import { cn } from '../lib/cn.js';
import { Icon } from './icon.js';

export interface ReactionIconProps {
  /** `like` is a heart that pops with a burst; `wishlist` a bookmark that fills. */
  readonly kind: 'like' | 'wishlist';
  /** Whether the viewer likes or has wished the product now. */
  readonly active: boolean;
  readonly className?: string;
}

/** The six burst dots, one every 60°. */
const DOTS = [0, 1, 2, 3, 4, 5] as const;

/**
 * The Like heart and the Wishlist bookmark, drawn as the viewer's state
 * (TASK-182 · PRD §12 q1292).
 *
 * An outline with a filled copy over it, so the state is the fill's opacity and
 * the animation is the fill's transform — `transform` and `opacity` only, as
 * every motion here is (`tokens.css`, `.jg-reaction`). The animation plays only
 * when the state turns **on** under the person's hand: the fill and the burst
 * are keyed by a counter that moves on that edge, so a card that renders liked
 * draws a still heart, and turning it off again just fades.
 *
 * Under `prefers-reduced-motion: reduce` the CSS draws no keyframes at all and
 * the fill simply appears (WCAG 2.3.3). Decorative: the control around it
 * carries the name and `aria-pressed` / `aria-checked`.
 */
export function ReactionIcon({ kind, active, className }: ReactionIconProps): React.JSX.Element {
  const [turnedOn, setTurnedOn] = useState(0);
  const was = useRef(active);

  useEffect(() => {
    if (active && !was.current) setTurnedOn((count) => count + 1);
    was.current = active;
  }, [active]);

  const name = kind === 'like' ? 'heart' : 'bookmark';
  const animated = turnedOn > 0;

  return (
    <span
      aria-hidden="true"
      data-slot="reaction-icon"
      data-kind={kind}
      data-active={active ? '' : undefined}
      className={cn('jg-reaction size-4', className)}
    >
      <Icon name={name} className="jg-reaction-outline" size="100%" />
      <Icon
        key={`fill-${turnedOn}`}
        name={name}
        fill="currentColor"
        className="jg-reaction-fill"
        size="100%"
        data-pop={animated && active ? '' : undefined}
      />
      {kind === 'like' && animated && active ? (
        <span key={`burst-${turnedOn}`} className="jg-burst">
          {DOTS.map((dot) => (
            <span key={dot} style={{ '--jg-dot': `${dot * 60}deg` } as React.CSSProperties} />
          ))}
        </span>
      ) : null}
    </span>
  );
}
