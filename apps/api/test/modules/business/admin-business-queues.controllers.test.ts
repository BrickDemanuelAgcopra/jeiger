/**
 * The three *Businesses* queue controllers' own decisions (`BIZ-2`, `BIZ-7`,
 * `VER-2`; feature map §7, §8, §30).
 *
 * `admin-routes.e2e.test.ts` sweeps the shipped router and proves every route
 * here carries `@AdminOnly()` and a permission whose `mutating` flag matches the
 * verb. What that sweep cannot see is the layer this file covers, which is the
 * part a controller is actually for:
 *
 * 1. **Paging defaults.** `limit ?? 20`, `offset ?? 0`, and an omitted filter
 *    left *absent* rather than sent as `undefined` — the services take exact
 *    optional properties, so `{ status: undefined }` is a type error the spread
 *    form exists to avoid. A default that drifted would silently change what an
 *    operator sees on page one.
 * 2. **Date projection.** Every `Date` leaves as an ISO string and every
 *    nullable one leaves as `null`, not as the string `"null"` and not as a
 *    `Date` the serializer would render in whatever shape it liked.
 * 3. **Who decided.** The actor is `principal.id` from the token, never a field
 *    in the body — an admin console that could name its own decider is an audit
 *    trail that proves nothing.
 * 4. **`translate()`'s mapping, in full.** Eight reasons across three error
 *    types collapse into three statuses, and the default arm is what a reason
 *    added later lands in. A `not_found` mapped to 400, or a `duplicate`
 *    mapped to 404, is the kind of bug that reads fine and breaks a client's
 *    retry logic.
 */

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../../../src/modules/identity/identity.types.js';

import {
  AdminBusinessSubmissionsController,
  AdminHolidayTemplatesController,
  AdminVerificationsController,
} from '../../../src/modules/business/admin-business-queues.controller.js';
import { HolidayTemplateRejectedError } from '../../../src/modules/business/hours/holiday-template.service.js';
import { SubmissionRejectedError } from '../../../src/modules/business/submissions/submission.service.js';
import { VerificationRejectedError } from '../../../src/modules/business/verification/verification.service.js';

/** The operator taking every action below. A `Principal`, because the
 *  assertions read `ACTOR.id` — what `as never` would make unreadable. */
const ACTOR = { id: 'a0000000-0000-4000-8000-00000000000a' } as unknown as Principal;

const submissionRow = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 's1',
  kind: 'add',
  businessId: null,
  status: 'pending',
  payload: { name: 'Caffè Luna' },
  duplicateOfId: null,
  duplicateScore: null,
  outcome: null,
  decisionNote: null,
  decidedBy: null,
  decidedAt: null,
  emailVerifiedAt: null,
  approvalHeldAt: null,
  createdAt: new Date('2026-01-02T03:04:05.000Z'),
  ...over,
});

const verificationRow = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'v1',
  subjectType: 'business',
  subjectId: 'b1',
  kind: 'business',
  status: 'pending',
  documentMediaIds: ['m1'],
  reference: null,
  note: null,
  decidedAt: null,
  expiresAt: null,
  createdAt: new Date('2026-02-03T04:05:06.000Z'),
  ...over,
});

describe('the submission queue', () => {
  it('defaults the page and omits the filters the caller left out', async () => {
    const calls: unknown[] = [];
    const controller = new AdminBusinessSubmissionsController({
      list: async (query: unknown) => {
        calls.push(query);
        return { items: [], total: 0 };
      },
    } as never);

    await controller.list({} as never);

    // Absent, not `undefined`: the service's parameter type is exact, and a key
    // present with an undefined value is a different thing from an absent one.
    expect(calls[0]).toEqual({ limit: 20, offset: 0 });
    expect(Object.keys(calls[0] as object).toSorted()).toEqual(['limit', 'offset']);
  });

  it('passes every filter and page bound the caller did give', async () => {
    const calls: unknown[] = [];
    const controller = new AdminBusinessSubmissionsController({
      list: async (query: unknown) => {
        calls.push(query);
        return { items: [], total: 0 };
      },
    } as never);

    await controller.list({
      status: 'pending',
      kind: 'claim',
      businessId: 'b1',
      limit: 5,
      offset: 40,
    } as never);

    expect(calls[0]).toEqual({
      status: 'pending',
      kind: 'claim',
      businessId: 'b1',
      limit: 5,
      offset: 40,
    });
  });

  it('projects a decided row’s three dates as ISO strings and keeps the total', async () => {
    const controller = new AdminBusinessSubmissionsController({
      list: async () => ({
        items: [
          submissionRow({
            decidedAt: new Date('2026-03-04T05:06:07.000Z'),
            emailVerifiedAt: new Date('2026-03-01T00:00:00.000Z'),
            decidedBy: ACTOR,
            outcome: 'new_listing',
            decisionNote: 'looks right',
            duplicateOfId: 'b9',
            duplicateScore: 0.42,
          }),
        ],
        total: 31,
      }),
    } as never);

    const page = await controller.list({} as never);

    expect(page.total).toBe(31);
    expect(page.items[0]).toMatchObject({
      createdAt: '2026-01-02T03:04:05.000Z',
      decidedAt: '2026-03-04T05:06:07.000Z',
      emailVerifiedAt: '2026-03-01T00:00:00.000Z',
      duplicateOfId: 'b9',
      duplicateScore: 0.42,
      outcome: 'new_listing',
      decisionNote: 'looks right',
    });
  });

  it('projects an undecided row’s nullable dates as null', async () => {
    const controller = new AdminBusinessSubmissionsController({
      get: async () => submissionRow(),
    } as never);

    const row = await controller.get({ submissionId: 's1' } as never);

    expect(row.decidedAt).toBeNull();
    expect(row.emailVerifiedAt).toBeNull();
    expect(row.createdAt).toBe('2026-01-02T03:04:05.000Z');
  });

  it('passes the submission id straight through to the duplicate scorer', async () => {
    const seen: string[] = [];
    const controller = new AdminBusinessSubmissionsController({
      suggestionsFor: async (id: string) => {
        seen.push(id);
        return { recordedDuplicateOfId: null, recordedScore: null, candidates: [] };
      },
    } as never);

    await controller.duplicates({ submissionId: 's7' } as never);

    expect(seen).toEqual(['s7']);
  });

  it('records the decider from the token and omits the optional fields', async () => {
    const calls: unknown[][] = [];
    const controller = new AdminBusinessSubmissionsController({
      decide: async (...args: unknown[]) => {
        calls.push(args);
        return submissionRow({ status: 'approved' });
      },
    } as never);

    await controller.decide(
      ACTOR,
      { submissionId: 's1' } as never,
      {
        status: 'approved',
      } as never,
    );

    expect(calls[0]).toEqual(['s1', { status: 'approved' }, ACTOR.id]);
  });

  it('carries the note, the outcome override and the duplicate it was filed against', async () => {
    const calls: unknown[][] = [];
    const controller = new AdminBusinessSubmissionsController({
      decide: async (...args: unknown[]) => {
        calls.push(args);
        return submissionRow({ status: 'rejected' });
      },
    } as never);

    await controller.decide(
      ACTOR,
      { submissionId: 's1' } as never,
      {
        status: 'rejected',
        note: 'already listed',
        outcome: 'existing',
        duplicateOfId: 'b4',
      } as never,
    );

    expect(calls[0]?.[1]).toEqual({
      status: 'rejected',
      note: 'already listed',
      outcome: 'existing',
      duplicateOfId: 'b4',
    });
  });
});

describe('the verification queue', () => {
  it('defaults the page and omits absent filters', async () => {
    const calls: unknown[] = [];
    const controller = new AdminVerificationsController({
      list: async (query: unknown) => {
        calls.push(query);
        return { items: [], total: 0 };
      },
    } as never);

    await controller.list({} as never);

    expect(calls[0]).toEqual({ limit: 20, offset: 0 });
  });

  it('passes both filters and the page through', async () => {
    const calls: unknown[] = [];
    const controller = new AdminVerificationsController({
      list: async (query: unknown) => {
        calls.push(query);
        return { items: [verificationRow()], total: 1 };
      },
    } as never);

    const page = await controller.list({
      status: 'pending',
      kind: 'organizer',
      limit: 2,
      offset: 8,
    } as never);

    expect(calls[0]).toEqual({ status: 'pending', kind: 'organizer', limit: 2, offset: 8 });
    expect(page.items[0]?.createdAt).toBe('2026-02-03T04:05:06.000Z');
    expect(page.items[0]?.decidedAt).toBeNull();
    expect(page.items[0]?.expiresAt).toBeNull();
  });

  it('projects an approved row’s decision and expiry dates', async () => {
    const controller = new AdminVerificationsController({
      decide: async () =>
        verificationRow({
          status: 'approved',
          decidedAt: new Date('2026-04-05T06:07:08.000Z'),
          expiresAt: new Date('2027-04-05T00:00:00.000Z'),
          reference: 'LIC-9',
          note: 'licence on file',
        }),
    } as never);

    const row = await controller.decide(
      ACTOR,
      { verificationId: 'v1' } as never,
      {
        status: 'approved',
      } as never,
    );

    expect(row).toMatchObject({
      status: 'approved',
      decidedAt: '2026-04-05T06:07:08.000Z',
      expiresAt: '2027-04-05T00:00:00.000Z',
      reference: 'LIC-9',
      note: 'licence on file',
    });
  });

  it('records the decider from the token, with and without the optional fields', async () => {
    const calls: unknown[][] = [];
    const controller = new AdminVerificationsController({
      decide: async (...args: unknown[]) => {
        calls.push(args);
        return verificationRow();
      },
    } as never);

    await controller.decide(
      ACTOR,
      { verificationId: 'v1' } as never,
      {
        status: 'rejected',
      } as never,
    );
    await controller.decide(
      ACTOR,
      { verificationId: 'v2' } as never,
      {
        status: 'approved',
        note: 'checked',
        expiresAt: '2027-01-01',
      } as never,
    );

    expect(calls[0]).toEqual(['v1', { status: 'rejected' }, ACTOR.id]);
    expect(calls[1]).toEqual([
      'v2',
      { status: 'approved', note: 'checked', expiresAt: '2027-01-01' },
      ACTOR.id,
    ]);
  });

  it('reports the sweep’s count under `expired`', async () => {
    const controller = new AdminVerificationsController({
      expireLapsed: async () => 4,
    } as never);

    expect(await controller.expire()).toEqual({ expired: 4 });
  });
});

describe('the holiday-template console', () => {
  it('lists without translating, because a list cannot be refused', async () => {
    const controller = new AdminHolidayTemplatesController({
      list: async () => [{ id: 't1' }],
    } as never);

    expect(await controller.list()).toEqual([{ id: 't1' }]);
  });

  it('reads one by id', async () => {
    const seen: string[] = [];
    const controller = new AdminHolidayTemplatesController({
      get: async (id: string) => {
        seen.push(id);
        return { id };
      },
    } as never);

    expect(await controller.get({ templateId: 't1' } as never)).toEqual({ id: 't1' });
    expect(seen).toEqual(['t1']);
  });

  it('defaults an omitted country to null rather than leaving it absent', async () => {
    // `country` is a column, not an optional parameter: a template with no
    // country is the global one, and `null` is how the row says so.
    const calls: unknown[][] = [];
    const controller = new AdminHolidayTemplatesController({
      create: async (...args: unknown[]) => {
        calls.push(args);
        return { id: 't1' };
      },
    } as never);

    await controller.create(ACTOR, { key: 'uk', name: 'UK', dates: [] } as never);

    expect(calls[0]).toEqual([{ key: 'uk', name: 'UK', country: null, dates: [] }, ACTOR.id]);
  });

  it('passes the country and the status when they are given', async () => {
    const calls: unknown[][] = [];
    const controller = new AdminHolidayTemplatesController({
      create: async (...args: unknown[]) => {
        calls.push(args);
        return { id: 't1' };
      },
      update: async (...args: unknown[]) => {
        calls.push(args);
        return { id: 't1' };
      },
    } as never);

    await controller.create(ACTOR, {
      key: 'de',
      name: 'Germany',
      country: 'DE',
      status: 'disabled',
      dates: [{ date: '2026-12-25', label: 'Christmas' }],
    } as never);
    await controller.update(
      ACTOR,
      { templateId: 't1' } as never,
      {
        key: 'de',
        name: 'Germany',
        country: 'DE',
        dates: [],
      } as never,
    );

    expect(calls[0]).toEqual([
      {
        key: 'de',
        name: 'Germany',
        country: 'DE',
        status: 'disabled',
        dates: [{ date: '2026-12-25', label: 'Christmas' }],
      },
      ACTOR.id,
    ]);
    expect(calls[1]).toEqual([
      't1',
      { key: 'de', name: 'Germany', country: 'DE', dates: [] },
      ACTOR.id,
    ]);
  });

  it('returns nothing from the delete, and still names the actor', async () => {
    const calls: unknown[][] = [];
    const controller = new AdminHolidayTemplatesController({
      remove: async (...args: unknown[]) => {
        calls.push(args);
        return { id: 't1' };
      },
    } as never);

    expect(await controller.remove(ACTOR, { templateId: 't1' } as never)).toBeUndefined();
    expect(calls[0]).toEqual(['t1', ACTOR.id]);
  });
});

describe('translate()', () => {
  /** Every reason, on the error type that can raise it, to the status it maps to. */
  const cases: readonly [string, Error, new (...args: never[]) => Error][] = [
    ['submission not_found', new SubmissionRejectedError('not_found', 'gone'), NotFoundException],
    ['submission decided', new SubmissionRejectedError('decided', 'done'), ConflictException],
    [
      'submission already_claimed',
      new SubmissionRejectedError('already_claimed', 'taken'),
      ConflictException,
    ],
    [
      'submission already_pending',
      new SubmissionRejectedError('already_pending', 'queued'),
      ConflictException,
    ],
    ['submission duplicate', new SubmissionRejectedError('duplicate', 'dupe'), ConflictException],
    ['submission invalid', new SubmissionRejectedError('invalid', 'bad'), BadRequestException],
    [
      'submission not_verified',
      new SubmissionRejectedError('not_verified', 'unverified'),
      BadRequestException,
    ],
    [
      'submission token_invalid',
      new SubmissionRejectedError('token_invalid', 'forged'),
      BadRequestException,
    ],
    [
      'verification not_found',
      new VerificationRejectedError('not_found', 'gone'),
      NotFoundException,
    ],
    ['verification decided', new VerificationRejectedError('decided', 'done'), ConflictException],
    [
      'verification already_pending',
      new VerificationRejectedError('already_pending', 'queued'),
      ConflictException,
    ],
    [
      'verification wrong_subject',
      new VerificationRejectedError('wrong_subject', 'mismatch'),
      BadRequestException,
    ],
    [
      'template not_found',
      new HolidayTemplateRejectedError('not_found', 'gone'),
      NotFoundException,
    ],
    [
      'template duplicate_key',
      new HolidayTemplateRejectedError('duplicate_key', 'taken'),
      ConflictException,
    ],
    ['template invalid', new HolidayTemplateRejectedError('invalid', 'bad'), BadRequestException],
  ];

  it.each(cases)('maps %s to the right status', async (_name, error, expected) => {
    // Reached through `get`, which is the shortest route into `translate`.
    const controller = new AdminBusinessSubmissionsController({
      get: async () => {
        throw error;
      },
    } as never);

    await expect(controller.get({ submissionId: 's1' } as never)).rejects.toBeInstanceOf(expected);
    await expect(controller.get({ submissionId: 's1' } as never)).rejects.toThrow(error.message);
  });

  it('rethrows anything that is not a domain refusal', async () => {
    // A programming error must not become a 400. It is a 500, with a stack.
    const boom = new TypeError('x is not a function');
    const controller = new AdminBusinessSubmissionsController({
      get: async () => {
        throw boom;
      },
    } as never);

    await expect(controller.get({ submissionId: 's1' } as never)).rejects.toBe(boom);
  });

  it('translates on every route that can be refused, not only the reads', async () => {
    const notFound = new SubmissionRejectedError('not_found', 'gone');
    const templateGone = new HolidayTemplateRejectedError('not_found', 'gone');

    const submissions = new AdminBusinessSubmissionsController({
      decide: async () => {
        throw notFound;
      },
      suggestionsFor: async () => {
        throw notFound;
      },
    } as never);
    const verifications = new AdminVerificationsController({
      decide: async () => {
        throw new VerificationRejectedError('not_found', 'gone');
      },
    } as never);
    const templates = new AdminHolidayTemplatesController({
      get: async () => {
        throw templateGone;
      },
      create: async () => {
        throw new HolidayTemplateRejectedError('duplicate_key', 'taken');
      },
      update: async () => {
        throw templateGone;
      },
      remove: async () => {
        throw templateGone;
      },
    } as never);

    await expect(
      submissions.decide(ACTOR, { submissionId: 's1' } as never, { status: 'approved' } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(submissions.duplicates({ submissionId: 's1' } as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      verifications.decide(
        ACTOR,
        { verificationId: 'v1' } as never,
        {
          status: 'approved',
        } as never,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(templates.get({ templateId: 't1' } as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      templates.create(ACTOR, { key: 'k', name: 'n', dates: [] } as never),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      templates.update(
        ACTOR,
        { templateId: 't1' } as never,
        {
          key: 'k',
          name: 'n',
          dates: [],
        } as never,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(templates.remove(ACTOR, { templateId: 't1' } as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
