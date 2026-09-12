/**
 * `HoursService` — the storage half of the hours engine (`BIZ-1`, feature
 * map §7).
 *
 * The engine's own semantics — precedence, DST, overnight — are asserted in
 * `packages/contracts/test/business-hours.test.ts`, where they belong: they are
 * pure. What is asserted here is everything the service adds around them, and
 * each is a decision rather than plumbing:
 *
 * 1. **The zone is the listing's, then its location's, then nothing.** A shop
 *    is open by the clock on its own wall; a listing whose zone nobody knows
 *    reports `null` rather than being guessed into UTC and declared shut.
 * 2. **Only approved closures reach the engine.** That is the entire content of
 *    §7's approve step: a requested closure changes nothing.
 * 3. **Overlapping intervals are refused on write.** The engine tolerates one
 *    that predates the check — it never throws — so the refusal has to be here.
 * 4. **A closure decision is audited inside its transaction**, and `reopened`
 *    applies only to a closure that was approved.
 */

import { describe, expect, it } from 'vitest';

import { BUSINESS_AUDIT_ACTIONS } from '../../../src/modules/business/business.constants.js';
import { BusinessEvents } from '../../../src/modules/business/business.events.js';
import { HoursService } from '../../../src/modules/business/hours/hours.service.js';
import {
  ADMIN,
  BUSINESS,
  FakeAudit,
  FakeBusinessStore,
  FakeEventBus,
  FakeLocationService,
  LOCATION,
  OWNER,
  businessRow,
  fakeDataSource,
} from './support/fakes.js';

function build(locations = new FakeLocationService()) {
  const store = new FakeBusinessStore();
  const audit = new FakeAudit();
  const bus = new FakeEventBus();
  const hours = new HoursService(
    fakeDataSource(),
    store as never,
    locations as never,
    audit as never,
    new BusinessEvents(bus as never),
  );
  return { store, audit, bus, hours };
}

const NINE_TO_FIVE = { '1': [{ opens: '09:00', closes: '17:00' }] };

describe('the time zone', () => {
  it('prefers the listing’s own', async () => {
    const { hours, store } = build();
    const row = store.put(businessRow({ timezone: 'America/New_York', locationId: LOCATION }));
    expect(await hours.timezoneOf(row)).toBe('America/New_York');
  });

  it('falls back to the location’s', async () => {
    const { hours, store } = build(new FakeLocationService('GB', 'Europe/London'));
    const row = store.put(businessRow({ timezone: null, locationId: LOCATION }));
    expect(await hours.timezoneOf(row)).toBe('Europe/London');
  });

  it('answers null when nothing knows, rather than guessing UTC', async () => {
    const { hours, store } = build(new FakeLocationService('GB', null));
    const row = store.put(businessRow({ timezone: null, locationId: LOCATION }));
    expect(await hours.timezoneOf(row)).toBeNull();
  });

  it('ignores a zone the runtime does not recognise', async () => {
    const { hours, store } = build(new FakeLocationService('GB', null));
    const row = store.put(businessRow({ timezone: 'Mars/Olympus_Mons', locationId: LOCATION }));
    expect(await hours.timezoneOf(row)).toBeNull();
  });

  it('reports no open state at all when the zone is unknown', async () => {
    // Not "closed": a listing whose city has no zone yet has not told anybody
    // it is shut, and a caller renders "hours not available".
    const { hours, store } = build(new FakeLocationService('GB', null));
    const row = store.put(businessRow({ timezone: null, locationId: null, hours: NINE_TO_FIVE }));
    expect(await hours.openState(row)).toBeNull();
  });

  it('refuses a zone the runtime does not recognise on write', async () => {
    const { hours, store } = build();
    store.put(businessRow({ id: BUSINESS }));
    await expect(hours.setTimezone(BUSINESS, 'Mars/Olympus_Mons', OWNER)).rejects.toMatchObject({
      reason: 'invalid_timezone',
    });
  });
});

describe('weekly hours', () => {
  it('stores a well-formed week and announces it', async () => {
    const { hours, store, bus } = build();
    store.put(businessRow({ id: BUSINESS }));

    const saved = await hours.setWeeklyHours(BUSINESS, NINE_TO_FIVE, OWNER);
    expect(saved).toEqual(NINE_TO_FIVE);
    expect(bus.published).toContainEqual({
      name: 'business.updated',
      payload: { businessId: BUSINESS, change: 'hours' },
    });
  });

  it('refuses two intervals on one day that overlap', async () => {
    const { hours, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await expect(
      hours.setWeeklyHours(
        BUSINESS,
        {
          '1': [
            { opens: '09:00', closes: '13:00' },
            { opens: '12:00', closes: '17:00' },
          ],
        },
        OWNER,
      ),
    ).rejects.toMatchObject({ reason: 'overlap' });
  });

  it('refuses an overnight interval that runs into the same day’s morning one', async () => {
    const { hours, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await expect(
      hours.setWeeklyHours(
        BUSINESS,
        {
          '5': [
            { opens: '20:00', closes: '03:00' },
            { opens: '02:00', closes: '06:00' },
          ],
        },
        OWNER,
      ),
    ).rejects.toMatchObject({ reason: 'overlap' });
  });

  it('accepts a split shift', async () => {
    const { hours, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    const saved = await hours.setWeeklyHours(
      BUSINESS,
      {
        '1': [
          { opens: '09:00', closes: '13:00' },
          { opens: '14:00', closes: '17:00' },
        ],
      },
      OWNER,
    );
    expect(saved['1']).toHaveLength(2);
  });

  it('refuses a week that is not well formed at all', async () => {
    const { hours, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await expect(
      hours.setWeeklyHours(
        BUSINESS,
        { '1': [{ opens: '25:00', closes: '30:00' }] } as never,
        OWNER,
      ),
    ).rejects.toMatchObject({ reason: 'invalid_schedule' });
  });
});

describe('special hours', () => {
  it('refuses a closed date that also carries intervals', async () => {
    const { hours, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await expect(
      hours.putSpecialHours(
        BUSINESS,
        {
          date: '2026-12-25',
          closed: true,
          intervals: [{ opens: '10:00', closes: '14:00' }],
          label: null,
        },
        OWNER,
      ),
    ).rejects.toMatchObject({ reason: 'invalid_schedule' });
  });

  it('reports a date that was never written as not found', async () => {
    const { hours, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await expect(hours.removeSpecialHours(BUSINESS, '2026-12-25', OWNER)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('refuses to adopt a holiday template that does not exist', async () => {
    const { hours, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await expect(
      hours.setHolidayTemplate(BUSINESS, 'no-such-template', OWNER),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });
});

describe('closures', () => {
  it('lands a request at `requested`, changing nothing about being open', async () => {
    const { hours, store } = build();
    const row = store.put(
      businessRow({ id: BUSINESS, hours: NINE_TO_FIVE, timezone: 'Europe/London' }),
    );

    await hours.requestClosure(
      BUSINESS,
      { kind: 'temporary', startsOn: '2026-06-01', endsOn: '2026-06-30' },
      OWNER,
    );

    // 2026-06-01 is a Monday, 10:00 London.
    const state = await hours.openState(row, new Date('2026-06-01T09:00:00Z'));
    expect(state?.state).toBe('open');
  });

  it('takes effect once it is approved', async () => {
    const { hours, store } = build();
    const row = store.put(
      businessRow({ id: BUSINESS, hours: NINE_TO_FIVE, timezone: 'Europe/London' }),
    );

    const closure = await hours.requestClosure(
      BUSINESS,
      { kind: 'temporary', startsOn: '2026-06-01', endsOn: '2026-06-30' },
      OWNER,
    );
    await hours.decideClosure(closure.id, 'approved', ADMIN);

    const state = await hours.openState(row, new Date('2026-06-01T09:00:00Z'));
    expect(state?.state).toBe('closed_temporarily');
  });

  it('refuses a permanent closure with an end date', async () => {
    const { hours, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await expect(
      hours.requestClosure(
        BUSINESS,
        { kind: 'permanent', startsOn: '2026-06-01', endsOn: '2026-06-30' },
        OWNER,
      ),
    ).rejects.toMatchObject({ reason: 'invalid_schedule' });
  });

  it('refuses a closure that ends before it starts', async () => {
    const { hours, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    await expect(
      hours.requestClosure(
        BUSINESS,
        { kind: 'temporary', startsOn: '2026-06-30', endsOn: '2026-06-01' },
        OWNER,
      ),
    ).rejects.toMatchObject({ reason: 'invalid_schedule' });
  });

  it('audits the decision and announces the change', async () => {
    const { hours, store, audit, bus } = build();
    store.put(businessRow({ id: BUSINESS }));

    const closure = await hours.requestClosure(
      BUSINESS,
      { kind: 'temporary', startsOn: '2026-06-01', endsOn: '2026-06-30' },
      OWNER,
    );
    await hours.decideClosure(closure.id, 'approved', ADMIN);

    expect(audit.records).toContainEqual({
      action: BUSINESS_AUDIT_ACTIONS.closureDecide,
      entityId: closure.id,
      before: { status: 'requested' },
      after: { status: 'approved', businessId: BUSINESS },
    });
    expect(bus.published.map((event) => event.name)).toContain('business.updated');
  });

  it('refuses a second decision on the same request', async () => {
    const { hours, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    const closure = await hours.requestClosure(
      BUSINESS,
      { kind: 'temporary', startsOn: '2026-06-01', endsOn: null },
      OWNER,
    );
    await hours.decideClosure(closure.id, 'rejected', ADMIN);

    await expect(hours.decideClosure(closure.id, 'approved', ADMIN)).rejects.toMatchObject({
      reason: 'decided',
    });
  });

  it('reopens only a closure that was approved', async () => {
    const { hours, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    const closure = await hours.requestClosure(
      BUSINESS,
      { kind: 'temporary', startsOn: '2026-06-01', endsOn: null },
      OWNER,
    );

    await expect(hours.decideClosure(closure.id, 'reopened', ADMIN)).rejects.toMatchObject({
      reason: 'decided',
    });

    await hours.decideClosure(closure.id, 'approved', ADMIN);
    const reopened = await hours.decideClosure(closure.id, 'reopened', ADMIN);
    expect(reopened.status).toBe('reopened');
  });

  it('keeps the row after a reopening, so March is explainable in April', async () => {
    const { hours, store } = build();
    store.put(businessRow({ id: BUSINESS }));

    const closure = await hours.requestClosure(
      BUSINESS,
      { kind: 'temporary', startsOn: '2026-03-01', endsOn: '2026-03-21' },
      OWNER,
    );
    await hours.decideClosure(closure.id, 'approved', ADMIN);
    await hours.decideClosure(closure.id, 'reopened', ADMIN);

    expect(store.closures.get(closure.id)).toBeDefined();
  });
});

describe('the schedule the engine is given', () => {
  it('carries only approved closures', async () => {
    const { hours, store } = build();
    const row = store.put(businessRow({ id: BUSINESS, timezone: 'Europe/London' }));

    const requested = await hours.requestClosure(
      BUSINESS,
      { kind: 'temporary', startsOn: '2026-06-01', endsOn: null },
      OWNER,
    );
    const approved = await hours.requestClosure(
      BUSINESS,
      { kind: 'temporary', startsOn: '2026-07-01', endsOn: null },
      OWNER,
    );
    await hours.decideClosure(approved.id, 'approved', ADMIN);
    await hours.decideClosure(requested.id, 'rejected', ADMIN);

    const { schedule } = await hours.scheduleOf(row);
    expect(schedule.closures).toEqual([
      { kind: 'temporary', startsOn: '2026-07-01', endsOn: null },
    ]);
  });
});

/**
 * §7's "request … reopen", the business half (`TASK-033`).
 *
 * The property worth asserting is the one the migration argues for: asking to
 * reopen **must not reopen the shop**. The status stays `approved`, so the
 * engine keeps reporting the listing closed until an operator decides.
 */
describe('requesting a reopen', () => {
  async function approvedClosure() {
    const built = build();
    built.store.put(businessRow({ id: BUSINESS }));
    const closure = await built.hours.requestClosure(
      BUSINESS,
      { kind: 'temporary', startsOn: '2026-06-01', endsOn: '2026-06-30' },
      OWNER,
    );
    await built.hours.decideClosure(closure.id, 'approved', ADMIN);
    return { ...built, closureId: closure.id };
  }

  it('records the request and leaves the closure in force', async () => {
    const { hours, closureId } = await approvedClosure();

    const updated = await hours.requestReopen(BUSINESS, closureId, OWNER);

    expect(updated.reopenRequestedAt).toBeInstanceOf(Date);
    expect(updated.reopenRequestedBy).toBe(OWNER);
    // The shop is still shut. This is the whole point.
    expect(updated.status).toBe('approved');
  });

  it('audits it, so the activity log can say who asked', async () => {
    const { hours, audit, closureId } = await approvedClosure();
    await hours.requestReopen(BUSINESS, closureId, OWNER);

    expect(audit.records.map((record) => record.action)).toContain(
      BUSINESS_AUDIT_ACTIONS.closureReopenRequest,
    );
  });

  it('is idempotent, keeping the first timestamp', async () => {
    const { hours, closureId } = await approvedClosure();

    const first = await hours.requestReopen(BUSINESS, closureId, OWNER);
    const second = await hours.requestReopen(BUSINESS, closureId, ADMIN);

    expect(second.reopenRequestedAt).toEqual(first.reopenRequestedAt);
    expect(second.reopenRequestedBy).toBe(OWNER);
  });

  it('refuses a closure that is not in force', async () => {
    const { hours, store } = build();
    store.put(businessRow({ id: BUSINESS }));
    const closure = await hours.requestClosure(
      BUSINESS,
      { kind: 'temporary', startsOn: '2026-06-01', endsOn: null },
      OWNER,
    );

    await expect(hours.requestReopen(BUSINESS, closure.id, OWNER)).rejects.toMatchObject({
      reason: 'decided',
    });
  });

  it('refuses a closure belonging to another listing', async () => {
    const { hours, closureId } = await approvedClosure();

    await expect(
      hours.requestReopen('11111111-1111-4111-8111-111111111111', closureId, OWNER),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });
});

describe('requesting a closure', () => {
  it('writes an audit row, so the business activity log is not blank', async () => {
    const { hours, store, audit } = build();
    store.put(businessRow({ id: BUSINESS }));

    const closure = await hours.requestClosure(
      BUSINESS,
      { kind: 'permanent', startsOn: '2026-06-01', endsOn: null },
      OWNER,
    );

    expect(audit.records).toContainEqual({
      action: BUSINESS_AUDIT_ACTIONS.closureRequest,
      entityId: closure.id,
      before: null,
      after: {
        businessId: BUSINESS,
        kind: 'permanent',
        startsOn: '2026-06-01',
        endsOn: null,
        status: 'requested',
      },
    });
  });
});
