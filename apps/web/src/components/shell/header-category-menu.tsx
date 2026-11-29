'use client';

/**
 * One category menu in the header (TASK-249 · `HOME-1`, `TAX-1`).
 *
 * A `<details>` that opens on a **click**, not on hover: hover mega-menus
 * flicker and open by accident on the way to something else (Smashing
 * Magazine, "When hover menus fail", 2021), and a `<details>` opens without
 * JavaScript. The panel is solid: it opens inside the header's
 * `backdrop-filter`, which is its backdrop root, so a glass panel would blur
 * nothing (ADR-012 §6).
 */

import { useRef } from 'react';
import { Icon, appHeaderLinkClass, cn, type IconName } from '@jeiger/ui';

import { useDetailsDismiss } from './use-details-dismiss';

export function HeaderCategoryMenu({
  label,
  icon,
  wide = false,
  testId,
  children,
}: {
  readonly label: string;
  readonly icon?: IconName;
  /** The all-categories panel: columns rather than one list. */
  readonly wide?: boolean;
  readonly testId: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const details = useRef<HTMLDetailsElement>(null);
  useDetailsDismiss(details);

  return (
    <details ref={details} className={wide ? undefined : 'relative'} data-testid={testId}>
      <summary
        className={cn(
          appHeaderLinkClass(false),
          'flex cursor-pointer list-none items-center gap-1.5 [&::-webkit-details-marker]:hidden',
        )}
      >
        {icon === undefined ? null : <Icon name={icon} aria-hidden />}
        <span>{label}</span>
        <Icon name="chevron-down" aria-hidden className="size-3.5 opacity-70" />
      </summary>
      <div
        className={cn(
          'absolute z-30 mt-2 rounded-card border border-border-strong bg-surface inset-shadow-edge shadow-float',
          // Wide: anchored to the sticky header itself (the `<details>` is not
          // positioned), so it spans the bar and never runs off the right edge.
          wide ? 'inset-x-3 top-full p-4 sm:inset-x-8' : 'left-0 min-w-56 p-2',
        )}
      >
        {children}
      </div>
    </details>
  );
}
