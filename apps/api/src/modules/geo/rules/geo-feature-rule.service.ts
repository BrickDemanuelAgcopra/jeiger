/**
 * Regional feature availability (`GEO-1`, feature map §4 "Country-specific
 * feature availability") — the location half of PDD §6 step 2.
 *
 * The *decision* is a pure function in `@jeiger/contracts`
 * (`evaluateGeoFeatureRules`); this is the storage, the cache and the audit
 * around it. The same split `EligibilityService` makes, for the same reason:
 * the semantics can then be reasoned about in a unit test with no database, and
 * an admin console can preview a rule before saving it.
 *
 * **The whole table is one cache entry.** There are a handful of these rows —
 * market decisions, not data — and every evaluation needs all of them for a
 * key. One `GET` answers every question; a write is one `DEL`.
 *
 * **An unreadable table denies**, like `EligibilityService` and unlike the
 * notification throttle. These rows exist because a market or a regulator says
 * a capability must not be reachable somewhere, and serving it through a
 * database outage is the failure that cannot be undone.
 *
 * **Resolving the caller's *path* is lazy.** Turning a country code into a node
 * of the hierarchy is a query, and paying it on every gated action would be a
 * query per `@Requires()` on a platform whose rules table is empty — which it
 * is, on every fresh installation. So `decide()` loads the cached rules first
 * and returns immediately when no rule names the key, and only then goes
 * looking for where the caller is.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  GeoFeatureRuleSchema,
  evaluateGeoFeatureRules,
  type FeatureKey,
  type GeoFeatureDecision,
  type GeoFeatureRule,
  type GeoFeatureRuleInput,
  type LocationSummary,
} from '@jeiger/contracts';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { AuditService } from '../../config/audit.service.js';
import {
  GEO_AUDIT_ACTIONS,
  GEO_AUDIT_ENTITY_TYPES,
  GEO_RULES_CACHE_KEY,
  GEO_RULES_CACHE_TTL_SECONDS,
} from '../geo.constants.js';
import { GeoFeatureRuleRow } from '../entities/geo-feature-rule.entity.js';
import { LocationStore } from '../locations/location.store.js';

/** What the hook knows about the caller — PDD §6's `ctx.country, ctx.city`. */
export interface GeoRuleContext {
  readonly country?: string | undefined;
  readonly city?: string | undefined;
}

/** Raised when a rule id names nothing. */
export class GeoFeatureRuleNotFoundError extends Error {
  constructor(id: string) {
    super(`No geo feature rule ${id}.`);
    this.name = 'GeoFeatureRuleNotFoundError';
  }
}

/** Raised when a rule names a location that does not exist. */
export class GeoRuleLocationNotFoundError extends Error {
  constructor(locationId: string) {
    super(`No location ${locationId}.`);
    this.name = 'GeoRuleLocationNotFoundError';
  }
}

@Injectable()
export class GeoFeatureRuleService {
  private readonly logger = new Logger(GeoFeatureRuleService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRedis('cache') private readonly cache: RedisKeyValue,
    private readonly locations: LocationStore,
    private readonly audit: AuditService,
  ) {}

  /**
   * The `geo` step's answer for one capability.
   *
   * Throws on an unreadable rule set rather than returning available — the
   * registry turns a throw into a denial, which is the posture these rows need.
   * Returning `true` here would make an outage indistinguishable from an empty
   * table.
   */
  async decide(featureKey: FeatureKey, context: GeoRuleContext): Promise<GeoFeatureDecision> {
    const rules = await this.activeRules();

    // The fast path, and the one every request on a fresh installation takes:
    // no rule names this key, so where the caller is does not matter and is not
    // looked up.
    if (!rules.some((rule) => rule.featureKey === featureKey)) return { allowed: true };

    return evaluateGeoFeatureRules(rules, featureKey, await this.pathFor(context));
  }

  /** Every rule, cached. `/admin/geo-rules` reads `list()` instead. */
  async activeRules(): Promise<readonly GeoFeatureRule[]> {
    const cached = await this.readCache();
    if (cached !== undefined) return cached;

    const rows = await this.dataSource.getRepository(GeoFeatureRuleRow).find();
    const rules = rows.map((row) => toRule(row));

    await this.writeCache(rules);
    return rules;
  }

  /** Every rule, for the console. Ordered so a key's rows sit together. */
  async list(featureKey?: FeatureKey): Promise<GeoFeatureRule[]> {
    const rows = await this.dataSource.getRepository(GeoFeatureRuleRow).find({
      ...(featureKey === undefined ? {} : { where: { featureKey } }),
      order: { featureKey: 'ASC', createdAt: 'ASC' },
    });
    return rows.map((row) => toRule(row));
  }

  /**
   * Write the answer for one key at one place.
   *
   * An upsert rather than a create, because `UNIQUE (feature_key, location_id)`
   * means there is only ever one answer per pair — and an administrator
   * flipping California from off to on is editing that answer, not filing a
   * second one. A POST that 409'd would make the console ask them to go find
   * the existing row first.
   */
  async upsert(input: GeoFeatureRuleInput, actorId: string | null): Promise<GeoFeatureRule> {
    const location = await this.locations.findById(input.locationId);
    if (location === undefined) throw new GeoRuleLocationNotFoundError(input.locationId);

    const saved = await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(GeoFeatureRuleRow);
      const existing = await repository.findOne({
        where: { featureKey: input.featureKey, locationId: input.locationId },
      });
      const before = existing === null ? null : toRule(existing);

      const row = repository.create({
        ...(existing === null ? {} : { id: existing.id }),
        featureKey: input.featureKey,
        locationId: input.locationId,
        allowed: input.allowed,
        note: input.note ?? null,
        updatedBy: actorId,
      });
      const written = await repository.save(row);

      await this.audit.record(
        {
          actorId,
          action: GEO_AUDIT_ACTIONS.ruleUpsert,
          entityType: GEO_AUDIT_ENTITY_TYPES.rule,
          entityId: written.id,
          before,
          after: toRule(written),
        },
        manager,
      );

      return written;
    });

    await this.invalidate();
    return toRule(saved);
  }

  async remove(id: string, actorId: string | null): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const repository = manager.getRepository(GeoFeatureRuleRow);
      const existing = await repository.findOne({ where: { id } });
      if (existing === null) throw new GeoFeatureRuleNotFoundError(id);

      await repository.delete({ id });
      await this.audit.record(
        {
          actorId,
          action: GEO_AUDIT_ACTIONS.ruleDelete,
          entityType: GEO_AUDIT_ENTITY_TYPES.rule,
          entityId: id,
          before: toRule(existing),
          after: null,
        },
        manager,
      );
    });

    await this.invalidate();
  }

  /**
   * Drop the cached rule set.
   *
   * Public because deleting a *location* cascades its rules away, and the
   * module that does that has to say so. A rule set that survived its own
   * location would keep denying a capability at a place nobody can see.
   */
  async invalidate(): Promise<void> {
    try {
      await this.cache.del(GEO_RULES_CACHE_KEY);
    } catch (error) {
      this.logger.error(
        'could not invalidate the geo rule cache: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /* ---------------------------------------------------------------- private */

  /**
   * Where the caller is, as a hierarchy path — broadest first.
   *
   * The country code names a node; the city name narrows within it when one
   * matches exactly. A city that matches nothing leaves the path at the
   * country, which is a correct coarser answer — see `LocationResolver` for why
   * guessing would be worse.
   *
   * An **empty path is what an unlocatable caller gets**, and
   * `evaluateGeoFeatureRules` denies on it whenever the key has any rule at
   * all. Same for a country the platform has not imported: the market
   * restriction stands rather than being waived by a gap in the dataset.
   */
  private async pathFor(context: GeoRuleContext): Promise<readonly LocationSummary[]> {
    if (context.country === undefined) return [];

    const country = await this.locations.findCountryByCode(context.country);
    if (country === undefined) return [];

    if (context.city === undefined) return this.locations.ancestors(country.id);

    const { items } = await this.locations.list({
      kind: 'city',
      query: context.city,
      limit: 25,
      offset: 0,
    });
    const wanted = context.city.trim().toLowerCase();

    for (const candidate of items) {
      if (candidate.name.toLowerCase() !== wanted) continue;
      /* The first match under the stated country wins; a `Promise.all` would
         read every Springfield's chain to answer one question. */
      // oxlint-disable-next-line no-await-in-loop
      const chain = await this.locations.ancestors(candidate.id);
      if (chain.some((node) => node.id === country.id)) return chain;
    }

    return this.locations.ancestors(country.id);
  }

  private async readCache(): Promise<readonly GeoFeatureRule[] | undefined> {
    let raw: string | null;
    try {
      raw = await this.cache.get(GEO_RULES_CACHE_KEY);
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
    const rules = GeoFeatureRuleSchema.array().safeParse(parsed);
    if (!rules.success) {
      this.logger.warn('the geo rule cache held an unreadable entry and was ignored');
      return undefined;
    }
    return rules.data;
  }

  private async writeCache(rules: readonly GeoFeatureRule[]): Promise<void> {
    try {
      await this.cache.set(
        GEO_RULES_CACHE_KEY,
        JSON.stringify(rules),
        'EX',
        GEO_RULES_CACHE_TTL_SECONDS,
      );
    } catch {
      // A cache that cannot be written is a slower request, not a failed one.
    }
  }
}

function toRule(row: GeoFeatureRuleRow): GeoFeatureRule {
  return {
    id: row.id,
    featureKey: row.featureKey,
    locationId: row.locationId,
    allowed: row.allowed,
    note: row.note,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt.toISOString(),
  };
}
