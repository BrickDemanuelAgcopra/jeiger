/**
 * White-label brands, the parts no database is needed for (TASK-107a): the
 * ambient brand scope, the middleware's decisions and refusals, the
 * directory's cache, the refusal mapping, and that every operator route is
 * behind `permission.brand.manage` at its business.
 */

import 'reflect-metadata';

import { BRAND_HEADER } from '@jeiger/contracts';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { IS_PUBLIC_KEY } from '../../../src/common/decorators/public.decorator.js';
import { currentBrand, currentBrandScope, runInBrand } from '../../../src/common/brand-scope.js';
import {
  ADMIN_ONLY_KEY,
  PERMISSIONS_KEY,
  PERMISSION_SCOPE_KEY,
} from '../../../src/modules/config/rbac/roles.guard.js';
import type { FlagsService } from '../../../src/modules/flags/flags.service.js';
import { AdminBrandsController } from '../../../src/modules/monetization/brands/admin-brands.controller.js';
import { BrandController } from '../../../src/modules/monetization/brands/brand.controller.js';
import {
  BrandContextMiddleware,
  type BrandAwareRequest,
} from '../../../src/modules/monetization/brands/brand-context.middleware.js';
import {
  BRAND_DIRECTORY_CACHE_KEY,
  BrandDirectory,
  SNAPSHOT_TTL_SECONDS,
} from '../../../src/modules/monetization/brands/brand-directory.service.js';
import { run } from '../../../src/modules/monetization/brands/brands.http.js';
import type {
  BrandsStore,
  DirectoryRow,
} from '../../../src/modules/monetization/brands/brands.store.js';
import {
  BrandRejectedError,
  type BrandsRedis,
} from '../../../src/modules/monetization/brands/brands.types.js';
import { BusinessBrandsController } from '../../../src/modules/monetization/brands/business-brands.controller.js';

const ACME_ID = 'acacacac-0000-4000-8000-000000000001';
const ACME_OP = 'acacacac-0000-4000-8000-0000000000a1';
const ZENITH_ID = 'acacacac-0000-4000-8000-000000000002';
const ZENITH_OP = 'acacacac-0000-4000-8000-0000000000a2';

const ROWS: DirectoryRow[] = [
  {
    id: ACME_ID,
    slug: 'acme',
    name: 'Acme',
    operatorPartnerId: ACME_OP,
    hostname: 'date.acme.com',
  },
  { id: ACME_ID, slug: 'acme', name: 'Acme', operatorPartnerId: ACME_OP, hostname: 'acme.example' },
  { id: ZENITH_ID, slug: 'zenith', name: 'Zenith', operatorPartnerId: ZENITH_OP, hostname: null },
];

class FakeRedis implements BrandsRedis {
  readonly values = new Map<string, string>();
  failing = false;
  sets: { key: string; seconds: number }[] = [];
  async get(key: string): Promise<string | null> {
    if (this.failing) throw new Error('redis down');
    return this.values.get(key) ?? null;
  }
  async set(key: string, value: string, _ex: 'EX', seconds: number): Promise<'OK'> {
    if (this.failing) throw new Error('redis down');
    this.sets.push({ key, seconds });
    this.values.set(key, value);
    return 'OK';
  }
  async del(key: string): Promise<number> {
    if (this.failing) throw new Error('redis down');
    return this.values.delete(key) ? 1 : 0;
  }
}

function directoryOver(rows: DirectoryRow[] | Error, redis = new FakeRedis()) {
  const store = {
    directory: vi.fn(async () => {
      if (rows instanceof Error) throw rows;
      return rows;
    }),
  };
  return { directory: new BrandDirectory(store as unknown as BrandsStore, redis), store, redis };
}

function middlewareWith(on: boolean, rows: DirectoryRow[] | Error = ROWS) {
  const flags = { isOn: vi.fn(async () => on) } as unknown as FlagsService;
  const { directory, store } = directoryOver(rows);
  return { middleware: new BrandContextMiddleware(flags, directory), store };
}

async function through(
  middleware: BrandContextMiddleware,
  request: BrandAwareRequest,
): Promise<string | undefined> {
  let seen: string | undefined = 'next never ran';
  await middleware.use(request, {}, () => {
    seen = currentBrand();
  });
  return seen;
}

describe('the ambient brand scope', () => {
  it('is the brand inside its run, through awaits, and nothing outside', async () => {
    expect(currentBrand()).toBeUndefined();
    const inside = await runInBrand('acme', async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return currentBrand();
    });
    expect(inside).toBe('acme');
    expect(currentBrand()).toBeUndefined();
  });

  it('runs the core as no brand, even inside a brand’s run', () => {
    const nested = runInBrand('acme', () => runInBrand(null, () => currentBrand()));
    expect(nested).toBeUndefined();
  });
});

describe('BrandContextMiddleware', () => {
  it('does nothing while the switch is off — no directory read, no scope', async () => {
    const { middleware, store } = middlewareWith(false);
    const request: BrandAwareRequest = {
      hostname: 'date.acme.com',
      headers: { [BRAND_HEADER]: 'ghost' },
    };
    expect(await through(middleware, request)).toBeUndefined();
    // TASK-107b: absent, not null — nothing was resolved, so no session is bound.
    expect(request.brand).toBeUndefined();
    expect(store.directory).not.toHaveBeenCalled();
  });

  it('runs a verified host’s request as its brand, any case', async () => {
    const { middleware } = middlewareWith(true);
    const request: BrandAwareRequest = { hostname: 'Date.Acme.com', headers: {} };
    expect(await through(middleware, request)).toBe('acme');
    expect(request.brand).toEqual({
      id: ACME_ID,
      slug: 'acme',
      name: 'Acme',
      operatorPartnerId: ACME_OP,
    });
  });

  it('carries the brand’s id and operator into the scope, for the ledger and the fees (TASK-107b)', async () => {
    const { middleware } = middlewareWith(true);
    let scope: unknown;
    await middleware.use({ hostname: 'acme.example', headers: {} }, {}, () => {
      scope = currentBrandScope();
    });
    expect(scope).toEqual({ id: ACME_ID, slug: 'acme', name: 'Acme', operatorPartnerId: ACME_OP });
  });

  it('runs a header’s request as its brand off a brand host', async () => {
    const { middleware } = middlewareWith(true);
    expect(
      await through(middleware, {
        hostname: 'api.jeiger.com',
        headers: { [BRAND_HEADER]: 'zenith' },
      }),
    ).toBe('zenith');
  });

  it('is the core with neither', async () => {
    const { middleware } = middlewareWith(true);
    const request: BrandAwareRequest = { hostname: 'api.jeiger.com', headers: {} };
    expect(await through(middleware, request)).toBeUndefined();
    expect(request.brand).toBeNull();
  });

  it.each([
    [{ hostname: 'date.acme.com', headers: { [BRAND_HEADER]: 'zenith' } }, 'brand_mismatch'],
    [{ hostname: 'api.jeiger.com', headers: { [BRAND_HEADER]: 'ghost' } }, 'unknown_brand'],
    [
      { hostname: 'api.jeiger.com', headers: { [BRAND_HEADER]: ['acme', 'zenith'] } },
      'unknown_brand',
    ],
  ])('refuses %j with 400 %s and never calls next', async (request, reason) => {
    const { middleware } = middlewareWith(true);
    const next = vi.fn();
    const refused = middleware.use(request, {}, next);
    await expect(refused).rejects.toBeInstanceOf(BadRequestException);
    await expect(refused).rejects.toMatchObject({ response: { reason } });
    expect(next).not.toHaveBeenCalled();
  });

  it('answers 503 when the directory cannot be read', async () => {
    const { middleware } = middlewareWith(true, new Error('database down'));
    const next = vi.fn();
    const refused = middleware.use({ hostname: 'date.acme.com', headers: {} }, {}, next);
    await expect(refused).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(refused).rejects.toMatchObject({ response: { reason: 'brand_unavailable' } });
    expect(next).not.toHaveBeenCalled();
  });
});

describe('BrandDirectory', () => {
  it('reads PostgreSQL once and answers from the snapshot until invalidated', async () => {
    const { directory, store, redis } = directoryOver(ROWS);
    const first = await directory.snapshot();
    expect(first.brandOfHost('acme.example')).toEqual({
      id: ACME_ID,
      slug: 'acme',
      name: 'Acme',
      operatorPartnerId: ACME_OP,
    });
    expect(first.brand('zenith')).toEqual({
      id: ZENITH_ID,
      slug: 'zenith',
      name: 'Zenith',
      operatorPartnerId: ZENITH_OP,
    });
    expect(redis.sets).toEqual([{ key: BRAND_DIRECTORY_CACHE_KEY, seconds: SNAPSHOT_TTL_SECONDS }]);

    await directory.snapshot();
    expect(store.directory).toHaveBeenCalledTimes(1);
    await directory.invalidate();
    await directory.snapshot();
    expect(store.directory).toHaveBeenCalledTimes(2);
  });

  it('knows no host and no brand it was not given, inherited names included', async () => {
    const { directory } = directoryOver(ROWS);
    const snapshot = await directory.snapshot();
    expect(snapshot.brandOfHost('zenith')).toBeNull();
    expect(snapshot.brandOfHost(undefined)).toBeNull();
    expect(snapshot.brandOfHost('constructor')).toBeNull();
    expect(snapshot.brand('__proto__')).toBeNull();
    expect(snapshot.brand('toString')).toBeNull();
  });

  it('falls through to PostgreSQL when Redis is down or holds garbage', async () => {
    const redis = new FakeRedis();
    redis.values.set(BRAND_DIRECTORY_CACHE_KEY, '{not json');
    const garbled = directoryOver(ROWS, redis);
    expect((await garbled.directory.snapshot()).brand('acme')).not.toBeNull();

    const down = new FakeRedis();
    down.failing = true;
    const failing = directoryOver(ROWS, down);
    expect((await failing.directory.snapshot()).brand('acme')).not.toBeNull();
    await expect(failing.directory.invalidate()).resolves.toBeUndefined();
  });
});

describe('refusals on the wire', () => {
  it.each([
    ['not_found', NotFoundException],
    ['invalid', BadRequestException],
    ['reason_required', BadRequestException],
    ['not_operator_setting', BadRequestException],
    ['switched_off', ForbiddenException],
    ['slug_taken', ConflictException],
    ['hostname_taken', ConflictException],
    ['not_verified', ConflictException],
  ] as const)('maps %s', async (reason, type) => {
    await expect(
      run(() => Promise.reject(new BrandRejectedError(reason, 'no'))),
    ).rejects.toBeInstanceOf(type);
  });

  it('says `flag` for a switch that is off, like can()', async () => {
    await expect(
      run(() => Promise.reject(new BrandRejectedError('switched_off', 'off'))),
    ).rejects.toMatchObject({ response: { reason: 'flag' } });
  });

  it('passes an unrelated error through untouched', async () => {
    const boom = new Error('boom');
    await expect(run(() => Promise.reject(boom))).rejects.toBe(boom);
  });
});

/** A controller's route handlers: its own methods but the constructor and private helpers. */
function handlers(type: { prototype: object }): string[] {
  return Object.getOwnPropertyNames(type.prototype).filter(
    (name) => name !== 'constructor' && name !== 'operated',
  );
}

describe('who may reach a brand', () => {
  it('asks permission.brand.manage at the business on every operator route', () => {
    const names = handlers(BusinessBrandsController);
    expect(names.length).toBeGreaterThanOrEqual(11);
    for (const name of names) {
      const handler = (BusinessBrandsController.prototype as unknown as Record<string, object>)[
        name
      ];
      expect(Reflect.getMetadata(PERMISSIONS_KEY, handler as object), name).toEqual([
        'permission.brand.manage',
      ]);
      expect(Reflect.getMetadata(PERMISSION_SCOPE_KEY, handler as object), name).toBe('businessId');
    }
  });

  it('answers an operator’s revenue for its own brand only, through BRAND_REVENUE (TASK-107b)', async () => {
    const revenueOf = vi.fn(async () => []);
    const operatedBy = vi.fn(async (businessId: string, brandId: string) => {
      if (businessId !== 'b-acme' || brandId !== ACME_ID) {
        throw new BrandRejectedError('not_found', 'No such brand.');
      }
      return { id: ACME_ID };
    });
    const controller = new BusinessBrandsController(
      { operatedBy } as never,
      {} as never,
      {} as never,
      { revenueOf } as never,
      {} as never,
    );
    const window = { from: '2026-01-01T00:00:00Z', to: '2026-02-01T00:00:00Z' };
    await expect(
      controller.revenueOf({ businessId: 'b-acme', brandId: ACME_ID } as never, window as never),
    ).resolves.toEqual({ brandId: ACME_ID, ...window, items: [] });
    expect(revenueOf).toHaveBeenCalledWith(ACME_ID, {
      from: new Date(window.from),
      to: new Date(window.to),
    });
    await expect(
      controller.revenueOf({ businessId: 'b-other', brandId: ACME_ID } as never, window as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      controller.revenueOf(
        { businessId: 'b-acme', brandId: ACME_ID } as never,
        { from: window.to, to: window.from } as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(revenueOf).toHaveBeenCalledTimes(1);
  });

  it('keeps the tenant manager internal, and the storefront read public', () => {
    expect(Reflect.getMetadata(ADMIN_ONLY_KEY, AdminBrandsController)).toBe(true);
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, BrandController.prototype.presentation)).toBe(true);
  });
});
