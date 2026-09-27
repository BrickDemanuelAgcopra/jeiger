/**
 * `BusinessStore` — the row → domain mapping and the branches around its SQL.
 *
 * The statements run against a real PostgreSQL in `business.integration.test.ts`;
 * this file asserts what a canned row can show: that a missing pin reads as
 * `null` rather than `{0, 0}`, that an empty batch never reaches the database,
 * that every optional filter narrows only when it is given, and that a `findOne`
 * miss is `undefined` rather than `null` (the service layer tests for that).
 */

import { describe, expect, it } from 'vitest';

import { BusinessStore } from '../../../src/modules/business/business.store.js';
import { BUSINESS, OWNER, businessRow } from './support/fakes.js';
import { recordingManager, type RecordingOptions } from './support/recording-manager.js';

function store(options: RecordingOptions = {}) {
  const harness = recordingManager(options);
  return { ...harness, store: new BusinessStore(harness.dataSource) };
}

const stepsOf = (calls: readonly { method: string }[]) => calls.map((call) => call.method);

describe('reading one listing', () => {
  it('answers undefined for a miss and the row for a hit, by id and by slug', async () => {
    const miss = store();
    expect(await miss.store.findById(BUSINESS)).toBeUndefined();
    expect(await miss.store.findBySlug('joes-bakery')).toBeUndefined();

    const row = businessRow();
    const hit = store({ answers: { findOne: row } });
    expect(await hit.store.findById(BUSINESS, hit.manager)).toBe(row);
    expect(await hit.store.findBySlug('joes-bakery')).toBe(row);
    expect(hit.callsOf('findOne', 'BusinessRow')[1]?.args[0]).toEqual({
      where: { slug: 'joes-bakery' },
    });
  });

  it('reads the pin as numbers, and a row without one as null', async () => {
    const pinned = store({ query: [[{ lat: '51.5', lon: '-0.12' }]] });
    expect(await pinned.store.coordinatesOf(BUSINESS)).toEqual({
      latitude: 51.5,
      longitude: -0.12,
    });

    const unpinned = store({ query: [[{ lat: null, lon: null }]] });
    expect(await unpinned.store.coordinatesOf(BUSINESS)).toBeNull();

    const halfPinned = store({ query: [[{ lat: 1, lon: null }]] });
    expect(await halfPinned.store.coordinatesOf(BUSINESS)).toBeNull();

    const absent = store({ query: [[]] });
    expect(await absent.store.coordinatesOf(BUSINESS)).toBeNull();
  });
});

describe('batch reads for the indexer', () => {
  it('never reaches the database for an empty batch', async () => {
    const h = store();
    expect((await h.store.findManyWithPins([])).size).toBe(0);
    expect(await h.store.categoriesForMany([])).toEqual([]);
    expect(await h.store.attributesForMany([])).toEqual([]);
    expect(h.calls).toEqual([]);
  });

  it('keys each row by id and gives a row with no pin row a null pin', async () => {
    const first = businessRow();
    const second = businessRow({ id: 'second' });
    const h = store({
      answers: { find: [first, second] },
      query: [[{ id: BUSINESS, lat: 2, lon: 3 }]],
    });

    const map = await h.store.findManyWithPins([BUSINESS, 'second']);

    expect(map.get(BUSINESS)).toEqual({ row: first, coordinates: { latitude: 2, longitude: 3 } });
    expect(map.get('second')).toEqual({ row: second, coordinates: null });
  });

  it('reads categories and attributes for a batch in a total order', async () => {
    const h = store({ answers: { find: (options: unknown) => [options] } });

    const categories = await h.store.categoriesForMany([BUSINESS]);
    const attributes = await h.store.attributesForMany([BUSINESS]);

    expect((categories[0] as unknown as { order: unknown }).order).toEqual({
      isPrimary: 'DESC',
      categoryId: 'ASC',
    });
    expect((attributes[0] as unknown as { order: unknown }).order).toEqual({ attributeId: 'ASC' });
  });

  it('walks ids from the start, and after a cursor', async () => {
    const h = store({ answers: { getRawMany: [{ id: 'a' }, { id: 'b' }] } });

    expect(await h.store.scanIds(null, 2)).toEqual(['a', 'b']);
    expect(await h.store.scanIds('a', 2)).toEqual(['a', 'b']);

    const wheres = h.callsOf('where').map((call) => call.args[0]);
    expect(wheres).toEqual(['1 = 1', 'business.id > :after']);
  });

  it('narrows the public page only by what was asked', async () => {
    const bare = store({ answers: { getRawMany: [{ id: 'x' }] } });
    expect(await bare.store.publicPage({ after: null, limit: 5 })).toEqual(['x']);
    expect(bare.callsOf('andWhere')).toHaveLength(0);

    const narrow = store();
    await narrow.store.publicPage({
      after: 'x',
      limit: 5,
      categoryId: 'cat',
      locationId: 'loc',
    });
    expect(narrow.callsOf('andWhere').map((call) => call.args[1])).toEqual([
      { after: 'x' },
      { locationId: 'loc' },
      { categoryId: 'cat' },
    ]);
  });
});

describe('writing a listing', () => {
  it('says a slug is taken only when a row came back, and binds a missing exception as null', async () => {
    const taken = store({ query: [[{ id: BUSINESS }]] });
    expect(await taken.store.slugTaken('joes')).toBe(true);
    expect(taken.callsOf('query')[0]?.args[1]).toEqual(['joes', null]);

    const free = store({ query: [[]] });
    expect(await free.store.slugTaken('joes', BUSINESS)).toBe(false);
    expect(free.callsOf('query')[0]?.args[1]).toEqual(['joes', BUSINESS]);
  });

  it('writes the pin only when there is one', async () => {
    const h = store({
      answers: { save: (row: unknown) => ({ ...(row as object), id: BUSINESS }) },
    });

    await h.store.insert({ slug: 's', name: 'n' }, null);
    expect(h.callsOf('query')).toHaveLength(0);

    await h.store.insert({ slug: 's', name: 'n' }, { latitude: 1, longitude: 2 });
    // Longitude first: ST_MakePoint(x, y).
    expect(h.callsOf('query')[0]?.args[1]).toEqual([BUSINESS, 2, 1]);
  });

  it('clears a pin with its own statement', async () => {
    const h = store();
    await h.store.setCoordinates(BUSINESS, null, h.manager);
    expect(h.callsOf('query')[0]?.args[1]).toEqual([BUSINESS]);
  });

  it('skips the update for an empty patch but always re-reads', async () => {
    const h = store();
    await h.store.update(BUSINESS, {});
    expect(h.callsOf('update')).toHaveLength(0);
    expect(h.callsOf('findOne')).toHaveLength(1);

    await h.store.update(BUSINESS, { name: 'New' });
    expect(h.callsOf('update')[0]?.args).toEqual([{ id: BUSINESS }, { name: 'New' }]);
  });

  it('adds a condition per filter, and none without them', async () => {
    const bare = store({ answers: { getManyAndCount: [[businessRow()], 1] } });
    const page = await bare.store.list({ limit: 10, offset: 0 });
    expect(page.total).toBe(1);
    expect(bare.callsOf('andWhere')).toHaveLength(0);

    const all = store();
    await all.store.list({
      status: 'published',
      ownerUserId: OWNER,
      locationId: 'loc',
      venueCapable: true,
      claimed: true,
      query: 'bak',
      categoryId: 'cat',
      limit: 10,
      offset: 0,
    });
    const conditions = all.callsOf('andWhere').map((call) => call.args[0]);
    expect(conditions).toHaveLength(7);
    expect(conditions).toContain('b.claimed_at IS NOT NULL');
    expect(
      all.callsOf('andWhere').find((call) => call.args[0] === 'b.name ILIKE :pattern')?.args[1],
    ).toEqual({ pattern: '%bak%' });

    const unclaimed = store();
    await unclaimed.store.list({ claimed: false, limit: 1, offset: 0 });
    expect(unclaimed.callsOf('andWhere')[0]?.args[0]).toBe('b.claimed_at IS NULL');
  });
});

describe('duplicate candidates and venues', () => {
  it('binds an absent pin as nulls and maps each candidate', async () => {
    const h = store({
      query: [[{ id: 'd', name: 'Dup', phone: '+44', lat: 1, lon: 2 }]],
    });

    const rows = await h.store.duplicateCandidates(
      { name: 'Dup', coordinates: null, phone: null },
      100,
      5,
    );

    expect(rows).toEqual([
      { id: 'd', name: 'Dup', phone: '+44', coordinates: { latitude: 1, longitude: 2 } },
    ]);
    expect(h.callsOf('query')[0]?.args[1]).toEqual(['Dup', null, null, null, 100, 5]);
  });

  it('binds a pin longitude-first', async () => {
    const h = store();
    await h.store.duplicateCandidates(
      { name: 'Dup', coordinates: { latitude: 10, longitude: 20 }, phone: '+1' },
      50,
      3,
    );
    expect(h.callsOf('query')[0]?.args[1]).toEqual(['Dup', '+1', 20, 10, 50, 3]);
  });

  const venueRow = {
    id: 'v',
    slug: 'venue',
    name: 'Venue',
    lat: 1,
    lon: 2,
    distance_m: '120.5',
    venue_capacity: 40,
    venue_pricing_json: { min: 1 },
    venue_availability_json: null,
    timezone: 'Europe/London',
    location_id: 'loc',
    price_level: 2,
    created_at: new Date('2026-01-01T00:00:00Z'),
    claimed_at: null,
    verified_at: null,
    license_verified_at: null,
    category_ids: ['cat'],
  };

  it('maps a venue row, turning a numeric distance into a number', async () => {
    const h = store({ query: [[venueRow]] });

    const [hit] = await h.store.searchVenues({
      text: 'ven',
      center: { latitude: 1, longitude: 2 },
      radiusM: 500,
      minCapacity: 10,
      categoryId: 'cat',
      ids: ['v'],
      limit: 10,
      offset: 0,
    });

    expect(hit).toMatchObject({
      id: 'v',
      coordinates: { latitude: 1, longitude: 2 },
      distanceM: 120.5,
      venueCapacity: 40,
      categoryIds: ['cat'],
      timezone: 'Europe/London',
      locationId: 'loc',
    });
    expect(h.callsOf('query')[0]?.args[1]).toEqual([2, 1, 'ven', 10, 500, 'cat', 10, 0, ['v']]);
  });

  it('binds every omitted criterion as null, and reads a missing distance and categories', async () => {
    const h = store({ query: [[{ ...venueRow, distance_m: null, category_ids: null }]] });

    const [hit] = await h.store.searchVenues({ limit: 5, offset: 10 });

    expect(hit?.distanceM).toBeNull();
    expect(hit?.categoryIds).toEqual([]);
    expect(h.callsOf('query')[0]?.args[1]).toEqual([
      null,
      null,
      null,
      null,
      null,
      null,
      5,
      10,
      null,
    ]);
  });
});

describe('categories and attributes', () => {
  it('lists category ids in the presenter order', async () => {
    const h = store({
      answers: {
        find: [
          { categoryId: 'a', isPrimary: true },
          { categoryId: 'b', isPrimary: false },
        ],
      },
    });
    expect(await h.store.categoryIdsOf(BUSINESS)).toEqual(['a', 'b']);
    expect(await h.store.categoriesOf(BUSINESS)).toHaveLength(2);
  });

  it('replaces categories wholesale, and inserts nothing for an empty set', async () => {
    const h = store();
    await h.store.setCategories(BUSINESS, []);
    expect(stepsOf(h.calls)).toEqual(['delete']);

    await h.store.setCategories(BUSINESS, [{ categoryId: 'a', isPrimary: true }]);
    expect(h.callsOf('insert')[0]?.args[0]).toEqual([
      { businessId: BUSINESS, categoryId: 'a', isPrimary: true },
    ]);
  });

  it('upserts an answer as JSON and reports whether a delete matched', async () => {
    const h = store({ answers: { delete: { affected: 0 }, count: 4 } });

    await h.store.putAttribute(BUSINESS, 'attr', { yes: true });
    expect(h.callsOf('query')[0]?.args[1]).toEqual([BUSINESS, 'attr', '{"yes":true}']);
    expect(await h.store.deleteAttribute(BUSINESS, 'attr')).toBe(false);
    expect(await h.store.countAttributes(BUSINESS)).toBe(4);
    expect(await h.store.attributesOf(BUSINESS)).toEqual([]);

    const matched = store({ answers: { delete: { affected: 1 } } });
    expect(await matched.store.deleteAttribute(BUSINESS, 'attr')).toBe(true);
    const unknown = store({ answers: { delete: {} } });
    expect(await unknown.store.deleteAttribute(BUSINESS, 'attr')).toBe(false);
  });
});

describe('hours, closures and templates', () => {
  it('upserts special hours on the (business, date) key', async () => {
    const h = store();
    await h.store.putSpecialHours(BUSINESS, {
      date: '2026-12-25',
      closed: true,
      intervals: [],
      label: 'Christmas',
    });
    expect(h.callsOf('upsert')[0]?.args).toEqual([
      { businessId: BUSINESS, date: '2026-12-25', closed: true, intervals: [], label: 'Christmas' },
      ['businessId', 'date'],
    ]);
    expect(await h.store.specialHoursOf(BUSINESS)).toEqual([]);
    expect(await h.store.deleteSpecialHours(BUSINESS, '2026-12-25')).toBe(true);
    const none = store({ answers: { delete: { affected: 0 } } });
    expect(await none.store.deleteSpecialHours(BUSINESS, '2026-12-25')).toBe(false);
  });

  it('projects approved closures to what the hours engine reads', async () => {
    const h = store({
      answers: {
        find: [{ kind: 'temporary', startsOn: '2026-01-01', endsOn: '2026-01-02', extra: 1 }],
      },
    });
    expect(await h.store.approvedClosuresOf(BUSINESS)).toEqual([
      { kind: 'temporary', startsOn: '2026-01-01', endsOn: '2026-01-02' },
    ]);
    expect(h.callsOf('find')[0]?.args[0]).toMatchObject({
      where: { businessId: BUSINESS, status: 'approved' },
    });
  });

  it('reads, writes and pages closures', async () => {
    const closure = { id: 'c' };
    const h = store({ answers: { findOne: closure, findAndCount: [[closure], 1] } });

    expect(await h.store.closuresOf(BUSINESS)).toEqual([]);
    expect(await h.store.findClosure('c')).toBe(closure);
    expect(await h.store.insertClosure({ businessId: BUSINESS, kind: 'temporary' })).toEqual({
      businessId: BUSINESS,
      kind: 'temporary',
    });
    expect(await h.store.updateClosure('c', { status: 'approved' })).toBe(closure);

    expect(await h.store.listClosures(undefined, 10, 0)).toEqual({ items: [closure], total: 1 });
    expect(h.callsOf('findAndCount')[0]?.args[0]).not.toHaveProperty('where');
    await h.store.listClosures('pending', 10, 0);
    expect(h.callsOf('findAndCount')[1]?.args[0]).toMatchObject({ where: { status: 'pending' } });

    const miss = store();
    expect(await miss.store.findClosure('c')).toBeUndefined();
  });

  it('reads, writes and deletes holiday templates', async () => {
    const template = { id: 't', key: 'uk' };
    const h = store({ answers: { findOne: template } });

    expect(await h.store.findTemplate('t')).toBe(template);
    expect(await h.store.findTemplateByKey('uk')).toBe(template);
    expect(await h.store.listTemplates()).toEqual([]);
    expect(await h.store.insertTemplate({ key: 'uk', name: 'UK' })).toEqual({
      key: 'uk',
      name: 'UK',
    });
    expect(await h.store.updateTemplate('t', { name: 'UK+' })).toBe(template);
    expect(await h.store.deleteTemplate('t')).toBe(true);
    expect(await h.store.templateDates('t')).toEqual([]);

    const miss = store({ answers: { delete: { affected: 0 } } });
    expect(await miss.store.findTemplate('t')).toBeUndefined();
    expect(await miss.store.findTemplateByKey('uk')).toBeUndefined();
    expect(await miss.store.deleteTemplate('t')).toBe(false);
  });

  it('replaces a template calendar as a set', async () => {
    const h = store();
    await h.store.setTemplateDates('t', []);
    expect(h.callsOf('insert')).toHaveLength(0);

    await h.store.setTemplateDates('t', [
      {
        date: '2026-01-01',
        closed: false,
        intervals: [{ opens: '10:00', closes: '12:00' }],
        label: null,
      },
    ]);
    expect(h.callsOf('insert')[0]?.args[0]).toEqual([
      {
        templateId: 't',
        date: '2026-01-01',
        closed: false,
        intervals: [{ opens: '10:00', closes: '12:00' }],
        label: null,
      },
    ]);
  });
});

describe('submissions, reports and verifications', () => {
  it('reads and writes submissions', async () => {
    const row = { id: 's' };
    const h = store({ answers: { findOne: row, getManyAndCount: [[row], 1], count: 2 } });

    expect(await h.store.findSubmission('s')).toBe(row);
    expect(await h.store.findSubmissionByTokenHash('hash')).toBe(row);
    expect(await h.store.insertSubmission({ kind: 'claim', payload: {} })).toEqual({
      kind: 'claim',
      payload: {},
    });
    expect(await h.store.updateSubmission('s', { status: 'approved' })).toBe(row);
    expect(await h.store.hasOpenSubmission(BUSINESS, ['claim'])).toBe(true);

    const miss = store();
    expect(await miss.store.findSubmission('s')).toBeUndefined();
    expect(await miss.store.findSubmissionByTokenHash('hash')).toBeUndefined();
    expect(await miss.store.hasOpenSubmission(BUSINESS, ['claim'])).toBe(false);
  });

  it('narrows the submission queue by each given filter', async () => {
    const bare = store();
    expect(await bare.store.listSubmissions({ limit: 5, offset: 0 })).toEqual({
      items: [],
      total: 0,
    });
    expect(bare.callsOf('andWhere')).toHaveLength(0);

    const all = store();
    await all.store.listSubmissions({
      status: 'pending',
      kind: 'claim',
      submittedBy: OWNER,
      businessId: BUSINESS,
      limit: 5,
      offset: 0,
    });
    expect(all.callsOf('andWhere').map((call) => call.args[1])).toEqual([
      { status: 'pending' },
      { kind: 'claim' },
      { submittedBy: OWNER },
      { businessId: BUSINESS },
    ]);
  });

  it('reads, writes and pages reports', async () => {
    const row = { id: 'r' };
    const h = store({ answers: { findOne: row } });
    expect(await h.store.findReport('r')).toBe(row);
    expect(
      await h.store.insertReport({ businessId: BUSINESS, kind: 'duplicate', payload: {} }),
    ).toMatchObject({ businessId: BUSINESS });
    expect(await h.store.updateReport('r', { status: 'dismissed' })).toBe(row);

    await h.store.listReports({ limit: 5, offset: 0 });
    expect(h.callsOf('andWhere')).toHaveLength(0);
    await h.store.listReports({
      status: 'open',
      kind: 'duplicate',
      businessId: BUSINESS,
      limit: 5,
      offset: 0,
    });
    expect(h.callsOf('andWhere')).toHaveLength(3);

    const miss = store();
    expect(await miss.store.findReport('r')).toBeUndefined();
  });

  it('counts reports from the text aggregate, and zero when nothing came back', async () => {
    const counted = store({ query: [[{ count: '3' }]] });
    expect(await counted.store.countReportsBy(OWNER, new Date(0))).toBe(3);
    const empty = store({ query: [[]] });
    expect(await empty.store.countReportsBy(OWNER, new Date(0))).toBe(0);
  });

  it('reads, writes, pages and expires verifications', async () => {
    const row = { id: 'v' };
    const h = store({
      answers: { findOne: row },
      query: [[{ id: 'v1' }, { id: 'v2' }]],
    });
    expect(await h.store.findVerification('v')).toBe(row);
    expect(
      await h.store.insertVerification({
        subjectType: 'business',
        subjectId: BUSINESS,
        kind: 'business',
      }),
    ).toMatchObject({ subjectId: BUSINESS });
    expect(await h.store.updateVerification('v', { status: 'approved' })).toBe(row);
    expect(await h.store.verificationsFor('business', BUSINESS)).toEqual([]);

    await h.store.listVerifications({ limit: 5, offset: 0 });
    expect(h.callsOf('andWhere')).toHaveLength(0);
    await h.store.listVerifications({ status: 'pending', kind: 'license', limit: 5, offset: 0 });
    expect(h.callsOf('andWhere')).toHaveLength(2);

    expect(await h.store.expireVerifications(new Date(0))).toEqual(['v1', 'v2']);

    const miss = store();
    expect(await miss.store.findVerification('v')).toBeUndefined();
  });
});

describe('activity and data rights', () => {
  it('bounds the activity key set by the default ceiling', async () => {
    const refs = [{ entityType: 'product', entityId: 'p' }];
    const h = store({ query: [refs] });
    expect(await h.store.activityEntityIds(BUSINESS)).toBe(refs);
    expect(h.callsOf('query')[0]?.args[1]).toEqual([BUSINESS, 1_000]);
  });

  it('reads what one account owns, filed and reported', async () => {
    const h = store();
    expect(await h.store.businessesOwnedBy(OWNER)).toEqual([]);
    expect(await h.store.submissionsBy(OWNER)).toEqual([]);
    expect(await h.store.reportsBy(OWNER)).toEqual([]);
    expect(h.callsOf('find').map((call) => call.entity)).toEqual([
      'BusinessRow',
      'BusinessSubmissionRow',
      'BusinessReportRow',
    ]);
  });

  it('unclaims before it deletes the personal rows, all bound to the account', async () => {
    const h = store();
    await h.store.eraseUser(OWNER);
    expect(h.sql).toHaveLength(4);
    expect(h.sql[0]).toContain('owner_user_id = NULL');
    expect(h.callsOf('query').every((call) => (call.args[1] as unknown[])[0] === OWNER)).toBe(true);
  });
});
