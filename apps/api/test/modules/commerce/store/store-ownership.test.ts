/**
 * Who a store purchase belongs to (P78 · ADR-086 §1; PRD §12 q491), and the
 * committed Apple roots.
 *
 * `ownerOf` is the one rule the phone's verify, a restore and both stores'
 * notifications share. Tabled in full: a signed receipt is a bearer credential
 * until it is bound to an account, so every row here is a way somebody could
 * try to claim a purchase that is not theirs.
 */

import { describe, expect, it } from 'vitest';

import { appleSignedDataFromEnv } from '../../../../src/modules/commerce/store/apple-signed-data.js';
import {
  ownerOf,
  StoreRejectedError,
} from '../../../../src/modules/commerce/store/store-billing.service.js';
import { DEFAULT_APPLE_ROOTS_DIR } from '../../../../src/modules/commerce/store/store.providers.js';
import { appleTestChain, appleTransaction } from '../../../support/apple-signing.js';

const ALICE = 'a1';
const BEN = 'b2';

describe('ownerOf', () => {
  it.each([
    // [label, input, owner]
    ['a token names its owner', { tokenOwner: ALICE, callerId: ALICE }, ALICE],
    ['a notification with a token', { tokenOwner: ALICE, callerId: null }, ALICE],
    [
      'a tokenless purchase goes to the first presenter',
      { hasToken: false, tokenOwner: null, callerId: BEN },
      BEN,
    ],
    [
      'and stays with them',
      { existingOwner: BEN, hasToken: false, tokenOwner: null, callerId: BEN },
      BEN,
    ],
    [
      'a notification for a bound tokenless purchase',
      { existingOwner: BEN, hasToken: false, tokenOwner: null, callerId: null },
      BEN,
    ],
  ] as const)('%s', (_label, input, owner) => {
    expect(
      ownerOf({ existingOwner: null, hasToken: true, ...input } as Parameters<typeof ownerOf>[0]),
    ).toBe(owner);
  });

  it.each([
    ["somebody else's token", { tokenOwner: ALICE, callerId: BEN }],
    ['a token that is nobody’s', { tokenOwner: null, callerId: BEN }],
    [
      'a tokenless purchase already bound to another account',
      { existingOwner: ALICE, hasToken: false, tokenOwner: null, callerId: BEN },
    ],
    [
      'a token disagreeing with the bound owner',
      { existingOwner: ALICE, tokenOwner: BEN, callerId: BEN },
    ],
  ] as const)('refuses %s as owned_elsewhere', (_label, input) => {
    expect(() =>
      ownerOf({ existingOwner: null, hasToken: true, ...input } as Parameters<typeof ownerOf>[0]),
    ).toThrow(
      expect.objectContaining({ code: 'owned_elsewhere' }) as unknown as StoreRejectedError,
    );
  });

  it('a notification for a purchase nobody has presented names nobody (it is ignored)', () => {
    expect(() =>
      ownerOf({ existingOwner: null, hasToken: false, tokenOwner: null, callerId: null }),
    ).toThrow(/No account has presented/u);
    expect(() =>
      ownerOf({ existingOwner: null, hasToken: true, tokenOwner: null, callerId: null }),
    ).toThrow(/No account has presented/u);
  });
});

describe('the committed Apple roots (apps/api/assets/apple-roots)', () => {
  it('load, and do not trust a chain JEIGER made itself', async () => {
    const verifier = appleSignedDataFromEnv({
      bundleId: 'app.jeiger.test',
      appAppleId: undefined,
      rootsDir: DEFAULT_APPLE_ROOTS_DIR,
      onlineChecks: false,
    });
    expect(verifier).not.toBeNull();
    const forged = await appleTestChain();

    await expect(verifier?.transaction(forged.sign(appleTransaction()))).rejects.toMatchObject({
      code: 'invalid_signature',
    });
  });

  it('are absent without a bundle id: Apple billing is unavailable, not half-working', () => {
    expect(
      appleSignedDataFromEnv({
        bundleId: undefined,
        appAppleId: undefined,
        rootsDir: DEFAULT_APPLE_ROOTS_DIR,
        onlineChecks: true,
      }),
    ).toBeNull();
  });
});
