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
 * ## The header is the design's `AppHeader`
 *
 * TASK-117c: `ConsumerHeader` draws it — sections in the nav (or the CMS `web`
 * menu), the search field, Date Mode, the two inboxes, the theme toggle and an
 * account menu holding the personal pages and Sign out. P30's twelve-link row
 * argued against a dropdown; the account menu is a `<details>` that opens
 * without JavaScript, and every page it holds is one click from any page, as
 * before. `Add a business` stays on `/biz/add`'s own page.
 *
 * ## The page floats as glass over a fixed glow (TASK-117u)
 *
 * The header and every content panel are the kit's glass (ADR-012 "Floating
 * glass"); glass needs something behind it to blur, so the design's
 * atmosphere gradients are a fixed layer under the whole tree here.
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

import { MAIN_CONTENT_ID } from '@/components/a11y/skip-link';
import { CallProvider } from '@/components/calls/call-provider';
import { CanProvider } from '@/components/can/can-provider';
import { SiteFooter, SiteNotices } from '@/components/cms/site-chrome';
import { SessionRefresher } from '@/components/session/session-refresher';
import { ConsumerHeader } from '@/components/shell/consumer-header';
import { GlassBackdrop } from '@/components/shell/glass-backdrop';
import { callAvailability } from '@/lib/server/calls';
import { reportReasons } from '@/lib/server/content';
import { csrfToken } from '@/lib/server/csrf';
import { hasSessionCookie } from '@/lib/server/session';

export default async function ConsumerLayout({
  children,
}: Readonly<{ children: React.ReactNode }>): Promise<React.JSX.Element> {
  const [signedIn, csrf] = await Promise.all([hasSessionCookie(), csrfToken()]);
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

      {/* TASK-117u: the fixed glow the glass floats over (`GlassBackdrop`). */}
      <GlassBackdrop />

      <div className="flex min-h-dvh flex-col">
        <ConsumerHeader signedIn={signedIn} csrf={csrf} />

        <SiteNotices signedIn={signedIn} csrf={csrf} />

        <main
          id={MAIN_CONTENT_ID}
          className="mx-auto w-full max-w-app flex-1 px-4 pt-7 pb-20 sm:px-8"
        >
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
