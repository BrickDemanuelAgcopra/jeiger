/**
 * `ai-presentation.ts` — the two rules `apps/web` and `apps/mobile` both apply
 * about an AI answer (P84f).
 */

import { describe, expect, it } from 'vitest';

import {
  AI_DENIAL_STEPS,
  aiDenialStep,
  DENY_REASONS,
  hasGiftIdeas,
  hasPhotoInsights,
  hasProfileGuidance,
  GIFT_SUGGESTIONS_UNAVAILABLE,
  PHOTO_INSIGHTS_UNAVAILABLE,
  PROFILE_GUIDANCE_UNAVAILABLE,
  type GiftSuggestion,
  type PhotoNote,
  type ProfileGuidanceTip,
} from '../src/index.js';

const MEDIA = '9a111111-0000-4000-8000-000000000001';
const PRODUCT = '9a111111-0000-4000-8000-000000000002';
const BUSINESS = '9a111111-0000-4000-8000-000000000003';

const SUGGESTION: GiftSuggestion = {
  productId: PRODUCT,
  productName: 'A chisel roll',
  businessId: BUSINESS,
  businessName: 'Anvil & Oak',
  why: 'their wishlist is all hand tools',
};

const TIP: ProfileGuidanceTip = { area: 'bio', label: 'About you', text: 'Say what you do.' };
const NOTE: PhotoNote = { mediaId: MEDIA, text: 'Cropped tight; step back a little.' };

describe('aiDenialStep', () => {
  it('words the four steps a reader can act on', () => {
    for (const step of AI_DENIAL_STEPS) expect(aiDenialStep(step)).toBe(step);
  });

  it('leaves every other pipeline step to the API’s own words', () => {
    // `role` and `quota` are `can()` steps with no consumer sentence: a quota
    // refusal carries its own reset and a role one is not a sentence a
    // consumer surface writes.
    const worded = new Set<string>(AI_DENIAL_STEPS);
    const rest = DENY_REASONS.filter((reason) => !worded.has(reason));
    expect(rest.length).toBeGreaterThan(0);
    for (const reason of rest) expect(aiDenialStep(reason)).toBeUndefined();
  });

  it('is undefined for a failure that was not a refusal at all', () => {
    // The event routes' `ai_unavailable`, a network failure, nothing.
    expect(aiDenialStep('ai_unavailable')).toBeUndefined();
    expect(aiDenialStep('network')).toBeUndefined();
    expect(aiDenialStep(undefined)).toBeUndefined();
  });
});

describe('whether an answer has anything in it', () => {
  it('says no to every shipped refusal shape', () => {
    expect(hasGiftIdeas(GIFT_SUGGESTIONS_UNAVAILABLE)).toBe(false);
    expect(hasProfileGuidance(PROFILE_GUIDANCE_UNAVAILABLE)).toBe(false);
    expect(hasPhotoInsights(PHOTO_INSIGHTS_UNAVAILABLE)).toBe(false);
  });

  it('says no to an available answer that is empty', () => {
    expect(hasGiftIdeas({ available: true, items: [] })).toBe(false);
    expect(hasProfileGuidance({ available: true, tips: [] })).toBe(false);
    expect(hasPhotoInsights({ available: true, best: null, notes: [] })).toBe(false);
  });

  it('says yes once there is content', () => {
    expect(hasGiftIdeas({ available: true, items: [SUGGESTION] })).toBe(true);
    expect(hasProfileGuidance({ available: true, tips: [TIP] })).toBe(true);
  });

  it('shows the photo answer when either half survived, because they fail apart', () => {
    expect(hasPhotoInsights({ available: true, best: null, notes: [NOTE] })).toBe(true);
    expect(
      hasPhotoInsights({
        available: true,
        best: { mediaId: MEDIA, why: 'you look up' },
        notes: [],
      }),
    ).toBe(true);
  });

  it('never shows content an unavailable answer somehow carried', () => {
    // `available: false` is the whole of the refusal; a caller must not draw a
    // list that arrived beside it.
    expect(hasGiftIdeas({ available: false, items: [SUGGESTION] })).toBe(false);
    expect(hasPhotoInsights({ available: false, best: null, notes: [NOTE] })).toBe(false);
  });
});
