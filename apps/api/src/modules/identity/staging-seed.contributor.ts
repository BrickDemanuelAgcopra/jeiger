/* oxlint-disable no-await-in-loop -- thirty-four accounts, each costing an
   Argon2id hash. Firing them at the pool concurrently would run thirty-four
   deliberately-expensive KDFs at once, which on a one-CPU seed Job is how the
   hook exceeds its activeDeadlineSeconds. */
/**
 * The staging test accounts (`AUTH-1`, `AUTH-3`).
 *
 * P41 · TASK-041a.
 *
 * ## Why the seed creates accounts at all, when registration exists
 *
 * Two of them cannot be created any other way.
 *
 * The **Super Admin** is the bootstrap. `rbac-defaults.ts` upserts `roles`,
 * `permissions` and `role_permissions` on every deploy and says out loud that
 * "what a redeploy never touches is `user_roles`" — so on a fresh database
 * nobody holds an internal role, every `@AdminOnly()` route refuses everybody,
 * and `POST /admin/roles` is itself behind `@AdminOnly()`. There is no sequence
 * of HTTP requests that produces the first administrator. Until this file
 * existed, the answer was `psql`.
 *
 * The **smoke user** is the deploy gate's. PRD §12 question 204 recorded that
 * `SMOKE_USER_*` and `SMOKE_ADMIN_*` "must exist in staging and nobody owns
 * creating them"; this owns it.
 *
 * ## It does what `RegistrationService.register` does, minus three things
 *
 * `UserStore.create` then one `user_credentials` row — the same two writes, in
 * the same transaction, through the same `UserStore` (so the address is
 * encrypted and blind-indexed by the code that owns that, not by a copy) and the
 * same `PasswordHasher` (so the Argon2id parameters are the shipped ones and the
 * seeded password actually verifies at login).
 *
 * What it deliberately omits:
 *
 * - **The session.** A seeder is not a login.
 * - **The verification email.** Thirty-four messages to `@example.test` on every
 *   release, all undeliverable. The accounts are created `emailVerified: true`
 *   instead, which is also what makes them usable when
 *   `auth.require_verified_email_for_login` is on.
 * - **`user.registered`.** The event drives welcome notifications and analytics;
 *   a fixture is neither a new user nor a signal.
 *
 * ## An existing account is left exactly as it is
 *
 * Found by blind index and skipped — not updated. A rerun must not reset the
 * password of an account somebody has been using, and must not resurrect one
 * that P12's erasure removed on purpose. The consequence is that rotating
 * `STAGING_SEED_SECRET` does **not** re-password existing accounts; that is a
 * deliberate trade and the report says which accounts it skipped.
 */

import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { STAGING_ACCOUNTS, type StagingAccountDefinition } from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import {
  stagingPasswordFor,
  stagingSeedSecretFrom,
} from '../../infra/staging-seed/staging-credentials.js';
import { StagingSeedRegistry } from '../../infra/staging-seed/staging-seed.registry.js';
import type { StagingSeedLedger } from '../../infra/staging-seed/staging-seed.ledger.js';
import type {
  StagingSeedContributor,
  StagingSeedOutcome,
} from '../../infra/staging-seed/staging-seed.types.js';
import { PasswordHasher } from './crypto/password-hasher.js';
import { UserCredential } from './entities/user-credential.entity.js';
import { UserStore } from './user-store.service.js';

/** The ledger kind this publishes: account key → user id. */
export const SEED_ACCOUNT_KIND = 'account';

/** The country every seeded account is registered in — the pilot region. */
const SEED_COUNTRY = 'CA';
const SEED_LOCALE = 'en-CA';

@Injectable()
export class IdentityStagingSeedContributor implements OnModuleInit, StagingSeedContributor {
  private readonly logger = new Logger(IdentityStagingSeedContributor.name);

  readonly name = 'identity';
  /**
   * After `config` (40): the MFA row it writes is what makes these accounts able
   * to log in, and before everything that needs a user id.
   */
  readonly order = 50;

  constructor(
    private readonly registry: StagingSeedRegistry,
    private readonly users: UserStore,
    private readonly passwords: PasswordHasher,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async seed(ledger: StagingSeedLedger): Promise<StagingSeedOutcome> {
    // Read once and fail before the first hash: a missing secret discovered on
    // account thirty is thirty wasted Argon2 computations and a half-seeded
    // environment.
    const secret = stagingSeedSecretFrom(process.env);

    let created = 0;
    let credentials = 0;
    let existing = 0;

    for (const account of STAGING_ACCOUNTS) {
      const found = await this.users.findByEmail(account.email);
      if (found !== null) {
        ledger.put(SEED_ACCOUNT_KIND, account.key, found.id);
        existing += 1;
        // A row with no credential is the one case worth repairing: it means a
        // previous run failed between the two writes, and the account exists
        // and cannot be signed in to.
        credentials += await this.ensureCredential(found.id, secret, account);
        continue;
      }

      const id = await this.create(secret, account);
      ledger.put(SEED_ACCOUNT_KIND, account.key, id);
      created += 1;
      credentials += 1;
    }

    this.logger.log(
      `staging seed: ${String(created)} account(s) created, ${String(existing)} already present`,
    );

    return {
      written: { users: created, user_credentials: credentials },
      ...(existing > 0
        ? {
            deferred: {
              users:
                `${String(existing)} account(s) already existed and were left untouched — a rerun ` +
                'never resets a password somebody may be using, so rotating STAGING_SEED_SECRET ' +
                'does not re-password them',
            },
          }
        : {}),
    };
  }

  private async create(secret: string, account: StagingAccountDefinition): Promise<string> {
    const passwordHash = await this.passwords.hashNew(stagingPasswordFor(secret, account.key));

    return this.dataSource.transaction(async (manager) => {
      const user = await this.users.create(
        {
          email: account.email,
          displayName: account.displayName,
          country: SEED_COUNTRY,
          locale: SEED_LOCALE,
          userType: account.userType,
          // See the header: no message is sent, so nothing would ever verify
          // these, and an unverified account cannot log in wherever
          // `auth.require_verified_email_for_login` is on.
          emailVerified: true,
        },
        manager,
      );
      await manager.save(manager.create(UserCredential, { userId: user.id, passwordHash }));
      return user.id;
    });
  }

  /** @returns 1 when a missing credential row was written, 0 otherwise. */
  private async ensureCredential(
    userId: string,
    secret: string,
    account: StagingAccountDefinition,
  ): Promise<number> {
    const repository = this.dataSource.getRepository(UserCredential);
    if ((await repository.findOne({ where: { userId } })) !== null) return 0;

    const passwordHash = await this.passwords.hashNew(stagingPasswordFor(secret, account.key));
    await repository.insert({ userId, passwordHash });
    this.logger.warn(
      `staging seed: repaired a missing credential row for ${account.key} — a previous run ` +
        'failed between creating the account and writing its password',
    );
    return 1;
  }
}
