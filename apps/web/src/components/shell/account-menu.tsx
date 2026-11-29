'use client';

/**
 * The header's account control (TASK-117c · feature map §0): the design's
 * avatar slot, opening the places that belong to *you* — profile, friends,
 * collections, settings — and sign out.
 *
 * ## A `<details>` disclosure, not a scripted menu
 *
 * Sign out lives in here, and signing out must never depend on a script having
 * loaded (`SignOutButton`'s own header). A `<details>` opens with a click or the
 * keyboard without JavaScript, the same choice `CmsHeaderNav` made for a CMS
 * submenu. These are links, so it is a disclosure of links rather than an ARIA
 * `menu`, which would promise arrow-key behaviour.
 *
 * The script only adds what a disclosure lacks: it closes on Escape, on a click
 * outside it, and when one of its links is followed or the history moves — the
 * layout survives a client-side navigation, so without that it would still be
 * open on the next page. Listeners on `document`, not on the `<details>`: a
 * disclosure is not an interactive element to hang handlers on.
 */

import { useRef } from 'react';
import { Icon, cn, iconButtonVariants } from '@jeiger/ui';

import { useDetailsDismiss } from './use-details-dismiss';

export function AccountMenu({
  label,
  children,
}: {
  readonly label: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const details = useRef<HTMLDetailsElement>(null);

  useDetailsDismiss(details);

  return (
    <details ref={details} className="relative" data-testid="account-menu">
      <summary
        aria-label={label}
        title={label}
        className={cn(
          iconButtonVariants({ variant: 'secondary' }),
          'cursor-pointer list-none [&::-webkit-details-marker]:hidden',
        )}
      >
        <Icon name="circle-user" />
      </summary>
      <div className="absolute right-0 z-30 mt-2 flex min-w-48 flex-col gap-1 rounded-card border border-border-strong bg-surface p-2 inset-shadow-edge shadow-float">
        {children}
      </div>
    </details>
  );
}
