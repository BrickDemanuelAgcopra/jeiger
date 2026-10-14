/**
 * `authenticatedNoStore` — a response to somebody is never cached (TASK-109a2,
 * ASVS 8.1.1). `test/bootstrap.e2e.test.ts` proves it is registered ahead of
 * the guards; this pins which requests count as somebody's.
 */

import { describe, expect, it } from 'vitest';

import {
  authenticatedNoStore,
  carriesCredential,
  CREDENTIAL_HEADERS,
  NO_STORE,
} from '../../src/security/no-store.js';

function run(headers: Record<string, string | string[]>): {
  cacheControl: string | undefined;
  nextCalled: boolean;
} {
  let cacheControl: string | undefined;
  let nextCalled = false;
  authenticatedNoStore(
    { headers },
    {
      setHeader: (name: string, value: string) => {
        if (name === 'Cache-Control') cacheControl = value;
      },
    },
    () => {
      nextCalled = true;
    },
  );
  return { cacheControl, nextCalled };
}

describe('authenticatedNoStore', () => {
  it.each(CREDENTIAL_HEADERS)('marks a request carrying %s no-store', (name) => {
    expect(run({ [name]: 'value' })).toEqual({ cacheControl: NO_STORE, nextCalled: true });
  });

  it('leaves a request with no credential alone, and always continues', () => {
    expect(run({ accept: 'application/json' })).toEqual({
      cacheControl: undefined,
      nextCalled: true,
    });
  });

  it('does not count an empty header as a credential', () => {
    expect(carriesCredential({ authorization: '' })).toBe(false);
    expect(carriesCredential({ cookie: [] as unknown as string })).toBe(false);
  });
});
