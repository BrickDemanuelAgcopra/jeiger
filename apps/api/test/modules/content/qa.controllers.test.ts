/**
 * The three Q&A controllers — each route's delegation, the signed-out defaults,
 * and `translate`'s refusal → HTTP table (by reason, never by message).
 */

import {
  BadRequestException,
  ForbiddenException,
  GoneException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { AdminQaController } from '../../../src/modules/content/qa/admin-qa.controller.js';
import { QaController, translate } from '../../../src/modules/content/qa/qa.controller.js';
import { QaThreadController } from '../../../src/modules/content/qa/qa-thread.controller.js';
import { QaRefusedError, type QaRefusal } from '../../../src/modules/content/qa/qa.service.js';
import type { RequestWithPrincipal } from '../../../src/modules/identity/current-user.decorator.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const principal = { id: 'user' } as Principal;
const signedOut = {} as RequestWithPrincipal;
const signedIn = { user: principal } as RequestWithPrincipal;

function fakeQa() {
  return {
    rules: vi.fn(async () => ({ rules: true })),
    list: vi.fn(async () => ({ items: [], total: 0 })),
    ask: vi.fn(async () => ({ id: 'q' })),
    get: vi.fn(async () => ({ id: 'q' })),
    answer: vi.fn(async () => ({ id: 'q' })),
    vote: vi.fn(async () => 4),
    edit: vi.fn(async () => ({ id: 'q' })),
    remove: vi.fn(async () => undefined),
    report: vi.fn(async () => ({ reported: true })),
    setFollow: vi.fn(async () => undefined),
    applyRemoval: vi.fn(
      async (
        _kind: string,
        _id: string,
        _actor: string | null,
        _reason: string,
        inside?: (manager: unknown) => Promise<unknown>,
      ) => {
        await inside?.('manager');
        return true;
      },
    ),
  };
}

describe('translate', () => {
  const cases: [QaRefusal, new (...args: never[]) => Error][] = [
    ['not_found', NotFoundException],
    ['disabled', ServiceUnavailableException],
    ['gone', GoneException],
    ['limit', ForbiddenException],
    ['category', ForbiddenException],
    ['not_author', ForbiddenException],
    ['own_answer', ForbiddenException],
    ['too_long', BadRequestException],
  ];

  it.each(cases)('maps %s to its HTTP exception', async (reason, type) => {
    await expect(
      translate(async () => {
        throw new QaRefusedError(reason, 'no');
      }),
    ).rejects.toBeInstanceOf(type);
  });

  it('marks a spent allowance as a quota refusal', async () => {
    const refusal = await translate(async () => {
      throw new QaRefusedError('limit', 'spent');
    }).catch((error: unknown) => error);
    expect((refusal as ForbiddenException).getResponse()).toEqual({
      message: 'spent',
      reason: 'quota',
    });
  });

  it('rethrows anything else untouched, and passes a value through', async () => {
    const odd = new Error('boom');
    await expect(
      translate(async () => {
        throw odd;
      }),
    ).rejects.toBe(odd);
    expect(await translate(async () => 7)).toBe(7);
  });
});

describe('QaController', () => {
  it('reads rules and lists for a signed-out reader with the defaults', async () => {
    const qa = fakeQa();
    const controller = new QaController(qa as never, {} as never);
    await controller.rules({ businessId: BUSINESS }, signedOut);
    expect(qa.rules).toHaveBeenCalledWith(BUSINESS, null);
    await controller.list({ businessId: BUSINESS }, {}, signedOut);
    expect(qa.list).toHaveBeenCalledWith(BUSINESS, null, {
      limit: 20,
      offset: 0,
      sort: 'helpful',
    });
  });

  it('passes the query and the principal through', async () => {
    const qa = fakeQa();
    const rag = { answer: vi.fn(async () => ({ available: false })) };
    const controller = new QaController(qa as never, rag as never);
    await controller.list(
      { businessId: BUSINESS },
      { limit: 5, offset: 10, sort: 'newest' },
      signedIn,
    );
    expect(qa.list).toHaveBeenCalledWith(BUSINESS, principal, {
      limit: 5,
      offset: 10,
      sort: 'newest',
    });
    await controller.ask({ businessId: BUSINESS }, { body: 'Q?' }, principal);
    expect(qa.ask).toHaveBeenCalledWith(BUSINESS, principal, 'Q?');
    expect(await controller.askAi({ businessId: BUSINESS }, { question: 'Q?' }, principal)).toEqual(
      {
        available: false,
      },
    );
    expect(rag.answer).toHaveBeenCalledWith(BUSINESS, 'Q?', principal);
  });
});

describe('QaThreadController', () => {
  it('delegates every post-scoped route', async () => {
    const qa = fakeQa();
    const controller = new QaThreadController(qa as never);
    const question = { questionId: 'q' };
    const answer = { answerId: 'a' };

    await controller.get(question, signedOut);
    expect(qa.get).toHaveBeenCalledWith('q', null);
    await controller.get(question, signedIn);
    expect(qa.get).toHaveBeenLastCalledWith('q', principal);

    await controller.answer(question, { body: 'A' }, principal);
    expect(qa.answer).toHaveBeenCalledWith('q', principal, 'A');
    expect(await controller.vote(answer, { helpful: true }, principal)).toEqual({
      helpfulCount: 4,
    });
    await controller.editAnswer(answer, { body: 'A2' }, principal);
    expect(qa.edit).toHaveBeenCalledWith('answer', 'a', principal, 'A2');
    await controller.removeAnswer(answer, principal);
    expect(qa.remove).toHaveBeenCalledWith('answer', 'a', principal);
    const report = { reason: 'spam' } as never;
    await controller.reportAnswer(answer, report, principal);
    expect(qa.report).toHaveBeenCalledWith('answer', 'a', principal, report);

    await controller.editQuestion(question, { body: 'Q2' }, principal);
    expect(qa.edit).toHaveBeenLastCalledWith('question', 'q', principal, 'Q2');
    await controller.removeQuestion(question, principal);
    expect(qa.remove).toHaveBeenLastCalledWith('question', 'q', principal);
    await controller.follow(question, principal);
    await controller.unfollow(question, principal);
    expect(qa.setFollow.mock.calls).toEqual([
      ['q', principal, true],
      ['q', principal, false],
    ]);
    await controller.reportQuestion(question, report, principal);
    expect(qa.report).toHaveBeenLastCalledWith('question', 'q', principal, report);
  });

  it('translates a refusal', async () => {
    const qa = fakeQa();
    qa.get.mockRejectedValueOnce(new QaRefusedError('not_found', 'none'));
    await expect(
      new QaThreadController(qa as never).get({ questionId: 'q' }, signedOut),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AdminQaController', () => {
  const created = new Date('2026-01-01T00:00:00Z');

  function admin() {
    const qa = fakeQa();
    const store = {
      listForModeration: vi.fn(async () => [
        {
          id: 'q',
          businessId: BUSINESS,
          authorId: null,
          body: null,
          status: 'removed',
          answerCount: 1,
          removalReason: 'spam',
          createdAt: created,
        },
      ]),
      countForModeration: vi.fn(async () => 1),
    };
    const values: Record<string, unknown> = {
      'qa.enabled_categories': ['cat'],
      'qa.limits': { questionMax: 10 },
      'qa.rag_prompt_key': 'qa.rag',
      'qa.rag_timeout_ms': 3000,
      'qa.rag_grounding': { reviews: 3 },
    };
    const config = { get: vi.fn(async (key: string) => values[key]) };
    const audit = { record: vi.fn(async () => undefined) };
    return {
      qa,
      store,
      audit,
      controller: new AdminQaController(
        qa as never,
        store as never,
        config as never,
        audit as never,
      ),
    };
  }

  it('lists every question with the defaults and maps each row', async () => {
    const h = admin();
    expect(await h.controller.questions({})).toEqual({
      items: [
        {
          id: 'q',
          businessId: BUSINESS,
          authorId: null,
          body: null,
          status: 'removed',
          answerCount: 1,
          removalReason: 'spam',
          createdAt: created.toISOString(),
        },
      ],
      total: 1,
    });
    expect(h.store.listForModeration).toHaveBeenCalledWith({
      businessId: undefined,
      statuses: undefined,
      limit: 20,
      offset: 0,
    });
    await h.controller.questions({
      businessId: BUSINESS,
      status: ['removed'],
      limit: 3,
      offset: 6,
    });
    expect(h.store.countForModeration).toHaveBeenLastCalledWith({
      businessId: BUSINESS,
      statuses: ['removed'],
      limit: 3,
      offset: 6,
    });
  });

  it('removes a question and an answer, auditing each inside the transaction', async () => {
    const h = admin();
    expect(
      await h.controller.removeQuestion({ questionId: 'q' }, { reason: 'spam' }, principal),
    ).toEqual({ applied: true });
    expect(
      await h.controller.removeAnswer({ answerId: 'a' }, { reason: 'rude' }, principal),
    ).toEqual({
      applied: true,
    });
    const [question, answer] = h.audit.record.mock.calls as unknown as [
      Record<string, unknown>,
      unknown,
    ][];
    expect(question?.[0]).toMatchObject({
      actorId: 'user',
      entityId: 'q',
      after: { status: 'removed', reason: 'spam' },
    });
    expect(question?.[1]).toBe('manager');
    expect(answer?.[0]).toMatchObject({ entityId: 'a', after: { reason: 'rude' } });
    expect(question?.[0]?.entityType).not.toBe(answer?.[0]?.entityType);
    expect(question?.[0]?.action).not.toBe(answer?.[0]?.action);
    expect(h.qa.applyRemoval.mock.calls[1]?.slice(0, 4)).toEqual(['answer', 'a', 'user', 'rude']);
  });

  it('explains the settings and where each is edited', async () => {
    const settings = await admin().controller.settings();
    expect(settings).toEqual({
      enabledCategories: ['cat'],
      limits: { questionMax: 10 },
      ragPromptKey: 'qa.rag',
      ragTimeoutMs: 3000,
      ragGrounding: { reviews: 3 },
      flagKeys: ['business_qa', 'ai_business_qa'],
      editors: {
        'qa.*': '/admin/config',
        business_qa: '/admin/flags',
        ai_business_qa: '/admin/flags',
        'qa.rag': '/admin/ai/prompts',
      },
    });
  });
});
