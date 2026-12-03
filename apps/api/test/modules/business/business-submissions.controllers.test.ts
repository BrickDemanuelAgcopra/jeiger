/**
 * `BusinessSubmissionsController` and `BusinessReportsController` below the
 * guards (`BIZ-2`, `BIZ-7`, `VER-2`; feature map §8, §30).
 *
 * `submission.service.test.ts` covers the queue's rules. What only these two
 * controllers decide, and what a reader should be able to verify without running
 * the email flow:
 *
 * 1. **The plaintext verification token is dropped.** `submit()` receives it
 *    beside the row and returns only the row — the token exists in the email and
 *    nowhere else, which is the whole of what "proving control of the address"
 *    means here. A projection that leaked it would make the queue's email step
 *    decorative.
 * 2. **A report and a verification answer a *partial* projection.** Reporting a
 *    listing tells you the report exists; it does not tell you the payload back,
 *    the reporter, the resolution or the case id — a stranger filing a duplicate
 *    report must not learn what an earlier one said.
 * 3. **`translate()`'s three unusual arms.** `token_invalid` is a **410**, not a
 *    404, because the link *was* real and saying so is what lets somebody ask for
 *    another one; a `duplicate` refusal is a **409 carrying the listing it clashed
 *    with**, which is what turns "add" into "claim that instead"; and the details
 *    are lifted only from a `SubmissionRejectedError`, the one error type that
 *    carries them.
 */

import {
  BadRequestException,
  ConflictException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../../../src/modules/identity/identity.types.js';

import {
  BusinessReportsController,
  BusinessSubmissionsController,
} from '../../../src/modules/business/business-submissions.controller.js';
import { BusinessRejectedError } from '../../../src/modules/business/listing/business.service.js';
import { ReportRejectedError } from '../../../src/modules/business/reports/business-report.service.js';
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

/**
 * Reach `translate()` through the shortest route into it.
 *
 * `verify` takes one argument and calls one service method, so what a test is
 * asserting on is unambiguously the mapping rather than a handler's own checks.
 */
const run = async (error: Error): Promise<unknown> =>
  new BusinessSubmissionsController({
    verifyEmail: async () => {
      throw error;
    },
  } as never).verify({ token: 't' } as never);

describe('submitting', () => {
  it('flattens the kind and payload into one argument, and names the submitter', async () => {
    const calls: unknown[][] = [];
    const controller = new BusinessSubmissionsController({
      submit: async (...args: unknown[]) => {
        calls.push(args);
        return { submission: submissionRow(), token: 'plaintext-token' };
      },
    } as never);

    await controller.submit(ACTOR, {
      kind: 'add',
      payload: { name: 'Caffè Luna', email: 'hello@example.test' },
    } as never);

    expect(calls[0]).toEqual([
      { kind: 'add', name: 'Caffè Luna', email: 'hello@example.test' },
      ACTOR.id,
    ]);
  });

  it('never returns the plaintext verification token', async () => {
    const controller = new BusinessSubmissionsController({
      submit: async () => ({ submission: submissionRow(), token: 'plaintext-token' }),
    } as never);

    const response = await controller.submit(ACTOR, { kind: 'add', payload: {} } as never);

    expect(JSON.stringify(response)).not.toContain('plaintext-token');
    expect(Object.keys(response).toSorted()).toEqual([
      'approvalHeldAt',
      'businessId',
      'createdAt',
      'decidedAt',
      'decidedBy',
      'decisionNote',
      'duplicateOfId',
      'duplicateScore',
      'emailVerifiedAt',
      'id',
      'kind',
      'outcome',
      'payload',
      'status',
    ]);
  });

  it('defaults its own page and projects the dates', async () => {
    const calls: unknown[][] = [];
    const controller = new BusinessSubmissionsController({
      listForUser: async (...args: unknown[]) => {
        calls.push(args);
        return {
          items: [submissionRow({ emailVerifiedAt: new Date('2026-01-03T00:00:00.000Z') })],
          total: 1,
        };
      },
    } as never);

    const page = await controller.mine(ACTOR, {} as never);
    await controller.mine(ACTOR, { limit: 5, offset: 10 } as never);

    expect(calls[0]).toEqual([ACTOR.id, 20, 0]);
    expect(calls[1]).toEqual([ACTOR.id, 5, 10]);
    expect(page.items[0]).toMatchObject({
      createdAt: '2026-01-02T03:04:05.000Z',
      emailVerifiedAt: '2026-01-03T00:00:00.000Z',
      decidedAt: null,
    });
  });

  it('redeems a token with no principal, because the link comes from an email', async () => {
    const tokens: string[] = [];
    const controller = new BusinessSubmissionsController({
      verifyEmail: async (token: string) => {
        tokens.push(token);
        return submissionRow({ emailVerifiedAt: new Date('2026-01-03T00:00:00.000Z') });
      },
    } as never);

    const response = await controller.verify({ token: 'the-token' } as never);

    expect(tokens).toEqual(['the-token']);
    expect(response.emailVerifiedAt).toBe('2026-01-03T00:00:00.000Z');
  });

  it('resends with no body, and answers nothing', async () => {
    const calls: unknown[][] = [];
    const controller = new BusinessSubmissionsController({
      resendVerification: async (...args: unknown[]) => {
        calls.push(args);
        return { token: 'new-token' };
      },
    } as never);

    expect(await controller.resend(ACTOR, { submissionId: 's1' } as never)).toBeUndefined();
    expect(calls[0]).toEqual(['s1', ACTOR.id]);
  });

  it('withdraws and projects the withdrawn row', async () => {
    const calls: unknown[][] = [];
    const controller = new BusinessSubmissionsController({
      withdraw: async (...args: unknown[]) => {
        calls.push(args);
        return submissionRow({ status: 'withdrawn' });
      },
    } as never);

    expect((await controller.withdraw(ACTOR, { submissionId: 's1' } as never)).status).toBe(
      'withdrawn',
    );
    expect(calls[0]).toEqual(['s1', ACTOR.id]);
  });
});

describe('reporting a listing', () => {
  it('flattens the kind and payload, names the reporter, and answers five fields', async () => {
    const calls: unknown[][] = [];
    const controller = new BusinessReportsController(
      {
        create: async (...args: unknown[]) => {
          calls.push(args);
          return {
            id: 'r1',
            businessId: 'b1',
            kind: 'suggested_edit',
            status: 'open',
            payload: { name: 'a correction' },
            reporterUserId: ACTOR.id,
            resolution: null,
            caseId: null,
            decidedAt: null,
            createdAt: new Date('2026-02-02T00:00:00.000Z'),
          };
        },
      } as never,
      {} as never,
    );

    const response = await controller.report(
      ACTOR,
      { businessId: 'b1' } as never,
      {
        kind: 'suggested_edit',
        payload: { name: 'a correction' },
      } as never,
    );

    expect(calls[0]).toEqual(['b1', { kind: 'suggested_edit', name: 'a correction' }, ACTOR.id]);
    // A stranger filing a report learns that it exists and nothing else —
    // not the payload back, not the resolution, not the case.
    expect(response).toEqual({
      id: 'r1',
      businessId: 'b1',
      kind: 'suggested_edit',
      status: 'open',
      createdAt: '2026-02-02T00:00:00.000Z',
    });
  });
});

describe('submitting verification evidence', () => {
  it('fixes the subject type to `business` and names the submitter', async () => {
    const calls: unknown[][] = [];
    const controller = new BusinessReportsController(
      {} as never,
      {
        submit: async (...args: unknown[]) => {
          calls.push(args);
          return {
            id: 'v1',
            kind: 'business',
            status: 'pending',
            documentMediaIds: ['m1', 'm2'],
            subjectType: 'business',
            subjectId: 'b1',
            reference: 'LIC-1',
            createdAt: new Date('2026-03-03T00:00:00.000Z'),
          };
        },
      } as never,
    );

    const response = await controller.submitVerification(
      ACTOR,
      { businessId: 'b1' } as never,
      {
        kind: 'business',
        documentMediaIds: ['m1', 'm2'],
      } as never,
    );

    expect(calls[0]?.[0]).toBe('business');
    expect(calls[0]?.[1]).toBe('b1');
    expect(calls[0]?.[3]).toBe(ACTOR.id);
    expect(response).toEqual({
      id: 'v1',
      kind: 'business',
      status: 'pending',
      documentMediaIds: ['m1', 'm2'],
      createdAt: '2026-03-03T00:00:00.000Z',
    });
  });

  it('lists this listing’s verifications straight from the service', async () => {
    const ids: string[] = [];
    const controller = new BusinessReportsController(
      {} as never,
      {
        forBusiness: async (id: string) => {
          ids.push(id);
          return [{ id: 'v1' }];
        },
      } as never,
    );

    expect(await controller.listVerifications({ businessId: 'b1' } as never)).toEqual([
      { id: 'v1' },
    ]);
    expect(ids).toEqual(['b1']);
  });
});

describe('translate()', () => {
  it('maps an expired or forged token to 410, not 404', async () => {
    // The link *was* real. A 404 would leave somebody with no way to know they
    // should ask for another one.
    await expect(
      run(new SubmissionRejectedError('token_invalid', 'That link has expired.')),
    ).rejects.toBeInstanceOf(GoneException);
  });

  it('maps a duplicate refusal to 409 and names the listing it clashed with', async () => {
    await expect(
      run(
        new SubmissionRejectedError('duplicate', 'That listing already exists.', {
          duplicateOfId: 'b9',
          score: 0.93,
        }),
      ),
    ).rejects.toMatchObject({
      status: 409,
      response: {
        message: 'That listing already exists.',
        duplicateOfId: 'b9',
        score: 0.93,
      },
    });
  });

  it('maps a duplicate refusal with no details to a plain 409', async () => {
    await expect(
      run(new SubmissionRejectedError('duplicate', 'Already listed.')),
    ).rejects.toMatchObject({ status: 409, response: { message: 'Already listed.' } });
  });

  it('lifts details only from a submission refusal', async () => {
    // The other three error types carry no `details`, and reading one off them
    // would be reading a property that does not exist.
    await expect(
      run(new ReportRejectedError('decided', 'Already resolved.')),
    ).rejects.toMatchObject({ status: 409, response: { message: 'Already resolved.' } });
    await expect(
      run(new VerificationRejectedError('already_pending', 'One at a time.')),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('maps not_found to 404 across all four error types', async () => {
    await Promise.all(
      [
        new SubmissionRejectedError('not_found', 'gone'),
        new ReportRejectedError('not_found', 'gone'),
        new VerificationRejectedError('not_found', 'gone'),
        new BusinessRejectedError('not_found', 'gone'),
      ].map(async (error) =>
        expect(run(error), error.name).rejects.toBeInstanceOf(NotFoundException),
      ),
    );
  });

  it('maps already_claimed and already_pending to 409', async () => {
    await expect(
      run(new SubmissionRejectedError('already_claimed', 'taken')),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      run(new SubmissionRejectedError('already_pending', 'queued')),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('maps everything else to 400', async () => {
    await Promise.all(
      [
        new SubmissionRejectedError('invalid', 'bad'),
        new SubmissionRejectedError('not_verified', 'unverified'),
        new ReportRejectedError('rate_limited', 'slow down'),
        new ReportRejectedError('wrong_kind', 'not an edit'),
        new VerificationRejectedError('wrong_subject', 'mismatch'),
        new BusinessRejectedError('slug_taken', 'taken'),
      ].map(async (error) =>
        expect(run(error), error.message).rejects.toBeInstanceOf(BadRequestException),
      ),
    );
  });

  it('rethrows anything that is not a domain refusal', async () => {
    const boom = new TypeError('nope');
    await expect(run(boom)).rejects.toBe(boom);
  });

  it('translates on the report and verification routes too', async () => {
    const reports = new BusinessReportsController(
      {
        create: async () => {
          throw new ReportRejectedError('rate_limited', 'slow down');
        },
      } as never,
      {
        submit: async () => {
          throw new VerificationRejectedError('already_pending', 'one at a time');
        },
        forBusiness: async () => {
          throw new VerificationRejectedError('not_found', 'gone');
        },
      } as never,
    );

    await expect(
      reports.report(
        ACTOR,
        { businessId: 'b1' } as never,
        {
          kind: 'fraud',
          payload: {},
        } as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      reports.submitVerification(
        ACTOR,
        { businessId: 'b1' } as never,
        {
          kind: 'business',
        } as never,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(reports.listVerifications({ businessId: 'b1' } as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
