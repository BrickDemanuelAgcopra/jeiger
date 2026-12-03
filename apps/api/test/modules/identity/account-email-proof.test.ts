/**
 * `ACCOUNT_EMAIL_PROOF` (TASK-254 · `BIZ-2`): a typed address counts as proven
 * only when it is the account's own **verified** address and the account is
 * **active** — compared through the real blind index, so case and surrounding
 * space are what sign-in already ignores and nothing else.
 */

import { describe, expect, it } from 'vitest';

import { AccountEmailProofProvider } from '../../../src/modules/identity/account/account-email-proof.provider.js';
import { BlindIndex } from '../../../src/modules/identity/crypto/blind-index.js';
import type { User } from '../../../src/modules/identity/entities/user.entity.js';

const index = new BlindIndex({ blindIndex: Buffer.alloc(32, 7) } as never);
const OWNER_EMAIL = 'owner@casalumbre.example';

function provider(row: Partial<User> | null): AccountEmailProofProvider {
  const dataSource = {
    getRepository: () => ({
      findOne: async (options: { where: { status: string } }) =>
        row === null || (row.status ?? 'active') !== options.where.status
          ? null
          : ({
              id: 'u1',
              status: 'active',
              deletedAt: null,
              emailVerifiedAt: new Date('2026-12-01T00:00:00.000Z'),
              emailIndex: index.forEmail(OWNER_EMAIL),
              ...row,
            } as User),
    }),
  };
  return new AccountEmailProofProvider(dataSource as never, index);
}

describe('AccountEmailProofProvider', () => {
  it('proves the account’s own verified address, however it is capitalised', async () => {
    const proof = provider({});
    expect(await proof.isVerifiedEmailOf('u1', OWNER_EMAIL)).toBe(true);
    expect(await proof.isVerifiedEmailOf('u1', ' Owner@CasaLumbre.example ')).toBe(true);
  });

  it('proves nothing for another address', async () => {
    expect(await provider({}).isVerifiedEmailOf('u1', 'info@casalumbre.example')).toBe(false);
  });

  it('proves nothing for an address the account never verified', async () => {
    expect(await provider({ emailVerifiedAt: null }).isVerifiedEmailOf('u1', OWNER_EMAIL)).toBe(
      false,
    );
  });

  it('proves nothing for an account with no address, or no account at all', async () => {
    expect(await provider({ emailIndex: null }).isVerifiedEmailOf('u1', OWNER_EMAIL)).toBe(false);
    expect(await provider(null).isVerifiedEmailOf('u1', OWNER_EMAIL)).toBe(false);
  });

  it('proves nothing for an account that is not active', async () => {
    expect(
      await provider({ status: 'suspended' } as Partial<User>).isVerifiedEmailOf('u1', OWNER_EMAIL),
    ).toBe(false);
  });
});
