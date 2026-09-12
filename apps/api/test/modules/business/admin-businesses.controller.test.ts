/**
 * `/admin/businesses` — the controller's own decisions (`BIZ-1`, `BIZ-7`).
 *
 * The router sweep proves the guards; `business.service.test.ts` proves the
 * moderation rules. Between them sits a layer that is easy to get wrong and
 * invisible when it is:
 *
 * 1. **Seven optional filters, each absent rather than `undefined`.** §40's
 *    All/Pending/Claimed views are this one query with different fields set, and
 *    `q` is renamed to `query` on the way down — a rename nothing else would
 *    catch, because both spellings type-check against a partial.
 * 2. **`closures` is declared before `:businessId`.** `path-to-regexp` matches
 *    in declaration order, so the opposite order reads "closures" as a listing
 *    id and answers §7's approval queue with a 400 about uuid format.
 * 3. **Which queue a report is in is derived, not stored.** A submitter who
 *    could pick `queue` would pick the shorter one.
 * 4. **`resolution` defaults to `null`, not to absent.** It is a column.
 * 5. **`translate()` maps three error types by reason** — `not_found` to 404,
 *    `decided` to 409, and everything else, across seventeen reasons, to 400.
 * 6. **`GET :businessId` drops the `row` key** it merges the aggregate over,
 *    which is the difference between an admin payload and one carrying a nested
 *    copy of the entity it was built from.
 */

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../../../src/modules/identity/identity.types.js';

import { AdminBusinessesController } from '../../../src/modules/business/admin-businesses.controller.js';
import { HoursRejectedError } from '../../../src/modules/business/hours/hours.service.js';
import { BusinessRejectedError } from '../../../src/modules/business/listing/business.service.js';
import { ReportRejectedError } from '../../../src/modules/business/reports/business-report.service.js';

/** The operator taking every action below. A `Principal`, because the
 *  assertions read `ACTOR.id` — what `as never` would make unreadable. */
const ACTOR = { id: 'a0000000-0000-4000-8000-00000000000a' } as unknown as Principal;

/** Construct the controller with only the collaborators a test needs. */
const controllerWith = (parts: {
  businesses?: Record<string, unknown>;
  store?: Record<string, unknown>;
  hours?: Record<string, unknown>;
  reports?: Record<string, unknown>;
}): AdminBusinessesController =>
  new AdminBusinessesController(
    (parts.businesses ?? {}) as never,
    (parts.store ?? {}) as never,
    (parts.hours ?? {}) as never,
    (parts.reports ?? {}) as never,
  );

const reportRow = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'r1',
  businessId: 'b1',
  kind: 'suggested_edit',
  reporterUserId: null,
  status: 'open',
  payload: { name: 'Caffè Luna' },
  resolution: null,
  caseId: null,
  decidedAt: null,
  createdAt: new Date('2026-05-06T07:08:09.000Z'),
  ...over,
});

describe('route ordering', () => {
  it('declares /closures and /reports before /:businessId', () => {
    const handlers = AdminBusinessesController.prototype as unknown as Record<string, object>;
    const pathOf = (handler: string): string =>
      Reflect.getMetadata(PATH_METADATA, handlers[handler] as object) as string;

    const order = [
      'closures',
      'decideClosure',
      'listReports',
      'applyEdit',
      'resolveReport',
      'list',
      'get',
    ];
    const paths = order.map((handler) => pathOf(handler));

    expect(paths.indexOf('closures')).toBeLessThan(paths.indexOf(':businessId'));
    expect(paths.indexOf('reports')).toBeLessThan(paths.indexOf(':businessId'));
  });
});

describe('the listing list', () => {
  it('defaults the page and sends no filter the caller omitted', async () => {
    const calls: unknown[] = [];
    const controller = controllerWith({
      store: {
        list: async (query: unknown) => {
          calls.push(query);
          return { items: [], total: 0 };
        },
      },
    });

    await controller.list({} as never);

    expect(calls[0]).toEqual({ limit: 20, offset: 0 });
  });

  it('passes all seven filters, renaming `q` to `query`', async () => {
    const calls: unknown[] = [];
    const controller = controllerWith({
      store: {
        list: async (query: unknown) => {
          calls.push(query);
          return { items: [{ id: 'b1' }], total: 1 };
        },
      },
    });

    const page = await controller.list({
      status: 'published',
      ownerUserId: 'u1',
      locationId: 'l1',
      categoryId: 'c1',
      venueCapable: true,
      claimed: false,
      q: 'luna',
      limit: 3,
      offset: 9,
    } as never);

    expect(calls[0]).toEqual({
      status: 'published',
      ownerUserId: 'u1',
      locationId: 'l1',
      categoryId: 'c1',
      venueCapable: true,
      claimed: false,
      query: 'luna',
      limit: 3,
      offset: 9,
    });
    expect(page).toEqual({ items: [{ id: 'b1' }], total: 1 });
  });

  it('passes `venueCapable: false` and `claimed: false` rather than dropping them', async () => {
    // `?? {}` on a boolean filter is the classic bug: `false` is the *interesting*
    // value here — §40's "unclaimed" view is exactly `claimed: false`.
    const calls: unknown[] = [];
    const controller = controllerWith({
      store: {
        list: async (query: unknown) => {
          calls.push(query);
          return { items: [], total: 0 };
        },
      },
    });

    await controller.list({ venueCapable: false, claimed: false } as never);

    expect(calls[0]).toEqual({ venueCapable: false, claimed: false, limit: 20, offset: 0 });
  });
});

describe('one listing', () => {
  it('merges the aggregate over the row and drops the nested copy', async () => {
    const row = { id: 'b1', slug: 'cafe-luna', name: 'Caffè Luna' };
    const controller = controllerWith({
      businesses: {
        get: async () => row,
        aggregate: async (given: unknown) => {
          expect(given).toBe(row);
          return { reviewCount: 4, ratingAverage: 4.5 };
        },
      },
    });

    const result = (await controller.get({ businessId: 'b1' } as never)) as Record<string, unknown>;

    expect(result).toMatchObject({
      id: 'b1',
      slug: 'cafe-luna',
      reviewCount: 4,
      ratingAverage: 4.5,
    });
    expect(result['row']).toBeUndefined();
  });

  it('returns only the id and slug from an admin edit', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      businesses: {
        updateAsAdmin: async (...args: unknown[]) => {
          calls.push(args);
          return { id: 'b1', slug: 'cafe-luna', name: 'Caffè Luna', status: 'published' };
        },
      },
    });

    expect(
      await controller.update(ACTOR, { businessId: 'b1' } as never, { name: 'x' } as never),
    ).toEqual({ id: 'b1', slug: 'cafe-luna' });
    expect(calls[0]).toEqual(['b1', { name: 'x' }, ACTOR.id]);
  });

  it('returns only the id and status from a status change, and forwards the note', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      businesses: {
        setStatus: async (...args: unknown[]) => {
          calls.push(args);
          return { id: 'b1', status: 'suspended', slug: 'cafe-luna' };
        },
      },
    });

    expect(
      await controller.setStatus(
        ACTOR,
        { businessId: 'b1' } as never,
        {
          status: 'suspended',
          note: 'fraud report upheld',
        } as never,
      ),
    ).toEqual({ id: 'b1', status: 'suspended' });
    expect(calls[0]).toEqual(['b1', 'suspended', ACTOR.id, 'fraud report upheld']);
  });

  it('forwards an absent note as undefined rather than inventing one', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      businesses: {
        setStatus: async (...args: unknown[]) => {
          calls.push(args);
          return { id: 'b1', status: 'published' };
        },
      },
    });

    await controller.setStatus(
      ACTOR,
      { businessId: 'b1' } as never,
      {
        status: 'published',
      } as never,
    );

    expect(calls[0]).toEqual(['b1', 'published', ACTOR.id, undefined]);
  });
});

describe('the closure queue', () => {
  it('passes the status filter positionally and defaults the page', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      store: {
        listClosures: async (...args: unknown[]) => {
          calls.push(args);
          return { items: [], total: 0 };
        },
      },
    });

    await controller.closures({} as never);
    await controller.closures({ status: 'requested', limit: 5, offset: 10 } as never);

    expect(calls[0]).toEqual([undefined, 20, 0]);
    expect(calls[1]).toEqual(['requested', 5, 10]);
  });

  it('names the decider from the token', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      hours: {
        decideClosure: async (...args: unknown[]) => {
          calls.push(args);
          return { id: 'c1', status: 'approved' };
        },
      },
    });

    await controller.decideClosure(ACTOR, 'c1', { decision: 'approved' } as never);

    expect(calls[0]).toEqual(['c1', 'approved', ACTOR.id]);
  });
});

describe('the report queues', () => {
  it('defaults the page and omits absent filters', async () => {
    const calls: unknown[] = [];
    const controller = controllerWith({
      reports: {
        list: async (query: unknown) => {
          calls.push(query);
          return { items: [], total: 0 };
        },
      },
    });

    await controller.listReports({} as never);

    expect(calls[0]).toEqual({ limit: 20, offset: 0 });
  });

  it('derives the queue from the kind rather than reading it off the row', async () => {
    const controller = controllerWith({
      reports: {
        list: async () => ({
          items: [
            reportRow({ kind: 'suggested_edit' }),
            reportRow({ id: 'r2', kind: 'duplicate' }),
            reportRow({ id: 'r3', kind: 'fraud' }),
          ],
          total: 3,
        }),
      },
    });

    const page = await controller.listReports({
      status: 'open',
      kind: 'suggested_edit',
      businessId: 'b1',
      limit: 2,
      offset: 1,
    } as never);

    expect(page.items.map((item) => item.queue)).toEqual([
      'edit_review',
      'investigation',
      'investigation',
    ]);
    expect(page.total).toBe(3);
  });

  it('projects `decidedAt` as ISO or null and `createdAt` always', async () => {
    const controller = controllerWith({
      reports: {
        applyEdit: async () =>
          reportRow({
            status: 'actioned',
            resolution: 'applied',
            caseId: 'k1',
            reporterUserId: 'u2',
            decidedAt: new Date('2026-06-07T08:09:10.000Z'),
          }),
        resolve: async () => reportRow(),
      },
    });

    const applied = await controller.applyEdit(ACTOR, { reportId: 'r1' } as never);
    const open = await controller.resolveReport(
      ACTOR,
      { reportId: 'r1' } as never,
      {
        status: 'open',
      } as never,
    );

    expect(applied).toMatchObject({
      decidedAt: '2026-06-07T08:09:10.000Z',
      createdAt: '2026-05-06T07:08:09.000Z',
      resolution: 'applied',
      caseId: 'k1',
      reporterUserId: 'u2',
    });
    expect(open.decidedAt).toBeNull();
  });

  it('defaults an omitted resolution to null, and passes one that is given', async () => {
    const calls: unknown[][] = [];
    const controller = controllerWith({
      reports: {
        applyEdit: async (...args: unknown[]) => {
          calls.push(args);
          return reportRow();
        },
        resolve: async (...args: unknown[]) => {
          calls.push(args);
          return reportRow();
        },
      },
    });

    await controller.applyEdit(ACTOR, { reportId: 'r1' } as never);
    await controller.resolveReport(
      ACTOR,
      { reportId: 'r1' } as never,
      {
        status: 'dismissed',
      } as never,
    );
    await controller.resolveReport(
      ACTOR,
      { reportId: 'r1' } as never,
      {
        status: 'actioned',
        resolution: 'merged into b2',
      } as never,
    );

    expect(calls[0]).toEqual(['r1', ACTOR.id]);
    expect(calls[1]).toEqual(['r1', 'dismissed', null, ACTOR.id]);
    expect(calls[2]).toEqual(['r1', 'actioned', 'merged into b2', ACTOR.id]);
  });
});

describe('translate()', () => {
  const cases: readonly [string, Error, new (...args: never[]) => Error][] = [
    ['business not_found', new BusinessRejectedError('not_found', 'gone'), NotFoundException],
    ['business slug_taken', new BusinessRejectedError('slug_taken', 'taken'), BadRequestException],
    ['business too_long', new BusinessRejectedError('too_long', 'long'), BadRequestException],
    ['business too_many', new BusinessRejectedError('too_many', 'many'), BadRequestException],
    [
      'business unknown_category',
      new BusinessRejectedError('unknown_category', 'no'),
      BadRequestException,
    ],
    [
      'business invalid_coordinates',
      new BusinessRejectedError('invalid_coordinates', 'nope'),
      BadRequestException,
    ],
    ['hours not_found', new HoursRejectedError('not_found', 'gone'), NotFoundException],
    ['hours decided', new HoursRejectedError('decided', 'done'), ConflictException],
    ['hours overlap', new HoursRejectedError('overlap', 'clash'), BadRequestException],
    [
      'hours invalid_timezone',
      new HoursRejectedError('invalid_timezone', 'bad zone'),
      BadRequestException,
    ],
    ['report not_found', new ReportRejectedError('not_found', 'gone'), NotFoundException],
    ['report decided', new ReportRejectedError('decided', 'done'), ConflictException],
    [
      'report wrong_kind',
      new ReportRejectedError('wrong_kind', 'not an edit'),
      BadRequestException,
    ],
    [
      'report rate_limited',
      new ReportRejectedError('rate_limited', 'slow down'),
      BadRequestException,
    ],
  ];

  it.each(cases)('maps %s to the right status', async (_name, error, expected) => {
    const controller = controllerWith({
      businesses: {
        get: async () => {
          throw error;
        },
      },
    });

    await expect(controller.get({ businessId: 'b1' } as never)).rejects.toBeInstanceOf(expected);
    await expect(controller.get({ businessId: 'b1' } as never)).rejects.toThrow(error.message);
  });

  it('rethrows a programming error untouched, so it stays a 500 with a stack', async () => {
    const boom = new RangeError('out of range');
    const controller = controllerWith({
      businesses: {
        get: async () => {
          throw boom;
        },
      },
    });

    await expect(controller.get({ businessId: 'b1' } as never)).rejects.toBe(boom);
  });

  it('translates on every mutating route, not only the read', async () => {
    const gone = new BusinessRejectedError('not_found', 'gone');
    const controller = controllerWith({
      businesses: {
        updateAsAdmin: async () => {
          throw gone;
        },
        setStatus: async () => {
          throw gone;
        },
      },
      hours: {
        decideClosure: async () => {
          throw new HoursRejectedError('decided', 'done');
        },
      },
      reports: {
        applyEdit: async () => {
          throw new ReportRejectedError('wrong_kind', 'not an edit');
        },
        resolve: async () => {
          throw new ReportRejectedError('not_found', 'gone');
        },
      },
    });

    await expect(
      controller.update(ACTOR, { businessId: 'b1' } as never, {} as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      controller.setStatus(ACTOR, { businessId: 'b1' } as never, { status: 'published' } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      controller.decideClosure(ACTOR, 'c1', { decision: 'approved' } as never),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(controller.applyEdit(ACTOR, { reportId: 'r1' } as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      controller.resolveReport(ACTOR, { reportId: 'r1' } as never, { status: 'open' } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
