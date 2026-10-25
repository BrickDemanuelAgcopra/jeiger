import 'server-only';

import { ApiError } from '@/lib/server/api-client';

/**
 * Whether a failed game read is "the game can't be reached right now" — a
 * worded state with a retry — rather than a bug for the error boundary
 * (TASK-156). Load shedding (429) and anything the API could not answer
 * (5xx, which also covers an unreachable API: the BFF reports it as 503) are;
 * everything else — a schema mismatch, a programming error — is not.
 */
export function isGameUnavailable(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 429 || error.status >= 500);
}
