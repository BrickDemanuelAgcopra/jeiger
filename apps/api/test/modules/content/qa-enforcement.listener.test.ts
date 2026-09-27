/**
 * `QaEnforcementListener` — `trust.action remove_content` on a `qa` target.
 *
 * It ignores other actions and targets, resolves the id as a question then an
 * answer, drops an id that is neither, defaults the reason and the actor, and
 * never rethrows (a throw would redeliver for ever).
 */

import { describe, expect, it, vi } from 'vitest';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { QaEnforcementListener } from '../../../src/modules/content/qa/qa-enforcement.listener.js';

function listener(
  options: {
    question?: boolean;
    answer?: boolean;
    removed?: boolean;
    fail?: unknown;
  } = {},
) {
  const qa = {
    applyRemoval: vi.fn(async () => {
      if (options.fail !== undefined) throw options.fail;
      return options.removed ?? true;
    }),
  };
  const store = {
    findQuestion: vi.fn(async () => (options.question === true ? { id: 'p' } : null)),
    findAnswer: vi.fn(async () => (options.answer === true ? { id: 'p' } : null)),
  };
  return { qa, store, listener: new QaEnforcementListener(qa as never, store as never) };
}

const envelope = (payload: unknown) => ({ payload }) as DomainEventEnvelope;

describe('QaEnforcementListener', () => {
  it('ignores other actions, other targets and an absent payload', async () => {
    const h = listener({ question: true });
    await h.listener.handle(envelope({ action: 'warn', targetType: 'qa', targetId: 'p' }));
    await h.listener.handle(
      envelope({ action: 'remove_content', targetType: 'review', targetId: 'p' }),
    );
    await h.listener.handle(envelope(undefined));
    expect(h.store.findQuestion).not.toHaveBeenCalled();
  });

  it('applies nothing when the target names no post', async () => {
    const h = listener({ question: true });
    await h.listener.handle(envelope({ action: 'remove_content', targetType: 'qa', targetId: 7 }));
    expect(h.qa.applyRemoval).not.toHaveBeenCalled();
  });

  it('removes a question with the decision’s reason and actor', async () => {
    const h = listener({ question: true });
    await h.listener.handle(
      envelope({
        action: 'remove_content',
        targetType: 'qa',
        targetId: 'p',
        actorId: 'mod',
        reason: 'spam',
      }),
    );
    expect(h.qa.applyRemoval).toHaveBeenCalledWith('question', 'p', 'mod', 'spam');
    expect(h.store.findAnswer).not.toHaveBeenCalled();
  });

  it('falls back to an answer, a default reason and no actor', async () => {
    const h = listener({ answer: true, removed: false });
    await h.listener.handle(
      envelope({ action: 'remove_content', targetType: 'qa', targetId: 'p' }),
    );
    expect(h.qa.applyRemoval).toHaveBeenCalledWith('answer', 'p', null, 'Trust & Safety decision');
  });

  it('drops a post that no longer exists', async () => {
    const h = listener();
    await h.listener.handle(
      envelope({ action: 'remove_content', targetType: 'qa', targetId: 'p' }),
    );
    expect(h.qa.applyRemoval).not.toHaveBeenCalled();
  });

  it('swallows a failure, whatever was thrown', async () => {
    const error = listener({ question: true, fail: new Error('db') });
    await expect(
      error.listener.handle(
        envelope({ action: 'remove_content', targetType: 'qa', targetId: 'p' }),
      ),
    ).resolves.toBeUndefined();
    const odd = listener({ question: true, fail: 'odd' });
    await expect(
      odd.listener.handle(envelope({ action: 'remove_content', targetType: 'qa', targetId: 'p' })),
    ).resolves.toBeUndefined();
  });
});
