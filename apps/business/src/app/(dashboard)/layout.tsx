/**
 * The signed-in shell, above the business picker and every listing's dashboard.
 *
 * Deliberately thin: the sidebar and the location switcher need a *listing*,
 * and this layout sits above the picker, which has none. What it does is the
 * part that is the same everywhere — the header, the sign-out control, and the
 * one refusal that has to come before anything else.
 *
 * ## The refusal: a session the API does not recognise
 *
 * `proxy.ts` only checks that a cookie exists. If the token behind it is
 * expired or revoked, `GET /me/businesses` answers 401 and
 * `membershipsReachable` is false — and the difference between *that* and "you
 * work nowhere" matters: the first wants "sign in again", the second wants the
 * onboarding screen. Rendering the onboarding for an expired session would tell
 * a business with four listings that they have none.
 *
 * ## `SessionRefresher` is mounted here and in `(onboarding)`
 *
 * Once per signed-in shell, and only one of the two renders at a time, so one
 * timer spends the refresh token (TASK-199b). Without it the session ended with
 * the first access token, 15 minutes after signing in.
 */

import { getTranslations } from 'next-intl/server';
import { JeigerLogo } from '@jeiger/ui';

import { glassChrome } from '@/components/glass';
import { SessionRefresher } from '@/components/session/session-refresher';
import { SignOutButton } from '@/components/shell/sign-out-button';
import { MOBILE_NAV_SLOT } from '@/lib/mobile-nav-slot';
import { membershipsReachable } from '@/lib/server/memberships';

export default async function DashboardLayout({
  children,
}: {
  readonly children: React.ReactNode;
}): Promise<React.JSX.Element> {
  const [reachable, t] = await Promise.all([membershipsReachable(), getTranslations()]);

  return (
    <div className="flex min-h-dvh flex-col">
      <SessionRefresher />
      {/*
       * A floating glass bar, inset from the edges and sticky, so the canvas
       * and its glow read through it while the page scrolls (TASK-117u).
       */}
      <header
        className={glassChrome(
          'sticky top-3 z-30 mx-3 mt-3 h-14 shrink-0 flex-row items-center justify-between gap-4 px-4',
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          {/* The section menu's button on a phone (TASK-308). */}
          <div id={MOBILE_NAV_SLOT} className="contents md:hidden" />
          <JeigerLogo className="h-8" />
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <SignOutButton />
        </div>
      </header>

      {reachable ? (
        children
      ) : (
        <main id="main" className="mx-auto flex max-w-xl flex-col items-start gap-4 px-6 py-16">
          <h1 className="type-h2">{t('picker.title')}</h1>
          <p className="text-foreground-muted">{t('picker.unreachable')}</p>
          <SignOutButton />
        </main>
      )}
    </div>
  );
}
