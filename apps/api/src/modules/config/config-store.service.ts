/**
 * `ConfigStore` — every product rule in JEIGER is read through here (`CFG-1`).
 *
 * CLAUDE.md: product rules "live in the `config` table, never in code", and no
 * code may branch on a plan name or a region. This service is what makes that
 * possible: a caller asks for a key and passes who is asking, and the answer
 * comes from the most specific row that exists — `brand:<id>`, then
 * `plan:<id>`, then `region:<CC>`, then `global`, then the catalogued default.
 *
 * **Read path.** One `MGET` over the (at most four) scope keys, then a single
 * `SELECT … WHERE key = $1 AND scope = ANY($2)` for whatever missed, then the
 * cache is filled — including tombstones for the scopes with no row, which is
 * what stops a key with no overrides from querying PostgreSQL on every read.
 *
 * **Write path.** Validate against the key's zod schema, upsert, write
 * `admin_audit` in the *same* transaction, then `DEL` the one entry that
 * changed. Because the cache is Redis rather than process memory, that single
 * delete is the cross-pod invalidation — there is no in-process copy for
 * another replica to keep serving.
 *
 * **The request's brand is ambient** (TASK-107a, ADR-011 §2). A caller whose
 * context names no brand reads as the brand the request is for
 * (`currentBrand()`, set by `BrandContextMiddleware`), so a white-label
 * storefront's `brand:<slug>` rows apply to every rule its requests read; work
 * outside a request is the core unless it names a brand.
 *
 * **A bad row degrades one setting, not the request.** Rows are
 * administrator-supplied, so a stored value is re-validated on read as well as
 * on write (CLAUDE.md: validate every boundary). One that no longer satisfies
 * its schema — a key whose shape changed under a row written months ago — is
 * logged at `error` and skipped, and resolution continues down the chain to the
 * default. Failing the request instead would let one malformed row take down
 * the masonry feed.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  CONFIG_SCOPE_GLOBAL,
  configKey as configKeyDefinition,
  configScopeChain,
  parseConfigValue,
  type ConfigContext,
  type ConfigKey,
  type ConfigScopeToken,
  type ConfigValueOf,
} from '@jeiger/contracts';
import { DataSource, Repository } from 'typeorm';

import { currentBrand } from '../../common/brand-scope.js';
import { InjectRedis } from '../../infra/redis/redis.decorators.js';
import type { RedisMultiKeyValue } from '../../infra/redis/redis.types.js';
import { AuditService } from './audit.service.js';
import {
  configCacheKey,
  decodeCacheEntry,
  encodeCacheEntry,
  type ConfigCacheEntry,
} from './config-cache.js';
import {
  CONFIG_AUDIT_ACTIONS,
  CONFIG_AUDIT_ENTITY_TYPE,
  CONFIG_CACHE_TTL_SECONDS,
} from './config.constants.js';
import {
  ConfigValueInvalidError,
  ConfigValueUnavailableError,
  type ConfigReader,
  type ConfigRow,
} from './config-store.types.js';
import { ConfigSetting } from './entities/config-setting.entity.js';

@Injectable()
export class ConfigStore implements ConfigReader {
  private readonly logger = new Logger(ConfigStore.name);

  constructor(
    @InjectRepository(ConfigSetting) private readonly settings: Repository<ConfigSetting>,
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRedis('cache') private readonly cache: RedisMultiKeyValue,
    private readonly audit: AuditService,
  ) {}

  async get<TKey extends ConfigKey>(
    key: TKey,
    context: ConfigContext = {},
  ): Promise<ConfigValueOf<TKey>> {
    const brandId = context.brandId ?? currentBrand();
    const chain = configScopeChain(brandId === undefined ? context : { ...context, brandId });
    const entries = await this.entriesFor(key, chain);

    for (const scope of chain) {
      const entry = entries.get(scope);
      if (entry === undefined || !entry.present) continue;

      const parsed = parseConfigValue(key, entry.value);
      if (parsed.success) return parsed.data as ConfigValueOf<TKey>;

      this.logger.error(
        `config row ${key}@${scope} no longer satisfies its schema and was skipped: ` +
          parsed.error.issues.map((issue) => issue.message).join('; '),
      );
    }

    const definition = configKeyDefinition(key);
    if (definition?.default !== undefined) return definition.default as ConfigValueOf<TKey>;

    throw new ConfigValueUnavailableError(key);
  }

  /** Every stored row for one key, most specific scope first. For `/admin/config`. */
  async rowsFor(key: string): Promise<ConfigRow[]> {
    const rows = await this.settings.find({ where: { key }, order: { scope: 'ASC' } });
    return rows.map((row) => toConfigRow(row));
  }

  /** Every stored row, for the Central Settings screen's initial load. */
  async allRows(): Promise<ConfigRow[]> {
    const rows = await this.settings.find({ order: { key: 'ASC', scope: 'ASC' } });
    return rows.map((row) => toConfigRow(row));
  }

  /**
   * Write one row and audit it.
   *
   * Returns the previous value so the caller can report the diff without a
   * second read; `undefined` means the row is new.
   */
  async set(
    key: ConfigKey,
    scope: ConfigScopeToken,
    value: unknown,
    actorId: string | null,
  ): Promise<{ before: unknown }> {
    const parsed = parseConfigValue(key, value);
    if (!parsed.success) {
      throw new ConfigValueInvalidError(
        key,
        parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      );
    }

    const before = await this.dataSource.transaction(async (manager) => {
      // `FOR UPDATE`, so two administrators saving the same setting at the same
      // moment produce two truthful audit rows rather than two both claiming
      // the value was previously unset. It cannot serialise the *create* race —
      // there is no row yet to lock, and the `ON CONFLICT` below is what keeps
      // that case correct in the table — but the update case is the common one,
      // since every catalogued default is a seeded row.
      const existing = await manager.findOne(ConfigSetting, {
        where: { key, scope },
        lock: { mode: 'pessimistic_write' },
      });

      // Written as parameterised SQL rather than through the query builder
      // because `value_json` holds *any* JSON the key's schema accepts — a
      // scalar, an array, an object — and TypeORM's `QueryDeepPartialEntity`
      // cannot type a column as "unknown but JSON". The upsert also has to be
      // one statement: a read-then-write would let two administrators saving
      // the same setting lose one of the two changes.
      await manager.query(
        `INSERT INTO config (key, scope, value_json, updated_by, updated_at)
         VALUES ($1, $2, $3::jsonb, $4, now())
         ON CONFLICT (key, scope)
         DO UPDATE SET value_json = EXCLUDED.value_json,
                       updated_by = EXCLUDED.updated_by,
                       updated_at = now()`,
        [key, scope, JSON.stringify(parsed.data), actorId],
      );

      await this.audit.record(
        {
          actorId,
          action: CONFIG_AUDIT_ACTIONS.set,
          entityType: CONFIG_AUDIT_ENTITY_TYPE,
          entityId: auditEntityId(key, scope),
          before: existing === null ? null : existing.valueJson,
          after: parsed.data,
        },
        manager,
      );

      return existing === null ? undefined : existing.valueJson;
    });

    await this.invalidate(key, scope);
    return { before };
  }

  /**
   * Remove one override and audit it.
   *
   * A `global` row may be removed like any other — the catalogue default is
   * underneath it, so the key stays readable. Returns `false` when there was no
   * row, which the controller turns into a 404 rather than a silent success.
   */
  async remove(key: ConfigKey, scope: ConfigScopeToken, actorId: string | null): Promise<boolean> {
    const removed = await this.dataSource.transaction(async (manager) => {
      // Locked for the same reason as `set`: a concurrent write must not make
      // this audit row claim a `before` value that was already replaced.
      const existing = await manager.findOne(ConfigSetting, {
        where: { key, scope },
        lock: { mode: 'pessimistic_write' },
      });
      if (existing === null) return false;

      await manager.delete(ConfigSetting, { key, scope });
      await this.audit.record(
        {
          actorId,
          action: CONFIG_AUDIT_ACTIONS.delete,
          entityType: CONFIG_AUDIT_ENTITY_TYPE,
          entityId: auditEntityId(key, scope),
          before: existing.valueJson,
          after: null,
        },
        manager,
      );
      return true;
    });

    if (removed) await this.invalidate(key, scope);
    return removed;
  }

  /**
   * Resolve the cache entries for one key across a scope chain, filling misses
   * from the database.
   *
   * Deliberately tolerant of a Redis outage: a failed `MGET` is treated as a
   * total miss and a failed fill is logged and dropped. Configuration is read
   * on the request path, and PostgreSQL alone can answer correctly — losing the
   * cache should cost latency, not availability.
   */
  private async entriesFor(
    key: string,
    chain: readonly ConfigScopeToken[],
  ): Promise<Map<string, ConfigCacheEntry>> {
    const entries = new Map<string, ConfigCacheEntry>();
    const cached = await this.readCache(chain.map((scope) => configCacheKey(key, scope)));

    const missing: ConfigScopeToken[] = [];
    chain.forEach((scope, index) => {
      const entry = decodeCacheEntry(cached[index] ?? null);
      if (entry === undefined) missing.push(scope);
      else entries.set(scope, entry);
    });

    if (missing.length === 0) return entries;

    const rows = await this.settings.find({
      where: missing.map((scope) => ({ key, scope })),
    });
    const byScope = new Map(rows.map((row) => [row.scope, row.valueJson]));

    // Filled concurrently: the fills are independent `SET`s and nothing below
    // reads them back, so serialising them would add a round-trip per scope to
    // the first read of every cold key.
    await Promise.all(
      missing.map((scope) => {
        const entry: ConfigCacheEntry = byScope.has(scope)
          ? { present: true, value: byScope.get(scope) }
          : { present: false };
        entries.set(scope, entry);
        return this.fillCache(configCacheKey(key, scope), entry);
      }),
    );

    return entries;
  }

  private async readCache(keys: string[]): Promise<(string | null)[]> {
    if (keys.length === 0) return [];
    try {
      return await this.cache.mget(...keys);
    } catch (error) {
      this.logger.warn(`config cache read failed, falling back to PostgreSQL: ${message(error)}`);
      return keys.map(() => null);
    }
  }

  private async fillCache(cacheKey: string, entry: ConfigCacheEntry): Promise<void> {
    try {
      await this.cache.set(cacheKey, encodeCacheEntry(entry), 'EX', CONFIG_CACHE_TTL_SECONDS);
    } catch (error) {
      this.logger.warn(`config cache write failed: ${message(error)}`);
    }
  }

  /**
   * Drop the one entry a write changed.
   *
   * Exactly one key, because the cache is keyed by row: a write to
   * `region:US` cannot change what `global` resolves to. A failure here is
   * logged rather than thrown — the row *is* committed by this point, and the
   * TTL heals the entry within `CONFIG_CACHE_TTL_SECONDS`. Rolling back a
   * committed audit row over a cache delete would be the worse trade.
   */
  private async invalidate(key: string, scope: ConfigScopeToken): Promise<void> {
    try {
      await this.cache.del(configCacheKey(key, scope));
    } catch (error) {
      this.logger.error(
        `config cache invalidation failed for ${key}@${scope}; it will expire within ` +
          `${CONFIG_CACHE_TTL_SECONDS}s: ${message(error)}`,
      );
    }
  }
}

/** `<key>@<scope>` — `admin_audit.entity_id` for a row with no surrogate key. */
export function auditEntityId(key: string, scope: string): string {
  return `${key}@${scope}`;
}

/** The scope every key resolves to when nothing more specific exists. */
export const GLOBAL_SCOPE: ConfigScopeToken = CONFIG_SCOPE_GLOBAL;

function toConfigRow(row: ConfigSetting): ConfigRow {
  return {
    key: row.key,
    scope: row.scope,
    value: row.valueJson,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
