/**
 * Per-category feature eligibility (`TAX-4`) — the storage, the cache and the
 * audit around a pure decision.
 *
 * The *decision* is `evaluateCategoryEligibility` in `@jeiger/contracts`; this
 * is everything else. The same split `GeoFeatureRuleService` makes, for the
 * same reason: the semantics can then be reasoned about in a unit test with no
 * database, and an admin console can preview a rule before saving it.
 *
 * **The whole table is one cache entry.** There are a handful of these rows —
 * capability decisions, not data — and every evaluation needs all of them for a
 * key. One `GET` answers every question; a write is one `DEL`.
 *
 * **An unreadable table denies.** These rows exist because a capability must
 * not be reachable for the wrong kind of business, and serving it through a
 * database outage is the failure that cannot be undone. The registry turns the
 * throw into a refusal.
 *
 * **Resolving the caller's category path is lazy.** Turning a category id into
 * a chain is a recursive query, and paying it on every gated action would be a
 * query per `@Requires()` on a platform whose table is empty — which it is on
 * every fresh installation. So `decide()` loads the cached rules first and
 * returns immediately when no rule names the key.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  CategoryFeatureEligibilitySchema,
  categoryEligibilityGoverns,
  evaluateCategoryEligibility,
  type CategoryEligibilityDecision,
  type CategoryFeatureEligibility,
  type CategoryFeatureEligibilityInput,
  type FeatureKey,
} from '@jeiger/contracts';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { AuditService } from '../../config/audit.service.js';
import { CategoryStore } from '../categories/category.store.js';
import { CategoryFeatureEligibilityRow } from '../entities/category-feature-eligibility.entity.js';
import {
  CATEGORY_ELIGIBILITY_CACHE_KEY,
  CATEGORY_ELIGIBILITY_CACHE_TTL_SECONDS,
  TAXONOMY_AUDIT_ACTIONS,
  TAXONOMY_ENTITY_TYPES,
} from '../taxonomy.constants.js';
import { TaxonomyEvents } from '../taxonomy.events.js';

export class CategoryEligibilityNotFoundError extends Error {
  constructor(id: string) {
    super(`No category eligibility rule ${id}.`);
    this.name = 'CategoryEligibilityNotFoundError';
  }
}

export class EligibilityCategoryNotFoundError extends Error {
  constructor(categoryId: string) {
    super(`No category ${categoryId}.`);
    this.name = 'EligibilityCategoryNotFoundError';
  }
}

@Injectable()
export class CategoryEligibilityService {
  private readonly logger = new Logger(CategoryEligibilityService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRedis('cache') private readonly cache: RedisKeyValue,
    private readonly categories: CategoryStore,
    private readonly audit: AuditService,
    private readonly events: TaxonomyEvents,
  ) {}

  /**
   * The `mode` step's answer for one capability and one caller.
   *
   * `categoryIds` is what the request established — never what it asked for;
   * see `EntitlementRequest`. **Any one qualifying category is enough**, the
   * reading PDD §6 step 5 already takes for gating permissions: a business
   * filed under *Restaurants* and *Bars* takes reservations if either does.
   *
   * A caller with no category is evaluated against an empty path, which
   * `evaluateCategoryEligibility` refuses whenever the key has any rule at all.
   */
  async decide(
    featureKey: FeatureKey,
    categoryIds: readonly string[],
  ): Promise<CategoryEligibilityDecision> {
    const rules = await this.activeRules();

    // The fast path, and the one every request on a fresh installation takes:
    // no rule names this key, so the caller's category does not matter and is
    // never looked up.
    if (!categoryEligibilityGoverns(rules, featureKey)) return { eligible: true };

    if (categoryIds.length === 0) return evaluateCategoryEligibility(rules, featureKey, []);

    let refusal: CategoryEligibilityDecision = { eligible: false };
    for (const categoryId of categoryIds) {
      /* The first eligible path is the answer, so a `Promise.all` would read
         every chain to settle a question the first one already settled. */
      // oxlint-disable-next-line no-await-in-loop
      const path = await this.categories.ancestors(categoryId);
      const decision = evaluateCategoryEligibility(rules, featureKey, path);
      if (decision.eligible) return decision;
      refusal = decision;
    }

    return refusal;
  }

  /** Every rule, cached. `/admin/category-eligibility` reads `list()` instead. */
  async activeRules(): Promise<readonly CategoryFeatureEligibility[]> {
    const cached = await this.readCache();
    if (cached !== undefined) return cached;

    const rows = await this.dataSource.getRepository(CategoryFeatureEligibilityRow).find();
    const rules = rows.map((row) => toRule(row));

    await this.writeCache(rules);
    return rules;
  }

  /** Every rule, for the console. Ordered so a key's rows sit together. */
  async list(featureKey?: FeatureKey): Promise<CategoryFeatureEligibility[]> {
    const rows = await this.dataSource.getRepository(CategoryFeatureEligibilityRow).find({
      ...(featureKey === undefined ? {} : { where: { featureKey } }),
      order: { featureKey: 'ASC', createdAt: 'ASC' },
    });
    return rows.map((row) => toRule(row));
  }

  /**
   * Write the answer for one key at one category.
   *
   * An upsert, because `UNIQUE (category_id, feature_key)` means there is only
   * ever one answer per pair — and an administrator flipping *Bars* from off to
   * on is editing that answer, not filing a second one. The
   * `/admin/geo-rules` argument, in the same words.
   */
  async upsert(
    input: CategoryFeatureEligibilityInput,
    actorId: string | null,
  ): Promise<CategoryFeatureEligibility> {
    const category = await this.categories.findById(input.categoryId);
    if (category === undefined) throw new EligibilityCategoryNotFoundError(input.categoryId);

    const saved = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(CategoryFeatureEligibilityRow);
      const existing = await repository.findOne({
        where: { categoryId: input.categoryId, featureKey: input.featureKey },
      });
      const before = existing === null ? null : toRule(existing);

      const written = await repository.save(
        repository.create({
          ...(existing === null ? {} : { id: existing.id }),
          categoryId: input.categoryId,
          featureKey: input.featureKey,
          enabled: input.enabled,
          note: input.note ?? null,
          updatedBy: actorId,
        }),
      );

      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.eligibilityUpsert,
          entityType: TAXONOMY_ENTITY_TYPES.categoryEligibility,
          entityId: written.id,
          before,
          after: toRule(written),
        },
        manager,
      );

      return written;
    });

    await this.invalidate();
    await this.events.publish({
      entityType: TAXONOMY_ENTITY_TYPES.categoryEligibility,
      entityId: saved.id,
      action: TAXONOMY_AUDIT_ACTIONS.eligibilityUpsert,
      actorId,
      detail: { featureKey: saved.featureKey, categoryId: saved.categoryId },
    });

    return toRule(saved);
  }

  async remove(id: string, actorId: string | null): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(CategoryFeatureEligibilityRow);
      const existing = await repository.findOne({ where: { id } });
      if (existing === null) throw new CategoryEligibilityNotFoundError(id);

      await repository.delete({ id });
      await this.audit.record(
        {
          actorId,
          action: TAXONOMY_AUDIT_ACTIONS.eligibilityDelete,
          entityType: TAXONOMY_ENTITY_TYPES.categoryEligibility,
          entityId: id,
          before: toRule(existing),
          after: null,
        },
        manager,
      );
    });

    await this.invalidate();
    await this.events.publish({
      entityType: TAXONOMY_ENTITY_TYPES.categoryEligibility,
      entityId: id,
      action: TAXONOMY_AUDIT_ACTIONS.eligibilityDelete,
      actorId,
    });
  }

  /**
   * Drop the cached rule set.
   *
   * Public because deleting a *category* cascades its rules away, and the
   * service that does that has to say so — a rule set that survived its own
   * category would keep refusing a capability for a category nobody can see.
   */
  async invalidate(): Promise<void> {
    try {
      await this.cache.del(CATEGORY_ELIGIBILITY_CACHE_KEY);
    } catch (error) {
      this.logger.error(
        'could not invalidate the category eligibility cache: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /* ---------------------------------------------------------------- private */

  private async readCache(): Promise<readonly CategoryFeatureEligibility[] | undefined> {
    let raw: string | null;
    try {
      raw = await this.cache.get(CATEGORY_ELIGIBILITY_CACHE_KEY);
    } catch {
      // A cache miss, not a failure: PostgreSQL is the truth and re-reading it
      // is always correct.
      return undefined;
    }
    if (raw === null) return undefined;

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return undefined;
    }

    // Validated rather than cast. A cache is a boundary (CLAUDE.md), and a rule
    // set half-decoded is a restriction half-applied.
    const rules = CategoryFeatureEligibilitySchema.array().safeParse(parsed);
    if (!rules.success) {
      this.logger.warn('the category eligibility cache held an unreadable entry and was ignored');
      return undefined;
    }
    return rules.data;
  }

  private async writeCache(rules: readonly CategoryFeatureEligibility[]): Promise<void> {
    try {
      await this.cache.set(
        CATEGORY_ELIGIBILITY_CACHE_KEY,
        JSON.stringify(rules),
        'EX',
        CATEGORY_ELIGIBILITY_CACHE_TTL_SECONDS,
      );
    } catch {
      // A cache that cannot be written is a slower request, not a failed one.
    }
  }
}

function toRule(row: CategoryFeatureEligibilityRow): CategoryFeatureEligibility {
  return {
    id: row.id,
    categoryId: row.categoryId,
    featureKey: row.featureKey,
    enabled: row.enabled,
    note: row.note,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt.toISOString(),
  };
}
