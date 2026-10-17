/**
 * R2 · the argument rules and the one line `identity:bootstrap-super-admin`
 * prints. The grant, the refusal, the audit row and the lock are proved
 * against PostgreSQL in `bootstrap-super-admin.integration.test.ts`.
 */
import type { RoleAssignment } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  BOOTSTRAP_USAGE,
  bootstrap,
  parseBootstrapArgs,
} from '../../../src/modules/identity/scripts/bootstrap-super-admin.lib.js';

describe('parseBootstrapArgs', () => {
  it('takes --email and --note, in either order, trimmed', () => {
    expect(parseBootstrapArgs(['--note', ' why ', '--email', ' a@example.test '])).toEqual({
      email: 'a@example.test',
      note: 'why',
    });
  });

  it.each([
    [[]],
    [['--email', 'a@example.test']],
    [['--note', 'why']],
    [['--email', 'a@example.test', '--note', '  ']],
    [['--email']],
  ])('refuses %j with the usage line', (argv) => {
    expect(() => parseBootstrapArgs(argv)).toThrow(BOOTSTRAP_USAGE);
  });

  it('refuses an unknown flag, so a typo is not a silent default', () => {
    expect(() => parseBootstrapArgs(['--emial', 'a@example.test', '--note', 'why'])).toThrow(
      'unknown argument --emial',
    );
  });
});

describe('bootstrap', () => {
  const assignment = { userId: 'u-1', role: 'super_admin' } as RoleAssignment;

  it('prints the account id and the role, and nothing else', async () => {
    const calls: string[] = [];
    const line = await bootstrap(
      {
        accountIdByEmail: async () => 'u-1',
        bootstrapSuperAdmin: async (userId, note) => {
          calls.push(`${userId} ${note}`);
          return assignment;
        },
      },
      { email: 'a@example.test', note: 'why' },
    );
    expect(line).toBe('user u-1 role super_admin');
    expect(calls).toEqual(['u-1 why']);
  });

  it('refuses an address no account has, without echoing it and without granting', async () => {
    let granted = false;
    await expect(
      bootstrap(
        {
          accountIdByEmail: async () => null,
          bootstrapSuperAdmin: async () => {
            granted = true;
            return assignment;
          },
        },
        { email: 'secret-person@example.test', note: 'why' },
      ),
    ).rejects.toThrow(/^No account has that email address\. Sign up first\.$/u);
    expect(granted).toBe(false);
  });
});
