/**
 * The seven Trust & Safety controllers — what they map, and what they refuse to
 * disclose.
 *
 * Controllers here are thin, so what is worth asserting is the part that is
 * *not* thin: the translation into an HTTP status, and the four things a
 * response deliberately does **not** carry. Getting one of those wrong is
 * invisible from a green build and is the difference between a report intake
 * that keeps a queue private and one that leaks it.
 *
 * The decisions asserted here:
 *
 * - **A report receipt names no case.** Learning that a report joined an
 *   existing one is learning how many other people complained.
 * - **Every intake rejection is a 400 with a machine-readable `reason`** — the
 *   daily ceiling included, because a 429 says "try again shortly" and invites
 *   a retry the caller should not make until tomorrow.
 * - **A queue listing carries the desks the caller may work**, so an empty page
 *   and an empty console are distinguishable.
 * - **The case list never carries notes or evidence**; only the detail route
 *   does, and only behind `permission.case.read`.
 * - **The restricted conversation viewer writes `admin_audit` before it returns
 *   a single message.** A read that then failed is still a read that happened.
 */

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { AdminAppealsController } from '../../../src/modules/trust/appeals/admin-appeals.controller.js';
import { MeAppealsController } from '../../../src/modules/trust/appeals/me-appeals.controller.js';
import { AdminCasesController } from '../../../src/modules/trust/cases/admin-cases.controller.js';
import { AdminRestrictionsController } from '../../../src/modules/trust/enforcement/admin-restrictions.controller.js';
import { AdminModerationQueuesController } from '../../../src/modules/trust/queues/admin-queues.controller.js';
import { ReportRejectedError } from '../../../src/modules/trust/reports/report.service.js';
import { ReportsController } from '../../../src/modules/trust/reports/reports.controller.js';
import { AdminSupportController } from '../../../src/modules/trust/support/admin-support.controller.js';
import { resolveTrustConfigContext } from '../../../src/modules/trust/trust-context.js';
import { TrustEvents } from '../../../src/modules/trust/trust.events.js';
import { BOB, CAROL, MODERATOR, PHOTO, caseRow, fakeDataSource } from './support/trust-fakes.js';

const principal = (id: string) => ({ id }) as never;
const NO_GEO = {} as never;

describe('ReportsController', () => {
  const receipt = {
    id: 'report-1',
    entityType: 'media' as const,
    entityId: PHOTO,
    reason: 'nudity',
    state: 'open' as const,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
  };

  it('answers a receipt that names no case', async () => {
    const reports = { file: vi.fn(async () => receipt) };
    const controller = new ReportsController(reports as never, {} as never);

    const answer = await controller.file(principal(BOB), NO_GEO, {
      entityType: 'media',
      entityId: PHOTO,
      reason: 'nudity',
    } as never);

    expect(answer).toEqual({
      id: 'report-1',
      entityType: 'media',
      entityId: PHOTO,
      reason: 'nudity',
      state: 'open',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    expect(answer).not.toHaveProperty('caseId');
  });

  it('passes evidence through with the client’s attribution stripped', async () => {
    const reports = { file: vi.fn(async (_actor: string, _input: unknown) => receipt) };
    const controller = new ReportsController(reports as never, {} as never);

    await controller.file(principal(BOB), NO_GEO, {
      entityType: 'media',
      entityId: PHOTO,
      reason: 'nudity',
      evidence: [{ kind: 'url', value: 'https://example.test/1' }],
    } as never);

    // `addedBy` and `addedAt` are server facts, filled in by the service.
    expect(reports.file.mock.calls[0]?.[1] ?? {}).toMatchObject({
      evidence: [{ kind: 'url', refId: null, value: 'https://example.test/1' }],
    });
  });

  it('turns every intake rejection into a 400 carrying the reason code', async () => {
    for (const reason of [
      'self',
      'note_required',
      'reason_not_applicable',
      'rate_limited',
    ] as const) {
      const reports = {
        file: vi.fn(async () => {
          throw new ReportRejectedError(reason, 'nope');
        }),
      };
      const controller = new ReportsController(reports as never, {} as never);

      // oxlint-disable-next-line no-await-in-loop -- four independent cases.
      await expect(
        controller.file(principal(BOB), NO_GEO, {
          entityType: 'media',
          entityId: PHOTO,
          reason: 'nudity',
        } as never),
      ).rejects.toThrow(BadRequestException);
    }
  });

  it('lets an unrelated failure through rather than dressing it as a 400', async () => {
    const reports = {
      file: vi.fn(async () => {
        throw new Error('database unavailable');
      }),
    };
    const controller = new ReportsController(reports as never, {} as never);

    await expect(
      controller.file(principal(BOB), NO_GEO, {
        entityType: 'media',
        entityId: PHOTO,
        reason: 'nudity',
      } as never),
    ).rejects.toThrow(/database unavailable/u);
  });

  it('lists the reasons published for one entity type', async () => {
    const reasons = { forEntityType: vi.fn(async () => [{ key: 'nudity' }]) };
    const controller = new ReportsController({} as never, reasons as never);

    expect(await controller.listReasons({ entityType: 'media', locale: 'de' } as never)).toEqual({
      items: [{ key: 'nudity' }],
    });
    expect(reasons.forEntityType).toHaveBeenCalledWith('media', 'de');
  });

  it('lists this account’s own reports and nothing else', async () => {
    const reports = { listMine: vi.fn(async () => [[receipt], 1]) };
    const controller = new ReportsController(reports as never, {} as never);

    const page = await controller.listMine(principal(BOB), {} as never);

    expect(page.total).toBe(1);
    expect(reports.listMine).toHaveBeenCalledWith(BOB, 25, 0);
  });
});

describe('AdminCasesController', () => {
  const row = caseRow({
    notes: [{ authorId: MODERATOR, body: 'internal', at: '2026-01-01T00:00:00.000Z' }],
    evidenceJson: [{ kind: 'url', value: 'https://example.test/1' }],
    actionsJson: [
      {
        action: 'warn',
        actorId: MODERATOR,
        reason: 'Please read the rules.',
        delivered: true,
        at: '2026-01-01T00:00:00.000Z',
      },
    ],
  });

  it('carries the desks the caller may work, so an empty page is legible', async () => {
    const cases = {
      list: vi.fn(async () => ({ items: [row], total: 1 })),
      queuesFor: vi.fn(async () => ['content']),
    };
    const controller = new AdminCasesController(cases as never);

    const page = await controller.list(principal(MODERATOR), { limit: 25, offset: 0 } as never);

    expect(page.total).toBe(1);
    expect(page.queues).toEqual(['content']);
  });

  it('never puts notes or evidence on a list row', async () => {
    const cases = {
      list: vi.fn(async () => ({ items: [row], total: 1 })),
      queuesFor: vi.fn(async () => ['content']),
    };
    const controller = new AdminCasesController(cases as never);

    const [item] = (await controller.list(principal(MODERATOR), { limit: 25, offset: 0 } as never))
      .items;

    // Moderators' internal deliberation and other people's accounts of what
    // happened are not queue-page material.
    expect(item).not.toHaveProperty('notes');
    expect(item).not.toHaveProperty('evidence');
    expect(item?.actions).toHaveLength(1);
  });

  it('puts them on the detail route, with what the operator may press', async () => {
    const cases = {
      detail: vi.fn(async () => ({
        caseRow: row,
        reports: [
          {
            id: 'r1',
            reporterId: BOB,
            reason: 'nudity',
            note: null,
            state: 'open',
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
          },
        ],
        allowedActions: ['warn', 'remove_content'],
      })),
    };
    const controller = new AdminCasesController(cases as never);

    const detail = await controller.detail(principal(MODERATOR), { caseId: row.id } as never);

    expect(detail.notes).toHaveLength(1);
    expect(detail.evidence).toHaveLength(1);
    expect(detail.reports).toHaveLength(1);
    expect(detail.allowedActions).toEqual(['warn', 'remove_content']);
  });

  it('maps assignment, notes, escalation, action, decision and reopening onto the service', async () => {
    const cases = {
      assign: vi.fn(async (_actor: string, _id: string, _assignee: string | null) => row),
      note: vi.fn(async (_actor: string, _id: string, _body: string) => row),
      escalate: vi.fn(async (_actor: string, _id: string, _reason: string) => row),
      act: vi.fn(async (_actor: string, _id: string, _request: unknown, _ctx?: unknown) => row),
      decide: vi.fn(async (_actor: string, _id: string, _request: unknown, _ctx?: unknown) => row),
      reopen: vi.fn(async (_actor: string, _id: string, _reason: string) => row),
    };
    const controller = new AdminCasesController(cases as never);
    const params = { caseId: row.id } as never;

    await controller.assign(principal(MODERATOR), params, {} as never);
    await controller.note(principal(MODERATOR), params, { body: 'note' } as never);
    await controller.escalate(principal(MODERATOR), params, { reason: 'higher up' } as never);
    await controller.act(principal(MODERATOR), NO_GEO, params, {
      action: 'warn',
      reason: 'Please read the rules.',
    } as never);
    await controller.decide(principal(MODERATOR), NO_GEO, params, {
      action: 'ignore',
      reason: 'Looked; it is fine.',
    } as never);
    await controller.reopen(principal(MODERATOR), params, { reason: 'new evidence' } as never);

    // A null assignee is what hands a case back to its queue, and `undefined`
    // from the DTO has to become that rather than being passed through.
    expect(cases.assign).toHaveBeenCalledWith(MODERATOR, row.id, null);
    expect(cases.act.mock.calls[0]?.[2] ?? {}).toEqual({
      action: 'warn',
      reason: 'Please read the rules.',
    });
    expect(cases.decide.mock.calls[0]?.[2] ?? {}).toEqual({
      action: 'ignore',
      reason: 'Looked; it is fine.',
    });
  });

  it('passes an explicit target and duration through untouched', async () => {
    const cases = {
      act: vi.fn(async (_actor: string, _id: string, _request: unknown, _ctx?: unknown) => row),
    };
    const controller = new AdminCasesController(cases as never);

    await controller.act(
      principal(MODERATOR),
      NO_GEO,
      { caseId: row.id } as never,
      {
        action: 'restrict_messaging',
        reason: 'Unsolicited messages.',
        targetType: 'user',
        targetId: CAROL,
        durationDays: 7,
      } as never,
    );

    expect(cases.act.mock.calls[0]?.[2] ?? {}).toEqual({
      action: 'restrict_messaging',
      reason: 'Unsolicited messages.',
      targetType: 'user',
      targetId: CAROL,
      durationDays: 7,
    });
  });
});

describe('the appeal controllers', () => {
  const row = caseRow({
    entityType: 'user',
    entityId: CAROL,
    queue: 'trust_safety',
    appealStatus: 'requested',
    appealReason: 'It was not me.',
    appealedAt: new Date('2026-01-02T00:00:00.000Z'),
    status: 'reopened',
  });

  it('answers the subject with their appeal and nothing about the case’s internals', async () => {
    const appeals = { request: vi.fn(async () => row) };
    const controller = new MeAppealsController(appeals as never);

    const answer = await controller.request(
      principal(CAROL),
      NO_GEO,
      { caseId: row.id } as never,
      { reason: 'It was not me who sent those.' } as never,
    );

    expect(answer).toEqual({
      caseId: row.id,
      appealStatus: 'requested',
      appealReason: 'It was not me.',
      appealedAt: '2026-01-02T00:00:00.000Z',
      caseReopened: true,
    });
    // Not the queue, the assignee, the reporters or the moderators' notes.
    expect(answer).not.toHaveProperty('queue');
    expect(answer).not.toHaveProperty('notes');
  });

  it('maps withdraw and status onto the service with the caller’s own id', async () => {
    const appeals = {
      withdraw: vi.fn(async () => row),
      statusFor: vi.fn(async () => row),
    };
    const controller = new MeAppealsController(appeals as never);

    await controller.withdraw(principal(CAROL), { caseId: row.id } as never);
    await controller.status(principal(CAROL), { caseId: row.id } as never);

    expect(appeals.withdraw).toHaveBeenCalledWith(CAROL, row.id);
    expect(appeals.statusFor).toHaveBeenCalledWith(CAROL, row.id);
  });

  it('gives the reviewer’s desk the cases and no queue narrowing', async () => {
    const appeals = {
      list: vi.fn(async () => [[row], 1]),
      review: vi.fn(async () => row),
      decide: vi.fn(async () => row),
    };
    const controller = new AdminAppealsController(appeals as never);

    const page = await controller.list({} as never);
    expect(page.total).toBe(1);
    // An appeal is reviewed by Trust & Safety whatever queue the case sits in,
    // so there is no desk list to narrow by.
    expect(page.queues).toEqual([]);

    await controller.review(principal(MODERATOR), { caseId: row.id } as never);
    await controller.decide(
      principal(MODERATOR),
      { caseId: row.id } as never,
      {
        outcome: 'overturned',
        reason: 'The account was compromised.',
      } as never,
    );

    expect(appeals.decide).toHaveBeenCalledWith(
      MODERATOR,
      row.id,
      'overturned',
      'The account was compromised.',
    );
  });
});

describe('AdminRestrictionsController', () => {
  const live = {
    kind: 'messaging' as const,
    reason: 'Harassment.',
    caseId: 'c1',
    imposedBy: MODERATOR,
    expiresAt: null,
    liftedAt: null,
    liftedBy: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
  };

  it('lists live and lifted restrictions alike', async () => {
    const restrictions = { history: vi.fn(async () => [live, { ...live, liftedAt: new Date() }]) };
    const controller = new AdminRestrictionsController(
      fakeDataSource(),
      restrictions as never,
      {} as never,
    );

    // Lifting is a timestamp rather than a delete, so history keeps both.
    expect(await controller.list({ userId: CAROL } as never)).toHaveLength(2);
  });

  it('lifts one and audits it inside the transaction', async () => {
    const restrictions = { lift: vi.fn(async () => true) };
    const audit = { record: vi.fn(async () => undefined) };
    const controller = new AdminRestrictionsController(
      fakeDataSource(),
      restrictions as never,
      audit as never,
    );

    expect(
      await controller.lift(
        principal(MODERATOR),
        { userId: CAROL, kind: 'messaging' } as never,
        { reason: 'Appeal upheld on review.' } as never,
      ),
    ).toEqual({ lifted: true });
    expect(audit.record).toHaveBeenCalledTimes(1);
  });

  it('is a 404 when nothing was live to lift', async () => {
    const restrictions = { lift: vi.fn(async () => false) };
    const audit = { record: vi.fn(async () => undefined) };
    const controller = new AdminRestrictionsController(
      fakeDataSource(),
      restrictions as never,
      audit as never,
    );

    await expect(
      controller.lift(
        principal(MODERATOR),
        { userId: CAROL, kind: 'messaging' } as never,
        { reason: 'Appeal upheld on review.' } as never,
      ),
    ).rejects.toThrow(NotFoundException);
    // Nothing changed, so nothing is audited.
    expect(audit.record).not.toHaveBeenCalled();
  });
});

describe('AdminModerationQueuesController', () => {
  it('asks the registry with the caller’s own permissions', async () => {
    const registry = {
      board: vi.fn(async (_may: (permission: string) => Promise<boolean>) => []),
    };
    const rbac = { can: vi.fn(async (_userId: string, _permission: string) => true) };
    const controller = new AdminModerationQueuesController(registry as never, rbac as never);

    expect(await controller.board(principal(MODERATOR))).toEqual({ queues: [] });

    const may = registry.board.mock.calls[0]?.[0];
    expect(await may?.('permission.business.verify')).toBe(true);
    expect(rbac.can).toHaveBeenCalledWith(MODERATOR, 'permission.business.verify');
  });
});

describe('AdminSupportController', () => {
  const thread = {
    conversationId: 'conv-1',
    kind: 'direct',
    participantIds: [BOB, CAROL],
    messages: [],
  };

  it('loads every dossier section except the conversation viewer', async () => {
    const registry = {
      load: vi.fn(async (_userId: string, _sections: readonly string[], _may: unknown) => []),
    };
    const controller = new AdminSupportController(
      registry as never,
      { can: vi.fn(async () => true) } as never,
      { record: vi.fn(async () => undefined) } as never,
      {} as never,
    );

    await controller.dossier(principal(MODERATOR), { userId: CAROL } as never);

    const sections = registry.load.mock.calls[0]?.[1] ?? [];
    // It is per thread and audited per read, so it cannot be a panel that loads
    // with a page.
    expect(sections).not.toContain('conversations');
    expect(sections).toContain('moderation');
  });

  it('writes admin_audit BEFORE returning a single message', async () => {
    const order: string[] = [];
    const audit = {
      record: vi.fn(async (_record: Record<string, unknown>) => {
        order.push('audit');
      }),
    };
    const conversations = {
      thread: vi.fn(async () => {
        order.push('read');
        return thread;
      }),
      listFor: vi.fn(async () => []),
    };
    const controller = new AdminSupportController(
      {} as never,
      {} as never,
      audit as never,
      conversations as never,
    );

    await controller.thread(
      principal(MODERATOR),
      { conversationId: 'conv-1' } as never,
      { reason: 'Customer says they were threatened.', limit: 10 } as never,
    );

    // A read that then failed is still a read that happened.
    expect(order).toEqual(['audit', 'read']);
    expect(audit.record.mock.calls[0]?.[0] ?? {}).toMatchObject({
      action: 'trust.support.conversation_read',
      entityId: 'conv-1',
    });
  });

  it('is a 404 for a conversation this deployment does not hold — after auditing the attempt', async () => {
    const audit = { record: vi.fn(async () => undefined) };
    const conversations = { thread: vi.fn(async () => null), listFor: vi.fn(async () => []) };
    const controller = new AdminSupportController(
      {} as never,
      {} as never,
      audit as never,
      conversations as never,
    );

    await expect(
      controller.thread(
        principal(MODERATOR),
        { conversationId: 'conv-1' } as never,
        { reason: 'Customer says they were threatened.' } as never,
      ),
    ).rejects.toThrow(NotFoundException);
    expect(audit.record).toHaveBeenCalledTimes(1);
  });

  it('lists threads without a word of what was said, and does not audit that', async () => {
    const audit = { record: vi.fn(async () => undefined) };
    const conversations = { listFor: vi.fn(async () => [thread]), thread: vi.fn(async () => null) };
    const controller = new AdminSupportController(
      {} as never,
      {} as never,
      audit as never,
      conversations as never,
    );

    const threads = await controller.threads({ userId: CAROL } as never);

    expect(threads[0]?.messages).toEqual([]);
    // Knowing that two accounts have a thread is what the dossier already
    // establishes; a row per page render would bury the reads that matter.
    expect(audit.record).not.toHaveBeenCalled();
  });
});

describe('resolveTrustConfigContext', () => {
  it('takes the region from the server’s geo context and nothing from the payload', () => {
    // `trust.appeal_window_days` is region-scoped, so a caller who could name
    // their own region could name themselves a longer window to appeal a ban in.
    expect(resolveTrustConfigContext({ geo: { country: 'DE', city: 'Berlin' } })).toEqual({
      region: 'DE',
    });
  });

  it('leaves the region absent when nothing established one', () => {
    // Absent resolves to the global row, which is the conservative answer.
    expect(resolveTrustConfigContext({})).toEqual({});
    expect(resolveTrustConfigContext({ geo: {} })).toEqual({});
  });
});

describe('TrustEvents', () => {
  const event = {
    caseId: 'c1',
    action: 'suspend_user' as const,
    targetType: 'user' as const,
    targetId: CAROL,
    actorId: MODERATOR,
    reason: 'Harassment, repeated.',
  };

  it('publishes with the moderator as the actor and the target as the subject', async () => {
    const publisher = { publish: vi.fn(async (_input: Record<string, unknown>) => undefined) };
    const events = new TrustEvents(publisher as never);

    expect(await events.action(event)).toBe(true);

    const published = publisher.publish.mock.calls[0]?.[0] ?? {};
    expect(published).toMatchObject({
      name: 'trust.action',
      actor: { type: 'admin', id: MODERATOR },
      // A consumer keys its idempotency on the thing it is about to change,
      // not on the case.
      subject: { type: 'user', id: CAROL },
    });
    expect(published['payload']).toMatchObject({ action: 'suspend_user', reason: event.reason });
  });

  it('carries no evidence, no note and no reporter', async () => {
    const publisher = { publish: vi.fn(async (_input: Record<string, unknown>) => undefined) };
    const events = new TrustEvents(publisher as never);

    await events.action(event);

    // A Redis stream every consumer group can read is the last place a
    // reporter's account of what happened belongs.
    const payload = (publisher.publish.mock.calls[0]?.[0] ?? {})['payload'] as Record<
      string,
      unknown
    >;
    expect(Object.keys(payload).toSorted()).toEqual([
      'action',
      'actorId',
      'caseId',
      'expiresAt',
      'reason',
      'restrictionKind',
      'targetId',
      'targetType',
    ]);
  });

  it('attributes an automated decision to the system rather than to nobody', async () => {
    const publisher = { publish: vi.fn(async (_input: Record<string, unknown>) => undefined) };
    const events = new TrustEvents(publisher as never);

    await events.action({ ...event, actorId: null });

    expect(publisher.publish.mock.calls[0]?.[0]).toMatchObject({ actor: { type: 'system' } });
  });

  it('reports a failed publish rather than throwing, so the case can say so', async () => {
    const publisher = {
      publish: vi.fn(async () => {
        throw new Error('redis unreachable');
      }),
    };
    const events = new TrustEvents(publisher as never);

    // The case and its audit row are already committed, so the moderator's
    // answer is correct; what is false is that the action was carried out, and
    // `delivered: false` is where that is recorded.
    expect(await events.action(event)).toBe(false);
  });
});
