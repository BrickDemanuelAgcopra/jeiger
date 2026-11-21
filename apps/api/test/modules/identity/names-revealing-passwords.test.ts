import { describe, expect, it, vi } from 'vitest';

import {
  findNamesRevealingPasswords,
  parseNamesArgs,
  type NameRow,
} from '../../../src/modules/identity/scripts/names-revealing-passwords.lib.js';

/** A stand-in for Argon2: the "hash" of a password is `h:` + the password. */
const verify = vi.fn(async (hash: string, candidate: string) => hash === `h:${candidate}`);

function row(
  userId: string,
  userName: string | null,
  profileName: string | null,
  password: string,
): NameRow {
  return { userId, userName, profileName, passwordHash: `h:${password}` };
}

describe('findNamesRevealingPasswords (owner 2026-11-21)', () => {
  it('reports each account whose name, in either table, is its password, by id only', async () => {
    const matches = await findNamesRevealingPasswords(
      [
        row('a', 'Tr0ub4dor&3xyz', 'Tr0ub4dor&3xyz', 'Tr0ub4dor&3xyz'),
        row('b', 'Ann', 'Ann', 'Tr0ub4dor&3xyz'),
        row('c', ' Tr0ub4dor&3xyz ', 'Cee', 'Tr0ub4dor&3xyz'),
        row('d', null, 'Tr0ub4dor&3xyz', 'Tr0ub4dor&3xyz'),
        row('e', null, null, 'Tr0ub4dor&3xyz'),
      ],
      verify,
    );
    expect(matches).toEqual([
      { userId: 'a', inUsers: true, inProfiles: true },
      { userId: 'c', inUsers: true, inProfiles: false },
      { userId: 'd', inUsers: false, inProfiles: true },
    ]);
  });

  it('never runs a second hash for a profile name equal to the account name', async () => {
    verify.mockClear();
    await findNamesRevealingPasswords([row('a', 'Ann', 'Ann', 'secret-password')], verify);
    expect(verify).toHaveBeenCalledTimes(1);
  });
});

describe('parseNamesArgs', () => {
  it('reads only --clear and refuses anything else', () => {
    expect(parseNamesArgs([])).toEqual({ clear: false });
    expect(parseNamesArgs(['--clear'])).toEqual({ clear: true });
    expect(() => parseNamesArgs(['--clean'])).toThrow('unknown argument');
  });
});
