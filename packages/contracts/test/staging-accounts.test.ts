import { describe, expect, it } from 'vitest';

import {
  BUSINESS_ROLE_COUNT,
  INTERNAL_ROLE_COUNT,
  ORGANIZER_ROLE_COUNT,
  ROLES,
  SUPER_ADMIN_ROLE,
} from '../src/rbac.js';
import {
  STAGING_ACCOUNT_COUNT,
  STAGING_ACCOUNT_DOMAIN,
  STAGING_ACCOUNTS,
  STAGING_SMOKE_ADMIN_KEY,
  STAGING_DATER_KEYS,
  STAGING_SMOKE_USER_KEY,
  StagingAccountSchema,
  stagingAccount,
  stagingAccountsForScope,
} from '../src/staging-accounts.js';

describe('STAGING_ACCOUNTS', () => {
  it('holds one account per catalogued role, plus the two plain consumers and the two daters', () => {
    // The point of deriving from `ROLES`: a role added in a later prompt is an
    // account without anybody editing a list. This asserts the derivation,
    // which is why it counts against the three published totals rather than
    // against a number written here.
    expect(STAGING_ACCOUNT_COUNT).toBe(
      INTERNAL_ROLE_COUNT +
        BUSINESS_ROLE_COUNT +
        ORGANIZER_ROLE_COUNT +
        2 +
        STAGING_DATER_KEYS.length,
    );

    const covered = new Set(
      STAGING_ACCOUNTS.map((account) => account.role).filter((role) => role !== null),
    );
    expect(covered.size).toBe(ROLES.length);
    for (const definition of ROLES) {
      expect(covered.has(definition.key), `no staging account for ${definition.key}`).toBe(true);
    }
  });

  it('names every dater key as a role-less consumer account (P75)', () => {
    for (const key of STAGING_DATER_KEYS) {
      expect(stagingAccount(key)).toMatchObject({ role: null, userType: 'consumer' });
    }
  });

  it('has no duplicate key, address or display name', () => {
    for (const field of ['key', 'email', 'displayName'] as const) {
      const values = STAGING_ACCOUNTS.map((account) => account[field]);
      expect(new Set(values).size, `duplicate ${field}`).toBe(values.length);
    }
  });

  it('puts every address under the reserved .test domain', () => {
    // RFC 2606 reserves `.test`, so a notification that escapes staging cannot
    // reach a person. A single address on a real domain would be enough to make
    // that untrue, which is why this is a sweep rather than a spot check.
    expect(STAGING_ACCOUNT_DOMAIN.endsWith('.test')).toBe(true);
    for (const account of STAGING_ACCOUNTS) {
      expect(account.email.endsWith(`@${STAGING_ACCOUNT_DOMAIN}`), account.email).toBe(true);
    }
  });

  it('derives userType from the role’s scope, and internal roles are consumers', () => {
    for (const account of stagingAccountsForScope('internal')) {
      expect(account.userType, account.key).toBe('consumer');
    }
    for (const account of stagingAccountsForScope('business')) {
      expect(account.userType, account.key).toBe('business');
    }
    for (const scope of ['group', 'network'] as const) {
      for (const account of stagingAccountsForScope(scope)) {
        expect(account.userType, account.key).toBe('organizer');
      }
    }
  });

  it('carries no password field anywhere', () => {
    // The credentials are derived from STAGING_SEED_SECRET. A field that could
    // hold one is a field something eventually logs, so neither the entries nor
    // the schema has one.
    for (const account of STAGING_ACCOUNTS) {
      expect(Object.keys(account).some((key) => /pass|secret|token/iu.test(key))).toBe(false);
    }
    expect(
      StagingAccountSchema.safeParse({
        ...STAGING_ACCOUNTS[0],
        password: 'nope',
      }).success,
    ).toBe(false);
  });

  it('every entry parses as the published schema', () => {
    for (const account of STAGING_ACCOUNTS) {
      const parsed = StagingAccountSchema.safeParse(account);
      expect(parsed.success, `${account.key}: ${parsed.error?.message ?? ''}`).toBe(true);
    }
  });
});

describe('the smoke credentials', () => {
  it('name an account that exists', () => {
    expect(stagingAccount(STAGING_SMOKE_USER_KEY)).toBeDefined();
    expect(stagingAccount(STAGING_SMOKE_ADMIN_KEY)).toBeDefined();
  });

  it('is a plain consumer and an internal-role holder, which is what the gate asserts', () => {
    // `smoke.sh` signs in as both and expects the second to reach `/admin/*`.
    // A SMOKE_USER that held a role, or a SMOKE_ADMIN that held none, would
    // make one of those two assertions vacuous.
    expect(stagingAccount(STAGING_SMOKE_USER_KEY)?.role).toBeNull();
    expect(stagingAccount(STAGING_SMOKE_ADMIN_KEY)?.role).toBe(SUPER_ADMIN_ROLE);
  });
});
