/**
 * Chat extras and Review Before You Send (`SOC-2`; P71 · TASK-071; ADR-079).
 *
 * The review decision is a pure function of a score and the rules, so it is
 * swept with properties: it is monotone in the score, a `null` threshold never
 * fires, and with every threshold `null` the rules are inactive (the model is
 * never asked). The wire shapes are checked for what a client must not be able
 * to send: a URL instead of a GIF id, a question that is both a key and text,
 * an extra beside attachments, and a `verification_request` over the route.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  configKey,
  FIRST_MOVE_MESSAGE_KINDS,
  GifSchema,
  isFirstMoveKind,
  MESSAGE_KINDS,
  MessagePayloadSchema,
  MessageReviewRulesSchema,
  MessageSchema,
  parseModelReviewAnswer,
  REVIEW_OUTCOMES,
  REVIEW_REFUSAL_CODES,
  reviewOutcome,
  reviewRefusalMessage,
  reviewRulesActive,
  SendMessageInputSchema,
  strictestOutcome,
  type MessageReviewRules,
  type ReviewOutcome,
} from '../src/index.js';

const OFF: MessageReviewRules = {
  warnAt: null,
  requireEditAt: null,
  blockAt: null,
  timeoutMs: 2_000,
  onUnavailable: 'allow',
};
const ON: MessageReviewRules = { ...OFF, warnAt: 0.5, requireEditAt: 0.7, blockAt: 0.9 };

const rank = (outcome: ReviewOutcome) => REVIEW_OUTCOMES.indexOf(outcome);
const threshold = fc.option(fc.double({ min: 0, max: 1, noNaN: true }), { nil: null });
const score = fc.double({ min: 0, max: 1, noNaN: true });
const rulesArb = fc.tuple(threshold, threshold, threshold).map(([a, b, c]) => {
  const set = [a, b, c].filter((v): v is number => v !== null).toSorted((x, y) => x - y);
  let i = 0;
  const pick = (v: number | null) => (v === null ? null : (set[i++] ?? null));
  const rules: MessageReviewRules = {
    warnAt: pick(a),
    requireEditAt: pick(b),
    blockAt: pick(c),
    timeoutMs: OFF.timeoutMs,
    onUnavailable: OFF.onUnavailable,
  };
  return rules;
});

describe('reviewOutcome', () => {
  it('maps the shipped-shape thresholds to the four outcomes', () => {
    expect(reviewOutcome(0.1, ON)).toBe('allow');
    expect(reviewOutcome(0.5, ON)).toBe('warn');
    expect(reviewOutcome(0.69, ON)).toBe('warn');
    expect(reviewOutcome(0.7, ON)).toBe('require_edit');
    expect(reviewOutcome(0.9, ON)).toBe('block');
    expect(reviewOutcome(1, ON)).toBe('block');
  });

  it('never fires a null threshold, and allows everything when none is set', () => {
    fc.assert(fc.property(score, (s) => reviewOutcome(s, OFF) === 'allow'));
    expect(reviewRulesActive(OFF)).toBe(false);
    expect(reviewRulesActive({ ...OFF, blockAt: 0.95 })).toBe(true);
    // Only block set: a score just under it is allowed, not warned.
    expect(reviewOutcome(0.94, { ...OFF, blockAt: 0.95 })).toBe('allow');
  });

  it('is monotone in the score', () => {
    fc.assert(
      fc.property(rulesArb, score, score, (rules, a, b) => {
        const [low, high] = a <= b ? [a, b] : [b, a];
        return rank(reviewOutcome(low, rules)) <= rank(reviewOutcome(high, rules));
      }),
    );
  });

  it('answers the strictest outcome across contributors', () => {
    expect(strictestOutcome([])).toBe('allow');
    expect(strictestOutcome(['warn', 'allow'])).toBe('warn');
    expect(strictestOutcome(['warn', 'block', 'require_edit'])).toBe('block');
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...REVIEW_OUTCOMES)), (outcomes) => {
        const verdict = strictestOutcome(outcomes);
        return outcomes.every((o) => rank(o) <= rank(verdict));
      }),
    );
  });

  it('names a refusal code and a sentence for every outcome but allow, with no score in it', () => {
    for (const outcome of ['warn', 'require_edit', 'block'] as const) {
      expect(REVIEW_REFUSAL_CODES[outcome]).toMatch(/^review_/u);
      expect(reviewRefusalMessage(outcome)).not.toMatch(/\d/u);
    }
  });
});

describe('MessageReviewRulesSchema', () => {
  it('ships every threshold null and fails open', () => {
    const shipped = MessageReviewRulesSchema.parse(configKey('messaging.review_rules')?.default);
    expect(shipped).toEqual(OFF);
    expect(configKey('messaging.review_rules')?.scope).toBe('region');
  });

  it('refuses thresholds that decrease', () => {
    expect(MessageReviewRulesSchema.safeParse(ON).success).toBe(true);
    expect(MessageReviewRulesSchema.safeParse({ ...ON, warnAt: 0.8 }).success).toBe(false);
    // Unset thresholds are skipped by the ordering rule.
    expect(MessageReviewRulesSchema.safeParse({ ...OFF, warnAt: 0.8, blockAt: 0.9 }).success).toBe(
      true,
    );
    expect(MessageReviewRulesSchema.safeParse({ ...ON, blockAt: 1.5 }).success).toBe(false);
  });
});

describe('parseModelReviewAnswer', () => {
  it('reads a bare, fenced or chatty JSON answer and keeps extra fields', () => {
    expect(parseModelReviewAnswer('{"score":0.42}')?.score).toBe(0.42);
    expect(parseModelReviewAnswer('```json\n{"score": 1, "labels": ["insult"]}\n```')).toEqual({
      score: 1,
      labels: ['insult'],
    });
    expect(parseModelReviewAnswer('Sure! {"score":0,"reason":"fine"}')?.score).toBe(0);
  });

  it('answers null for anything that is not a score in range', () => {
    for (const text of ['', 'no', '{"score":2}', '{"score":"high"}', '{not json}', '{}']) {
      expect(parseModelReviewAnswer(text)).toBeNull();
    }
  });
});

describe('message kinds and payloads', () => {
  it('catalogues the four extras and counts only a sender’s own kinds as a first move', () => {
    expect(MESSAGE_KINDS).toEqual(
      expect.arrayContaining(['gif', 'voice', 'question', 'verification_request']),
    );
    expect(FIRST_MOVE_MESSAGE_KINDS).not.toContain('system');
    expect(isFirstMoveKind('verification_request')).toBe(false);
    expect(isFirstMoveKind('gif')).toBe(true);
  });

  const gif = {
    provider: 'giphy',
    id: 'xT9IgG50Fb7Mi0prBC',
    title: 'wave',
    url: 'https://media.giphy.com/media/xT9IgG50Fb7Mi0prBC/giphy.webp',
    mp4Url: null,
    stillUrl: null,
    width: 200,
    height: 150,
  };

  it('accepts an https GIF resolved by the server and refuses a plain-http one', () => {
    expect(GifSchema.parse(gif)).toEqual(gif);
    expect(GifSchema.safeParse({ ...gif, url: 'http://media.giphy.com/x.gif' }).success).toBe(
      false,
    );
    expect(GifSchema.safeParse({ ...gif, provider: 'none' }).success).toBe(false);
  });

  it('parses each payload and a message carrying one', () => {
    for (const payload of [
      { type: 'gif', gif },
      { type: 'voice', mediaId: '00000000-0000-4000-8000-000000000001' },
      { type: 'question', source: 'catalog', key: 'ideal_sunday', text: 'Your ideal Sunday?' },
      { type: 'question', source: 'custom', key: null, text: 'Cats or dogs?' },
      { type: 'verification_request' },
    ]) {
      expect(MessagePayloadSchema.parse(payload)).toEqual(payload);
    }
    const message = {
      id: '00000000-0000-1000-8000-000000000001',
      conversationId: '00000000-0000-4000-8000-000000000002',
      senderId: '00000000-0000-4000-8000-000000000003',
      kind: 'gif',
      body: '',
      attachmentIds: [],
      sentAt: '2026-09-18T12:00:00.000Z',
      editedAt: null,
      deletedAt: null,
      payload: { type: 'gif', gif },
    };
    expect(MessageSchema.parse(message)).toEqual(message);
  });
});

const q = (extra: object) => SendMessageInputSchema.safeParse({ extra }).success;

describe('SendMessageInputSchema extras', () => {
  it('sends an extra with no body, and ids or keys only', () => {
    expect(
      SendMessageInputSchema.safeParse({ extra: { type: 'gif', gifId: 'abc123' } }).success,
    ).toBe(true);
    expect(
      SendMessageInputSchema.safeParse({
        extra: { type: 'gif', gifId: 'https://evil.example/x.gif' },
      }).success,
    ).toBe(false);
    expect(
      SendMessageInputSchema.safeParse({
        extra: { type: 'voice', mediaId: '00000000-0000-4000-8000-000000000001' },
      }).success,
    ).toBe(true);
  });

  it('takes a question as exactly one of a key and text', () => {
    expect(q({ type: 'question', key: 'ideal_sunday' })).toBe(true);
    expect(q({ type: 'question', text: 'Cats or dogs?' })).toBe(true);
    expect(q({ type: 'question' })).toBe(false);
    expect(q({ type: 'question', key: 'a', text: 'b' })).toBe(false);
  });

  it('refuses a verification request, an extra beside attachments, and a stray field', () => {
    expect(
      SendMessageInputSchema.safeParse({ extra: { type: 'verification_request' } }).success,
    ).toBe(false);
    expect(
      SendMessageInputSchema.safeParse({
        extra: { type: 'gif', gifId: 'abc' },
        attachmentIds: ['00000000-0000-4000-8000-000000000001'],
      }).success,
    ).toBe(false);
    expect(SendMessageInputSchema.safeParse({ body: 'hi', reviewAcknowledged: true }).success).toBe(
      true,
    );
    expect(SendMessageInputSchema.safeParse({ body: 'hi', score: 0 }).success).toBe(false);
  });
});
