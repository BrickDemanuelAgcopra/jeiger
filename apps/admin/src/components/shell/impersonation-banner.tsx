/**
 * The impersonation banner (`AUTH-7`, feature map §38).
 *
 * ## It is the whole screen, not a strip above one
 *
 * While the console's session is an impersonation, `GET /me/roles` answers
 * `internal: false` — because the account being acted as holds no internal
 * role — and every gated route refuses the token. So there is nothing to render
 * a banner *above*: the honest screen is this explanation and the one button
 * that ends it.
 *
 * That falls out of the API's design rather than being a choice made here.
 * `ImpersonationService` refuses to impersonate an internal-role holder and
 * mints a session with no refresh token, deliberately bounded by
 * `security.impersonation_ttl_minutes`. A console that kept its navigation
 * drawn would be offering twenty-eight sections that all answer 403.
 *
 * ## Ending it is outside `@AdminOnly()`, which is why it works
 *
 * `DELETE /me/impersonation` is reached with the impersonation's own token; the
 * `imp` claim on it is what authorises the stop and names the operator on the
 * closing audit row. `POST /api/auth/end-impersonation` then refreshes the
 * operator's own session back into place with the cookie `adoptImpersonation`
 * never touched. It is a route handler and a native form post, not a Server
 * Action: only a request under `/api/auth` receives that cookie (TASK-199b).
 */

import { Button } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';

export function ImpersonationBanner({
  subjectId,
  operatorId,
}: {
  readonly subjectId: string;
  /** The `impersonatedBy` from `/me/roles` — the operator this is recorded against. */
  readonly operatorId: string;
}): React.JSX.Element {
  return (
    <main id="main" className="mx-auto flex max-w-2xl flex-col gap-6 px-6 py-16">
      <div
        role="alert"
        className="rounded-card border border-warning bg-warning-soft p-6 text-foreground"
      >
        <h1 className="type-h3">You are acting as another account</h1>
        <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 font-mono text-sm">
          <dt className="text-foreground-muted">Acting as</dt>
          <dd>{subjectId}</dd>
          <dt className="text-foreground-muted">Recorded against</dt>
          <dd>{operatorId}</dd>
        </dl>
        <p className="mt-4 text-sm">
          Every request made from here is attributed to you in the append-only audit log. This
          session holds no administrative permission and expires on its own — it cannot be
          refreshed. Use the consumer app to see what this account sees; come back here to end it.
        </p>
      </div>

      <form method="post" action="/api/auth/end-impersonation">
        <CsrfField />
        <Button type="submit">End impersonation and return to the console</Button>
      </form>
    </main>
  );
}
