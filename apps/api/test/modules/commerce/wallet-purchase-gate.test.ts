/**
 * TASK-210 · `PAY-2` (PRD §12 q1336, q1337): buying a consumables pack is
 * gated, and nothing else about the wallet is.
 *
 * `POST /me/wallet/purchases` carries `@Requires('wallet.purchase')`, and the
 * `consumables` flag — off by default and HELD by both phase scripts — is the only flag
 * gating that capability. Run through the real `RequiresGuard` and the real
 * `EntitlementResolver`, with a flags fake that answers from the catalogue's
 * own `flagsGating`:
 *
 *  - flag off (the default record) → 403 `flag`, and the purchase service is
 *    never asked;
 *  - flag on, no plan cell → 403 `plan`;
 *  - flag on and granted → the purchase goes through;
 *  - `GET /me/wallet` and `GET /me/wallet/skus` answer with the flag off.
 */

import { readFileSync } from 'node:fs';

import { VersioningType, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FLAG_DEFAULT_RECORD, flagsGating, type FeatureKey, type FlagKey } from '@jeiger/contracts';

import { AllExceptionsFilter } from '../../../src/common/filters/all-exceptions.filter.js';
import { EntitlementInterceptor } from '../../../src/modules/entitlement/can/entitlement.interceptor.js';
import { EntitlementResolver } from '../../../src/modules/entitlement/can/entitlement-resolver.service.js';
import {
  REQUIRES_KEY,
  RequiresGuard,
} from '../../../src/modules/entitlement/can/requires.guard.js';
import { ConsumableCatalogService } from '../../../src/modules/commerce/wallet/consumable-catalog.service.js';
import { ConsumablePurchaseService } from '../../../src/modules/commerce/wallet/consumable-purchase.service.js';
import { MeWalletController } from '../../../src/modules/commerce/wallet/me-wallet.controller.js';
import { WalletService } from '../../../src/modules/commerce/wallet/wallet.service.js';
import { evaluateFlag } from '../../../src/modules/flags/flag-evaluator.js';
import {
  FakeGeo,
  FakeMatrix,
  FakeModes,
  FakeQuotas,
  FakeRbac,
  StepLog,
} from '../entitlement/support/fakes.js';
import { ALICE } from './support/commerce-fakes.js';

const KEY: FeatureKey = 'wallet.purchase';

/** `FlagsService.allowsFeature` answered from the catalogue: every flag gating the key must be on. */
class CatalogueFlags {
  readonly on = new Set<FlagKey>();

  async allowsFeature(featureKey: FeatureKey): Promise<boolean> {
    return flagsGating(featureKey).every((flag) => this.on.has(flag));
  }
}

let app: INestApplication;
let server: Parameters<typeof request>[0];
let flags: CatalogueFlags;
let matrix: FakeMatrix;
let purchase: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  const log = new StepLog();
  flags = new CatalogueFlags();
  matrix = new FakeMatrix(log);
  matrix.resolution = { granted: false, limit: null, period: null, planIds: [] };
  const resolver = new EntitlementResolver(
    flags as never,
    new FakeGeo(log) as never,
    new FakeModes(log) as never,
    matrix as never,
    new FakeRbac(log) as never,
    new FakeQuotas(log) as never,
  );
  purchase = vi.fn(async () => ({ purchaseId: 'p-1', status: 'pending' }));

  const moduleRef = await Test.createTestingModule({
    controllers: [MeWalletController],
    providers: [
      RequiresGuard,
      EntitlementInterceptor,
      { provide: EntitlementResolver, useValue: resolver },
      { provide: WalletService, useValue: { view: async () => ({ kinds: [] }) } },
      { provide: ConsumableCatalogService, useValue: { pricedFor: async () => [] } },
      { provide: ConsumablePurchaseService, useValue: { purchase } },
    ],
  }).compile();

  app = moduleRef.createNestApplication();
  app.useGlobalFilters(new AllExceptionsFilter());
  // What the global JwtAuthGuard leaves on the request.
  app.use((req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { id: ALICE, userType: 'consumer', roles: [] };
    next();
  });
  app.setGlobalPrefix('/api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  await app.init();
  server = app.getHttpServer() as Parameters<typeof request>[0];
});

afterEach(async () => {
  await app.close();
});

/** The feature key a handler's `@Requires()` names, or `undefined`. */
function gate(handler: 'purchase' | 'view' | 'skus'): unknown {
  return Reflect.getMetadata(REQUIRES_KEY, MeWalletController.prototype[handler]) as unknown;
}

function buy() {
  return request(server)
    .post('/api/v1/me/wallet/purchases')
    .set('Idempotency-Key', 'k-1')
    .send({ sku: 'pack-5' });
}

describe('the catalogue', () => {
  it('gates wallet.purchase with exactly the consumables flag, off by default', () => {
    expect(flagsGating(KEY)).toEqual(['consumables']);
    expect(evaluateFlag('consumables', FLAG_DEFAULT_RECORD, {})).toBe(false);
  });

  it('holds consumables in both phase scripts, so no rollout turns it on', () => {
    for (const script of ['phase4-flags.sh', 'phase5-flags.sh']) {
      const text = readFileSync(
        new URL(`../../../../../infra/release/${script}`, import.meta.url),
        'utf8',
      );
      const held = /^readonly HELD=\(([^)]*)\)/mu.exec(text)?.[1] ?? '';
      expect(held.split(/\s+/u), script).toContain('consumables');
      expect(text.match(/\bconsumables\b/gu), script).toHaveLength(1);
    }
  });

  it('gates the purchase and nothing else on the controller', () => {
    expect(gate('purchase')).toEqual(KEY);
    expect(gate('view')).toBeUndefined();
    expect(gate('skus')).toBeUndefined();
  });
});

describe('POST /me/wallet/purchases', () => {
  it('refuses with reason flag while consumables is off, and never reaches the purchase', async () => {
    matrix.resolution = { granted: true, limit: null, period: null, planIds: ['plan-1'] };
    const response = await buy();
    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ code: 'forbidden', details: { reason: 'flag' } });
    expect(purchase).not.toHaveBeenCalled();
  });

  it('refuses with reason plan when the flag is on but no plan grants it', async () => {
    flags.on.add('consumables');
    const response = await buy();
    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ code: 'forbidden', details: { reason: 'plan' } });
    expect(purchase).not.toHaveBeenCalled();
  });

  it('buys when the flag is on and the capability is granted', async () => {
    flags.on.add('consumables');
    matrix.resolution = { granted: true, limit: null, period: null, planIds: ['plan-1'] };
    const response = await buy();
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(purchase).toHaveBeenCalledTimes(1);
    expect(purchase).toHaveBeenCalledWith(
      expect.objectContaining({ userId: ALICE, idempotencyKey: 'consumable:k-1' }),
    );
  });
});

describe('reading the wallet stays open', () => {
  it('answers GET /me/wallet and GET /me/wallet/skus with consumables off', async () => {
    expect((await request(server).get('/api/v1/me/wallet')).status).toBe(200);
    expect((await request(server).get('/api/v1/me/wallet/skus')).status).toBe(200);
  });
});
