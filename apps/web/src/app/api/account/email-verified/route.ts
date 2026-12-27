/**
 * `GET /api/account/email-verified` — whether the signed-in account's address is
 * confirmed yet (`AUTH-3`; TASK-306).
 *
 * What an open `/verify-email` asks while it waits, so confirming on another
 * device moves it on. One boolean and nothing else: `false` also covers "not
 * signed in" and "could not tell", for all of which the page keeps waiting.
 * Same-origin is checked, so another site cannot read it with credentials.
 */

import { NextResponse } from 'next/server';

import { emailVerificationStatus } from '@/lib/server/account';
import { unguarded } from '@/lib/server/bff';
import { assertSameOrigin } from '@/lib/server/csrf';

export async function GET(): Promise<NextResponse> {
  return unguarded(async () => {
    await assertSameOrigin();
    const status = await emailVerificationStatus();
    return NextResponse.json(
      { verified: status?.verified === true },
      { headers: { 'Cache-Control': 'no-store, private' } },
    );
  });
}
