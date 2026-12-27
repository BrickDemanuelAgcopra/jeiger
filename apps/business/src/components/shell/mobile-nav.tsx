'use client';

/**
 * The section menu below `md` (TASK-308 · `BIZ-13`).
 *
 * Each console's sidebar is hidden on a phone, so the same sidebar opens here
 * in a sheet: one navigation, two places, never a second list of sections.
 *
 * ## The button is drawn in the header, from below it
 *
 * The sticky header belongs to `(dashboard)/layout.tsx`, which knows no
 * listing; the sections belong to the layout under it, which does. So the
 * button is portalled into the slot the header leaves, and stays in reach
 * while the page scrolls.
 *
 * ## A link closes the sheet itself
 *
 * `useCloseMobileNav` is the sidebar links' `onClick`. Waiting for the pathname
 * would leave the sheet open on a slow navigation, and for ever on a link to
 * the current page. Outside a sheet the callback does nothing.
 */

import {
  cardVariants,
  Icon,
  IconButton,
  Sheet,
  SheetClose,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from '@jeiger/ui';
import { useTranslations } from 'next-intl';
import { createContext, use, useCallback, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

import { MOBILE_NAV_SLOT } from '@/lib/mobile-nav-slot';

const NOTHING = (): void => undefined;
const CloseContext = createContext<() => void>(NOTHING);

/** Closes the menu a sidebar is drawn in; does nothing in the desktop column. */
export function useCloseMobileNav(): () => void {
  return use(CloseContext);
}

const subscribe = (): (() => void) => NOTHING;
const slotInPage = (): HTMLElement | null => document.getElementById(MOBILE_NAV_SLOT);
const slotOnServer = (): null => null;

export function MobileNav({
  title,
  children,
}: {
  /** What the sections belong to: the listing, group, network or organization. */
  readonly title: string;
  /** The console's own sidebar. */
  readonly children: React.ReactNode;
}): React.JSX.Element | null {
  const t = useTranslations('nav');
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const slot = useSyncExternalStore(subscribe, slotInPage, slotOnServer);

  if (slot === null) return null;

  return createPortal(
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <IconButton label={t('openMenu')} variant="ghost" data-testid="mobile-nav-open">
          <Icon name="menu" />
        </IconButton>
      </SheetTrigger>
      <SheetContent
        side="left"
        showCloseButton={false}
        // The title says it all; there is no description to point at.
        aria-describedby={undefined}
        data-testid="mobile-nav"
        className={cardVariants({
          variant: 'chrome',
          className: 'w-[min(20rem,85vw)] gap-0 rounded-none p-0',
        })}
      >
        <div className="flex items-center justify-between gap-3 border-b border-border py-3 pr-3 pl-6">
          <SheetTitle className="min-w-0 truncate">{title}</SheetTitle>
          <SheetClose asChild>
            <IconButton label={t('closeMenu')} variant="ghost">
              <Icon name="x" />
            </IconButton>
          </SheetClose>
        </div>
        <div className="min-h-0 flex-1 pb-[env(safe-area-inset-bottom)] [&_a]:min-h-11">
          <CloseContext value={close}>{children}</CloseContext>
        </div>
      </SheetContent>
    </Sheet>,
    slot,
  );
}
