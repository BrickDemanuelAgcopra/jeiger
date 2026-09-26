/**
 * The staging-seed registry, ledger, guard and credential derivation.
 *
 * P41 · TASK-041a. The contributors themselves are exercised by running the
 * thing — `db:seed:staging` against a real database, whose transcript is
 * `infra/release/evidence/p41a-staging-seed.txt`. What is worth a unit test is
 * the machinery that decides whether a run is safe, ordered and complete, because
 * each of those failures is silent.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { basename, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { evaluateCategoryEligibility, FEATURE_KEY_META, type FeatureKey } from '@jeiger/contracts';

import {
  StagingSeedSecretError,
  stagingPasswordFor,
  stagingSeedSecretFrom,
} from '../../src/infra/staging-seed/staging-credentials.js';
import { seedId } from '../../src/infra/staging-seed/staging-seed.ids.js';
import {
  MissingSeedHandleError,
  StagingSeedLedger,
} from '../../src/infra/staging-seed/staging-seed.ledger.js';
import {
  StagingSeedFailedError,
  StagingSeedRegistry,
  UnmetSeedDependencyError,
} from '../../src/infra/staging-seed/staging-seed.registry.js';
import {
  StagingSeedRefusedError,
  assertStagingSeedAllowed,
} from '../../src/infra/staging-seed/staging-seed.guard.js';
import type {
  StagingSeedContributor,
  StagingSeedOutcome,
} from '../../src/infra/staging-seed/staging-seed.types.js';

const repoRoot = resolve(import.meta.dirname, '../../../..');

/** A contributor that records that it ran, for the ordering assertions. */
function fake(
  name: string,
  order: number,
  options: {
    readonly needs?: readonly string[];
    readonly publishes?: readonly [kind: string, key: string][];
    readonly ran?: string[];
    readonly throws?: Error;
  } = {},
): StagingSeedContributor {
  return {
    name,
    order,
    ...(options.needs === undefined ? {} : { needs: options.needs }),
    seed: async (ledger): Promise<StagingSeedOutcome> => {
      options.ran?.push(name);
      if (options.throws !== undefined) throw options.throws;
      for (const [kind, key] of options.publishes ?? []) ledger.put(kind, key, `${kind}-${key}`);
      return { written: { [name]: 1 } };
    },
  };
}

describe('StagingSeedRegistry', () => {
  it('runs contributors in `order`, not in registration order', async () => {
    const ran: string[] = [];
    const registry = new StagingSeedRegistry();
    registry.register(fake('last', 90, { ran }));
    registry.register(fake('first', 10, { ran }));
    registry.register(fake('middle', 50, { ran }));

    await registry.seedAll();

    expect(ran).toEqual(['first', 'middle', 'last']);
    expect(registry.registered()).toEqual(['first', 'middle', 'last']);
  });

  it('breaks an `order` tie by name, so the sequence does not depend on Nest', async () => {
    // Two contributors sharing an order would otherwise run in Map-insertion
    // order, which is whichever module Nest instantiated first — stable until
    // somebody reorders an imports array.
    const ran: string[] = [];
    const registry = new StagingSeedRegistry();
    registry.register(fake('zebra', 50, { ran }));
    registry.register(fake('aardvark', 50, { ran }));

    await registry.seedAll();

    expect(ran).toEqual(['aardvark', 'zebra']);
  });

  it('replaces rather than duplicates a contributor registered twice', async () => {
    const ran: string[] = [];
    const registry = new StagingSeedRegistry();
    registry.register(fake('geo', 10, { ran }));
    registry.register(fake('geo', 10, { ran }));

    await registry.seedAll();

    expect(ran).toEqual(['geo']);
  });

  it('refuses to run a contributor whose `needs` nothing published', async () => {
    const registry = new StagingSeedRegistry();
    registry.register(fake('rbac', 90, { needs: ['account'] }));

    // The failure this prevents: `ledger.get` would throw deep inside the
    // contributor, or — worse, if it used a default — insert a row with a null
    // subject and report success.
    await expect(registry.seedAll()).rejects.toThrow(UnmetSeedDependencyError);
    await expect(registry.seedAll()).rejects.toThrow(/needs "account"/u);
  });

  it('accepts a `need` the previous contributor published', async () => {
    const registry = new StagingSeedRegistry();
    registry.register(fake('identity', 50, { publishes: [['account', 'super']] }));
    registry.register(fake('rbac', 90, { needs: ['account'] }));

    const results = await registry.seedAll();

    expect(results.map((result) => result.name)).toEqual(['identity', 'rbac']);
  });

  it('stops at the first failure and carries what had already been written', async () => {
    const registry = new StagingSeedRegistry();
    const ran: string[] = [];
    registry.register(fake('geo', 10, { ran }));
    registry.register(fake('business', 70, { ran, throws: new Error('uuid syntax') }));
    registry.register(fake('rbac', 90, { ran }));

    const error = await registry.seedAll().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(StagingSeedFailedError);
    const failure = error as StagingSeedFailedError;
    expect(failure.contributor).toBe('business');
    // "It stopped at business" is only actionable next to "and geo had already
    // written these rows".
    expect(failure.completed.map((result) => result.name)).toEqual(['geo']);
    // And nothing after the failure ran, which is the point of failing fast when
    // contributors are ordered and dependent.
    expect(ran).toEqual(['geo', 'business']);
  });
});

describe('StagingSeedLedger', () => {
  it('throws rather than answering undefined for a handle nobody published', () => {
    const ledger = new StagingSeedLedger();
    // An `undefined` that reaches an INSERT becomes a null column, which is a
    // fixture that looks seeded and is not.
    expect(() => ledger.get('business', 'harbour-kitchen')).toThrow(MissingSeedHandleError);
  });

  it('re-publishing a key replaces it, so a rerun is not a duplicate', () => {
    const ledger = new StagingSeedLedger();
    ledger.put('account', 'super', 'first');
    ledger.put('account', 'super', 'second');

    expect(ledger.get('account', 'super')).toBe('second');
    expect(ledger.keysOf('account')).toEqual(['super']);
  });

  it('`has` is false for an empty kind, which is what the needs check asks', () => {
    const ledger = new StagingSeedLedger();
    expect(ledger.has('account')).toBe(false);
    ledger.put('account', 'super', 'id');
    expect(ledger.has('account')).toBe(true);
  });
});

describe('assertStagingSeedAllowed', () => {
  it('refuses a production environment with no override', () => {
    for (const value of ['prod', 'production', 'PROD', ' Production ']) {
      expect(
        () => assertStagingSeedAllowed({ JEIGER_ENV: value, STAGING_SEED_ALLOW: 'true' }),
        `"${value}" was accepted`,
      ).toThrow(StagingSeedRefusedError);
    }
    // Specifically: the override does not help, which is the property.
    expect(() =>
      assertStagingSeedAllowed({ JEIGER_ENV: 'prod', STAGING_SEED_ALLOW: 'true' }),
    ).toThrow(/no override for this one/u);
  });

  it('does not key on NODE_ENV, which is `production` in staging too', () => {
    // `global.nodeEnv` is `production` in BOTH environments — that is what puts
    // Node itself in production mode. An earlier version of this guard keyed on
    // it and would have refused the staging seed hook on every release, with a
    // failure that read as a broken seeder.
    expect(() =>
      assertStagingSeedAllowed({
        NODE_ENV: 'production',
        JEIGER_ENV: 'staging',
        STAGING_SEED_ALLOW: 'true',
      }),
    ).not.toThrow();
  });

  it('refuses anything without STAGING_SEED_ALLOW=true', () => {
    // `' true '` is deliberately NOT in this list: the guard trims, because a
    // value that picked up whitespace from a YAML block scalar is still an
    // operator stating an intention. `'TRUE'` is refused — the check is exact
    // after trimming, so a shell that upper-cased a variable does not
    // accidentally authorise a Super Admin with a derivable password.
    for (const value of [undefined, '', 'false', 'TRUE', '1', 'yes']) {
      expect(
        () =>
          assertStagingSeedAllowed({
            JEIGER_ENV: 'staging',
            ...(value === undefined ? {} : { STAGING_SEED_ALLOW: value }),
          }),
        `"${String(value)}" was accepted`,
      ).toThrow(StagingSeedRefusedError);
    }
  });

  it('allows a non-production environment that states the intention', () => {
    expect(() =>
      assertStagingSeedAllowed({ JEIGER_ENV: 'staging', STAGING_SEED_ALLOW: 'true' }),
    ).not.toThrow();
    // No `JEIGER_ENV` at all is a developer running it against their own
    // database, which this must not make impossible. In-cluster the variable is
    // always present, because the only thing that creates the Job is the
    // template that sets it.
    expect(() => assertStagingSeedAllowed({ STAGING_SEED_ALLOW: 'true' })).not.toThrow();
    expect(() =>
      assertStagingSeedAllowed({ JEIGER_ENV: 'staging', STAGING_SEED_ALLOW: ' true ' }),
    ).not.toThrow();
  });
});

describe('the derived credentials', () => {
  const secret = 'a-staging-seed-secret-long-enough';

  it('is deterministic, so a rerun reproduces the deploy gate’s credentials', () => {
    expect(stagingPasswordFor(secret, 'consumer-primary')).toBe(
      stagingPasswordFor(secret, 'consumer-primary'),
    );
  });

  it('is domain-separated per account and per secret', () => {
    expect(stagingPasswordFor(secret, 'consumer-primary')).not.toBe(
      stagingPasswordFor(secret, 'role-super_admin'),
    );
    expect(stagingPasswordFor(secret, 'consumer-primary')).not.toBe(
      stagingPasswordFor(`${secret}!`, 'consumer-primary'),
    );
  });

  it('satisfies a complexity policy whatever one is configured', () => {
    // base64url alone can legitimately produce a string with no digit in it, and
    // an upper/lower/digit/symbol rule is the obvious next policy after a length
    // one. The constant prefix makes that true by construction.
    for (const key of ['consumer-primary', 'role-super_admin', 'role-business.owner']) {
      const password = stagingPasswordFor(secret, key);
      expect(password.length).toBeGreaterThanOrEqual(20);
      expect(password).toMatch(/[A-Z]/u);
      expect(password).toMatch(/[a-z]/u);
      expect(password).toMatch(/[0-9]/u);
      expect(password).toMatch(/[^A-Za-z0-9]/u);
    }
  });

  it('refuses a missing or too-short secret, naming which', () => {
    expect(() => stagingSeedSecretFrom({})).toThrow(StagingSeedSecretError);
    expect(() => stagingSeedSecretFrom({ STAGING_SEED_SECRET: '   ' })).toThrow(/is not set/u);
    expect(() => stagingSeedSecretFrom({ STAGING_SEED_SECRET: 'short' })).toThrow(
      /only 5 characters/u,
    );
    expect(stagingSeedSecretFrom({ STAGING_SEED_SECRET: ` ${secret} ` })).toBe(secret);
  });
});

describe('seedId', () => {
  it('produces a valid uuid', () => {
    // The first run of this shipped `s0000001-…`, which PostgreSQL refused with
    // "invalid input syntax for type uuid". `s` is not a hex digit.
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
    for (const kind of ['business', 'product', 'media', 'fee'] as const) {
      expect(seedId(kind, 0), `${kind} 0`).toMatch(uuid);
      expect(seedId(kind, 11), `${kind} 11`).toMatch(uuid);
    }
  });

  it('keeps the three kinds in separate spaces, and away from the load fixture', () => {
    const ids = new Set([
      seedId('business', 3),
      seedId('product', 3),
      seedId('media', 3),
      seedId('fee', 3),
    ]);
    expect(ids.size).toBe(4);
    // `db:seed:load`'s `CLEAN=1` deletes exactly the `f0000…` space; a staging
    // account's business must not be in it.
    for (const id of ids) expect(id.startsWith('f0000')).toBe(false);
  });

  it('refuses an index that would not fit the last group', () => {
    expect(() => seedId('media', -1)).toThrow(RangeError);
    expect(() => seedId('media', 1.5)).toThrow(RangeError);
  });
});

describe('the staging seed writes no category eligibility rows', () => {
  it('because one permissive row turns the key into an allow-list', () => {
    // P41a seeded `venue.book` enabled on Venues, reasoning that without it the
    // Date Event venue flow would deny with reason `mode`. That was backwards.
    //
    // `evaluateCategoryEligibility` returns ELIGIBLE when a key has NO rules, and
    // its third documented semantic is that "where a key has any `true` rule it
    // is an allow-list" — so the single row granted nothing and instead revoked
    // venue capability from every other category, including every business a
    // person or a test creates. The P41b business e2e run found it as
    // "You do not have access to this capability."
    const empty = evaluateCategoryEligibility([], 'venue.book', [{ id: 'any-category' }]);
    expect(empty.eligible, 'an empty table must be permissive').toBe(true);

    const oneAllow = evaluateCategoryEligibility(
      [
        {
          id: 'rule-1',
          categoryId: 'venues',
          featureKey: 'venue.book',
          enabled: true,
          note: null,
          updatedBy: null,
          updatedAt: new Date().toISOString(),
        },
      ],
      'venue.book',
      [{ id: 'restaurants' }],
    );
    expect(oneAllow.eligible, 'one allow row must exclude every other category').toBe(false);

    // …and therefore the contributor must not write any.
    const source = readFileSync(
      resolve(repoRoot, 'apps/api/src/modules/taxonomy/staging-seed.contributor.ts'),
      'utf8',
    );
    expect(source.length).toBeGreaterThan(0);
    const code = source.slice(source.indexOf('@Injectable()'));
    expect(code, 'the staging seed writes a category_feature_eligibility row again').not.toContain(
      'CategoryFeatureEligibilityRow',
    );
  });
});

describe('a business-scoped route is gated by a key a business plan can carry', () => {
  /**
   * The gap this closes, found by P41b running the business Playwright suite.
   *
   * `EntitlementMatrixService` resolves a principal's plans by their `userType`,
   * and `PLAN_CATALOGUE` gives each plan one audience — so a business account can
   * only ever be granted keys whose `FEATURE_KEY_META.audience` includes
   * `business`. `@Requires('venue.book')` gated `PUT /businesses/:businessId/venue`
   * while `venue.book` was `['consumer', 'organizer']`, which made that route
   * unreachable **by construction**: `can()` denied with reason `plan` whatever an
   * administrator put in the matrix, and the dashboard said only "You do not have
   * access to this capability".
   *
   * Static, and deliberately so: the alternative is noticing it in staging a
   * second time.
   */
  it('every @Requires on a businessId-scoped route names a business-audience key', () => {
    const controllers: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = resolve(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.controller.ts')) controllers.push(full);
      }
    };
    walk(resolve(repoRoot, 'apps/api/src/modules'));
    expect(controllers.length, 'no controllers found — the sweep would be vacuous').toBeGreaterThan(
      10,
    );

    const offenders: string[] = [];
    for (const file of controllers) {
      const source = readFileSync(file, 'utf8');
      const pattern =
        /@RequiresPermission\([\s\S]{0,200}?scopeParam: 'businessId'[\s\S]{0,60}?\)\s*@Requires\('([^']+)'\)/gu;
      let match = pattern.exec(source);
      while (match !== null) {
        const key = match[1] ?? '';
        const meta = FEATURE_KEY_META[key as FeatureKey] as { audience?: readonly string[] };
        if (!meta?.audience?.includes('business')) {
          offenders.push(`${basename(file)}: ${key}`);
        }
        match = pattern.exec(source);
      }
    }

    expect(offenders, 'a business route gated by a key no business plan can carry').toEqual([]);
  });

  /**
   * The group half of the same question, which PRD §12 q216 said would come.
   *
   * > "the same class exists for `group` and `network` scopes once P42 and P27
   * > add scoped routes, and the sweep covers neither because neither exists
   * > yet"
   *
   * P42 added them, so this is that. The shape is different because the group
   * surface is: **no group route carries `@Requires` at all** — an organizer's
   * authorization over a group is a scoped *permission*, and the one capability
   * in the module (`groups.max`, on `POST /groups`) is checked before any group
   * exists to scope to.
   *
   * So there are two assertions rather than one. The first is that
   * `POST /groups` names a key an organizer plan can actually carry. The second
   * is the trap the business version caught, stated for `groupId`: if a later
   * prompt ever puts `@Requires` on a group-scoped route, it must name an
   * organizer-audience key, or the route is unreachable by construction.
   */
  it('gates POST /groups on a key an organizer plan can carry', () => {
    const source = readFileSync(
      resolve(repoRoot, 'apps/api/src/modules/group/groups.controller.ts'),
      'utf8',
    );
    const match = /@Requires\('([^']+)'\)/u.exec(source);

    const key = match?.[1] ?? '';
    expect(key, 'POST /groups lost its capability gate').toBe('groups.max');
    const meta = FEATURE_KEY_META[key as FeatureKey] as { audience?: readonly string[] };
    expect(meta?.audience, 'no organizer plan could ever grant it').toContain('organizer');
  });

  it('every @Requires on a groupId-scoped route names an organizer-audience key', () => {
    const controllers: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = resolve(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.controller.ts')) controllers.push(full);
      }
    };
    walk(resolve(repoRoot, 'apps/api/src/modules'));

    const offenders: string[] = [];
    for (const file of controllers) {
      const source = readFileSync(file, 'utf8');
      const pattern =
        /@RequiresPermission\([\s\S]{0,200}?scopeParam: 'groupId'[\s\S]{0,60}?\)\s*@Requires\('([^']+)'\)/gu;
      let match = pattern.exec(source);
      while (match !== null) {
        const key = match[1] ?? '';
        const meta = FEATURE_KEY_META[key as FeatureKey] as { audience?: readonly string[] };
        if (!meta?.audience?.includes('organizer')) {
          offenders.push(`${basename(file)}: ${key}`);
        }
        match = pattern.exec(source);
      }
    }

    // Empty today because no group route carries both — and that is the point:
    // the assertion is here so the first one that does is checked.
    expect(offenders, 'a group route gated by a key no organizer plan can carry').toEqual([]);
  });
});

describe('the contributor set (P41 · TASK-041a)', () => {
  /**
   * Every module that registers a contributor also provides it.
   *
   * The one real defect in the sibling `DataRightsRegistry` is that "a module
   * absent from `api-worker.module.ts` is a module whose rows survive an erasure,
   * silently". The seed builds `AppModule`, so the equivalent hole is narrower —
   * a contributor file that exists and is not a provider of anything. Static,
   * because booting nine modules to find out is slower and less specific.
   */
  it('is provided by the module that owns each contributor file', () => {
    const expected = [
      ['modules/geo/staging-seed.contributor.ts', 'modules/geo/geo.module.ts'],
      ['modules/taxonomy/staging-seed.contributor.ts', 'modules/taxonomy/taxonomy.module.ts'],
      ['modules/config/staging-seed.contributor.ts', 'modules/config/config.module.ts'],
      ['modules/config/rbac/staging-seed.contributor.ts', 'modules/config/config.module.ts'],
      ['modules/flags/staging-seed.contributor.ts', 'modules/flags/flags.module.ts'],
      ['modules/identity/staging-seed.contributor.ts', 'modules/identity/identity.module.ts'],
      [
        'modules/entitlement/staging-seed.contributor.ts',
        'modules/entitlement/entitlement.module.ts',
      ],
      ['modules/business/staging-seed.contributor.ts', 'modules/business/business.module.ts'],
      ['modules/content/media/staging-seed.contributor.ts', 'modules/content/content.module.ts'],
      [
        'modules/monetization/staging-seed.contributor.ts',
        'modules/monetization/monetization.module.ts',
      ],
    ] as const;

    for (const [contributor, module] of expected) {
      const source = readFileSync(resolve(repoRoot, 'apps/api/src', contributor), 'utf8');
      const className = /export class (\w+)/u.exec(source)?.[1];
      expect(className, `${contributor} exports no class`).toBeDefined();

      const moduleSource = readFileSync(resolve(repoRoot, 'apps/api/src', module), 'utf8');
      expect(
        moduleSource.includes(`${className ?? ''},`),
        `${module} does not provide ${className ?? ''}`,
      ).toBe(true);
    }
  });

  it('registers itself in `onModuleInit`, which is what puts it in the registry', () => {
    // A contributor that forgot this compiles, is constructed, and never runs —
    // and the seed reports one fewer contributor with no error anywhere.
    for (const file of [
      'modules/geo/staging-seed.contributor.ts',
      'modules/taxonomy/staging-seed.contributor.ts',
      'modules/config/staging-seed.contributor.ts',
      'modules/config/rbac/staging-seed.contributor.ts',
      'modules/flags/staging-seed.contributor.ts',
      'modules/identity/staging-seed.contributor.ts',
      'modules/entitlement/staging-seed.contributor.ts',
      'modules/business/staging-seed.contributor.ts',
      'modules/content/media/staging-seed.contributor.ts',
      'modules/monetization/staging-seed.contributor.ts',
    ]) {
      const source = readFileSync(resolve(repoRoot, 'apps/api/src', file), 'utf8');
      expect(source, `${file} never registers itself`).toMatch(
        /onModuleInit\(\): void \{\s*this\.registry\.register\(this\);/u,
      );
    }
  });
});
