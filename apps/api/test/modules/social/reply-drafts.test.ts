/**
 * AI-drafted replies (TASK-333 · `INB-2`, `AI-1`): a draft is proposed to
 * somebody who may reply, and nothing here can send one.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { runBounded } from '../../../src/modules/ai/bounded-run.js';
import { ReviewReplyDraftService } from '../../../src/modules/content/reviews/review-reply-draft.service.js';
import { ReviewNotFoundError } from '../../../src/modules/content/reviews/review.store.js';
import { InboxRejectedError } from '../../../src/modules/social/inbox/business-inbox.service.js';
import { ReplyDraftService } from '../../../src/modules/social/inbox/automation/reply-draft.service.js';

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const THREAD = '22222222-2222-4222-8222-222222222222';
const CUSTOMER = '33333333-3333-4333-8333-333333333333';
const STAFF = '44444444-4444-4444-8444-444444444444';
const SRC = join(import.meta.dirname, '../../../src/modules');

interface Asked {
  key: string;
  variables: Record<string, string>;
  context: unknown;
  options: unknown;
}

function engine(answer: () => Promise<{ text: string }>) {
  const asked: Asked[] = [];
  return {
    asked,
    port: {
      run: (key: string, variables: Record<string, string>, context: unknown, options: unknown) => {
        asked.push({ key, variables, context, options });
        return answer();
      },
    },
  };
}

const CONFIG = {
  get: async (key: string) =>
    key === 'inbox.reply_draft_timeout_ms'
      ? 50
      : key === 'inbox.reply_draft_prompt_key'
        ? 'inbox.reply_draft'
        : 'review.reply_draft',
};

const line = (senderId: string | null, body: string, deletedAt: Date | null = null) => ({
  id: body,
  senderId,
  body,
  deletedAt,
});

function threadDrafts(
  ai: ReturnType<typeof engine>['port'] | null,
  // Newest first, as the store pages them.
  messages = [
    line(CUSTOMER, 'Is Saturday free?'),
    line(STAFF, 'Hello!'),
    line(null, 'Automatic reply: hi'),
  ],
) {
  return new ReplyDraftService(
    {
      thread: async (businessId: string) => {
        if (businessId !== BUSINESS) throw new InboxRejectedError('not_found', 'No such thread.');
        return { id: THREAD, title: 'Patio table', createdAt: new Date('2026-12-01T00:00:00Z') };
      },
      teamOf: async () => [STAFF],
    } as never,
    { page: async () => messages } as never,
    CONFIG as never,
    ai as never,
  );
}

const CONTEXT = { userId: STAFF, audience: 'business' as const, roles: [] };

describe('a draft for a thread', () => {
  it('shows the model who spoke and what was said, oldest first, and nobody’s identity', async () => {
    const ai = engine(async () => ({ text: '"Yes — Saturday at seven is free."' }));
    expect(await threadDrafts(ai.port).draftFor(BUSINESS, THREAD, CONTEXT)).toEqual({
      draft: 'Yes — Saturday at seven is free.',
      aiAvailable: true,
    });
    expect(ai.asked).toHaveLength(1);
    expect(ai.asked[0]?.key).toBe('inbox.reply_draft');
    expect(ai.asked[0]?.options).toEqual({ timeoutMs: 50 });
    expect(JSON.parse(ai.asked[0]?.variables['conversation'] ?? '[]')).toEqual([
      { from: 'system', text: 'Automatic reply: hi' },
      { from: 'business', text: 'Hello!' },
      { from: 'customer', text: 'Is Saturday free?' },
    ]);
    expect(JSON.stringify(ai.asked[0]?.variables)).not.toContain(CUSTOMER);
  });

  it('is "none" when the engine refuses, times out, answers nothing, or is absent', async () => {
    const refused = engine(async () => {
      throw new Error('ai_disabled');
    });
    const silent = engine(async () => ({ text: '   ' }));
    const slow = engine(() => new Promise(() => undefined));
    const answers = await Promise.all(
      [refused.port, silent.port, slow.port, null].map((ai) =>
        threadDrafts(ai).draftFor(BUSINESS, THREAD, CONTEXT),
      ),
    );
    expect(answers).toEqual(answers.map(() => ({ draft: null, aiAvailable: false })));
    expect(answers).toHaveLength(4);
  });

  it('does not ask the model when the customer has said nothing, or the words were deleted', async () => {
    const ai = engine(async () => ({ text: 'Hello?' }));
    const drafts = threadDrafts(ai.port, [
      line(STAFF, 'Hello!'),
      line(CUSTOMER, 'removed', new Date()),
    ]);
    expect(await drafts.draftFor(BUSINESS, THREAD, CONTEXT)).toEqual({
      draft: null,
      aiAvailable: true,
    });
    expect(ai.asked).toEqual([]);
  });

  it('refuses another business’s thread before anything is read or asked', async () => {
    const ai = engine(async () => ({ text: 'Hello.' }));
    await expect(
      threadDrafts(ai.port).draftFor('55555555-5555-4555-8555-555555555555', THREAD, CONTEXT),
    ).rejects.toBeInstanceOf(InboxRejectedError);
    expect(ai.asked).toEqual([]);
  });
});

describe('a draft for a review', () => {
  const principal = { id: STAFF, roles: [] } as never;

  function reviewDrafts(ai: ReturnType<typeof engine>['port'] | null, owner = true) {
    return new ReviewReplyDraftService(
      {
        require: async (id: string) => {
          if (id !== 'r1') throw new ReviewNotFoundError(id);
          return {
            id,
            entityType: 'business',
            entityId: BUSINESS,
            rating: 2,
            text: 'Slow service.',
            userId: CUSTOMER,
          };
        },
      } as never,
      { canActAsOwner: async () => owner } as never,
      CONFIG as never,
      ai as never,
    );
  }

  it('shows the model the rating and the words, and not who wrote them', async () => {
    const ai = engine(async () => ({ text: 'We are sorry about the wait.' }));
    expect(await reviewDrafts(ai.port).draftFor('r1', principal)).toEqual({
      draft: 'We are sorry about the wait.',
      aiAvailable: true,
    });
    expect(ai.asked[0]?.key).toBe('review.reply_draft');
    expect(ai.asked[0]?.variables).toEqual({ rating: '2', review: 'Slow service.' });
  });

  it('is only for somebody who may reply, and says so before the model is asked', async () => {
    const ai = engine(async () => ({ text: 'Hello.' }));
    await expect(reviewDrafts(ai.port, false).draftFor('r1', principal)).rejects.toMatchObject({
      reason: 'forbidden',
    });
    await expect(reviewDrafts(ai.port).draftFor('nope', principal)).rejects.toMatchObject({
      reason: 'not_found',
    });
    expect(ai.asked).toEqual([]);
  });

  it('is "none" when the engine refuses or is absent', async () => {
    const refused = engine(async () => {
      throw new Error('quota');
    });
    const answers = await Promise.all(
      [refused.port, null].map((ai) => reviewDrafts(ai).draftFor('r1', principal)),
    );
    expect(answers).toEqual([
      { draft: null, aiAvailable: false },
      { draft: null, aiAvailable: false },
    ]);
  });
});

describe('nothing here can send', () => {
  it('the draft services hold nothing that writes a message or a reply', () => {
    // The approval is structural: a draft only ever returns to the caller.
    for (const file of [
      'social/inbox/automation/reply-draft.service.ts',
      'content/reviews/review-reply-draft.service.ts',
      'ai/bounded-run.ts',
    ]) {
      const source = readFileSync(join(SRC, file), 'utf8').replaceAll(/\/\*[\s\S]*?\*\//gu, '');
      expect(source).not.toMatch(
        /MessageService|appendSystem|\.append\(|\.send\(|createReply|\.reply\(|NotificationsService/u,
      );
    }
  });

  it('the bounded call answers null without an engine, and passes the bound to it', async () => {
    expect(await runBounded(null, 'k', {}, {}, 10)).toBeNull();
    const ai = engine(async () => ({ text: 'ok' }));
    expect(await runBounded(ai.port as never, 'k', { a: 'b' }, {}, 10)).toBe('ok');
    expect(ai.asked[0]?.options).toEqual({ timeoutMs: 10 });
  });
});
