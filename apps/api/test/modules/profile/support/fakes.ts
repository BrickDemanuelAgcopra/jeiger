/**
 * In-memory stand-ins for everything `modules/profile` reaches outside itself.
 *
 * Every one of them is a *narrow port* in production too — `ConfigStore`'s
 * typed `get`, `CatalogService.items`, `MediaLookupPort`, `LocationService.get`
 * — which is what makes these three lines each rather than a Testcontainers
 * boot. The integration suite covers the SQL; these cover the rules.
 *
 * `FakeConfigStore` deliberately resolves from the **real catalogue defaults**
 * rather than from a hand-written map: the working defaults ADR-025 records
 * (uniform completion weights, a 2–50 name, a 500-character bio) are what the
 * service is supposed to apply, and a fake that restated them would keep
 * passing after somebody changed the catalogue.
 */

import { vi } from 'vitest';
import {
  PROFILE_FIELDS,
  configKey,
  isSensitiveProfileField,
  resolveProfileFieldForCountry,
  type ConfigKey,
  type ProfileField,
  type ProfileFieldSeed,
} from '@jeiger/contracts';

import type { ProfileFieldForCountry } from '../../../../src/modules/profile/fields/profile-field.service.js';

export const USER = '11111111-2222-4333-8444-555555555555';
export const OTHER = '22222222-2222-4333-8444-555555555555';
export const ADMIN = '33333333-2222-4333-8444-555555555555';
export const MEDIA = '44444444-2222-4333-8444-555555555555';
export const LOCATION = '55555555-2222-4333-8444-555555555555';

/*
 * ---------------------------------------------------------------------------
 * Config
 * ---------------------------------------------------------------------------
 */

/** A `ConfigStore` that serves the catalogue default, with per-key overrides. */
export class FakeConfigStore {
  constructor(private readonly overrides: Partial<Record<ConfigKey, unknown>> = {}) {}

  set(key: ConfigKey, value: unknown): void {
    (this.overrides as Record<string, unknown>)[key] = value;
  }

  async get(key: ConfigKey): Promise<unknown> {
    if (key in this.overrides) return (this.overrides as Record<string, unknown>)[key];

    const definition = configKey(key);
    if (definition?.default === undefined) {
      throw new Error(`No default for ${key}; the test must supply one.`);
    }
    return definition.default;
  }
}

export const fakeConfig = (overrides: Partial<Record<ConfigKey, unknown>> = {}) =>
  new FakeConfigStore(overrides) as never;

/*
 * ---------------------------------------------------------------------------
 * The field catalogue
 * ---------------------------------------------------------------------------
 */

/** One catalogue row from its seed, with the id and timestamps a table adds. */
export function fieldFrom(seed: ProfileFieldSeed, index = 0): ProfileField {
  return {
    id: `field-${seed.key}`,
    key: seed.key,
    type: seed.type,
    label: seed.label,
    section: seed.section,
    required: seed.required,
    filterable: seed.filterable,
    premium: seed.premium,
    recSignal: seed.recSignal,
    sensitive: isSensitiveProfileField(seed.key),
    visibilityDefault: seed.visibilityDefault,
    maxSelections: seed.maxSelections,
    unit: seed.unit,
    options: seed.options,
    regionRules: seed.regionRules,
    position: index,
    status: 'active',
    createdAt: '2026-09-09T00:00:00.000Z',
    updatedAt: '2026-09-09T00:00:00.000Z',
  };
}

/** The whole seeded catalogue, as `ProfileFieldService` would serve it. */
export const CATALOGUE: ProfileField[] = PROFILE_FIELDS.map((seed, index) =>
  fieldFrom(seed, index),
);

/**
 * A `ProfileFieldService` over a fixed catalogue.
 *
 * `forCountry` runs the **real** `resolveProfileFieldForCountry`, so the region
 * tests exercise the rule the production service applies rather than a second
 * copy of it.
 */
export class FakeFieldService {
  constructor(private readonly fields: ProfileField[] = CATALOGUE) {}

  async list(): Promise<ProfileField[]> {
    return this.fields;
  }

  async byKey(key: string): Promise<ProfileField> {
    const field = this.fields.find((entry) => entry.key === key);
    if (field === undefined) {
      const error = new Error(`No profile field ${key}.`);
      error.name = 'ProfileFieldNotFoundError';
      throw error;
    }
    return field;
  }

  async forCountry(country: string | undefined): Promise<ProfileFieldForCountry[]> {
    return this.fields.flatMap((field) => {
      const resolved = resolveProfileFieldForCountry(field, country);
      return resolved.visible ? [{ ...field, ...resolved }] : [];
    });
  }
}

/*
 * ---------------------------------------------------------------------------
 * The two ports into other modules
 * ---------------------------------------------------------------------------
 */

/** `CatalogService.items` — the legal keys of a content catalogue. */
export const fakeCatalogs = (keys: Record<string, string[]> = {}) =>
  ({
    items: vi.fn(async (catalog: string) =>
      (keys[catalog] ?? []).map((key) => ({ key, label: key })),
    ),
  }) as never;

/** `MEDIA_LOOKUP` — a photo count and the ids the account owns. */
export const fakeMedia = (options: { images?: number; ids?: string[] } = {}) =>
  ({
    countFor: vi.fn(async () => options.images ?? 0),
    profileMediaIds: vi.fn(async () => options.ids ?? []),
  }) as never;

/** `LocationService.get` — resolves the ids it was given and nothing else. */
export const fakeLocations = (known: string[] = [LOCATION]) =>
  ({
    get: vi.fn(async (id: string) => {
      if (!known.includes(id)) throw new Error(`No location ${id}.`);
      return { id };
    }),
  }) as never;

/*
 * ---------------------------------------------------------------------------
 * The event bus
 * ---------------------------------------------------------------------------
 */

export class FakeEventBus {
  readonly published: { name: string; payload: unknown }[] = [];

  async publish(event: { name: string; payload: unknown }): Promise<void> {
    this.published.push({ name: event.name, payload: event.payload });
  }
}

/*
 * ---------------------------------------------------------------------------
 * Redis
 * ---------------------------------------------------------------------------
 */

/** A `RedisKeyValue` that is a `Map`, plus a switch that makes it unreachable. */
export class FakeRedis {
  readonly entries = new Map<string, string>();
  broken = false;

  async get(key: string): Promise<string | null> {
    if (this.broken) throw new Error('redis is down');
    return this.entries.get(key) ?? null;
  }

  async set(key: string, value: string): Promise<'OK'> {
    if (this.broken) throw new Error('redis is down');
    this.entries.set(key, value);
    return 'OK';
  }

  async del(key: string): Promise<number> {
    return this.entries.delete(key) ? 1 : 0;
  }
}

/*
 * ---------------------------------------------------------------------------
 * The store
 * ---------------------------------------------------------------------------
 */

/**
 * `ProfileStore`, in memory.
 *
 * It reproduces the two behaviours the real one owns and the services depend
 * on: **the row is created lazily** (so a service that forgot `ensure` would
 * fail here as it does against PostgreSQL), and **an answer is one row per
 * `(user, field)`** rather than a list that can grow duplicates.
 */
export class FakeProfileStore {
  readonly profiles = new Map<string, Record<string, unknown>>();
  readonly fieldValues = new Map<string, Map<string, Record<string, unknown>>>();
  readonly userBadges = new Map<string, Map<string, Record<string, unknown>>>();

  async ensure(userId: string): Promise<void> {
    if (!this.profiles.has(userId)) {
      this.profiles.set(userId, {
        userId,
        displayName: null,
        bio: null,
        homeLocationId: null,
        language: null,
        datingEnabled: false,
        datingChangedAt: null,
        completionPct: 0,
        privacy: {
          hideGroups: false,
          hideInterests: false,
          dmControl: 'anyone',
          hideStats: false,
        },
        spotifyConnectedAt: null,
        createdAt: new Date('2026-09-09T00:00:00.000Z'),
        updatedAt: new Date('2026-09-09T00:00:00.000Z'),
      });
    }
  }

  async find(userId: string): Promise<Record<string, unknown> | null> {
    return this.profiles.get(userId) ?? null;
  }

  async upsert(userId: string, patch: Record<string, unknown>): Promise<Record<string, unknown>> {
    await this.ensure(userId);
    const row = this.profiles.get(userId)!;
    Object.assign(row, patch, { updatedAt: new Date() });
    return row;
  }

  async values(userId: string): Promise<Record<string, unknown>[]> {
    return [...(this.fieldValues.get(userId)?.values() ?? [])];
  }

  async putValue(input: {
    userId: string;
    fieldId: string;
    value: unknown;
    visibility: string;
  }): Promise<Record<string, unknown>> {
    await this.ensure(input.userId);
    const forUser = this.fieldValues.get(input.userId) ?? new Map();
    this.fieldValues.set(input.userId, forUser);

    const row = { ...input, updatedAt: new Date() };
    forUser.set(input.fieldId, row);
    return row;
  }

  async setVisibility(userId: string, fieldId: string, visibility: string): Promise<boolean> {
    const row = this.fieldValues.get(userId)?.get(fieldId);
    if (row === undefined) return false;
    row['visibility'] = visibility;
    row['updatedAt'] = new Date();
    return true;
  }

  async deleteValue(userId: string, fieldId: string): Promise<boolean> {
    return this.fieldValues.get(userId)?.delete(fieldId) ?? false;
  }

  async badges(userId: string): Promise<Record<string, unknown>[]> {
    return [...(this.userBadges.get(userId)?.values() ?? [])];
  }

  async badge(userId: string, badgeKey: string): Promise<Record<string, unknown> | null> {
    return this.userBadges.get(userId)?.get(badgeKey) ?? null;
  }

  async grantBadge(input: {
    userId: string;
    badgeKey: string;
    reason: string;
    grantedBy: string | null;
  }): Promise<Record<string, unknown>> {
    await this.ensure(input.userId);
    const forUser = this.userBadges.get(input.userId) ?? new Map();
    this.userBadges.set(input.userId, forUser);

    const row = {
      ...input,
      status: 'active',
      grantedAt: new Date(),
      revokedAt: null,
      revokedBy: null,
      updatedAt: new Date(),
    };
    forUser.set(input.badgeKey, row);
    return row;
  }

  async revokeBadge(
    userId: string,
    badgeKey: string,
    reason: string,
    revokedBy: string | null,
  ): Promise<boolean> {
    const row = this.userBadges.get(userId)?.get(badgeKey);
    if (row === undefined || row['status'] !== 'active') return false;
    Object.assign(row, {
      status: 'revoked',
      reason,
      revokedBy,
      revokedAt: new Date(),
      updatedAt: new Date(),
    });
    return true;
  }

  /* --------------------------------------------- the holders list (P85e) */

  async badgeCounts(): Promise<{ badgeKey: string; status: string; count: number }[]> {
    const counts = new Map<string, number>();
    for (const forUser of this.userBadges.values()) {
      for (const row of forUser.values()) {
        const key = `${String(row['badgeKey'])}\u0000${String(row['status'])}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    return [...counts].map(([key, count]) => {
      const [badgeKey, status] = key.split('\u0000');
      return { badgeKey: badgeKey ?? '', status: status ?? '', count };
    });
  }

  async badgeHolders(
    badgeKey: string,
    status: string | undefined,
    page: { limit: number; offset: number },
  ): Promise<{ rows: Record<string, unknown>[]; total: number }> {
    const matching = [...this.userBadges.entries()]
      .flatMap(([userId, forUser]): Record<string, unknown>[] => {
        const row = forUser.get(badgeKey);
        return row === undefined
          ? []
          : [{ ...row, userId, displayName: this.profiles.get(userId)?.['displayName'] ?? null }];
      })
      .filter((row) => status === undefined || row['status'] === status)
      // Newest grant first, as the store's ORDER BY does.
      .toSorted((a, b) => Number(b['grantedAt'] as Date) - Number(a['grantedAt'] as Date));

    return {
      rows: matching.slice(page.offset, page.offset + page.limit),
      total: matching.length,
    };
  }
}

/** A `DataSource` whose `transaction` just runs the work. Enough for the audit. */
export const fakeDataSource = () =>
  ({
    transaction: async <T>(work: (manager: unknown) => Promise<T>) => work({}),
  }) as never;

/** An `AuditService` that remembers what it was asked to record. */
export class FakeAudit {
  readonly records: { action: string; entityId: string; before: unknown; after: unknown }[] = [];

  async record(entry: {
    action: string;
    entityId: string;
    before?: unknown;
    after?: unknown;
  }): Promise<void> {
    this.records.push({
      action: entry.action,
      entityId: entry.entityId,
      before: entry.before ?? null,
      after: entry.after ?? null,
    });
  }
}
