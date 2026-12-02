'use client';

import {
  JEIGER_BRAND_GRADIENT_OFFSETS,
  JEIGER_LOGO_DOTS,
  JEIGER_LOGO_GHOST_OPACITY,
  JEIGER_LOGO_PATH,
  JEIGER_LOGO_STROKE,
  JEIGER_LOGO_VIEWBOX,
  JEIGER_MARK_PATH,
  JEIGER_MARK_RADIUS,
  JEIGER_MARK_STROKE,
  JEIGER_MARK_VIEWBOX,
} from '@jeiger/contracts';
import { useId } from 'react';
import type * as React from 'react';
import { cn } from '../lib/cn.js';

/**
 * The gradient's three stops. Their colours are CSS (`.jg-logo-stop-*` in
 * `styles/tokens.css`), so the light theme swaps them with no prop, and an
 * admin's `--jeiger-ember-*` override reaches them like any other token.
 */
function Stops() {
  return (
    <>
      {JEIGER_BRAND_GRADIENT_OFFSETS.map((offset, index) => (
        <stop key={offset} offset={offset} className={`jg-logo-stop-${String(index)}`} />
      ))}
    </>
  );
}

export interface JeigerLogoProps extends Omit<React.ComponentProps<'span'>, 'children'> {
  /**
   * Trace the word, hold it, wipe it, again and again (TASK-231). Off by
   * default: a header logo that never stops moving pulls the eye from the
   * page. Under `prefers-reduced-motion: reduce` it is drawn still either way.
   */
  animated?: boolean;
}

/**
 * JEIGER's logo: "jeiger" in one handwritten stroke, ember into UV
 * (`@jeiger/contracts` `brand-mark.ts` holds the geometry and why).
 *
 * The box's height sets its size (`className="h-10"`); the width follows the
 * logo's aspect. The SVG is `aria-hidden` and the name is visually-hidden
 * text, so a screen reader says "JEIGER" once and a link around it is named.
 */
export function JeigerLogo({ animated = false, className, ...props }: JeigerLogoProps) {
  const gradient = `jg-logo-${useId().replaceAll(':', '')}`;
  return (
    <span
      data-slot="jeiger-logo"
      className={cn('jg-logo inline-block h-9 align-middle', className)}
      {...props}
    >
      <svg
        aria-hidden="true"
        focusable="false"
        viewBox={JEIGER_LOGO_VIEWBOX}
        className="h-full w-auto overflow-visible"
        data-animated={animated ? '' : undefined}
      >
        <defs>
          <linearGradient
            id={gradient}
            gradientUnits="userSpaceOnUse"
            x1="4"
            x2="302"
            y1="0"
            y2="0"
          >
            <Stops />
          </linearGradient>
        </defs>
        <g
          fill="none"
          stroke={`url(#${gradient})`}
          strokeWidth={JEIGER_LOGO_STROKE}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {/*
            The word, faint and still, under the trace — so an animated logo is
            never blank or a lone stroke between loops (owner, 2026-12-02). A
            still logo needs none: its stroke covers the same path.
          */}
          {animated ? (
            <g data-slot="jeiger-logo-ghost" opacity={JEIGER_LOGO_GHOST_OPACITY}>
              <path d={JEIGER_LOGO_PATH} />
              {JEIGER_LOGO_DOTS.map((dot) => (
                <path key={dot} d={dot} />
              ))}
            </g>
          ) : null}
          <path className="jg-logo-stroke" pathLength={1} d={JEIGER_LOGO_PATH} />
          {JEIGER_LOGO_DOTS.map((dot, index) => (
            <path key={dot} className="jg-logo-dot" data-dot={index} d={dot} />
          ))}
        </g>
      </svg>
      <span className="sr-only">JEIGER</span>
    </span>
  );
}

export interface JeigerMarkProps extends Omit<React.ComponentProps<'span'>, 'children'> {
  /** Draw the regolith tile behind the J (the favicon's look); off for a J on a surface. */
  tile?: boolean;
}

/**
 * JEIGER's mark: a script J, ember into UV, on a rounded regolith tile — the
 * favicon (`public/icon.svg`) at any size. Its box's height sets its size.
 */
export function JeigerMark({ tile = true, className, ...props }: JeigerMarkProps) {
  const gradient = `jg-mark-${useId().replaceAll(':', '')}`;
  return (
    <span
      data-slot="jeiger-mark"
      className={cn('jg-logo inline-block size-8 align-middle', className)}
      {...props}
    >
      <svg aria-hidden="true" focusable="false" viewBox={JEIGER_MARK_VIEWBOX} className="size-full">
        <defs>
          <linearGradient
            id={gradient}
            gradientUnits="userSpaceOnUse"
            x1="14"
            y1="10"
            x2="50"
            y2="56"
          >
            <Stops />
          </linearGradient>
        </defs>
        {tile ? (
          <rect width="64" height="64" rx={JEIGER_MARK_RADIUS} className="jg-mark-tile" />
        ) : null}
        <path
          d={JEIGER_MARK_PATH}
          fill="none"
          stroke={`url(#${gradient})`}
          strokeWidth={JEIGER_MARK_STROKE}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span className="sr-only">JEIGER</span>
    </span>
  );
}
