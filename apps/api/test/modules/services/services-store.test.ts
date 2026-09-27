/**
 * `ServicesStore` — the branches a database cannot show.
 *
 * The SQL runs against PostgreSQL + PostGIS in the integration suite. Here:
 * the short circuits for empty inputs, the optional `where` keys, the
 * coercion of driver values (a `count` as text, a distance in metres), and the
 * "already held" answer of an `ON CONFLICT DO NOTHING` insert.
 */

import { describe, expect, it } from 'vitest';

import { ServicesStore } from '../../../src/modules/services/services.store.js';

import { fakeDb } from '../rsvp/support/fake-db.js';

const USER = '22222222-2222-4222-8222-222222222222';
const BUSINESS = '33333333-3333-4333-8333-333333333333';
const NOW = new Date('2026-09-01T12:00:00Z');
const PAGE = { limit: 10, offset: 0 };
const HERE = { latitude: 52.5, longitude: 13.4 };

describe('ServicesStore', () => {
  it('locks name their scope', async () => {
    const db = fakeDb();
    const store = new ServicesStore(db.dataSource);
    await store.lockUser(USER, db.manager);
    await store.lockCalendar(BUSINESS, db.manager);
    expect(db.queryParams(0)).toEqual([`services:user:${USER}`]);
    expect(db.queryParams(1)).toEqual([`services:calendar:${BUSINESS}`]);
    expect(await store.transaction(async () => 7)).toBe(7);
  });

  it('empty id lists never reach the database', async () => {
    const db = fakeDb();
    const store = new ServicesStore(db.dataSource);
    expect(await store.questionnairesFor([])).toEqual([]);
    expect((await store.settingsFor([])).size).toBe(0);
    expect((await store.coordinatesOf([])).size).toBe(0);
    expect((await store.leadCounts([])).size).toBe(0);
    expect((await store.projectsFor([])).size).toBe(0);
    expect((await store.quotesFor([])).size).toBe(0);
    expect(
      await store.nearbyJobs({
        businessId: BUSINESS,
        origin: HERE,
        radiusKm: 5,
        categoryIds: [],
        maxNearbyLeads: 3,
        now: NOW,
        page: PAGE,
      }),
    ).toEqual([]);
    expect(db.calls).toHaveLength(0);
  });

  it('batched reads key their rows', async () => {
    const db = fakeDb();
    const store = new ServicesStore(db.dataSource);
    db.queue(
      'findBy',
      [{ categoryId: 'c' }],
      [{ businessId: 'b1' }],
      [{ id: 'p1' }],
      [{ leadId: 'l1' }],
    );
    expect(await store.questionnairesFor(['c'])).toEqual([{ categoryId: 'c' }]);
    expect([...(await store.settingsFor(['b1'])).keys()]).toEqual(['b1']);
    expect([...(await store.projectsFor(['p1', 'p1'])).keys()]).toEqual(['p1']);
    expect([...(await store.quotesFor(['l1'])).keys()]).toEqual(['l1']);

    db.queue('query', [{ id: 'p1', lat: '52.5', lon: 13.4 }], [{ project_id: 'p1', count: '3' }]);
    expect((await store.coordinatesOf(['p1'])).get('p1')).toEqual(HERE);
    expect((await store.leadCounts(['p1'])).get('p1')).toBe(3);
  });

  it('single reads and locks', async () => {
    const db = fakeDb();
    const store = new ServicesStore(db.dataSource);
    expect(await store.questionnaireFor('c')).toBeNull();
    expect(await store.settingsOf(BUSINESS, db.manager)).toBeNull();
    expect(await store.findProject('p')).toBeNull();
    expect(await store.findLead('l')).toBeNull();
    expect(await store.quoteOf('l')).toBeNull();
    expect(await store.findAppointment('a')).toBeNull();
    expect(await store.leadByConversation('c')).toBeNull();
    await store.lockProject('p', db.manager);
    await store.lockLead('l', db.manager);
    await store.lockAppointment('a', db.manager);
    const locks = db
      .callsOf('findOne')
      .map((c) => (c.args[0] as { lock: { mode: string } }).lock.mode);
    expect(locks).toEqual(['pessimistic_write', 'pessimistic_write', 'pessimistic_write']);
    await store.listQuestionnaires();
    await store.leadsOfProject('p');
    await store.updatesOf('p');
    expect(db.callsOf('find')).toHaveLength(3);
  });

  it('upserting writes re-read the row by the returned id', async () => {
    const db = fakeDb();
    const store = new ServicesStore(db.dataSource);
    db.queue('query', [{ id: 'q1' }], [{ id: 'p1' }], [{ id: 'quote1' }]);
    db.queue(
      'findOneByOrFail',
      { id: 'q1' },
      { id: 'p1' },
      { id: 'quote1' },
      { businessId: BUSINESS },
    );
    expect(
      await store.putQuestionnaire(
        { categoryId: 'c', questions: [], active: true, updatedBy: null },
        db.manager,
      ),
    ).toEqual({ id: 'q1' });
    expect(db.queryParams(0)[1]).toBe('[]');

    expect(
      await store.insertProject(
        {
          userId: USER,
          categoryId: 'c',
          categoryPath: ['c'],
          title: 'Fix sink',
          description: 'drip',
          answers: { a: 'b' },
          questions: [],
          questionnaireVersion: 1,
          timing: 'flexible',
          desiredDate: null,
          budgetMinMinor: null,
          budgetMaxMinor: null,
          budgetCurrency: null,
          locationLabel: 'Mitte',
          photoMediaIds: [],
          nearbyOptIn: true,
          coordinates: HERE,
        },
        db.manager,
      ),
    ).toEqual({ id: 'p1' });
    // Longitude before latitude: ST_MakePoint(x, y).
    expect(db.queryParams(1).slice(14, 16)).toEqual([13.4, 52.5]);

    expect(
      await store.putQuote(
        {
          leadId: 'l',
          businessId: BUSINESS,
          priceType: 'fixed',
          amountMinor: '1000',
          maxAmountMinor: null,
          currency: 'EUR',
          earliestStart: null,
          availabilityNote: null,
          message: 'Two coats.',
          validUntil: NOW,
          createdBy: USER,
        },
        db.manager,
      ),
    ).toEqual({ id: 'quote1' });

    expect(
      await store.putSettings({
        businessId: BUSINESS,
        acceptingLeads: true,
        nearbyJobs: false,
        appointmentMode: 'off',
        bookingUrl: null,
        slotMinutes: null,
        windows: {},
        updatedBy: USER,
      }),
    ).toEqual({ businessId: BUSINESS });
  });

  it('empty patches write nothing', async () => {
    const db = fakeDb();
    const store = new ServicesStore(db.dataSource);
    await store.updateProject('p', {});
    await store.updateLead('l', {});
    expect(db.callsOf('update')).toHaveLength(0);
    await store.updateProject('p', { status: 'open' }, db.manager);
    await store.updateLead('l', { status: 'viewed' }, db.manager);
    await store.updateAppointment('a', { status: 'confirmed' }, db.manager);
    expect(db.callsOf('update')).toHaveLength(3);
    await store.setProjectLocation('p', HERE, db.manager);
    expect(db.queryParams(0)).toEqual(['p', 13.4, 52.5]);
  });

  it('pages pass a status only when one was asked for', async () => {
    const db = fakeDb();
    const store = new ServicesStore(db.dataSource);
    await store.projectsOf(USER, PAGE);
    await store.projectsOf(USER, PAGE, 'open');
    await store.leadsOfBusiness(BUSINESS, {}, PAGE);
    await store.leadsOfBusiness(BUSINESS, { status: 'new' }, PAGE);
    await store.appointmentsOfBusiness(BUSINESS, {}, PAGE);
    await store.appointmentsOfBusiness(BUSINESS, { status: 'requested' }, PAGE);
    db.queue('findAndCount', [[{ id: 'x' }], 1]);
    expect(await store.appointmentsOfUser(USER, PAGE)).toEqual({ items: [{ id: 'x' }], total: 1 });
    const wheres = db
      .callsOf('findAndCount')
      .map((c) => Object.keys((c.args[0] as { where: object }).where).length);
    expect(wheres).toEqual([1, 2, 1, 2, 1, 2, 1]);
  });

  it('admin pages build their where from the filters given', async () => {
    const db = fakeDb();
    const store = new ServicesStore(db.dataSource);
    await store.adminProjects({}, PAGE);
    await store.adminProjects({ status: 'open', categoryId: 'c' }, PAGE);
    await store.adminLeads({}, PAGE);
    await store.adminLeads({ status: 'new', businessId: BUSINESS }, PAGE);
    await store.adminAppointments({}, PAGE);
    await store.adminAppointments({ status: 'confirmed', businessId: BUSINESS }, PAGE);
    const wheres = db
      .callsOf('findAndCount')
      .map((c) => (c.args[0] as { where: Record<string, unknown> }).where);
    expect(wheres).toEqual([
      {},
      { status: 'open', categoryId: 'c' },
      {},
      { status: 'new', businessId: BUSINESS },
      {},
      { status: 'confirmed', businessId: BUSINESS },
    ]);
  });

  it('counts coerce text and default to zero', async () => {
    const db = fakeDb();
    const store = new ServicesStore(db.dataSource);
    expect(await store.countSentSince(USER, NOW, db.manager)).toBe(0);
    db.queue('query', [{ count: '4' }]);
    expect(await store.countSentSince(USER, NOW, db.manager)).toBe(4);
    db.queue('countBy', 2);
    expect(await store.countLive(USER, db.manager)).toBe(2);
    db.queue('query', [{ id: 'a' }, { id: 'b' }]);
    expect(await store.dueForExpiry(NOW, 5)).toEqual(['a', 'b']);
  });

  it('nearbyJobs rounds metres to a tenth of a km and drops a vanished project', async () => {
    const db = fakeDb();
    const store = new ServicesStore(db.dataSource);
    const input = {
      businessId: BUSINESS,
      origin: HERE,
      radiusKm: 5,
      categoryIds: ['c'],
      maxNearbyLeads: 3,
      now: NOW,
      page: PAGE,
    };
    expect(await store.nearbyJobs(input)).toEqual([]);
    expect(db.queryParams(0)[3]).toBe(5000);

    db.queue('query', [
      { id: 'p1', distance_m: '1234', nearby_leads: '2' },
      { id: 'gone', distance_m: 10, nearby_leads: 0 },
    ]);
    db.queue('findBy', [{ id: 'p1' }]);
    expect(await store.nearbyJobs(input)).toEqual([
      { project: { id: 'p1' }, distanceKm: 1.2, nearbyLeads: 2 },
    ]);
  });

  it('withinRadius is true only for a literal true', async () => {
    const db = fakeDb();
    const store = new ServicesStore(db.dataSource);
    expect(await store.withinRadius('p', HERE, 2, db.manager)).toBe(false);
    db.queue('query', [{ within: true }], [{ within: false }]);
    expect(await store.withinRadius('p', HERE, 2, db.manager)).toBe(true);
    expect(await store.withinRadius('p', HERE, 2, db.manager)).toBe(false);
  });

  it('insertLead answers null when the business already holds one', async () => {
    const db = fakeDb();
    const store = new ServicesStore(db.dataSource);
    const input = {
      projectId: 'p',
      businessId: BUSINESS,
      source: 'direct' as const,
      deliveredAt: NOW,
    };
    expect(await store.insertLead(input, db.manager)).toBeNull();
    db.queue('query', [{ id: 'l1' }]);
    db.queue('findOneByOrFail', { id: 'l1' });
    expect(await store.insertLead(input, db.manager)).toEqual({ id: 'l1' });
  });

  it('leadsPageOfBusiness adds the id and cursor only when given', async () => {
    const db = fakeDb();
    const store = new ServicesStore(db.dataSource);
    await store.leadsPageOfBusiness(BUSINESS, { after: null, limit: 5 });
    expect(db.callsOf('qb.andWhere')).toHaveLength(0);
    db.queue('getMany', [{ id: 'l' }]);
    expect(await store.leadsPageOfBusiness(BUSINESS, { after: 'a', limit: 5, id: 'l' })).toEqual([
      { id: 'l' },
    ]);
    expect(db.callsOf('qb.andWhere')).toHaveLength(2);
  });

  it('markFirstResponse reports whether this call set it', async () => {
    const db = fakeDb();
    const store = new ServicesStore(db.dataSource);
    expect(await store.markFirstResponse('l', NOW, 'quote')).toBe(false);
    db.queue('query', [{ id: 'l' }]);
    expect(await store.markFirstResponse('l', NOW, 'message', db.manager)).toBe(true);
  });

  it('metricsLeads and holdingBetween map dates', async () => {
    const db = fakeDb();
    const store = new ServicesStore(db.dataSource);
    db.queue(
      'query',
      [
        { delivered_at: '2026-09-01T12:00:00Z', first_response_at: null },
        { delivered_at: NOW, first_response_at: '2026-09-01T13:00:00Z' },
      ],
      [{ starts_at: '2026-09-01T12:00:00Z', ends_at: '2026-09-01T13:00:00Z' }],
    );
    expect(await store.metricsLeads(BUSINESS, NOW)).toEqual([
      { deliveredAt: NOW, firstResponseAt: null },
      { deliveredAt: NOW, firstResponseAt: new Date('2026-09-01T13:00:00Z') },
    ]);
    expect(await store.holdingBetween(BUSINESS, NOW, NOW)).toEqual([
      { start: NOW, end: new Date('2026-09-01T13:00:00Z') },
    ]);
  });

  it('inserts save a new row; an appointment starts requested', async () => {
    const db = fakeDb();
    const store = new ServicesStore(db.dataSource);
    const update = await store.insertUpdate('p', 'Done', db.manager);
    expect(update).toMatchObject({ projectId: 'p', body: 'Done' });
    const appointment = await store.insertAppointment(
      { businessId: BUSINESS, userId: USER, leadId: null, startsAt: NOW, endsAt: NOW, note: null },
      db.manager,
    );
    expect(appointment.status).toBe('requested');
  });

  it('erasure sums affected rows', async () => {
    const db = fakeDb();
    const store = new ServicesStore(db.dataSource);
    expect(await store.deleteProjectsOf(USER)).toBe(0);
    db.queue('delete', { affected: 3 });
    expect(await store.deleteProjectsOf(USER)).toBe(3);
    expect(await store.detachAppointmentsOf(USER)).toBe(0);
    db.queue('update', { affected: 2 });
    expect(await store.detachAppointmentsOf(USER)).toBe(2);
    db.queue(
      'update',
      { affected: 1 },
      { affected: undefined },
      { affected: 2 },
      { affected: 1 },
      { affected: 1 },
    );
    expect(await store.detachActor(USER)).toBe(5);
  });
});
