/**
 * Hard erasure across every store (`AUTH-6`, PDD §15 Compliance).
 *
 * "28-day soft delete then hard erasure across Postgres, Cassandra, search and
 * object store" is one sentence in PDD §15 and four stores here, run in an
 * order chosen so that a failure halfway through is recoverable:
 *
 * 1. **Object storage** — everything under `users/<id>/` in both buckets.
 * 2. **Search** — every document naming the account, across every index.
 * 3. **The other modules** — `DataRightsRegistry`, which is how the notification
 *    engine's Cassandra log and PostgreSQL rows go without this file knowing
 *    they exist (CLAUDE.md: a module never reads another module's tables).
 * 4. **This module's Cassandra rows** — the `AUTH-8` activity trail.
 * 5. **PostgreSQL last**, because deleting the `users` row is what makes the
 *    account unfindable. Doing it first would leave a failure with nothing to
 *    retry *from*: the id would still be in the job payload, but nothing would
 *    remain to tell an operator which account it had been.
 *
 * **The whole thing is idempotent.** Every step is a delete-if-present, so a
 * redelivered job — BullMQ redelivers a job whose worker died mid-run — finishes
 * with zeroes rather than failing. That is what lets step 5 be safe.
 *
 * **The receipt is an `admin_audit` row**, written *before* the PostgreSQL
 * delete so that a crash between the two leaves evidence of an erasure that
 * then completes on the retry, rather than an erasure with no record. It is the
 * only thing about the account that survives, which is why it holds counts and
 * an id and no field of anybody's data. `admin_audit` is append-only by
 * database trigger, so the receipt cannot be erased along with everything else
 * — and that is deliberate: "prove you erased me" is a right too.
 *
 * **Redis is not in the list, and that is a decision.** The only per-account
 * keys are session revocation markers and OTP challenges, all of which carry a
 * TTL measured in minutes and none of which holds an identifier — the OTP
 * counters are keyed by blind index and the challenges by uuid. There is
 * nothing there to erase that will not have erased itself before anyone could
 * look.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { CassandraService } from '../../../infra/cassandra/cassandra.service.js';
import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import { allIndexNames } from '../../../infra/opensearch/index-names.js';
import { OpenSearchService } from '../../../infra/opensearch/opensearch.service.js';
import { StorageService } from '../../../infra/storage/storage.service.js';
import { EnvService } from '../../../env/env.service.js';
import { AuditService } from '../../config/audit.service.js';
import { User } from '../entities/user.entity.js';
import { USER_OBJECT_PREFIX } from '../identity.constants.js';

/** What one erasure removed, store by store. The body of the receipt. */
export interface ErasureReceipt {
  readonly userId: string;
  readonly erasedAt: string;
  readonly removed: Readonly<Record<string, number>>;
  /**
   * Rows a module changed rather than removed (P19: a business listing is
   * unclaimed, not deleted — ADR-026). Empty for an account that owned nothing
   * of the kind, which is most of them.
   */
  readonly retained: Readonly<Record<string, number>>;
  /** Contributors that threw. Empty on a clean run; the job retries otherwise. */
  readonly failures: readonly string[];
}

/** The `admin_audit` verb and entity type. Read by the erasure console (P31). */
export const ERASURE_AUDIT_ACTION = 'user.erase';
export const ERASURE_AUDIT_ENTITY_TYPE = 'user';

@Injectable()
export class ErasureService {
  private readonly logger = new Logger(ErasureService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly storage: StorageService,
    private readonly search: OpenSearchService,
    private readonly cassandra: CassandraService,
    private readonly contributors: DataRightsRegistry,
    private readonly audit: AuditService,
    private readonly env: EnvService,
  ) {}

  /**
   * Erase one account everywhere.
   *
   * @throws when a contributor failed, *after* doing everything else — so the
   * job retries and the stores that did succeed simply report zero next time.
   * The PostgreSQL row is not deleted on such a run: an account whose
   * notification log survived must stay findable.
   */
  async eraseUser(userId: string): Promise<ErasureReceipt> {
    const removed: Record<string, number> = {};

    removed['object_storage'] = await this.eraseObjects(userId);
    removed['search_documents'] = await this.eraseSearchDocuments(userId);
    removed['user_audit_trail'] = await this.eraseActivityTrail(userId);

    const retained: Record<string, number> = {};
    const contributorResults = await this.contributors.eraseAll(userId);
    for (const result of contributorResults) {
      for (const [store, count] of Object.entries(result.removed)) {
        removed[store] = (removed[store] ?? 0) + count;
      }
      for (const [store, count] of Object.entries(result.retained ?? {})) {
        retained[store] = (retained[store] ?? 0) + count;
      }
    }
    const failures = contributorResults
      .filter((result) => !result.ok)
      .map((result) => `${result.name}: ${result.error ?? 'unknown error'}`);

    const receipt: ErasureReceipt = {
      userId,
      erasedAt: new Date().toISOString(),
      removed,
      retained,
      failures,
    };

    if (failures.length > 0) {
      // Nothing in PostgreSQL is touched. The account stays findable, the job
      // retries, and the stores that already succeeded report zero.
      this.logger.error(
        `erasure of user ${userId} left ${String(failures.length)} store(s) unfinished; ` +
          'the PostgreSQL row is kept so the job can retry.',
      );
      throw new ErasureIncompleteError(userId, failures);
    }

    // The receipt before the delete: a crash between them leaves a record of an
    // erasure that the retry finishes, which is the recoverable order.
    await this.audit.record({
      actorId: null,
      action: ERASURE_AUDIT_ACTION,
      entityType: ERASURE_AUDIT_ENTITY_TYPE,
      entityId: userId,
      before: null,
      after: receipt,
    });

    const result = await this.dataSource.getRepository(User).delete({ id: userId });
    removed['postgres_users'] = result.affected ?? 0;

    this.logger.log(
      `erased user ${userId}: ` +
        Object.entries(removed)
          .map(([store, count]) => `${store}=${String(count)}`)
          .join(' '),
    );
    return { ...receipt, removed };
  }

  /**
   * The accounts whose restore window has closed.
   *
   * `restore_until <= now()` rather than `deleted_at + N days`, because the
   * window's length is a config row that may change: an account deleted under a
   * 28-day rule keeps the deadline it was promised, and a later change to
   * `privacy.deletion_restore_window_days` does not retroactively erase it
   * early or keep it alive.
   */
  async findErasable(limit: number, now: Date = new Date()): Promise<string[]> {
    const rows = await this.dataSource
      .getRepository(User)
      .createQueryBuilder('u')
      .select('u.id', 'id')
      .where(
        'u.deleted_at IS NOT NULL AND u.restore_until IS NOT NULL AND u.restore_until <= :now',
        {
          now,
        },
      )
      .orderBy('u.restore_until', 'ASC')
      .limit(limit)
      .getRawMany<{ id: string }>();

    return rows.map((row) => row.id);
  }

  /* ------------------------------------------------------------- the stores */

  /** Both buckets, under `users/<id>/`. See `USER_OBJECT_PREFIX`. */
  private async eraseObjects(userId: string): Promise<number> {
    const prefix = `${USER_OBJECT_PREFIX}/${userId}/`;
    const [privateCount, publicCount] = await Promise.all([
      this.storage.deletePrefix('private', prefix),
      this.storage.deletePrefix('public', prefix),
    ]);
    return privateCount + publicCount;
  }

  /**
   * Every document naming the account, across every index.
   *
   * One `delete_by_query` over the whole index list rather than a delete by id
   * on `people_index`: a person appears in the search cluster as more than
   * their own profile — as a group's organizer, an event's host — and P21
   * onward will add fields this file cannot know about. The three clauses cover
   * the id itself and the two field names the search design uses for an owner;
   * a clause naming a field that does not exist in an index simply matches
   * nothing, which is why an unmapped cluster is a safe no-op rather than an
   * error.
   *
   * `ignore_unavailable` because an index that has never been written does not
   * exist, and `conflicts: 'proceed'` because a document the indexer is
   * updating concurrently must not abort the erasure.
   */
  private async eraseSearchDocuments(userId: string): Promise<number> {
    const indexes = allIndexNames(this.env.get('OPENSEARCH_INDEX_PREFIX'));

    const response = await this.search.client.deleteByQuery({
      index: indexes.join(','),
      ignore_unavailable: true,
      conflicts: 'proceed',
      refresh: true,
      body: {
        query: {
          bool: {
            should: [
              { ids: { values: [userId] } },
              { term: { user_id: userId } },
              { term: { owner_user_id: userId } },
            ],
            minimum_should_match: 1,
          },
        },
      },
    });

    const body = response.body as { deleted?: number };
    return body.deleted ?? 0;
  }

  /**
   * This module's own Cassandra partition: the `AUTH-8` activity trail.
   *
   * A count is taken first because a Cassandra `DELETE` reports nothing about
   * how much it removed, and the receipt has to be able to say. On a partition
   * clustered `at DESC` that is a single-partition aggregate, not a scan.
   */
  private async eraseActivityTrail(userId: string): Promise<number> {
    const client = this.cassandra.for('core');
    const row = await client.firstRow(
      'SELECT count(*) AS total FROM user_audit_trail WHERE user_id = ?',
      [userId],
    );
    const total = Number(row?.get('total') ?? 0);

    await client.execute('DELETE FROM user_audit_trail WHERE user_id = ?', [userId]);
    return total;
  }
}

/** Raised when a contributor failed, so the job retries rather than half-erasing. */
export class ErasureIncompleteError extends Error {
  constructor(
    readonly userId: string,
    readonly failures: readonly string[],
  ) {
    super(`Erasure of user ${userId} did not finish: ${failures.join('; ')}`);
    this.name = 'ErasureIncompleteError';
  }
}
