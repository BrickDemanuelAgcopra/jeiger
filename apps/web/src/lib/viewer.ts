/**
 * `Viewer` — who is signed in, as every surface may see them.
 *
 * In a neutral module rather than in `lib/server/session.ts` because Client
 * Components take it as a prop. `import type` is erased under
 * `verbatimModuleSyntax`, so importing it from the server module would work at
 * runtime — but it would leave a `'use client'` file textually importing a
 * `server-only` one, which is exactly the thing a reader has to stop and verify.
 * Splitting the type out removes the question.
 *
 * ## What is not here is the point
 *
 * `AuthenticatedUser` in `@jeiger/contracts` carries `email` and `phone`, and
 * `AuthSessionResponse` carries both tokens. None of those four appear below.
 * The gap between that type and this one **is** the server/client boundary, and
 * `lib/server/session.ts`'s `toViewer` is the only place the narrowing happens.
 */

import type { AuthSessionResponse } from '@jeiger/contracts';

export interface Viewer {
  readonly id: string;
  readonly displayName: string | null;
  readonly userType: AuthSessionResponse['user']['userType'];
  readonly status: AuthSessionResponse['user']['status'];
  /** A half-verified account is shown a banner rather than a broken page. */
  readonly emailVerified: boolean;
  /** `AUTH-2`'s precondition for turning Date Mode on. */
  readonly phoneVerified: boolean;
  readonly country: string | null;
}
