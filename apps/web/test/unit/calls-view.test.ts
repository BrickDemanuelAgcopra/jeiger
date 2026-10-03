/**
 * TASK-104b · the web's own half of `lib/calls-view.ts`: the shape its SSE relay
 * forwards a ring in. The reducer it re-exports moved to `@jeiger/contracts` at
 * TASK-104d and is tested there (`packages/contracts/test/call-view.test.ts`).
 */

import { describe, expect, it } from 'vitest';
import type { Call } from '@jeiger/contracts';

import { RelayedIncomingCallSchema } from '@/lib/calls-view';

const AT = '2026-10-03T12:00:00.000Z';

function call(): Call {
  return {
    id: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f01',
    conversationId: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f03',
    callerId: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f04',
    calleeId: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f05',
    media: 'video',
    status: 'ringing',
    endReason: null,
    startedAt: AT,
    ringExpiresAt: '2026-10-03T12:00:45.000Z',
    answeredAt: null,
    endsBy: null,
    endedAt: null,
    durationSeconds: null,
  };
}

describe('the relayed ring', () => {
  it('parses the call with the caller’s name, and refuses anything else', () => {
    expect(RelayedIncomingCallSchema.safeParse({ call: call(), callerName: null }).success).toBe(
      true,
    );
    expect(RelayedIncomingCallSchema.safeParse(call()).success).toBe(false);
    expect(
      RelayedIncomingCallSchema.safeParse({ call: call(), callerName: 'A', extra: 1 }).success,
    ).toBe(false);
  });
});
