/**
 * `LaunchCatalogueRunner` (TASK-117a) over in-memory fakes of the services it
 * calls. The real services and their SQL are exercised by the live run recorded
 * in docs/tasks/completed/TASK-117a.md; here, the runner's own decisions: what it writes, that a
 * second run writes nothing, that it never touches a listing it did not make,
 * that a photo moderation held keeps its product inactive, and how it closes.
 */

import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  LAUNCH_MERCHANTS,
  MERCHANT_PHOTOS,
  launchMerchantsNamed,
  merchantPhotoPath,
  productPhotoPath,
} from '../../src/infra/launch-catalogue/launch-catalogue.data.js';
import type { FoundPhoto } from '../../src/infra/launch-catalogue/launch-catalogue.photos.js';
import { BusinessRejectedError } from '../../src/modules/business/listing/business.service.js';
import {
  LaunchCatalogueRefusedError,
  LaunchCatalogueRunner,
  ownerEmailOf,
  weeklyHoursOf,
  type LaunchCatalogueDeps,
} from '../../src/infra/launch-catalogue/launch-catalogue.runner.js';

const ACTOR = 'ops@jeiger.test';

interface Row {
  id: string;
  [key: string]: unknown;
}

/** Every write the runner makes, by service.method. */
type Writes = Record<string, number>;

const id = (): string => randomUUID();

function world(options: { held?: ReadonlySet<string>; strangerOwns?: string } = {}) {
  const media = new Map<string, { id: string; status: string; published: boolean }>();
  const writes: Writes = {};
  const wrote = (name: string): void => {
    writes[name] = (writes[name] ?? 0) + 1;
  };

  const users = new Map<string, Row>([[ACTOR, { id: 'actor', status: 'active' }]]);
  const locations: Row[] = [];
  const categories: Row[] = [];
  const businesses: Row[] = [];
  const products: Row[] = [];
  const closures: Row[] = [];
  const grants: { userId: string; role: string; scopeId: string }[] = [];
  const mediaCount = new Map<string, number>();
  let ingestedPath = '';

  if (options.strangerOwns !== undefined) {
    businesses.push({ id: id(), slug: options.strangerOwns, ownerUserId: 'a-real-merchant' });
  }

  // The real class: a fake error shaped by guesswork passed while the live run failed.
  const notFound = new BusinessRejectedError('not_found', 'No such business.');

  const deps = {
    locations: {
      list: async (filter: { kind: string; parentId: string | null }) => ({
        items: locations.filter(
          (row) => row.kind === filter.kind && row.parentId === filter.parentId,
        ),
        total: 0,
      }),
      create: async (input: Record<string, unknown>) => {
        wrote('locations.create');
        const row = { id: id(), ...input, parentId: input.parentId ?? null };
        locations.push(row);
        return row;
      },
    },
    categories: {
      list: async (filter: { kind?: string; parentId?: string | null }) =>
        categories.filter(
          (row) =>
            row.parentId === (filter.parentId ?? null) &&
            (filter.kind === undefined || row.kind === filter.kind),
        ),
      create: async (input: Record<string, unknown>) => {
        wrote('categories.create');
        const parent = categories.find((row) => row.id === input.parentId);
        const row = {
          id: id(),
          ...input,
          kind: input.kind ?? parent?.kind,
          parentId: input.parentId ?? null,
        };
        categories.push(row);
        return row;
      },
    },
    users: {
      findByEmail: async (email: string) => users.get(email) ?? null,
      create: async (input: { email: string }) => {
        wrote('users.create');
        const row = { id: id(), status: 'active', ...input };
        users.set(input.email, row);
        return row;
      },
    },
    suppression: { suppress: async () => undefined },
    rbac: {
      grantsOf: async (userId: string) => grants.filter((grant) => grant.userId === userId),
      grant: async (input: { userId: string; role: string; scopeId: string }) => {
        wrote('rbac.grant');
        grants.push(input);
        return input;
      },
    },
    businesses: {
      getByIdOrSlug: async (slug: string) => {
        const row = businesses.find((business) => business.slug === slug);
        if (row === undefined) throw notFound;
        return row;
      },
      create: async (input: { name: string; ownerUserId: string; status: string }) => {
        wrote('businesses.create');
        const row = {
          id: id(),
          ...input,
          slug: input.name.toLowerCase().replaceAll(/[^a-z0-9]+/gu, '-'),
        };
        businesses.push(row);
        return row;
      },
    },
    hours: {
      setTimezone: async () => undefined,
      setWeeklyHours: async (_: string, hours: unknown) => hours,
      closures: async (businessId: string) =>
        closures.filter((row) => row.businessId === businessId),
      requestClosure: async (businessId: string, input: Record<string, unknown>) => {
        wrote('hours.requestClosure');
        const row = { id: id(), businessId, ...input, status: 'requested' };
        closures.push(row);
        return row;
      },
      decideClosure: async (closureId: string, decision: string) => {
        wrote('hours.decideClosure');
        const row = closures.find((closure) => closure.id === closureId);
        if (row === undefined) throw new Error('no closure');
        row.status = decision;
        return row;
      },
    },
    products: {
      list: async (filter: { businessId: string }) => ({
        items: products.filter((row) => row.businessId === filter.businessId),
        total: 0,
      }),
      create: async (businessId: string, input: Record<string, unknown>) => {
        wrote('products.create');
        const row = { id: id(), businessId, ...input, status: 'draft' };
        products.push(row);
        return row;
      },
      update: async (productId: string, patch: Record<string, unknown>) => {
        wrote(`products.update.${Object.keys(patch).join(',')}`);
        const row = products.find((product) => product.id === productId);
        if (row === undefined) throw new Error('no product');
        Object.assign(row, patch);
        return row;
      },
      setStatus: async (productId: string, status: string) => {
        wrote('products.setStatus');
        const row = products.find((product) => product.id === productId);
        if (row === undefined) throw new Error('no product');
        row.status = status;
        return row;
      },
    },
    media: {
      ingest: async (_: unknown, request: { ownerType: string; ownerId: string }) => {
        wrote('media.ingest');
        const key = `${request.ownerType}:${request.ownerId}`;
        mediaCount.set(key, (mediaCount.get(key) ?? 0) + 1);
        const held = options.held?.has(ingestedPath) === true;
        const row = { id: id(), status: held ? 'pending' : 'approved', published: !held };
        media.set(row.id, row);
        return row;
      },
      requireManageable: async (_: unknown, mediaId: string) => {
        const row = media.get(mediaId);
        if (row === undefined) throw new Error('no media');
        return row;
      },
    },
    mediaLookup: {
      countFor: async (ownerType: string, ownerId: string) =>
        mediaCount.get(`${ownerType}:${ownerId}`) ?? 0,
    },
  };

  const runner = new LaunchCatalogueRunner(deps as unknown as LaunchCatalogueDeps, () => undefined);
  // The runner copies each photo before uploading; point every photo at this file.
  const photos: FoundPhoto[] = LAUNCH_MERCHANTS.flatMap((merchant) => [
    ...MERCHANT_PHOTOS.map((photo) => merchantPhotoPath(merchant, photo)),
    ...merchant.products.map((product) => productPhotoPath(merchant, product)),
  ]).map((path) => ({
    path,
    ratio: '1:1',
    file: import.meta.filename,
    width: 1,
    height: 1,
    bytes: 1,
  }));

  // Which photo is being uploaded, for `held`: the fake ingest cannot see the path.
  const original = deps.media.ingest;
  let order = 0;
  deps.media.ingest = async (...args) => {
    const merchantPaths = LAUNCH_MERCHANTS.flatMap((merchant) => [
      ...MERCHANT_PHOTOS.map((photo) => merchantPhotoPath(merchant, photo)),
      ...merchant.products.map((product) => productPhotoPath(merchant, product)),
    ]);
    ingestedPath = merchantPaths[order] ?? '';
    order += 1;
    return original(...args);
  };

  return { runner, photos, writes, businesses, products, closures, grants, users, categories };
}

describe('seed', () => {
  it('writes the city, both category trees, fourteen owners, listings, grants, 75 photos and 47 active products', async () => {
    const w = world();

    expect(await w.runner.seed(w.photos, ACTOR)).toEqual([]);

    expect(w.writes).toEqual({
      'locations.create': 2,
      // 7 roots + 18 children (Drinks since TASK-257b) = 25, once for listings and once for products.
      'categories.create': 50,
      'users.create': 14,
      'businesses.create': 14,
      'rbac.grant': 14,
      'media.ingest': 75,
      'products.create': 47,
      'products.update.images': 47,
      'products.setStatus': 47,
    });
    expect(
      w.products.every((product) => product.status === 'active' && product.currency === 'USD'),
    ).toBe(true);
    expect(w.businesses.every((business) => business.status === 'published')).toBe(true);
    expect(w.grants.every((grant) => grant.role === 'business.owner')).toBe(true);
  });

  // TASK-249: a later batch seeded on its own, with only its photos at hand.
  it('seeds only the merchants it is given, and leaves the rest untouched', async () => {
    const w = world();
    const only = launchMerchantsNamed('ironpost-hoops,brasswick-hall');
    const theirs = w.photos.filter((photo) =>
      only.some((merchant) => photo.path.includes(`/${merchant.slug}--`)),
    );

    expect(await w.runner.seed(theirs, ACTOR, only)).toEqual([]);

    expect(w.writes['users.create']).toBe(2);
    expect(w.writes['businesses.create']).toBe(2);
    expect(w.writes['media.ingest']).toBe(4 + 6);
    expect(w.writes['products.create']).toBe(6);
  });

  it('writes nothing the second time', async () => {
    const w = world();
    await w.runner.seed(w.photos, ACTOR);
    const first = { ...w.writes };

    await w.runner.seed(w.photos, ACTOR);

    expect(w.writes).toEqual(first);
  });

  it('refuses a listing slug somebody else already owns, before touching it', async () => {
    const w = world({ strangerOwns: 'larkspur-rye-bakehouse' });

    await expect(w.runner.seed(w.photos, ACTOR)).rejects.toThrow(/belongs to somebody else/u);
    expect(w.businesses).toHaveLength(1);
    expect(w.writes['rbac.grant']).toBeUndefined();
  });

  it('refuses before writing anything when a photo is missing', async () => {
    const w = world();

    await expect(w.runner.seed(w.photos.slice(1), ACTOR)).rejects.toThrow(
      LaunchCatalogueRefusedError,
    );
    expect(w.writes).toEqual({});
  });

  it('refuses an operator address with no active account', async () => {
    const w = world();

    await expect(w.runner.seed(w.photos, 'nobody@jeiger.test')).rejects.toThrow(
      /No active account/u,
    );
    expect(w.writes).toEqual({});
  });

  it('leaves a product inactive when moderation held its photo, and reports the photo', async () => {
    const first = LAUNCH_MERCHANTS[0];
    const product = first?.products[0];
    if (first === undefined || product === undefined) throw new Error('empty catalogue');
    const held = productPhotoPath(first, product);
    const w = world({ held: new Set([held]) });

    expect(await w.runner.seed(w.photos, ACTOR)).toEqual([held]);
    expect(w.products.filter((row) => row.status === 'active')).toHaveLength(46);

    // A re-run finds the product's photo and asks its state again: still held,
    // so the product stays inactive (prod review of PR #93, nit 5).
    expect(await w.runner.seed(w.photos, ACTOR)).toEqual([held]);
    expect(w.products.filter((row) => row.status === 'active')).toHaveLength(46);
  });

  it('creates owners with no credential, on the suppressed launch-catalogue domain', async () => {
    const w = world();
    await w.runner.seed(w.photos, ACTOR);

    const owners = [...w.users.keys()].filter((email) => email !== ACTOR);
    expect(owners.toSorted()).toEqual(LAUNCH_MERCHANTS.map(ownerEmailOf).toSorted());
    expect(owners.every((email) => email.endsWith('@launch-catalogue.jeiger.com'))).toBe(true);
  });
});

describe('close', () => {
  it('asks and approves a permanent closure for every listing and discontinues every product, once', async () => {
    const w = world();
    await w.runner.seed(w.photos, ACTOR);

    await w.runner.close('2027-01-15', ACTOR);
    await w.runner.close('2027-01-15', ACTOR);

    // One closure per listing (fourteen since TASK-249), however many there are.
    expect(w.writes['hours.requestClosure']).toBe(LAUNCH_MERCHANTS.length);
    expect(w.writes['hours.decideClosure']).toBe(LAUNCH_MERCHANTS.length);
    expect(w.writes['products.update.stockStatus']).toBe(47);
    expect(
      w.closures.every(
        (row) =>
          row.kind === 'permanent' &&
          row.status === 'approved' &&
          row.startsOn === '2027-01-15' &&
          row.endsOn === null,
      ),
    ).toBe(true);
    expect(w.products.every((product) => product.stockStatus === 'discontinued')).toBe(true);
  });

  it('refuses a date that is not YYYY-MM-DD', async () => {
    const w = world();
    await expect(w.runner.close('15/01/2027', ACTOR)).rejects.toThrow(/YYYY-MM-DD/u);
  });
});

describe('weeklyHoursOf', () => {
  it('keys ISO weekdays by the hours engine’s Sunday-is-zero days', () => {
    expect(
      weeklyHoursOf({
        hours: [
          { days: [1, 7], opens: '09:00', closes: '17:00' },
          { days: [7], opens: '18:00', closes: '22:00' },
        ],
      }),
    ).toEqual({
      '1': [{ opens: '09:00', closes: '17:00' }],
      '0': [
        { opens: '09:00', closes: '17:00' },
        { opens: '18:00', closes: '22:00' },
      ],
    });
  });
});
