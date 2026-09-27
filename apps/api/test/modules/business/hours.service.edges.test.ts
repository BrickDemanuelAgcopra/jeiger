/**
 * `HoursService` — the refusals and the null-tolerant reads that
 * `hours.service.test.ts` leaves (`BIZ-1` hours, feature map §7).
 *
 * A stored interval list may be `null` and reads as "no intervals"; a
 * listing with no weekly hours reads as `{}`; malformed and overlapping
 * schedules are refused before anything is written; and a closure row that
 * vanishes between the check and the write is a 404 rather than a success.
 */

import { describe, expect, it } from 'vitest';

import { BusinessEvents } from '../../../src/modules/business/business.events.js';
import {
  HoursRejectedError,
  HoursService,
} from '../../../src/modules/business/hours/hours.service.js';
import {
  ADMIN,
  BUSINESS,
  FakeAudit,
  FakeBusinessStore,
  FakeEventBus,
  FakeLocationService,
  OWNER,
  businessRow,
  fakeDataSource,
} from './support/fakes.js';

class HoursStore extends FakeBusinessStore {
  special: unknown[] = [];
  dates: unknown[] = [];

  override async specialHoursOf(): Promise<unknown[]> {
    return this.special;
  }

  override async templateDates(): Promise<[]> {
    return this.dates as [];
  }

  async closuresOf(businessId: string): Promise<unknown[]> {
    return [...this.closures.values()].filter((row) => row.businessId === businessId);
  }
}

function build() {
  const store = new HoursStore();
  const hours = new HoursService(
    fakeDataSource(),
    store as never,
    new FakeLocationService() as never,
    new FakeAudit() as never,
    new BusinessEvents(new FakeEventBus() as never),
  );
  return { store, hours };
}

async function reason(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(HoursRejectedError);
  return (error as HoursRejectedError).reason;
}

describe('the resolved schedule', () => {
  it('reads null intervals as none, no weekly hours as {}, and an adopted template’s dates', async () => {
    const h = build();
    h.store.special = [{ date: '2026-12-25', closed: true, intervals: null, label: 'Xmas' }];
    h.store.dates = [
      { date: '2026-01-01', closed: false, intervals: null, label: null },
      {
        date: '2026-01-02',
        closed: false,
        intervals: [{ opens: '10:00', closes: '12:00' }],
        label: null,
      },
    ];
    const resolved = await h.hours.scheduleOf(
      businessRow({ hours: null, holidayTemplateId: 'tpl' } as never),
    );
    expect(resolved.schedule.weekly).toEqual({});
    expect(resolved.schedule.special).toEqual([
      { date: '2026-12-25', closed: true, intervals: [], label: 'Xmas' },
    ]);
    expect(resolved.schedule.holidays.map((row) => row.intervals.length)).toEqual([0, 1]);

    expect(await h.hours.specialHours(BUSINESS)).toEqual([
      { date: '2026-12-25', closed: true, intervals: [], label: 'Xmas' },
    ]);
  });
});

describe('weekly hours and the time zone', () => {
  it('refuses a malformed or overlapping week, and a listing that is gone', async () => {
    const h = build();
    expect(
      await reason(h.hours.setWeeklyHours(BUSINESS, { '9': 'nonsense' } as never, OWNER)),
    ).toBe('invalid_schedule');
    expect(
      await reason(
        h.hours.setWeeklyHours(
          BUSINESS,
          {
            '1': [
              { opens: '09:00', closes: '12:00' },
              { opens: '11:00', closes: '14:00' },
            ],
          },
          OWNER,
        ),
      ),
    ).toBe('overlap');
    expect(
      await reason(
        h.hours.setWeeklyHours(BUSINESS, { '1': [{ opens: '09:00', closes: '17:00' }] }, OWNER),
      ),
    ).toBe('not_found');
  });

  it('refuses an unknown zone and clears to the location’s with null', async () => {
    const h = build();
    h.store.put(businessRow({ timezone: 'Europe/Paris' }));
    expect(await reason(h.hours.setTimezone(BUSINESS, 'Mars/Base', OWNER))).toBe(
      'invalid_timezone',
    );
    await h.hours.setTimezone(BUSINESS, null, OWNER);
    expect(h.store.businesses.get(BUSINESS)?.timezone).toBeNull();
  });
});

describe('special hours', () => {
  it('refuses an invalid entry and an overlapping one', async () => {
    const h = build();
    expect(await reason(h.hours.putSpecialHours(BUSINESS, { date: 'soon' } as never, OWNER))).toBe(
      'invalid_schedule',
    );
    expect(
      await reason(
        h.hours.putSpecialHours(
          BUSINESS,
          {
            date: '2026-12-24',
            closed: false,
            intervals: [
              { opens: '09:00', closes: '12:00' },
              { opens: '10:00', closes: '11:00' },
            ],
            label: null,
          },
          OWNER,
        ),
      ),
    ).toBe('overlap');
  });
});

describe('closures', () => {
  it('lists a listing’s closures', async () => {
    const h = build();
    await h.hours.requestClosure(
      BUSINESS,
      { kind: 'temporary', startsOn: '2026-01-01', endsOn: '2026-01-05' },
      OWNER,
    );
    expect(await h.hours.closures(BUSINESS)).toHaveLength(1);
  });

  it('404s a reopen request whose closure vanished mid-write', async () => {
    const h = build();
    const closure = await h.hours.requestClosure(
      BUSINESS,
      { kind: 'temporary', startsOn: '2026-01-01', endsOn: null },
      OWNER,
    );
    await h.hours.decideClosure(closure.id, 'approved', ADMIN);
    h.store.updateClosure = async () => undefined;
    expect(await reason(h.hours.requestReopen(BUSINESS, closure.id, OWNER))).toBe('not_found');
    expect(await reason(h.hours.decideClosure(closure.id, 'reopened', ADMIN))).toBe('not_found');
  });

  it('refuses a reopen for another listing’s closure', async () => {
    const h = build();
    const closure = await h.hours.requestClosure(
      BUSINESS,
      { kind: 'temporary', startsOn: '2026-01-01', endsOn: null },
      OWNER,
    );
    expect(await reason(h.hours.requestReopen('other', closure.id, OWNER))).toBe('not_found');
  });
});
