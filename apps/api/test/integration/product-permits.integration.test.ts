/**
 * Permits against PostgreSQL — TASK-295 (`BIZ-12` D, PDD §8.15 D).
 *
 * Every migration applied (`applyFullSchema`), so the seed ran: sardines list
 * an FDA LTO and CPR as required, prepared food lists both as optional,
 * smartphones list NTC as optional, fresh fruit lists nothing. The store files,
 * replaces and moves a permit conditionally, reads `expires_on` as the calendar
 * day it was written (never shifted by a zone), pages the review queue across
 * both levels with names, narrows the expiry sweep to live products whose
 * required approval lapsed (not one with a renewal, not one valid through
 * today), finds the permits expiring on a day, and the CHECKs refuse an unknown
 * kind, a status nobody wrote, no proof and six; a product's certifications go
 * with it.
 */

import { randomUUID } from 'node:crypto';

import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { ProductPermitStore } from '../../src/modules/business/products/product-permit.store.js';
import { insertProductTypePermitDefaults } from '../../src/modules/business/products/seed/product-type-permit-defaults.js';
import { applyFullSchema } from './support/full-schema.js';

const PROOF = 'cccccccc-0000-4000-8000-000000000001';
const TODAY = '2026-12-13';

describe('permits', () => {
  let dataSource: DataSource;
  let store: ProductPermitStore;
  let business = '';

  async function typeId(key: string): Promise<string> {
    const rows = (await dataSource.query(`SELECT id FROM product_types WHERE key = $1`, [key])) as {
      id: string;
    }[];
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`no type ${key}`);
    return id;
  }

  async function product(status: 'draft' | 'active', type: string | null): Promise<string> {
    const rows = (await dataSource.query(
      `INSERT INTO products (business_id, slug, name, currency, status, product_type_id)
       VALUES ($1, $2, $2, 'PHP', $3, $4) RETURNING id`,
      [business, `p-${randomUUID().slice(0, 8)}`, status, type],
    )) as { id: string }[];
    return rows[0]?.id ?? '';
  }

  const write = (permitKind: 'fda_lto' | 'fda_cpr', expiresOn = '2027-06-30') => ({
    permitKind,
    number: 'FR-123456',
    expiresOn,
    proofMediaIds: [PROOF],
  });

  async function approved(
    level: 'business' | 'product',
    subject: string,
    kind: 'fda_lto' | 'fda_cpr',
    expiresOn: string,
  ): Promise<string> {
    return dataSource.transaction(async (manager) => {
      const id = await store.insert(level, subject, write(kind, expiresOn), null, manager);
      await store.transition(
        level,
        id,
        ['reviewing'],
        { status: 'approved', reviewedBy: null },
        manager,
      );
      return id;
    });
  }

  beforeAll(async () => {
    await applyFullSchema();
    dataSource = new DataSource(
      dataSourceOptionsFrom({
        DATABASE_URL: process.env['DATABASE_URL'] ?? '',
        DATABASE_POOL_MAX: 2,
        OTEL_SERVICE_NAME: 'jeiger-api-integration',
      }),
    );
    await dataSource.initialize();
    store = new ProductPermitStore(dataSource);

    const country = randomUUID();
    // A user-assigned ISO code (QM–QZ), never a real country's.
    await dataSource.query(
      `INSERT INTO locations (id, kind, name, slug, code)
       VALUES ($1, 'country', 'Permit Land', $2, 'QP')`,
      [country, `permit-land-${country.slice(0, 8)}`],
    );
    business = randomUUID();
    await dataSource.query(
      `INSERT INTO businesses (id, slug, name, status, location_id)
       VALUES ($1, $2, 'Sari-sari 295', 'published', $3)`,
      [business, `sari-sari-295-${business.slice(0, 8)}`, country],
    );
  }, 240_000);

  afterAll(async () => {
    await dataSource.query(`DELETE FROM products WHERE business_id = $1`, [business]);
    await dataSource.query(`DELETE FROM businesses WHERE id = $1`, [business]);
    await dataSource.destroy();
  });

  it('seeds which permits each type lists, and a re-run keeps an administrator’s change', async () => {
    const sardines = await typeId('canned_fish_seafood');
    expect(await store.kindsForType(sardines)).toEqual([
      { permitKind: 'fda_cpr', required: true },
      { permitKind: 'fda_lto', required: true },
    ]);
    expect(await store.kindsForType(await typeId('prepared_food'))).toEqual([
      { permitKind: 'fda_cpr', required: false },
      { permitKind: 'fda_lto', required: false },
    ]);
    expect(await store.kindsForType(await typeId('hair_care'))).toEqual([
      { permitKind: 'fda_cpn', required: true },
      { permitKind: 'fda_lto', required: true },
    ]);
    expect(await store.kindsForType(await typeId('fresh_meat'))).toEqual([
      { permitKind: 'nmis_meat', required: true },
    ]);
    expect(await store.kindsForType(await typeId('passenger_car_tires'))).toEqual([
      { permitKind: 'dti_ps_icc', required: true },
    ]);
    expect(await store.kindsForType(await typeId('smartphones'))).toEqual([
      { permitKind: 'ntc_registration', required: false },
    ]);
    for (const key of ['fresh_fruit', 'dresses', 'barber_salon_services']) {
      // oxlint-disable-next-line no-await-in-loop -- three seeded types, read in turn
      expect(await store.kindsForType(await typeId(key))).toEqual([]);
    }

    const phones = await typeId('smartphones');
    await dataSource.query(
      `UPDATE product_type_permits SET required = true WHERE product_type_id = $1`,
      [phones],
    );
    await insertProductTypePermitDefaults(dataSource.manager);
    expect(await store.kindsForType(phones)).toEqual([
      { permitKind: 'ntc_registration', required: true },
    ]);
    await dataSource.query(
      `UPDATE product_type_permits SET required = false WHERE product_type_id = $1`,
      [phones],
    );
  });

  it('files, replaces and decides a permit, reading the date as written', async () => {
    const sardine = await product('draft', await typeId('canned_fish_seafood'));
    const id = await dataSource.transaction(async (manager) =>
      store.insert('product', sardine, write('fda_cpr', '2027-01-01'), null, manager),
    );
    const filed = await store.findById('product', id);
    expect(filed).toMatchObject({
      level: 'product',
      businessId: business,
      productId: sardine,
      permitKind: 'fda_cpr',
      expiresOn: '2027-01-01',
      proofMediaIds: [PROOF],
      status: 'reviewing',
      reviewedAt: null,
    });

    await dataSource.transaction(async (manager) =>
      store.replace(
        'product',
        id,
        { ...write('fda_cpr', '2027-02-28'), number: 'FR-654321' },
        null,
        manager,
      ),
    );
    expect(await store.findById('product', id)).toMatchObject({
      number: 'FR-654321',
      expiresOn: '2027-02-28',
      status: 'reviewing',
    });

    const moved = await dataSource.transaction(async (manager) =>
      store.transition(
        'product',
        id,
        ['reviewing'],
        { status: 'rejected', note: 'Unreadable.' },
        manager,
      ),
    );
    expect(moved).toBe(true);
    const again = await dataSource.transaction(async (manager) =>
      store.transition('product', id, ['reviewing'], { status: 'approved' }, manager),
    );
    expect(again).toBe(false);
    const decided = await store.findById('product', id);
    expect(decided?.status).toBe('rejected');
    expect(decided?.note).toBe('Unreadable.');
    expect(decided?.reviewedAt).not.toBeNull();
  });

  it('pages the review queue across both levels, with names', async () => {
    const sardine = await product('draft', await typeId('canned_fish_seafood'));
    await dataSource.transaction(async (manager) => {
      await store.insert('business', business, write('fda_lto'), null, manager);
      await store.insert('product', sardine, write('fda_cpr'), null, manager);
    });
    const page = await store.queue({
      status: 'reviewing',
      businessId: business,
      limit: 50,
      offset: 0,
    });
    expect(page.total).toBeGreaterThanOrEqual(2);
    expect(page.items.every((item) => item.status === 'reviewing')).toBe(true);
    expect(
      page.items.some((item) => item.level === 'business' && item.businessName === 'Sari-sari 295'),
    ).toBe(true);
    expect(page.items.some((item) => item.level === 'product' && item.productName !== null)).toBe(
      true,
    );
    const ltoOnly = await store.queue({
      kind: 'fda_lto',
      level: 'business',
      businessId: business,
      limit: 50,
      offset: 0,
    });
    expect(
      ltoOnly.items.every((item) => item.permitKind === 'fda_lto' && item.productId === null),
    ).toBe(true);
  });

  it('narrows the sweep to live products whose required approval lapsed', async () => {
    const sardinesType = await typeId('canned_fish_seafood');
    await approved('business', business, 'fda_lto', '2027-12-31');
    const lapsed = await product('active', sardinesType);
    await approved('product', lapsed, 'fda_cpr', '2026-12-12');
    const throughToday = await product('active', sardinesType);
    await approved('product', throughToday, 'fda_cpr', TODAY);
    const renewed = await product('active', sardinesType);
    await approved('product', renewed, 'fda_cpr', '2026-06-30');
    await approved('product', renewed, 'fda_cpr', '2027-06-30');
    const draft = await product('draft', sardinesType);
    await approved('product', draft, 'fda_cpr', '2026-01-01');

    const candidates = await store.expiryCandidates(TODAY, ['fda_lto', 'mayors_permit'], 500);
    const ours = candidates
      .filter((candidate) => candidate.businessId === business)
      .map((c) => c.productId);
    expect(ours).toEqual([lapsed]);

    expect(await store.liveProductsRequiring(business, 'fda_lto')).toEqual(
      expect.arrayContaining([lapsed, throughToday, renewed]),
    );
    expect((await store.expiringOn(TODAY)).map((permit) => permit.productId)).toContain(
      throughToday,
    );
  });

  it('refuses an unknown kind, a status nobody wrote, no proof and six', async () => {
    const insert = (kind: string, status: string, proofs: string[]) =>
      dataSource.query(
        `INSERT INTO business_permits (business_id, permit_kind, number, expires_on, proof_media_ids, status)
         VALUES ($1, $2, 'X-1', '2027-01-01', $3::uuid[], $4)`,
        [business, kind, proofs, status],
      );
    await expect(insert('fda_xyz', 'reviewing', [PROOF])).rejects.toThrow(
      /business_permits_kind_check/u,
    );
    await expect(insert('fda_lto', 'pending', [PROOF])).rejects.toThrow(
      /business_permits_status_check/u,
    );
    await expect(insert('fda_lto', 'reviewing', [])).rejects.toThrow(
      /business_permits_proofs_check/u,
    );
    await expect(
      insert(
        'fda_lto',
        'reviewing',
        Array.from({ length: 6 }, () => PROOF),
      ),
    ).rejects.toThrow(/business_permits_proofs_check/u);
    await expect(insert('fda_lto', 'approved', [PROOF])).rejects.toThrow(
      /business_permits_reviewed_check/u,
    );
  });

  it('erases a product’s certifications with the product', async () => {
    const id = await product('draft', null);
    await dataSource.transaction(async (manager) =>
      store.insert('product', id, write('fda_cpr'), null, manager),
    );
    await dataSource.query(`DELETE FROM products WHERE id = $1`, [id]);
    expect(await store.forProduct(id)).toEqual([]);
    const left = (await dataSource.query(
      `SELECT count(*)::int AS n FROM product_permits WHERE product_id = $1`,
      [id],
    )) as { n: number }[];
    expect(left[0]?.n).toBe(0);
  });
});
