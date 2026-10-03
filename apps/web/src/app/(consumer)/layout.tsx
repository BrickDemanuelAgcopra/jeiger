/**
 * The `(consumer)` route group — everything a signed-in or browsing user sees.
 *
 * ## The session is read here and passed down, once
 *
 * `hasSessionCookie()` decides which header renders. It is presence, not
 * validity — the same thing `proxy.ts` checks — because a layout deciding
 * whether to draw a "Sign in" link does not need the API's opinion, and asking
 * for one would put a round trip in front of every page.
 *
 * Anything that actually *depends* on who you are fetches it itself, which is
 * how a stale cookie produces a signed-out-looking page rather than a broken
 * one.
 *
 * ## `CanProvider` wraps the tree, not each page
 *
 * The entitlement SDK coalesces every key asked for in a tick into one request,
 * and that only works if every component shares one client. One provider here
 * means a page with twenty gated controls makes one round trip.
 *
 * ## The nav grew, and did not become a menu
 *
 * P30 adds messages, notifications, friends and the profile to the signed-in
 * half. A dropdown would hide four destinations behind a control that has to be
 * opened, discovered and operated — and every one of them is a place somebody
 * goes repeatedly. It wraps instead, which costs a line on a narrow screen and
 * nothing at all in reachability. `Add a business` moved to `/biz/add`'s own
 * page, which the search results already link to.
 *
 * ## `SessionRefresher` is mounted once
 *
 * A refresh token presented twice revokes the session family (ADR-017), so
 * exactly one timer may exist. Mounting it in the layout rather than in a page
 * is what guarantees that across navigations.
 *
 * ## `CallProvider` is mounted here too, and only where calling is open
 *
 * TASK-104b · `SOC-3`: a ring must reach somebody on whatever page they are
 * on, and a call must survive an in-app navigation — both are what a layout
 * gives and a page does not. It is mounted only for a signed-in person to whom
 * `GET /calls/availability` answers `available` **here**, so where calling is
 * closed (the shipped state: no provider, the flag off) no stream is opened
 * and no ring is shown — a callee in such a place is not rung into a call
 * they would be refused on answering (q1058's open half, PRD §12 q1065).
 */

import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { Button, Wordmark } from '@jeiger/ui';

import { MAIN_CONTENT_ID } from '@/components/a11y/skip-link';
import { CallProvider } from '@/components/calls/call-provider';
import { CanProvider } from '@/components/can/can-provider';
import { SiteFooter, SiteHeaderNav, SiteNotices } from '@/components/cms/site-chrome';
import { SessionRefresher } from '@/components/session/session-refresher';
import { SignOutButton } from '@/components/session/sign-out-button';
import { callAvailability } from '@/lib/server/calls';
import { reportReasons } from '@/lib/server/content';
import { csrfToken } from '@/lib/server/csrf';
import { hasSessionCookie } from '@/lib/server/session';

export default async function ConsumerLayout({
  children,
}: Readonly<{ children: React.ReactNode }>): Promise<React.JSX.Element> {
  const [t, signedIn, csrf] = await Promise.all([
    getTranslations('nav'),
    hasSessionCookie(),
    csrfToken(),
  ]);
  const calls = signedIn ? await callAvailability() : null;
  const callReasons =
    calls?.available === true
      ? (await reportReasons('call')).map(({ key, label, requiresNote }) => ({
          key,
          label,
          requiresNote,
        }))
      : null;

  return (
    <CanProvider>
      {signedIn ? <SessionRefresher /> : null}

      <div className="flex min-h-dvh flex-col">
        <header className="sticky top-0 z-10 border-b border-border bg-surface/80 backdrop-blur">
          <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-4 py-3">
            <Link href="/" aria-label="JEIGER home">
              <Wordmark />
            </Link>

            {/* A real `<nav>` inside a real `<header>`, so "skip to
                navigation" and landmark navigation both work. */}
            <nav
              aria-label="Primary"
              className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm"
            >
              {/*
                P90b: the `web` menu an editor published, or — until one is —
                the built-in links below, unchanged. Which CMS items a viewer
                sees is the API's decision (`cmsVisibleTo`), never this file's.
              */}
              <SiteHeaderNav
                signedIn={signedIn}
                builtIn={
                  <>
                    <Link href="/" className="underline-offset-4 hover:underline">
                      {t('home')}
                    </Link>
                    <Link href="/search" className="underline-offset-4 hover:underline">
                      {t('search')}
                    </Link>
                    <Link href="/groups" className="underline-offset-4 hover:underline">
                      {t('groups')}
                    </Link>
                    <Link href="/talk" className="underline-offset-4 hover:underline">
                      {t('talk')}
                    </Link>
                    {/*
                    Every one of these needs an account, so none is drawn without
                    one — `proxy.ts` would bounce a signed-out visitor to `/login`
                    anyway, and a link that always redirects is a link that lies
                    about where it goes.
                  */}
                    {signedIn ? (
                      <>
                        <Link href="/events" className="underline-offset-4 hover:underline">
                          {t('events')}
                        </Link>
                        <Link href="/collections" className="underline-offset-4 hover:underline">
                          {t('collections')}
                        </Link>
                        <Link href="/dating" className="underline-offset-4 hover:underline">
                          {t('dating')}
                        </Link>
                        <Link href="/messages" className="underline-offset-4 hover:underline">
                          {t('messages')}
                        </Link>
                        <Link href="/notifications" className="underline-offset-4 hover:underline">
                          {t('notifications')}
                        </Link>
                        <Link href="/friends" className="underline-offset-4 hover:underline">
                          {t('friends')}
                        </Link>
                        <Link href="/profile" className="underline-offset-4 hover:underline">
                          {t('profile')}
                        </Link>
                        <Link href="/settings" className="underline-offset-4 hover:underline">
                          {t('settings')}
                        </Link>
                      </>
                    ) : null}
                  </>
                }
              />
            </nav>

            {signedIn ? (
              <SignOutButton csrf={csrf} />
            ) : (
              <Button asChild>
                <Link href="/login">{t('signIn')}</Link>
              </Button>
            )}
          </div>
        </header>

        <SiteNotices signedIn={signedIn} csrf={csrf} />

        <main id={MAIN_CONTENT_ID} className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">
          {callReasons === null ? (
            children
          ) : (
            <CallProvider csrf={csrf} reportReasons={callReasons}>
              {children}
            </CallProvider>
          )}
        </main>

        <SiteFooter signedIn={signedIn} />
      </div>
    </CanProvider>
  );
}
