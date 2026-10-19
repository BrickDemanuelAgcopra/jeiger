'use client';

/**
 * A built-in primary-navigation link, in the header's own look (TASK-117c).
 *
 * A client component for one reason: `usePathname()`, so the section somebody
 * is in carries `aria-current="page"` and not just a background colour (WCAG
 * 1.4.1). A layout is not re-rendered on navigation, so the server cannot
 * answer this for it.
 */

import type { Route } from 'next';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { appHeaderLinkClass } from '@jeiger/ui';

/** Home is current only on itself; every other section on itself and below. */
export function isCurrentSection(href: string, pathname: string): boolean {
  if (href === '/') return pathname === '/';
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function HeaderNavLink({
  href,
  children,
}: {
  readonly href: Route;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const current = isCurrentSection(href, usePathname());

  return (
    <Link
      href={href}
      aria-current={current ? 'page' : undefined}
      className={appHeaderLinkClass(current)}
    >
      {children}
    </Link>
  );
}
