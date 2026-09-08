/**
 * The country and age eligibility rules engine (`AUTH-7`).
 *
 * The *decision* is a pure function in `@jeiger/contracts`
 * (`evaluateEligibility`); this service is the storage, the cache and the audit
 * around it. Keeping the semantics out of here is what lets the rules be
 * reasoned about in a unit test with no database, and what will let an admin
 * console preview a rule before saving it.
 *
 * **The whole table is cached as one entry.** Rules are few — a handful of
 * jurisdictional decisions — and every evaluation needs all of them, because a
 * rule names its own capabilities and a query per feature key would be a query
 * per gated action. One `GET` of one JSON document answers every question, and
 * a write is one `DEL`.
 *
 * **An unreadable table denies.** Not the posture the notification throttle
 * takes, and deliberately: these rows exist because a regulator or a market
 * decision says a capability must not be reachable somewhere, and serving it
 * through a database outage is the one failure that cannot be undone. The same
 * argument `ModeEligibilityRegistry` makes.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  EligibilityRuleSchema,
  evaluateEligibility,
  type EligibilityContext,
  type EligibilityDecision,
  type EligibilityRule,
  type EligibilityRuleInput,
  type FeatureKey,
} from '@jeiger/contracts';
import { DataSource, Repository } from 'typeorm';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { AuditService } from '../audit.service.js';
import { EligibilityRuleRow } from './entities/eligibility-rule.entity.js';

/** Cache key, versioned so the entry format can change without a flush. */
export const ELIGIBILITY_CACHE_KEY = 'eligibility:v1:rules';

/**
 * How long the cached rule set lives.
 *
 * Sixty seconds, the same ceiling the role cache and PDD §6's entitlement cache
 * take: a write invalidates outright, so this only bounds the damage of a lost
 * invalidation, and a restriction that stayed lifted for longer than a minute is
 * not something an operator should have to explain.
 */
export const ELIGIBILITY_CACHE_TTL_SECONDS = 60;

export const ELIGIBILITY_AUDIT_ACTIONS = {
  create: 'eligibility_rule.create',
  update: 'eligibility_rule.update',
  delete: 'eligibility_rule.delete',
} as const;

export const ELIGIBILITY_AUDIT_ENTITY_TYPE = 'eligibility_rule';

/** Raised when a rule id names nothing. */
export class EligibilityRuleNotFoundError extends Error {
  constructor(id: string) {
    super(`No eligibility rule ${id}.`);
    this.name = 'EligibilityRuleNotFoundError';
  }
}

@Injectable()
export class EligibilityService {
  private readonly logger = new Logger(EligibilityService.name);

  constructor(
    @InjectRepository(EligibilityRuleRow) private readonly rules: Repository<EligibilityRuleRow>,
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRedis('cache') private readonly cache: RedisKeyValue,
    private readonly audit: AuditService,
  ) {}

  /**
   * The `geo` step's answer for one capability.
   *
   * Throws on an unreadable rule set rather than returning eligible — the
   * registry above turns a throw into a denial, which is the posture this has
   * to have. Returning `true` here would make an outage indistinguishable from
   * an empty table.
   */
  async decide(featureKey: FeatureKey, context: EligibilityContext): Promise<EligibilityDecision> {
    return evaluateEligibility(await this.activeRules(), featureKey, context);
  }

  /** Every rule, cached. The admin console reads `list()` instead. */
  async activeRules(): Promise<readonly EligibilityRule[]> {
    const cached = await this.readCache();
    if (cached !== undefined) return cached;

    const rows = await this.rules.find({ where: { enabled: true } });
    const rules = rows.map((row) => toRule(row));

    await this.writeCache(rules);
    return rules;
  }

  /** Every rule, enabled or not, for `/admin/eligibility-rules`. */
  async list(): Promise<EligibilityRule[]> {
    const rows = await this.rules.find({ order: { createdAt: 'ASC' } });
    return rows.map((row) => toRule(row));
  }

  async create(input: EligibilityRuleInput, actorId: string | null): Promise<EligibilityRule> {
    const saved = await this.dataSource.transaction(async (manager) => {
      const row = manager.create(EligibilityRuleRow, {
        featureKeys: [...input.featureKeys],
        countries: input.countries.map((country) => country.toUpperCase()),
        minAgeYears: input.minAgeYears ?? null,
        maxAgeYears: input.maxAgeYears ?? null,
        effect: input.effect,
        enabled: input.enabled,
        note: input.note ?? null,
        updatedBy: actorId,
      });
      const created = await manager.save(EligibilityRuleRow, row);

      await this.audit.record(
        {
          actorId,
          action: ELIGIBILITY_AUDIT_ACTIONS.create,
          entityType: ELIGIBILITY_AUDIT_ENTITY_TYPE,
          entityId: created.id,
          before: null,
          after: toRule(created),
        },
        manager,
      );

      return created;
    });

    await this.invalidate();
    return toRule(saved);
  }

  async update(
    id: string,
    input: EligibilityRuleInput,
    actorId: string | null,
  ): Promise<EligibilityRule> {
    const saved = await this.dataSource.transaction(async (manager) => {
      const existing = await manager.findOne(EligibilityRuleRow, { where: { id } });
      if (existing === null) throw new EligibilityRuleNotFoundError(id);

      const before = toRule(existing);

      existing.featureKeys = [...input.featureKeys];
      existing.countries = input.countries.map((country) => country.toUpperCase());
      existing.minAgeYears = input.minAgeYears ?? null;
      existing.maxAgeYears = input.maxAgeYears ?? null;
      existing.effect = input.effect;
      existing.enabled = input.enabled;
      existing.note = input.note ?? null;
      existing.updatedBy = actorId;

      const updated = await manager.save(EligibilityRuleRow, existing);

      await this.audit.record(
        {
          actorId,
          action: ELIGIBILITY_AUDIT_ACTIONS.update,
          entityType: ELIGIBILITY_AUDIT_ENTITY_TYPE,
          entityId: id,
          before,
          after: toRule(updated),
        },
        manager,
      );

      return updated;
    });

    await this.invalidate();
    return toRule(saved);
  }

  async remove(id: string, actorId: string | null): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const existing = await manager.findOne(EligibilityRuleRow, { where: { id } });
      if (existing === null) throw new EligibilityRuleNotFoundError(id);

      await manager.delete(EligibilityRuleRow, { id });
      await this.audit.record(
        {
          actorId,
          action: ELIGIBILITY_AUDIT_ACTIONS.delete,
          entityType: ELIGIBILITY_AUDIT_ENTITY_TYPE,
          entityId: id,
          before: toRule(existing),
          after: null,
        },
        manager,
      );
    });

    await this.invalidate();
  }

  /* ---------------------------------------------------------------- private */

  private async readCache(): Promise<readonly EligibilityRule[] | undefined> {
    let raw: string | null;
    try {
      raw = await this.cache.get(ELIGIBILITY_CACHE_KEY);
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
    // set half-decoded is a restriction half-applied — the failure mode this
    // whole file exists to prevent.
    const rules = EligibilityRuleSchema.array().safeParse(parsed);
    if (!rules.success) {
      this.logger.warn('the eligibility cache held an unreadable entry and was ignored');
      return undefined;
    }
    return rules.data;
  }

  private async writeCache(rules: readonly EligibilityRule[]): Promise<void> {
    try {
      await this.cache.set(
        ELIGIBILITY_CACHE_KEY,
        JSON.stringify(rules),
        'EX',
        ELIGIBILITY_CACHE_TTL_SECONDS,
      );
    } catch {
      // A cache that cannot be written is a slower request, not a failed one.
    }
  }

  private async invalidate(): Promise<void> {
    try {
      await this.cache.del(ELIGIBILITY_CACHE_KEY);
    } catch (error) {
      this.logger.error(
        'could not invalidate the eligibility cache: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

function toRule(row: EligibilityRuleRow): EligibilityRule {
  return {
    id: row.id,
    featureKeys: row.featureKeys as EligibilityRule['featureKeys'],
    countries: row.countries as EligibilityRule['countries'],
    minAgeYears: row.minAgeYears,
    maxAgeYears: row.maxAgeYears,
    effect: row.effect,
    enabled: row.enabled,
    note: row.note,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt.toISOString(),
  };
}
