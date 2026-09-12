import 'server-only';

/**
 * The account's second-factor state and its signed-in devices (`AUTH-4`).
 *
 * ## Read-only here, and that is a deliberate limit
 *
 * `GET /me/mfa` says what is enrolled and what `auth.business_2fa` resolved to;
 * `GET /me/sessions` lists the devices. What this app does **not** do is walk
 * somebody through a QR code or a `navigator.credentials` registration — the
 * API routes for both exist and the screens for them are `apps/web`'s, which is
 * where a person manages their JEIGER account rather than one of their
 * listings.
 *
 * That is the same limit `apps/web`'s own `/settings/security` records in PRD
 * §12: `AUTH-4`'s enrolment screens have no owner yet. What this surface adds
 * is the *business* half of the story — whether the policy demands a factor,
 * which is the question a business owner has.
 */

import { MfaStatusResponseSchema, type MfaStatusResponse } from '@jeiger/contracts';

import { readApi, type ReadResult } from '@/lib/server/read';

export type { MfaStatusResponse };

export interface SessionSummary {
  readonly id: string;
  readonly current: boolean;
  readonly createdAt: string;
  readonly lastUsedAt: string;
  readonly expiresAt: string;
  readonly device: {
    readonly platform: string | null;
    readonly userAgent: string | null;
    readonly lastSeenAt: string;
  } | null;
}

export async function mfaStatus(): Promise<ReadResult<MfaStatusResponse>> {
  const result = await readApi<unknown>('/me/mfa');
  if (!result.ok) return result;

  const parsed = MfaStatusResponseSchema.safeParse(result.data);
  // A shape the contract refuses is not a status: reported as unavailable
  // rather than rendered half-parsed, because "2FA is off" is the one wrong
  // answer this screen must never give.
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}

export async function sessions(): Promise<ReadResult<{ sessions: SessionSummary[] }>> {
  return readApi<{ sessions: SessionSummary[] }>('/me/sessions');
}
