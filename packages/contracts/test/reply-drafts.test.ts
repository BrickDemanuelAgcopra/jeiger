/**
 * AI-drafted replies — what a model's answer may become (TASK-333 · `INB-2`).
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { configKey } from '../src/config-keys.js';
import {
  NO_REPLY_DRAFT,
  REPLY_DRAFT_MAX,
  ReplyDraftSchema,
  cleanReplyDraft,
} from '../src/reply-drafts.js';

describe('a draft', () => {
  it('is the answer trimmed, without the quotes a model wraps it in', () => {
    expect(cleanReplyDraft('  Thanks for asking.  ')).toBe('Thanks for asking.');
    expect(cleanReplyDraft('"Thanks for asking."')).toBe('Thanks for asking.');
    expect(cleanReplyDraft('\u201CThanks for asking.\u201D')).toBe('Thanks for asking.');
    // Quotes inside the answer are the answer's own.
    expect(cleanReplyDraft('"Yes" is the answer, and "no" is too.')).toBe(
      '"Yes" is the answer, and "no" is too.',
    );
  });

  it('is nothing when the model said nothing', () => {
    for (const text of [null, undefined, '', '   ', '""']) {
      expect(cleanReplyDraft(text)).toBeNull();
    }
  });

  it('is cut at the limit, on a word where there is one', () => {
    const long = 'word '.repeat(600);
    const cut = cleanReplyDraft(long) ?? '';
    expect(cut.length).toBeLessThanOrEqual(REPLY_DRAFT_MAX);
    expect(cut.endsWith('word')).toBe(true);
    expect(cleanReplyDraft('x'.repeat(REPLY_DRAFT_MAX + 50))).toHaveLength(REPLY_DRAFT_MAX);
  });

  it('always fits the wire shape, whatever the model answered', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 5000 }), (text) => {
        const draft = cleanReplyDraft(text);
        expect(ReplyDraftSchema.safeParse({ draft, aiAvailable: draft !== null }).success).toBe(
          true,
        );
      }),
    );
  });

  it('has a closed answer for "none", and prompt keys an administrator can point elsewhere', () => {
    expect(ReplyDraftSchema.parse(NO_REPLY_DRAFT)).toEqual({ draft: null, aiAvailable: false });
    expect(ReplyDraftSchema.safeParse({ ...NO_REPLY_DRAFT, sent: true }).success).toBe(false);
    expect(configKey('inbox.reply_draft_prompt_key')?.default).toBe('inbox.reply_draft');
    expect(configKey('review.reply_draft_prompt_key')?.default).toBe('review.reply_draft');
  });
});
