/**
 * Review Before You Send over a **mocked model** — TASK-071's acceptance
 * ("RBYS test with mocked model"; `SOC-2`, feature map §19; ADR-079).
 *
 * `AI_ENGINE` is replaced by a fake that answers whatever text a test puts in
 * it, so every path through the service is exercised without a vendor:
 *
 * - the four outcomes, from the model's score and `messaging.review_rules`;
 * - the three reasons the model is **not asked** (flag off, no threshold,
 *   empty text) — the shipped state sends no private text anywhere;
 * - the four ways the model cannot answer (a refusal, a timeout, prose, a
 *   score out of range), each decided by `onUnavailable`, both directions;
 * - what is logged: never the text.
 */

import { Logger } from '@nestjs/common';
import type { MessageReviewRules } from '@jeiger/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AiRefusedError, type AiEnginePort } from '../../../src/modules/ai/ai.port.js';
import { MessageReviewService } from '../../../src/modules/social/messaging/review/message-review.service.js';
import { FakeConfig } from '../identity/support/fakes.js';

const SENDER = '11111111-2222-4333-8444-555555555555';
const ON: MessageReviewRules = {
  warnAt: 0.5,
  requireEditAt: 0.7,
  blockAt: 0.9,
  timeoutMs: 200,
  onUnavailable: 'allow',
};

/** The model: answers `text`, or throws, or never answers. */
class FakeAi implements Pick<AiEnginePort, 'run'> {
  answer: string | Error | 'hang' = '{"score":0}';
  readonly calls: { promptKey: string; variables: Record<string, string>; userId?: string }[] = [];

  async run(
    promptKey: string,
    variables: Readonly<Record<string, string>>,
    context: { userId?: string },
  ) {
    this.calls.push({ promptKey, variables: { ...variables }, userId: context.userId });
    if (this.answer === 'hang') return new Promise<never>(() => undefined);
    if (this.answer instanceof Error) throw this.answer;
    return { text: this.answer } as never;
  }
}

function build(options: { flag?: boolean; rules?: MessageReviewRules } = {}) {
  const ai = new FakeAi();
  const config = new FakeConfig().set('messaging.review_rules', options.rules ?? ON);
  const flags = { isOn: vi.fn(async () => options.flag ?? true) };
  const service = new MessageReviewService(ai as never, config as never, flags as never);
  const review = (text: string) =>
    service.review({ text, senderId: SENDER, country: 'GB', surface: 'chat' });
  return { ai, flags, service, review };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Review Before You Send, with a mocked model', () => {
  it.each([
    ['{"score":0.1}', 'allow'],
    ['{"score":0.5}', 'warn'],
    ['{"score":0.75}', 'require_edit'],
    ['{"score":0.95,"labels":["threat"]}', 'block'],
  ] as const)('answers %s as %s', async (answer, outcome) => {
    const { ai, review } = build();
    ai.answer = answer;
    const verdict = await review('some words');
    expect(verdict.outcome).toBe(outcome);
    expect(verdict.skipped).toBeNull();
  });

  it('asks the configured prompt with the text and the sender, and nothing else', async () => {
    const { ai, review } = build();
    await review('  hello there  ');
    expect(ai.calls).toEqual([
      { promptKey: 'safety.message_review', variables: { text: 'hello there' }, userId: SENDER },
    ]);
  });

  it('does not ask the model when the flag is off, no threshold is set, or there is no text', async () => {
    const flagOff = build({ flag: false });
    expect(await flagOff.review('x')).toMatchObject({ outcome: 'allow', skipped: 'flag_off' });

    const shipped = build({
      rules: { ...ON, warnAt: null, requireEditAt: null, blockAt: null },
    });
    expect(await shipped.review('x')).toMatchObject({ outcome: 'allow', skipped: 'no_thresholds' });

    const empty = build();
    expect(await empty.review('   ')).toMatchObject({ outcome: 'allow', skipped: 'empty' });

    expect(flagOff.ai.calls.length + shipped.ai.calls.length + empty.ai.calls.length).toBe(0);
  });

  it.each([
    ['a refusal (no prompt row)', new AiRefusedError('unknown_prompt', 'no prompt')],
    ['prose', 'I think it is fine.'],
    ['a score out of range', '{"score":7}'],
  ])('treats %s as unavailable and follows onUnavailable', async (_label, answer) => {
    const open = build();
    open.ai.answer = answer;
    expect(await open.review('x')).toMatchObject({ outcome: 'allow', skipped: 'unavailable' });

    const closed = build({ rules: { ...ON, onUnavailable: 'block' } });
    closed.ai.answer = answer;
    expect(await closed.review('x')).toMatchObject({ outcome: 'block', skipped: 'unavailable' });
  });

  it('bounds the wait by timeoutMs rather than ai.timeout_ms', async () => {
    vi.useFakeTimers();
    try {
      const { ai, review } = build();
      ai.answer = 'hang';
      const pending = review('x');
      await vi.advanceTimersByTimeAsync(ON.timeoutMs);
      expect(await pending).toMatchObject({ outcome: 'allow', skipped: 'unavailable' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('never writes the text to a log, whatever the outcome', async () => {
    const lines: string[] = [];
    for (const level of ['log', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(Logger.prototype, level).mockImplementation((message: unknown) => {
        lines.push(String(message));
      });
    }
    const secret = 'my-very-private-sentence';
    const { ai, review } = build();
    ai.answer = '{"score":0.95}';
    await review(secret);
    ai.answer = new Error(`provider echoed ${secret}`);
    await review(secret);

    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join('\n')).not.toContain(secret);
  });
});
