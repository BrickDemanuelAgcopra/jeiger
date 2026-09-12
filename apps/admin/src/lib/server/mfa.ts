import 'server-only';

/**
 * Enforced 2FA for staff — the third of the layout's three gates.
 *
 * ## The API already resolved the policy, so this console does not
 *
 * `MfaService.policyFor` asks whether the account holds an internal role and,
 * if it does, reads `security.mfa_required_for_internal_roles` — **before** the
 * consumer rule, so an operator's ordinary consumer login cannot inherit the
 * looser policy (ADR-020). `GET /me/mfa` answers with that resolution already
 * applied: `policy: 'required'` and `setupRequired: true` for staff holding no
 * factor.
 *
 * So the console reads one endpoint that needs no privilege and renders what it
 * says. Reading `security.mfa_required_for_internal_roles` here instead would
 * need `permission.config.read` — which not every internal role holds — and
 * would be a second implementation of a rule the API has already applied.
 *
 * ## It fails closed
 *
 * A read that does not answer is treated as "enrolment required". The console
 * is the surface that can ban an account and impersonate anybody; refusing to
 * open it because a check did not answer is the right way round, and the
 * enrolment screen it shows instead is reachable without it.
 */

import { cache } from 'react';
import { MfaStatusResponseSchema, type MfaStatusResponse } from '@jeiger/contracts';

import { readApi } from '@/lib/server/read';

export type MfaGate =
  /** A factor is enrolled, or none is demanded of this account. */
  | { readonly kind: 'satisfied'; readonly status: MfaStatusResponse }
  /** The policy demands a factor this account does not hold. */
  | { readonly kind: 'enrolment_required'; readonly status: MfaStatusResponse }
  /** The check did not answer. Treated as required — see the header. */
  | { readonly kind: 'unknown' };

/**
 * Whether this operator may be let into the console on the 2FA rule.
 *
 * Deduplicated per request with `cache()`, for the reason `currentSession` gives
 * at more length: the gate runs in the layout and a screen may ask again, and a
 * page view that costs two calls where one would do is load the console puts on
 * its own throttle bucket for no benefit.
 */
export const mfaGate = cache(async (): Promise<MfaGate> => {
  const result = await readApi<unknown>('/me/mfa');
  if (!result.ok) return { kind: 'unknown' };

  const parsed = MfaStatusResponseSchema.safeParse(result.data);
  if (!parsed.success) return { kind: 'unknown' };

  return parsed.data.setupRequired
    ? { kind: 'enrolment_required', status: parsed.data }
    : { kind: 'satisfied', status: parsed.data };
});

export type { MfaStatusResponse };
