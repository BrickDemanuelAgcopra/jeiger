/**
 * The console shell, and the second and third of the three gates.
 *
 * ## The order of the checks is the design
 *
 * 1. **No session cookie the API recognises** → a screen offering to sign in
 *    again. `proxy.ts` already redirected on the cookie's *presence*; this is
 *    the first check that asks the API whether the cookie means anything.
 * 2. **An impersonation** → the banner and nothing else. This is checked before
 *    "are you staff", because an impersonated session is deliberately *not*
 *    staff: `/me/roles` answers `internal: false` for it, and running the staff
 *    check first would sign the operator out of a state only this console can
 *    get them out of.
 * 3. **No internal role** → an explanation and a sign-out button. Not a 403
 *    page: the commonest way to arrive here is a consumer following a link, and
 *    "you are not staff" is the answer rather than an error.
 * 4. **2FA not enrolled, when the policy demands it** → the enrolment notice.
 *    `MfaService` has already resolved `security.mfa_required_for_internal_roles`
 *    against the operator's roles, so this reads one field rather than
 *    re-deriving a rule.
 *
 * Every one of them fails closed, and **none of them is the authorisation**.
 * The API re-runs `@AdminOnly()` and `@RequiresPermission()` on every call this
 * console makes; these four exist so an operator is not shown a screen whose
 * every request will 403.
 *
 * ## The session is read once and passed down
 *
 * `currentSession()` is one call to `/me/roles`, and `RbacService` answers it
 * from a 60-second Redis cache. The result goes to the sidebar as a prop rather
 * than being re-read per screen: a page that fetched it again could disagree
 * with the navigation beside it about what the operator holds, which is the
 * kind of inconsistency nobody can debug from a screenshot.
 */

import { Badge, Button, cardVariants, cn } from '@jeiger/ui';

import { ImpersonationBanner } from '@/components/shell/impersonation-banner';
import { Sidebar } from '@/components/shell/sidebar';
import { SignOutButton } from '@/components/shell/sign-out-button';
import { operatorLabel } from '@/lib/operator';
import { mfaGate } from '@/lib/server/mfa';
import { currentSession } from '@/lib/server/roles';

export default async function AdminLayout({
  children,
}: {
  readonly children: React.ReactNode;
}): Promise<React.JSX.Element> {
  const session = await currentSession();
  if (session === undefined) return <SessionUnverified />;

  if (session.impersonatedBy !== null) {
    return <ImpersonationBanner subjectId={session.userId} operatorId={session.impersonatedBy} />;
  }

  if (!session.internal) return <NotStaff />;

  const gate = await mfaGate();
  if (gate.kind !== 'satisfied') return <EnrolmentRequired unknown={gate.kind === 'unknown'} />;

  return (
    /*
     * The shell floats: the sidebar and the top bar are glass panels inset
     * from the page edge with a gap (ADR-012, TASK-117u), over the canvas and
     * its glow. The sidebar is sticky at the viewport's height so its
     * navigation scrolls inside itself rather than stretching to the page's.
     * The sticky sidebar is chrome (the blurred recipe); the bar and the
     * panels are in the flow and carry no backdrop filter (TASK-117u4).
     */
    <div className="flex min-h-dvh gap-3 p-2 md:p-3">
      <aside
        className={cn(
          cardVariants({ variant: 'chrome' }),
          'sticky top-3 hidden h-[calc(100dvh-1.5rem)] w-64 shrink-0 overflow-hidden md:flex',
        )}
      >
        <div className="flex h-14 shrink-0 items-center border-b border-border px-4">
          <span className="type-label">JEIGER Admin</span>
        </div>
        <div className="min-h-0 flex-1">
          <Sidebar session={session} />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <header
          className={cn(
            cardVariants({ variant: 'glass' }),
            'h-14 shrink-0 flex-row items-center justify-between gap-4 px-4',
          )}
        >
          {/*
           * The role keys, not a friendly title. An operator working a ticket
           * needs to know which of the sixteen they are holding right now —
           * "Support" and "Trust & Safety" see different screens — and a
           * screenshot of this header answers "who was signed in?" for an
           * audit without anybody having to ask.
           */}
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {session.roles.length === 0
              ? null
              : session.roles.map((role) => (
                  <Badge key={role} mono size="sm">
                    {role}
                  </Badge>
                ))}
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <span className="font-mono text-xs text-foreground-subtle">
              {operatorLabel(session)}
            </span>
            <SignOutButton />
          </div>
        </header>

        <main id="main" className="min-w-0 flex-1 space-y-6 px-2 pt-3 pb-4 md:px-3 md:pb-6">
          {children}
        </main>
      </div>
    </div>
  );
}

/** The three gate screens below: one floating glass panel each, on the canvas. */
const GATE_CLASS = cn(
  cardVariants({ variant: 'glass' }),
  'mx-4 my-16 max-w-xl items-start gap-4 p-6 sm:mx-auto sm:p-8',
);

/**
 * A cookie the API does not recognise.
 *
 * **Not a redirect to the sign-in page**, and that is the whole point of this
 * screen existing. `proxy.ts` routes on the cookie's *presence* and bounces a
 * request for `/login` back to `/` when it finds one — so a layout that
 * redirected here would be an infinite loop for as long as `/me/roles` stayed
 * unanswerable: an expired token, a version skew between this app and the API,
 * or the API simply being down.
 *
 * P31 hit exactly that against an API that predated `GET /me/roles`, and the
 * symptom was a blank page with nothing in any log.
 *
 * Signing out is the way through, because it is the one thing that can clear
 * the cookie the proxy is routing on — a Server Action may write cookies and a
 * layout may not.
 */
function SessionUnverified(): React.JSX.Element {
  return (
    <main id="main" className={GATE_CLASS}>
      <h1 className="type-h2">Your session could not be verified</h1>
      <p className="text-foreground-muted">
        The browser holds a session cookie and the API did not recognise it. That is an expired
        token, or an API that is not answering —{' '}
        <a className="text-link underline underline-offset-2" href="/">
          reloading
        </a>{' '}
        is worth one try before signing out.
      </p>
      <SignOutButton />
    </main>
  );
}

/** Signed in, and not staff. The commonest way anybody reaches this console. */
function NotStaff(): React.JSX.Element {
  return (
    <main id="main" className={GATE_CLASS}>
      <h1 className="type-h2">This console is for internal roles</h1>
      <p className="text-foreground-muted">
        Your account is signed in but holds none of the sixteen internal roles, so there is nothing
        here for it. If you should have one, ask a Super Admin to grant it — it takes effect on your
        next request, not on your next sign-in.
      </p>
      <SignOutButton />
    </main>
  );
}

/**
 * Staff, with no second factor.
 *
 * The enrolment itself lives on the consumer app's security settings, which is
 * where `POST /me/mfa/totp` is reachable from — building a second enrolment
 * flow here would be a second implementation of the most security-sensitive
 * form in the platform. So this screen explains and points.
 */
function EnrolmentRequired({ unknown }: { readonly unknown: boolean }): React.JSX.Element {
  return (
    <main id="main" className={GATE_CLASS}>
      <h1 className="type-h2">Set up a second factor first</h1>
      <p className="text-foreground-muted">
        {unknown
          ? 'Your second-factor status could not be read, so this console is staying closed. That is deliberate: it is the surface that can ban an account and act as any user.'
          : 'Anyone holding an internal role must hold an authenticator or a passkey. This console is closed until you do.'}
      </p>
      <p className="text-foreground-muted">
        Enrol from your account security settings in the JEIGER app, then come back and reload.
      </p>
      <div className="flex gap-2">
        <Button asChild variant="secondary">
          <a href="/">Reload</a>
        </Button>
        <SignOutButton />
      </div>
    </main>
  );
}
