/**
 * `isGameUnavailable` (TASK-156): which failed game reads the Play page words
 * as "can't be reached right now" instead of handing to the error boundary.
 */

import { describe, expect, it } from 'vitest';

import { ApiError } from '@/lib/server/api-client';
import { isGameUnavailable } from '@/lib/server/game-read';

const envelope = (code: string) => ({ code, message: 'x', fieldErrors: [] }) as never;

describe('isGameUnavailable', () => {
  it('is true for load shedding and for anything the API could not answer', () => {
    expect(isGameUnavailable(new ApiError(429, envelope('too_many_requests')))).toBe(true);
    expect(isGameUnavailable(new ApiError(500, envelope('internal_error')))).toBe(true);
    expect(isGameUnavailable(new ApiError(503, envelope('service_unavailable')))).toBe(true);
  });

  it('is false for a refusal the page already words, and for a bug', () => {
    expect(isGameUnavailable(new ApiError(400, envelope('bad_request')))).toBe(false);
    expect(isGameUnavailable(new ApiError(409, envelope('conflict')))).toBe(false);
    expect(isGameUnavailable(new TypeError('schema mismatch'))).toBe(false);
  });
});
