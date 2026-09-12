'use client';

/**
 * The client half of the zod JIT switch.
 *
 * Server and browser have separate module instances, so `config({ jitless })`
 * has to run in both — the root layout covers the server, and this covers the
 * browser. It renders nothing; it exists to put `lib/zod-config.ts` into the
 * client module graph *before* any form's schema is evaluated.
 *
 * It is mounted in the root layout rather than in each form because ordering is
 * the whole point: a switch that ran after a schema had already compiled would
 * be a switch that did nothing, and the failure — one `script-src blocked eval`
 * per page — is exactly the kind that is easy to miss in a report-only rollout.
 */

import { ZOD_JIT_DISABLED } from '@/lib/zod-config';

export function ZodClientConfig(): React.JSX.Element | null {
  // Read so the import cannot be elided; rendered as nothing.
  return ZOD_JIT_DISABLED ? null : null;
}
