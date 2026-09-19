/**
 * The staging test-account catalogue — one account per catalogued role.
 *
 * P41 · TASK-041a · PDD §19 step 1 · PRD §10 Phase 1 · `AUTH-1`, `AUTH-3`,
 * `AUTH-7`, `CFG-2`.
 *
 * ## Why this is a catalogue and not a list in a seed script
 *
 * The same argument `CONFIG_KEYS`, `FLAG_KEYS`, `ROLES` and
 * `NOTIFICATION_TEMPLATES` all make: the catalogue is the only place an entry
 * exists, and the table is seeded from it. Here it buys one thing in
 * particular — **the accounts are derived from `ROLES`**, so a role added to
 * the matrix in a later prompt is an account the staging seed creates without
 * anybody remembering to add one. A hand-written list would go stale in
 * exactly the way that produces "we have no way to test that role" three
 * prompts later.
 *
 * It lives in `packages/contracts` rather than in `apps/api` because two other
 * consumers need it: the Playwright suites (P41b) sign in as these accounts by
 * key, and `infra/release/smoke.sh` needs to know which two of them are the
 * gate's credentials.
 *
 * ## No password appears here, or anywhere else in the repository
 *
 * `key` is the HKDF label: `apps/api/src/infra/staging-seed/staging-credentials.ts`
 * derives the password from `STAGING_SEED_SECRET` and this key, so a rerun of
 * the seed reproduces every credential, the operator holds one secret rather
 * than thirty-four, and nothing committed here can sign anybody in.
 *
 * ## The addresses are `@example.test` on purpose
 *
 * `.test` is reserved by RFC 2606 and resolves nowhere, so a notification that
 * escapes staging — a template misconfigured to use a real provider, a
 * suppression list that was not copied — cannot reach a person. The same reason
 * `apps/web/e2e/support/api.ts` uses it for its throwaway registrations.
 */

import { z } from 'zod';

import type { UserType } from './identity.js';
import { ROLES, type RoleKey, type RoleScope } from './rbac.js';

/** The reserved domain every staging address is under. */
export const STAGING_ACCOUNT_DOMAIN = 'example.test';

export interface StagingAccountDefinition {
  /**
   * Stable identity of the account, and the label the password is derived
   * from. Changing one rotates that account's password and nothing else.
   */
  readonly key: string;
  readonly email: string;
  readonly displayName: string;
  readonly userType: UserType;
  /**
   * The role this account exists to exercise, or `null` for the two plain
   * consumers that hold none.
   */
  readonly role: RoleKey | null;
  /** Why the account exists — read by a human, not by code. */
  readonly purpose: string;
}

/**
 * Which `userType` an account gets from the scope of the role it holds.
 *
 * An internal-role holder is a **`consumer`** account, and that is not an
 * oversight: `USER_TYPES` has no `internal` member, because PDD §6 uses
 * `userType` for the audience a plan and an entitlement are written against
 * while "does this person work here" is answered by `Principal.roles`. An
 * "internal" audience would make every entitlement row need a fourth column
 * for people who buy nothing.
 */
function userTypeForScope(scope: RoleScope): UserType {
  switch (scope) {
    case 'business':
      return 'business';
    case 'group':
    case 'network':
      return 'organizer';
    case 'internal':
      return 'consumer';
  }
}

/**
 * A role key as an address-safe local part: `business.owner` → `business-owner`.
 *
 * A dot is legal in a local part and would work; a hyphen is used anyway
 * because these addresses are typed into forms by hand during manual testing,
 * and `staging-business.owner@example.test` reads as though the domain started
 * early.
 */
function localPartFor(role: RoleKey): string {
  return `staging-${role.replaceAll('.', '-')}`;
}

/** One account per catalogued role, in catalogue order. */
const roleAccounts: readonly StagingAccountDefinition[] = ROLES.map((definition) => ({
  key: `role-${definition.key}`,
  email: `${localPartFor(definition.key)}@${STAGING_ACCOUNT_DOMAIN}`,
  displayName: `Staging ${definition.label}`,
  userType: userTypeForScope(definition.scope),
  role: definition.key,
  purpose: `Exercises the ${definition.label} role (${definition.scope} scope).`,
}));

/**
 * The accounts that hold no role.
 *
 * Two rather than one. `SOC-1`'s direct messages, `EVT-*`'s invitations and
 * `DATE-*`'s matching all need **two** ordinary people, and a suite that has
 * only one ends up registering the second on the fly — which is how a staging
 * database accumulates a hundred throwaway accounts and nobody can tell which
 * are the fixtures.
 */
const consumerAccounts: readonly StagingAccountDefinition[] = [
  {
    key: 'consumer-primary',
    email: `staging-consumer@${STAGING_ACCOUNT_DOMAIN}`,
    displayName: 'Staging Consumer',
    userType: 'consumer',
    role: null,
    purpose:
      'The ordinary signed-in consumer. `smoke.sh`’s SMOKE_USER_*, and the first party in every ' +
      'two-person flow.',
  },
  {
    key: 'consumer-secondary',
    email: `staging-consumer-2@${STAGING_ACCOUNT_DOMAIN}`,
    displayName: 'Staging Consumer Two',
    userType: 'consumer',
    role: null,
    purpose: 'The second party: a DM recipient, an invitee, a friend request’s other end.',
  },
  /*
   * P75 · PDD §19 step 3. Two daters, because the pilot's evidence is `can()`
   * resolved for a real person and "verified" is a property one of them has and
   * the other lacks. Date Mode is on for both (`ProfileStagingSeedContributor`);
   * the `photo_verified` badge is **not** seeded — `pilot-date-events.sh`
   * grants it to the primary through the audited admin route, the way an
   * operator would, so a release never manufactures a verification.
   */
  {
    key: 'dater-primary',
    email: `staging-dater@${STAGING_ACCOUNT_DOMAIN}`,
    displayName: 'Staging Dater',
    userType: 'consumer',
    role: null,
    purpose:
      'The verified pilot dater: Date Mode on; `pilot-date-events.sh` grants photo_verified and ' +
      'resolves can(event.create.date, rps.challenge) for it inside and outside the pilot.',
  },
  {
    key: 'dater-secondary',
    email: `staging-dater-2@${STAGING_ACCOUNT_DOMAIN}`,
    displayName: 'Staging Dater Two',
    userType: 'consumer',
    role: null,
    purpose:
      'The unverified pilot dater: Date Mode on and never verified, so the pilot must refuse it ' +
      'at the mode step; also the other half of a staging match.',
  },
];

/** The staging accounts with Date Mode on (P75). */
export const STAGING_DATER_KEYS = ['dater-primary', 'dater-secondary'] as const;

/** Every account the staging seed creates. */
export const STAGING_ACCOUNTS: readonly StagingAccountDefinition[] = [
  ...consumerAccounts,
  ...roleAccounts,
];

/**
 * The two accounts `infra/release/smoke.sh` signs in as.
 *
 * PRD §12 question 204 recorded that "the smoke suite's positive path needs two
 * seeded accounts per environment and nobody owns creating them". These two
 * keys are the answer, and they are named here rather than in the shell script
 * so that the gate and the seed cannot disagree about which accounts they are.
 *
 * The admin is the Super Admin: the gate asserts that an internal-role holder
 * reaches `/admin/*`, and any narrower role would make that assertion depend on
 * which permissions that role happens to carry.
 */
export const STAGING_SMOKE_USER_KEY = 'consumer-primary';
export const STAGING_SMOKE_ADMIN_KEY = 'role-super_admin';

/** Look one up by key. `undefined` rather than a throw — callers differ. */
export function stagingAccount(key: string): StagingAccountDefinition | undefined {
  return STAGING_ACCOUNTS.find((account) => account.key === key);
}

/** The accounts holding a role at one scope, for the seed's grant step. */
export function stagingAccountsForScope(scope: RoleScope): readonly StagingAccountDefinition[] {
  return STAGING_ACCOUNTS.filter((account) => {
    if (account.role === null) return false;
    return ROLES.find((definition) => definition.key === account.role)?.scope === scope;
  });
}

/** How many accounts the catalogue ships. Printed by `db:seed:staging`. */
export const STAGING_ACCOUNT_COUNT = STAGING_ACCOUNTS.length;

/**
 * The catalogue as a wire shape, for the seed's report and P41b's fixtures.
 *
 * `.strict()` like every other schema here, and deliberately **without a
 * password field** — a schema that could carry one is a schema something will
 * eventually serialise into a log.
 */
export const StagingAccountSchema = z
  .strictObject({
    key: z.string().min(1),
    email: z.email(),
    displayName: z.string().min(1),
    userType: z.enum(['consumer', 'business', 'organizer']),
    role: z.string().min(1).nullable(),
    purpose: z.string().min(1),
  })
  .readonly();
