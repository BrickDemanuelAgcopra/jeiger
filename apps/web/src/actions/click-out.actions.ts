'use server';

/**
 * Record a click-out (TASK-339 · `MON-6`): a visitor followed a listing's
 * booking link to another site. Sends no session — the API takes none — and
 * never fails loudly: the link has already opened, and a count that could not
 * be written is not the visitor's problem.
 */

import { ClickOutWriteSchema, IdSchema } from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin } from '@/lib/server/csrf';

export async function recordClickOut(input: {
  readonly csrf: string;
  readonly businessId: string;
  readonly kind: string;
  readonly token: string;
}): Promise<void> {
  try {
    await assertSameOrigin();
    await assertCsrf(input.csrf);
    const businessId = IdSchema.safeParse(input.businessId);
    const write = ClickOutWriteSchema.safeParse({
      kind: input.kind,
      surface: 'web',
      token: input.token,
    });
    if (!businessId.success || !write.success) return;
    await apiFetch<unknown>({
      method: 'POST',
      path: `/businesses/${encodeURIComponent(businessId.data)}/click-outs`,
      body: write.data,
      forward: await forwardedFromHeaders(),
    });
  } catch {
    // Not recorded. The visitor is already on their way.
  }
}
