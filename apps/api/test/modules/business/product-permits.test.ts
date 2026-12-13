/**
 * Permits — TASK-295 (`BIZ-12` D, PDD §8.15 D, PRD §12 q1500).
 *
 * What a fake store can prove: sardines are not published without an approved
 * CPR and LTO (`permit_required`, 422, nothing written), they are with both, an
 * expired CPR refuses again; filing lands `reviewing`, replaces the one under
 * review and refuses a kind at the wrong level, one the type does not list and
 * a proof that is not the business's `permit` image; an administrator's
 * decision is audited and told; the daily sweep moves a product whose CPR
 * lapsed back to draft and tells the business, and leaves one with a renewal;
 * withdrawing an approved LTO unpublishes what it stood behind; and the
 * shopper's read carries the kind and number, never a proof. The SQL is the
 * integration suite's.
 */

import { describe, expect, it } from 'vitest';
import {
  PERMIT_REQUIRED,
  type PermitKind,
  type PermitLevel,
  type PermitStatus,
  type ProductTypePermit,
} from '@jeiger/contracts';

import { PermitEnforcementService } from '../../../src/modules/business/products/permit-enforcement.service.js';
import { PermitMediaOwnerContributor } from '../../../src/modules/business/products/permit-media-owner.contributor.js';
import {
  PermitRejectedError,
  PermitRequiredError,
  ProductPermitService,
} from '../../../src/modules/business/products/product-permit.service.js';
import type {
  PermitWrite,
  StoredPermit,
} from '../../../src/modules/business/products/product-permit.store.js';
import { ProductEvents } from '../../../src/modules/business/products/product.events.js';
import { ProductService } from '../../../src/modules/business/products/product.service.js';
import {
  BUSINESS,
  FakeAudit,
  FakeEventBus,
  FakeNotifications,
  OWNER,
  businessRow,
  fakeConfig,
  fakeDataSource,
} from './support/fakes.js';
import {
  ACTOR,
  FakeCategories,
  FakeMediaLookup,
  FakeProductStore,
  productRow,
} from './support/product-fakes.js';

const NOW = new Date('2026-12-13T08:00:00Z');
const SARDINES_TYPE = 'type-sardines';
const SARDINE = 'aaaaaaaa-0000-4000-8000-000000000001';
const TUNA = 'aaaaaaaa-0000-4000-8000-000000000002';
const PROOF = 'cccccccc-0000-4000-8000-000000000001';
const FOREIGN_PROOF = 'cccccccc-0000-4000-8000-000000000002';
const PDF_PROOF = 'cccccccc-0000-4000-8000-000000000003';

const SARDINE_PERMITS: ProductTypePermit[] = [
  { permitKind: 'fda_cpr', required: true },
  { permitKind: 'fda_lto', required: true },
];

/** `ProductPermitStore`'s methods over arrays, reading products from the product fake. */
class FakePermitStore {
  readonly permits: StoredPermit[] = [];
  readonly types = new Map<string, ProductTypePermit[]>([[SARDINES_TYPE, SARDINE_PERMITS]]);
  readonly productTypes = new Map<string, string>();
  private seq = 0;

  constructor(private readonly products: FakeProductStore) {}

  seed(
    level: PermitLevel,
    subject: string,
    permitKind: PermitKind,
    status: PermitStatus,
    expiresOn = '2027-06-30',
  ): StoredPermit {
    const permit: StoredPermit = {
      id: `permit-${String((this.seq += 1))}`,
      level,
      businessId: level === 'business' ? subject : BUSINESS,
      productId: level === 'product' ? subject : null,
      permitKind,
      number: `${permitKind.toUpperCase()}-123456`,
      expiresOn,
      proofMediaIds: [PROOF],
      status,
      note: null,
      reviewedAt: status === 'approved' || status === 'rejected' ? NOW.toISOString() : null,
      createdAt: new Date(NOW.getTime() + this.seq).toISOString(),
      updatedAt: NOW.toISOString(),
      filedBy: OWNER,
    };
    this.permits.unshift(permit);
    return permit;
  }

  async kindsForType(typeId: string) {
    return this.types.get(typeId) ?? [];
  }

  async productFacts(productId: string) {
    const row = this.products.products.get(productId);
    if (row === undefined) return undefined;
    return {
      businessId: row.businessId,
      productTypeId: this.productTypes.get(productId) ?? null,
      status: row.status,
      name: row.name,
    };
  }

  /** The stored object itself, for the fake's own writes. */
  private row(level: PermitLevel, id: string) {
    return this.permits.find((permit) => permit.level === level && permit.id === id);
  }

  /** A copy, as a database read is: a later write must not change what a caller already read. */
  async findById(level: PermitLevel, id: string) {
    const permit = this.row(level, id);
    return permit === undefined ? undefined : { ...permit };
  }

  async forBusiness(businessId: string) {
    return this.permits.filter((p) => p.level === 'business' && p.businessId === businessId);
  }

  async forProduct(productId: string) {
    return this.permits.filter((p) => p.level === 'product' && p.productId === productId);
  }

  async insert(level: PermitLevel, subject: string, write: PermitWrite, filedBy: string) {
    const permit = this.seed(level, subject, write.permitKind, 'reviewing', write.expiresOn);
    Object.assign(permit, {
      number: write.number,
      proofMediaIds: [...write.proofMediaIds],
      filedBy,
    });
    return permit.id;
  }

  async replace(level: PermitLevel, id: string, write: PermitWrite) {
    const permit = this.row(level, id);
    if (permit !== undefined) {
      Object.assign(permit, {
        number: write.number,
        expiresOn: write.expiresOn,
        proofMediaIds: [...write.proofMediaIds],
      });
    }
  }

  async transition(
    level: PermitLevel,
    id: string,
    from: readonly PermitStatus[],
    to: { status: PermitStatus; note?: string | null },
  ) {
    const permit = this.row(level, id);
    if (permit === undefined || !from.includes(permit.status)) return false;
    Object.assign(permit, {
      status: to.status,
      note: to.note ?? permit.note,
      updatedAt: new Date(Date.parse(permit.updatedAt) + 1000).toISOString(),
    });
    return true;
  }

  /** Every live product with a type that lists required kinds; the service re-asks the rule. */
  async expiryCandidates() {
    return [...this.products.products.values()]
      .filter((row) => row.status === 'active' && this.productTypes.has(row.id))
      .map((row) => ({ productId: row.id, businessId: row.businessId }));
  }

  async expiringOn(day: string) {
    return this.permits.filter((p) => p.status === 'approved' && p.expiresOn === day);
  }

  async liveProductsRequiring(businessId: string, kind: PermitKind) {
    return [...this.products.products.values()]
      .filter(
        (row) =>
          row.businessId === businessId &&
          row.status === 'active' &&
          (this.types.get(this.productTypes.get(row.id) ?? '') ?? []).some(
            (entry) => entry.permitKind === kind && entry.required,
          ),
      )
      .map((row) => row.id);
  }

  async productNames(ids: readonly string[]) {
    return new Map(ids.map((id) => [id, this.products.products.get(id)?.name ?? id]));
  }
}

/** `MEDIA_EVIDENCE`: the business's `permit` image, somebody else's, and a non-image. */
class FakeEvidence {
  async describe(id: string) {
    if (id === PROOF) {
      return { id, ownerType: 'permit', ownerId: BUSINESS, kind: 'image', status: 'pending' };
    }
    if (id === FOREIGN_PROOF) {
      return {
        id,
        ownerType: 'permit',
        ownerId: 'someone-else',
        kind: 'image',
        status: 'approved',
      };
    }
    if (id === PDF_PROOF) {
      return { id, ownerType: 'permit', ownerId: BUSINESS, kind: 'video', status: 'approved' };
    }
    return null;
  }

  async reviewUrls(ids: readonly string[]) {
    return new Map(ids.map((id) => [id, `https://signed.invalid/${id}?sig=x`]));
  }
}

class FakeBusinesses {
  readonly listing = businessRow({
    id: BUSINESS,
    status: 'published',
    locationId: null,
    ownerUserId: OWNER,
  });
  async get(id: string) {
    if (id !== BUSINESS) throw new Error('No such business.');
    return this.listing;
  }
  async configContext() {
    return {};
  }
}

function build() {
  const store = new FakeProductStore();
  const permitStore = new FakePermitStore(store);
  const audit = new FakeAudit();
  const notifications = new FakeNotifications();
  const businesses = new FakeBusinesses();
  const config = fakeConfig({
    'notification.business_base_url': 'https://business.jeiger.invalid',
  });
  const permits = new ProductPermitService(
    fakeDataSource(),
    permitStore as never,
    audit as never,
    config,
    businesses as never,
    notifications as never,
    new FakeEvidence() as never,
  );
  const products = new ProductService(
    fakeDataSource(),
    store as never,
    config,
    businesses as never,
    new FakeMediaLookup() as never,
    new ProductEvents(new FakeEventBus() as never),
    audit as never,
    new FakeCategories() as never,
    undefined,
    undefined,
    permits,
  );
  const enforcement = new PermitEnforcementService(products, permits, permitStore as never, config);

  const sardine = (status: 'draft' | 'active' = 'draft', id = SARDINE) => {
    const row = store.put(productRow({ id, businessId: BUSINESS, name: '555 Sardines', status }));
    permitStore.productTypes.set(row.id, SARDINES_TYPE);
    return row;
  };

  return { store, permitStore, audit, notifications, permits, products, enforcement, sardine };
}

async function caught<T extends Error>(
  kind: new (...args: never[]) => T,
  work: () => Promise<unknown>,
): Promise<T> {
  try {
    await work();
  } catch (error) {
    if (error instanceof kind) return error;
    throw error;
  }
  throw new Error(`Expected a ${kind.name}.`);
}

const FILE: { number: string; expiresOn: string; proofMediaIds: string[] } = {
  number: 'FR-123456',
  expiresOn: '2027-06-30',
  proofMediaIds: [PROOF],
};

describe('publishing', () => {
  it('refuses sardines with no approved CPR or LTO as a 422 permit_required, and writes nothing', async () => {
    const { products, store, sardine } = build();
    sardine();

    const error = await caught(PermitRequiredError, () =>
      products.setStatus(SARDINE, 'active', ACTOR),
    );
    expect(error.getStatus()).toBe(422);
    const body = error.getResponse() as { reason: string; missing: string[]; expired: string[] };
    expect(body.reason).toBe(PERMIT_REQUIRED);
    expect(body.missing.toSorted()).toEqual(['fda_cpr', 'fda_lto']);
    expect(store.products.get(SARDINE)?.status).toBe('draft');
  });

  it('refuses while the CPR is still under review', async () => {
    const { products, permitStore, sardine } = build();
    sardine();
    permitStore.seed('business', BUSINESS, 'fda_lto', 'approved');
    permitStore.seed('product', SARDINE, 'fda_cpr', 'reviewing');

    const error = await caught(PermitRequiredError, () =>
      products.setStatus(SARDINE, 'active', ACTOR),
    );
    expect(error.blocks).toEqual({ missing: ['fda_cpr'], expired: [] });
  });

  it('publishes with an approved LTO on the business and an approved CPR on the product', async () => {
    const { products, permitStore, sardine } = build();
    sardine();
    permitStore.seed('business', BUSINESS, 'fda_lto', 'approved');
    permitStore.seed('product', SARDINE, 'fda_cpr', 'approved');

    expect((await products.setStatus(SARDINE, 'active', ACTOR)).status).toBe('active');
  });

  it('refuses again once the CPR has expired, naming it expired', async () => {
    const { products, permitStore, sardine } = build();
    sardine();
    permitStore.seed('business', BUSINESS, 'fda_lto', 'approved');
    permitStore.seed('product', SARDINE, 'fda_cpr', 'approved', '2026-01-31');

    const error = await caught(PermitRequiredError, () =>
      products.setStatus(SARDINE, 'active', ACTOR),
    );
    expect(error.blocks).toEqual({ missing: [], expired: ['fda_cpr'] });
  });

  it('asks nothing of a product whose type lists no permit', async () => {
    const { products, store } = build();
    store.put(productRow({ id: TUNA, businessId: BUSINESS, status: 'draft' }));
    expect((await products.setStatus(TUNA, 'active', ACTOR)).status).toBe('active');
  });
});

describe('filing', () => {
  it('files a product certification as reviewing, audited, with signed proof URLs', async () => {
    const { permits, audit, sardine } = build();
    sardine();

    const filed = await permits.fileForProduct(
      BUSINESS,
      SARDINE,
      { ...FILE, permitKind: 'fda_cpr' },
      ACTOR,
    );
    expect(filed.status).toBe('reviewing');
    expect(filed.level).toBe('product');
    expect(filed.proofUrls).toEqual([`https://signed.invalid/${PROOF}?sig=x`]);
    expect(audit.records.map((record) => record.action)).toEqual(['product.permit.file']);
  });

  it('replaces the one still under review rather than queueing a second', async () => {
    const { permits, permitStore, sardine } = build();
    sardine();
    const first = await permits.fileForProduct(
      BUSINESS,
      SARDINE,
      { ...FILE, permitKind: 'fda_cpr' },
      ACTOR,
    );
    const second = await permits.fileForProduct(
      BUSINESS,
      SARDINE,
      { ...FILE, permitKind: 'fda_cpr', number: 'FR-654321' },
      ACTOR,
    );
    expect(second.id).toBe(first.id);
    expect(second.number).toBe('FR-654321');
    expect(permitStore.permits.filter((p) => p.permitKind === 'fda_cpr')).toHaveLength(1);
  });

  it('refuses a kind at the wrong level, one the type does not list, and a bad proof', async () => {
    const { permits, sardine } = build();
    sardine();
    const cases: [() => Promise<unknown>, string][] = [
      [
        () => permits.fileForProduct(BUSINESS, SARDINE, { ...FILE, permitKind: 'fda_lto' }, ACTOR),
        'wrong_level',
      ],
      [
        () => permits.fileForBusiness(BUSINESS, { ...FILE, permitKind: 'fda_cpr' }, ACTOR),
        'wrong_level',
      ],
      [
        () =>
          permits.fileForProduct(BUSINESS, SARDINE, { ...FILE, permitKind: 'nmis_meat' }, ACTOR),
        'not_listed',
      ],
      [
        () =>
          permits.fileForProduct(
            BUSINESS,
            SARDINE,
            { ...FILE, permitKind: 'fda_cpr', proofMediaIds: [FOREIGN_PROOF] },
            ACTOR,
          ),
        'invalid_proof',
      ],
      [
        () =>
          permits.fileForBusiness(
            BUSINESS,
            { ...FILE, permitKind: 'fda_lto', proofMediaIds: [PDF_PROOF] },
            ACTOR,
          ),
        'invalid_proof',
      ],
      [
        () =>
          permits.fileForProduct(
            'other-business',
            SARDINE,
            { ...FILE, permitKind: 'fda_cpr' },
            ACTOR,
          ),
        'not_found',
      ],
    ];
    for (const [work, reason] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- one refusal per case, read in turn
      expect((await caught(PermitRejectedError, work)).reason).toBe(reason);
    }
  });
});

describe('review', () => {
  it('approves a permit under review, audits it and tells the owner', async () => {
    const { permits, permitStore, audit, notifications } = build();
    const lto = permitStore.seed('business', BUSINESS, 'fda_lto', 'reviewing');

    const decided = await permits.decide('business', lto.id, { status: 'approved' }, ACTOR);
    expect(decided.status).toBe('approved');
    expect(audit.records.map((record) => record.action)).toEqual(['product.permit.decide']);
    expect(notifications.triggers.map((t) => t.templateKey)).toEqual(['business.permit_approved']);
    expect(notifications.triggers[0]?.variables?.['permitLabel']).toBe('FDA LTO');
  });

  it('rejects with the reason, and refuses a second decision as decided', async () => {
    const { permits, permitStore, notifications } = build();
    const lto = permitStore.seed('business', BUSINESS, 'fda_lto', 'reviewing');

    const decided = await permits.decide(
      'business',
      lto.id,
      { status: 'rejected', note: 'The number is unreadable.' },
      ACTOR,
    );
    expect(decided.note).toBe('The number is unreadable.');
    expect(notifications.triggers.map((t) => t.templateKey)).toEqual(['business.permit_rejected']);
    const again = await caught(PermitRejectedError, () =>
      permits.decide('business', lto.id, { status: 'approved' }, ACTOR),
    );
    expect(again.reason).toBe('decided');
  });
});

describe('expiry', () => {
  it('moves live sardines whose CPR lapsed back to draft and tells the business', async () => {
    const { enforcement, permitStore, store, notifications, sardine } = build();
    sardine('active');
    permitStore.seed('business', BUSINESS, 'fda_lto', 'approved');
    permitStore.seed('product', SARDINE, 'fda_cpr', 'approved', '2026-12-12');

    const result = await enforcement.sweep(NOW);
    expect(result.unpublished).toBe(1);
    expect(store.products.get(SARDINE)?.status).toBe('draft');
    expect(notifications.triggers.map((t) => t.templateKey)).toEqual(['business.permit_expired']);
    expect(notifications.triggers[0]?.variables?.['productNames']).toBe('555 Sardines');

    // A second run is a no-op: nothing live is left to move.
    expect((await enforcement.sweep(NOW)).unpublished).toBe(0);
  });

  it('leaves a product whose CPR is valid through today, or renewed', async () => {
    const { enforcement, permitStore, store, sardine } = build();
    sardine('active');
    sardine('active', TUNA);
    permitStore.seed('business', BUSINESS, 'fda_lto', 'approved');
    permitStore.seed('product', SARDINE, 'fda_cpr', 'approved', '2026-12-13');
    permitStore.seed('product', TUNA, 'fda_cpr', 'approved', '2026-01-01');
    permitStore.seed('product', TUNA, 'fda_cpr', 'approved', '2027-12-31');

    expect((await enforcement.sweep(NOW)).unpublished).toBe(0);
    expect(store.products.get(SARDINE)?.status).toBe('active');
    expect(store.products.get(TUNA)?.status).toBe('active');
  });

  it('warns of a permit expiring in the configured number of days', async () => {
    const { enforcement, permitStore, notifications } = build();
    permitStore.seed('business', BUSINESS, 'fda_lto', 'approved', '2027-01-12');

    expect((await enforcement.sweep(NOW)).warned).toBe(1);
    expect(notifications.triggers.map((t) => t.templateKey)).toEqual(['business.permit_expiring']);
  });

  it('unpublishes at once what a withdrawn approved LTO stood behind', async () => {
    const { enforcement, permits, permitStore, store, sardine } = build();
    sardine('active');
    const lto = permitStore.seed('business', BUSINESS, 'fda_lto', 'approved');
    permitStore.seed('product', SARDINE, 'fda_cpr', 'approved');

    const before = await permits.cancel('business', BUSINESS, lto.id, ACTOR);
    expect(await enforcement.afterCancel(before, NOW)).toBe(1);
    expect(store.products.get(SARDINE)?.status).toBe('draft');
    expect(lto.status).toBe('cancelled');
  });
});

describe('what a shopper sees', () => {
  it('gives the kind, label, number and issuer of live permits — never a proof', async () => {
    const { permits, permitStore, sardine } = build();
    sardine('active');
    permitStore.seed('business', BUSINESS, 'fda_lto', 'approved');
    permitStore.seed('product', SARDINE, 'fda_cpr', 'approved');
    permitStore.seed('product', SARDINE, 'fda_cpr', 'reviewing');

    const shown = await permits.publicPermitsFor(SARDINE, NOW);
    expect(shown).toEqual([
      {
        kind: 'fda_cpr',
        label: 'FDA CPR',
        number: 'FDA_CPR-123456',
        issuer: 'Food and Drug Administration',
      },
      {
        kind: 'fda_lto',
        label: 'FDA LTO',
        number: 'FDA_LTO-123456',
        issuer: 'Food and Drug Administration',
      },
    ]);
    expect(JSON.stringify(shown)).not.toContain(PROOF);
    expect(JSON.stringify(shown)).not.toContain('signed.invalid');
  });

  it('shows nothing expired or for a type that lists no permit', async () => {
    const { permits, permitStore, store, sardine } = build();
    sardine('active');
    permitStore.seed('product', SARDINE, 'fda_cpr', 'approved', '2026-01-01');
    store.put(productRow({ id: TUNA, businessId: BUSINESS, status: 'active' }));

    expect(await permits.publicPermitsFor(SARDINE, NOW)).toEqual([]);
    expect(await permits.publicPermitsFor(TUNA, NOW)).toEqual([]);
  });
});

/** Grants as `userId → permission → business`, the shape `RbacService.can` answers. */
function contributor(grants: Record<string, Record<string, string>>) {
  const registry = { register: () => undefined };
  const rbac = {
    can: async (userId: string, permission: string, scopeId?: string) =>
      grants[userId]?.[permission] === scopeId,
  };
  return new PermitMediaOwnerContributor(registry as never, rbac as never);
}
const who = (id: string) => ({ id }) as never;

describe('the permit proof files', () => {
  it('lets the business’s editors and catalogue managers attach, and nobody else', async () => {
    const owner = contributor({
      editor: { 'permission.business.edit': BUSINESS },
      manager: { 'permission.product.manage': BUSINESS },
      reviewer: { 'permission.business.read': BUSINESS },
    });
    expect(await owner.canManage(who('editor'), BUSINESS)).toBe(true);
    expect(await owner.canManage(who('manager'), BUSINESS)).toBe(true);
    expect(await owner.canManage(who('reviewer'), BUSINESS)).toBe(false);
    expect(await owner.canManage(who('stranger'), BUSINESS)).toBe(false);
    expect(await owner.canManage(who('editor'), 'not-a-uuid')).toBe(false);
  });

  it('shows them to the business’s team and a reviewer, never to a visitor or a stranger', async () => {
    const owner = contributor({
      editor: { 'permission.business.edit': BUSINESS },
      reviewer: { 'permission.business.read': BUSINESS },
    });
    expect(await owner.isVisible(who('editor'), BUSINESS)).toBe(true);
    expect(await owner.isVisible(who('reviewer'), BUSINESS)).toBe(true);
    expect(await owner.isVisible(who('stranger'), BUSINESS)).toBe(false);
    expect(await owner.isVisible(null, BUSINESS)).toBe(false);
  });
});
