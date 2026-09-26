/**
 * `ACCOUNT_CONTACTS` (P90d · PRD §12 q731, q247): an account's address leaves
 * identity only when it is **verified** and the account is **active** — the
 * one guard between a marketing campaign and an address somebody typed and
 * never proved.
 */

import { describe, expect, it } from 'vitest';

import { AccountContactsProvider } from '../../../src/modules/identity/account/account-contacts.provider.js';
import type { User } from '../../../src/modules/identity/entities/user.entity.js';
import type { UserStore } from '../../../src/modules/identity/user-store.service.js';

const VERIFIED = new Date('2026-01-01T00:00:00.000Z');

function user(id: string, patch: Partial<User> = {}): User {
  return {
    id,
    status: 'active',
    emailEncrypted: Buffer.from(`${id}@example.test`),
    emailVerifiedAt: VERIFIED,
    deletedAt: null,
    locale: 'en-GB',
    ...patch,
  } as User;
}

function provider(rows: User[]): {
  provider: AccountContactsProvider;
  asked: { where: unknown }[];
} {
  const asked: { where: unknown }[] = [];
  const dataSource = {
    getRepository: () => ({
      find: async (options: { where: { status: string } }) => {
        asked.push(options);
        // The query itself narrows to `status = 'active'`; the fake honours it.
        return rows.filter((row) => row.status === options.where.status);
      },
    }),
  };
  const users = {
    emailOf: (row: User) => (row.emailEncrypted === null ? null : row.emailEncrypted.toString()),
  } as unknown as UserStore;
  return { provider: new AccountContactsProvider(dataSource as never, users), asked };
}

describe('AccountContactsProvider', () => {
  it('answers verified addresses of active accounts, and nothing else', async () => {
    const { provider: contacts } = provider([
      user('a'),
      user('b', { emailVerifiedAt: null }),
      user('c', { status: 'suspended' }),
      user('d', { deletedAt: new Date() }),
      user('e', { emailEncrypted: null }),
      user('f', { locale: null }),
    ]);
    const answer = await contacts.verifiedContactsOf(['a', 'b', 'c', 'd', 'e', 'f', 'g']);
    expect([...answer.keys()].toSorted()).toEqual(['a', 'f']);
    expect(answer.get('a')).toEqual({ email: 'a@example.test', locale: 'en-GB' });
    expect(answer.get('f')).toEqual({ email: 'f@example.test', locale: null });
  });

  it('asks nothing for nobody', async () => {
    const { provider: contacts, asked } = provider([user('a')]);
    expect((await contacts.verifiedContactsOf([])).size).toBe(0);
    expect(asked).toEqual([]);
  });
});
