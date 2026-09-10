/**
 * `user_restrictions` — the only code that reads or writes the table.
 *
 * It is on the hot path. `RestrictionEligibilityHook` calls `liveKinds` inside
 * PDD §6 step 3, which runs on every `@Requires()` request, so the read is one
 * indexed statement against a partial index and returns kinds rather than rows.
 *
 * **Expiry is in the predicate, never in a sweep.** `expires_at IS NULL OR
 * expires_at > now()`, evaluated by PostgreSQL at read time. There is no job to
 * fall behind and no window in which a lapsed restriction still applies. The
 * lapsed row stays — it is moderation history — and simply stops matching.
 *
 * **Imposing is an upsert onto the live row.** `user_restrictions_live_unique`
 * allows one live restriction of each kind per account, so a second
 * `restrict_messaging` on someone already restricted *extends* rather than
 * stacking. `GREATEST` on the expiry, so re-imposing can only ever lengthen it:
 * a moderator adding a week to an indefinite restriction must not accidentally
 * turn it into a week.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import type { RestrictionKind } from '@jeiger/contracts';

import { UserRestrictionRow } from '../entities/user-restriction.entity.js';

export interface ImposeRestrictionInput {
  readonly userId: string;
  readonly kind: RestrictionKind;
  readonly caseId: string | null;
  readonly reason: string;
  readonly imposedBy: string | null;
  /** Null means indefinite. */
  readonly expiresAt: Date | null;
}

@Injectable()
export class RestrictionStore {
  constructor(
    @InjectRepository(UserRestrictionRow)
    private readonly restrictions: Repository<UserRestrictionRow>,
  ) {}

  private repo(manager?: EntityManager): Repository<UserRestrictionRow> {
    return manager?.getRepository(UserRestrictionRow) ?? this.restrictions;
  }

  /**
   * Which restrictions are in force for this account, right now.
   *
   * Kinds rather than rows: the caller is a `can()` step deciding a boolean,
   * and handing it the reason and the moderator's id would invite a later edit
   * to leak either into a denial message.
   */
  async liveKinds(userId: string, manager?: EntityManager): Promise<RestrictionKind[]> {
    const rows: { kind: RestrictionKind }[] = await this.repo(manager)
      .createQueryBuilder('r')
      .select('r.kind', 'kind')
      .where('r.user_id = :userId', { userId })
      .andWhere('r.lifted_at IS NULL')
      .andWhere('(r.expires_at IS NULL OR r.expires_at > now())')
      .getRawMany();

    return [...new Set(rows.map((row) => row.kind))];
  }

  /** The live rows, with their reasons — the console and the support dossier. */
  listLive(userId: string): Promise<UserRestrictionRow[]> {
    return this.restrictions
      .createQueryBuilder('r')
      .where('r.user_id = :userId', { userId })
      .andWhere('r.lifted_at IS NULL')
      .andWhere('(r.expires_at IS NULL OR r.expires_at > now())')
      .orderBy('r.created_at', 'DESC')
      .getMany();
  }

  /** Everything ever imposed, live or not. Moderation history does not forget. */
  listAll(userId: string, limit: number): Promise<UserRestrictionRow[]> {
    return this.restrictions.find({
      where: { userId },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  /**
   * Impose, or extend what is already there.
   *
   * `GREATEST(expires_at, EXCLUDED.expires_at)` with a null-aware twist: in
   * PostgreSQL `GREATEST` ignores nulls, so an existing indefinite restriction
   * would be *shortened* by a dated one. The `CASE` below states the rule
   * instead — either side being indefinite keeps it indefinite.
   */
  async impose(input: ImposeRestrictionInput, manager?: EntityManager): Promise<void> {
    await this.repo(manager).query(
      `INSERT INTO user_restrictions (user_id, kind, case_id, reason, imposed_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id, kind) WHERE lifted_at IS NULL DO UPDATE
         SET reason = EXCLUDED.reason,
             case_id = COALESCE(EXCLUDED.case_id, user_restrictions.case_id),
             imposed_by = EXCLUDED.imposed_by,
             expires_at = CASE
               WHEN user_restrictions.expires_at IS NULL OR EXCLUDED.expires_at IS NULL THEN NULL
               ELSE GREATEST(user_restrictions.expires_at, EXCLUDED.expires_at)
             END`,
      [input.userId, input.kind, input.caseId, input.reason, input.imposedBy, input.expiresAt],
    );
  }

  /**
   * Lift a live restriction.
   *
   * @returns whether anything was lifted, so the caller can answer 404 for "that
   * account is not restricted in that way" rather than silently succeeding.
   */
  async lift(
    userId: string,
    kind: RestrictionKind,
    liftedBy: string | null,
    manager?: EntityManager,
  ): Promise<boolean> {
    const result = await this.repo(manager)
      .createQueryBuilder()
      .update(UserRestrictionRow)
      .set({ liftedAt: () => 'now()', liftedBy })
      .where('user_id = :userId AND kind = :kind AND lifted_at IS NULL', { userId, kind })
      .execute();

    return (result.affected ?? 0) > 0;
  }

  /**
   * `AUTH-6`. A restriction on an account that is being erased is deleted:
   * the row is keyed by an id that is about to point at nothing, and a
   * restriction against nobody protects nobody. The *case* stays — see
   * `TrustDataRightsContributor`.
   */
  async deleteFor(userId: string, manager?: EntityManager): Promise<number> {
    const result = await this.repo(manager).delete({ userId });
    return result.affected ?? 0;
  }
}
