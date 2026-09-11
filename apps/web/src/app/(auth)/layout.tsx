/**
 * The `(auth)` route group — sign-in, registration, verification, reset, MFA.
 *
 * A route *group* rather than a path segment, so these pages live at `/login`
 * and `/register` rather than `/auth/login`. The URLs are what appear in
 * emails, password managers and share sheets; the grouping is an implementation
 * detail that should not be in them.
 *
 * ## A narrow shell with no navigation
 *
 * Deliberately no `AppHeader`. Somebody on the sign-in page has one thing to
 * do, and a nav bar offering Events and Messages — both of which redirect
 * straight back here — is a set of dead ends. The wordmark links home, which is
 * the one escape that works signed out.
 *
 * ## `<main>` carries the skip link's target
 *
 * `MAIN_CONTENT_ID` is the anchor the root layout's skip link points at. A skip
 * link whose target does not exist announces a bypass that does nothing, so
 * every layout in this app carries the id and `test/a11y/landmarks.test.tsx`
 * asserts the pair.
 */

import Link from 'next/link';
import { Wordmark } from '@jeiger/ui';

import { MAIN_CONTENT_ID } from '@/components/a11y/skip-link';

export default function AuthLayout({
  children,
}: Readonly<{ children: React.ReactNode }>): React.JSX.Element {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-8 px-4 py-10">
      <Link href="/" aria-label="JEIGER home">
        <Wordmark />
      </Link>

      <main id={MAIN_CONTENT_ID} className="w-full max-w-sm">
        {children}
      </main>
    </div>
  );
}
