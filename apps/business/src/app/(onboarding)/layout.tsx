/**
 * The shell for the two screens that run *before* somebody works anywhere.
 *
 * Separate from `(dashboard)` because that layout's header and its
 * `membershipsReachable` check are about having a listing, and these are the
 * screens for not having one. Signed in, though: `proxy.ts` redirects a request
 * with no session, and `POST /businesses/submissions` needs an account. So it
 * mounts the `SessionRefresher` too (TASK-199b; see `(dashboard)/layout.tsx`).
 */

import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';
import { JeigerLogo } from '@jeiger/ui';

import { glass } from '@/components/glass';
import { SessionRefresher } from '@/components/session/session-refresher';
import { SignOutButton } from '@/components/shell/sign-out-button';

export default async function OnboardingLayout({
  children,
}: {
  readonly children: React.ReactNode;
}): Promise<React.JSX.Element> {
  const t = await getTranslations('picker');

  return (
    <div className="flex min-h-dvh flex-col">
      <SessionRefresher />
      <header
        className={glass(
          'sticky top-3 z-30 mx-3 mt-3 h-14 shrink-0 flex-row items-center justify-between gap-4 px-4',
        )}
      >
        <Link href={'/' as Route}>
          <JeigerLogo className="h-8" />
        </Link>
        <div className="flex shrink-0 items-center gap-3">
          <span className="sr-only">{t('title')}</span>
          <SignOutButton />
        </div>
      </header>
      <main id="main" className="mx-auto w-full max-w-3xl flex-1 space-y-6 px-4 py-10">
        {children}
      </main>
    </div>
  );
}
