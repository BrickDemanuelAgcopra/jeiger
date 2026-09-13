/* oxlint-disable no-await-in-loop -- each grant is its own transaction with its
   own `admin_audit` row; twenty-four of them at once is twenty-four transactions
   contending on the audit table for no benefit. */
/**
 * The grants — including the first Super Admin (`AUTH-7`, `CFG-2`).
 *
 * P41 · TASK-041a.
 *
 * ## This is the platform's bootstrap, and until now it did not exist
 *
 * `rbac-defaults.ts` upserts `roles`, `permissions` and `role_permissions` on
 * every deploy, and states plainly that "what a redeploy never touches is
 * `user_roles` — who holds a role". Nothing else writes that table except
 * `POST /admin/roles`, which is itself behind `@AdminOnly()` and
 * `@RequiresPermission('permission.role.assign')`. So on a fresh database there
 * is no request anybody can make that produces the first administrator: the
 * console is locked from the inside. The documented answer was `psql`.
 *
 * ## Through `RbacService.grant`, not an `INSERT`
 *
 * Three things follow from using the real path, and each of them is the reason:
 *
 * - **Every grant writes `admin_audit`**, inside the same transaction, exactly
 *   as CLAUDE.md requires of every admin mutation. A seeded Super Admin that
 *   appeared with no audit row would be the one grant on the platform with no
 *   provenance — the first thing an auditor would ask about.
 * - **The catalogue validates it.** `grant` refuses an unknown role, refuses a
 *   `scopeId` on an internal role and *requires* one otherwise, so a fixture
 *   cannot write a grant the console would consider malformed.
 * - **The cache is invalidated after the commit**, so a login immediately after
 *   the seed sees the role. `Principal.roles` is read per request and fails
 *   closed, so a stale entry here is an administrator who cannot administer.
 *
 * `actorId: null`: the seeder is not a person, and attributing this to whoever
 * ran the deploy would be a false audit record.
 *
 * ## The organizer roles are created and not granted, on purpose
 *
 * A `group.*` role must name the group it is held on and a `network.*` role its
 * network — `grant` refuses `scope_required` otherwise, correctly. **There are no
 * `groups` or `networks` tables**: `GRP-*` is P42 and Pro Networks are P27, and
 * `modules/group/` currently contains a README and nothing else. `user_roles.
 * scope_id` carries no foreign key (deliberately, see `CreateRbacAndEligibility`),
 * so a synthetic scope id *would* insert — and would be a grant on a group that
 * does not exist, which `@RequiresPermission({ scopeParam: 'groupId' })` would
 * then resolve against nothing.
 *
 * So the six accounts exist, hold no role, and the report names the prompt that
 * completes them. An account with no role is visibly incomplete; a grant on a
 * phantom group is invisibly wrong.
 */

import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ROLES, STAGING_ACCOUNTS, roleDefinition } from '@jeiger/contracts';

import { StagingSeedRegistry } from '../../../infra/staging-seed/staging-seed.registry.js';
import type { StagingSeedLedger } from '../../../infra/staging-seed/staging-seed.ledger.js';
import type {
  StagingSeedContributor,
  StagingSeedOutcome,
} from '../../../infra/staging-seed/staging-seed.types.js';
import { SEED_ACCOUNT_KIND } from '../../identity/staging-seed.contributor.js';
import { SEED_BUSINESS_KIND } from '../../business/staging-seed.contributor.js';
import { RbacService } from './rbac.service.js';

/** The listing every `business.*` role is granted on. */
const BUSINESS_SCOPE_HANDLE = 'harbour-kitchen';

/** The prompts that give the two unscoped role families a subject to be granted on. */
const SCOPE_BLOCKED_BY: Readonly<Record<string, string>> = {
  group: 'P42 · TASK-042 creates the `groups` table',
  network: 'P27 (Pro Networks) creates the `networks` table',
};

@Injectable()
export class RbacStagingSeedContributor implements OnModuleInit, StagingSeedContributor {
  private readonly logger = new Logger(RbacStagingSeedContributor.name);

  readonly name = 'rbac';
  /** Last: it needs both the accounts and the business they are granted on. */
  readonly order = 90;
  readonly needs = [SEED_ACCOUNT_KIND, SEED_BUSINESS_KIND];

  constructor(
    private readonly registry: StagingSeedRegistry,
    private readonly rbac: RbacService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async seed(ledger: StagingSeedLedger): Promise<StagingSeedOutcome> {
    const businessId = ledger.get(SEED_BUSINESS_KIND, BUSINESS_SCOPE_HANDLE);

    let granted = 0;
    let alreadyHeld = 0;
    const deferred: Record<string, string> = {};

    for (const account of STAGING_ACCOUNTS) {
      if (account.role === null) continue;

      const definition = roleDefinition(account.role);
      if (definition === undefined) {
        // The catalogue and the account list are both derived from `ROLES`, so
        // this is unreachable — and saying so out loud beats a silent `continue`
        // if the derivation is ever broken.
        throw new Error(`staging account ${account.key} names an uncatalogued role.`);
      }

      const blockedBy = SCOPE_BLOCKED_BY[definition.scope];
      if (blockedBy !== undefined) {
        deferred[account.role] = `no scope to grant it on — ${blockedBy}`;
        continue;
      }

      const userId = ledger.get(SEED_ACCOUNT_KIND, account.key);
      // `grantsOf` rather than catching a unique violation: the index is
      // `(user_id, role_id, scope_id)` with `NULLS NOT DISTINCT`, so a second
      // grant *would* be refused — but the refusal arrives as a 23505 that
      // `grant` does not translate, and a seeder should not read as though a
      // conflict were its normal path.
      const held = await this.rbac.grantsOf(userId);
      if (held.some((grant) => grant.role === definition.key)) {
        alreadyHeld += 1;
        continue;
      }

      await this.rbac.grant(
        {
          userId,
          role: definition.key,
          ...(definition.scope === 'internal' ? {} : { scopeId: businessId }),
        },
        null,
      );
      granted += 1;
    }

    this.logger.log(
      `staging seed: ${String(granted)} role grant(s), ${String(alreadyHeld)} already held, ` +
        `${String(Object.keys(deferred).length)} deferred`,
    );

    return {
      written: { user_roles: granted },
      deferred: {
        ...deferred,
        ...(alreadyHeld > 0
          ? { 'already held': `${String(alreadyHeld)} account(s) already held their role` }
          : {}),
      },
    };
  }
}

/**
 * Every role scope this contributor can actually grant.
 *
 * Exported for the coverage test: the assertion that matters is that the set of
 * scopes it refuses is exactly `SCOPE_BLOCKED_BY`'s keys, so a scope added to
 * `ROLE_SCOPES` later is either grantable or explicitly blocked — never silently
 * skipped.
 */
export const GRANTABLE_SCOPES: readonly string[] = [
  ...new Set(ROLES.map((role) => role.scope)),
].filter((scope) => SCOPE_BLOCKED_BY[scope] === undefined);
