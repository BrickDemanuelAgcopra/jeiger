/**
 * P84a · `event-ai.ts` — what survives a model's answer, and what does not.
 *
 * Every test here is a statement about **untrusted text**. The two functions
 * exist because "a model picked a venue" and "a model named a string" are
 * different facts, and only one of them is safe to show somebody.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AI_REASON_MAX,
  parseEventDraft,
  parseEventPlan,
  partyTag,
  productTag,
  venueTag,
  previewCustomShareErrors,
  type EventPlanCandidates,
} from '../src/index.js';

const LIMITS = { title: 120, description: 10_000 };
const STEPS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];

const VENUE = '11111111-8484-4848-8484-848484848484';
const PRODUCT = '22222222-8484-4848-8484-848484848484';
const GUEST = '33333333-8484-4848-8484-848484848484';

const candidates: EventPlanCandidates = {
  venues: [{ tag: venueTag(0), value: { id: VENUE, name: 'The Ivy' } }],
  products: [{ tag: productTag(0), value: { id: PRODUCT, name: 'Set menu' } }],
  parties: [
    { tag: 'organizer', value: 'organizer' },
    { tag: partyTag(0), value: GUEST },
  ],
};

describe('parseEventDraft', () => {
  it('reads the two fields out of a completion', () => {
    const text = `Here you go: ${JSON.stringify({ title: 'Roast', description: 'A long lunch.' })}`;

    expect(parseEventDraft(text, LIMITS)).toEqual({ title: 'Roast', description: 'A long lunch.' });
  });

  it('refuses prose, the wrong shape and an empty field', () => {
    expect(parseEventDraft('Sure! How about a roast?', LIMITS)).toBeNull();
    expect(parseEventDraft(JSON.stringify({ title: 'Roast' }), LIMITS)).toBeNull();
    expect(parseEventDraft(JSON.stringify({ title: ' ', description: 'x' }), LIMITS)).toBeNull();
  });

  it('refuses a field longer than this deployment saves, rather than truncating it', () => {
    const text = JSON.stringify({ title: 'x'.repeat(41), description: 'A long lunch.' });

    // A title cut at the limit goes out under the model's name, and the
    // organizer never typed it. The caller's throw hands the quota back.
    expect(parseEventDraft(text, { title: 40, description: 10_000 })).toBeNull();
  });

  it('never invents a field, whatever the model answers', () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        const draft = parseEventDraft(text, LIMITS);
        if (draft === null) return true;
        return (
          draft.title.length > 0 &&
          draft.title.length <= LIMITS.title &&
          draft.description.length > 0 &&
          draft.description.length <= LIMITS.description
        );
      }),
    );
  });
});

/** A well-formed plan, with whichever field a test wants to spoil replaced. */
const answer = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    venue: 'V1',
    venueWhy: 'Big enough.',
    products: ['P1'],
    productsWhy: 'The set menu is the Theme.',
    split: [
      { party: 'organizer', pct: 50 },
      { party: 'G1', pct: 50 },
    ],
    splitWhy: 'Down the middle.',
    ...overrides,
  });

describe('parseEventPlan', () => {
  it('resolves every tag back to the value it was offered', () => {
    const plan = parseEventPlan(answer(), candidates, STEPS);

    expect(plan?.venue?.businessId).toBe(VENUE);
    expect(plan?.products.map((product) => product.productId)).toEqual([PRODUCT]);
    expect(plan?.split?.shares).toEqual([
      { party: 'organizer', pct: 50 },
      { party: GUEST, pct: 50 },
    ]);
  });

  it('matches a tag whatever case the model wrote it in', () => {
    expect(parseEventPlan(answer({ venue: 'v1' }), candidates, STEPS)?.venue).not.toBeNull();
  });

  it('drops an invented venue and an invented product', () => {
    const plan = parseEventPlan(answer({ venue: 'V9', products: ['P9', 'P1'] }), candidates, STEPS);

    expect(plan?.venue).toBeNull();
    // An unknown tag among known ones loses that entry, not the list: a model
    // that named one real product did find one real product.
    expect(plan?.products.map((product) => product.productId)).toEqual([PRODUCT]);
  });

  it('refuses a plan in which nothing was real', () => {
    expect(
      parseEventPlan(answer({ venue: 'V9', products: ['P9'], split: null }), candidates, STEPS),
    ).toBeNull();
  });

  it('drops a section whose reason is missing or too long', () => {
    expect(parseEventPlan(answer({ venueWhy: '  ' }), candidates, STEPS)?.venue).toBeNull();
    expect(
      parseEventPlan(answer({ productsWhy: 'x'.repeat(AI_REASON_MAX + 1) }), candidates, STEPS)
        ?.products,
    ).toEqual([]);
  });

  it('drops a split that names only some of the party', () => {
    const partial = answer({ split: [{ party: 'organizer', pct: 100 }] });

    // Remove a party and the percentages no longer add up to anybody's
    // hundred: a partial split is not a smaller split.
    expect(parseEventPlan(partial, candidates, STEPS)?.split).toBeNull();
  });

  it('drops a split naming a party it was not offered', () => {
    const forged = answer({
      split: [
        { party: 'organizer', pct: 50 },
        { party: 'G7', pct: 50 },
      ],
    });

    expect(parseEventPlan(forged, candidates, STEPS)?.split).toBeNull();
  });

  it('accepts exactly what the cost-share form would accept, and nothing else', () => {
    // The property that matters: the planner may never suggest a split the
    // save route would refuse. Stated as an equivalence against
    // `previewCustomShareErrors` — the engine's own checker — rather than as
    // a second copy of the rule.
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100 }),
        fc.integer({ min: 0, max: 100 }),
        (organizer, guest) => {
          const plan = parseEventPlan(
            answer({
              split: [
                { party: 'organizer', pct: organizer },
                { party: 'G1', pct: guest },
              ],
            }),
            candidates,
            STEPS,
          );
          const shares = [
            { party: 'organizer' as const, pct: organizer },
            { party: GUEST, pct: guest },
          ];
          const acceptable = previewCustomShareErrors(shares, STEPS).length === 0;
          return (plan?.split !== null && plan?.split !== undefined) === acceptable;
        },
      ),
    );
  });

  it('never returns a share for a party nobody offered, whatever the model answers', () => {
    const offered = new Set(candidates.parties.map((party) => party.value));
    fc.assert(
      fc.property(fc.string(), (text) => {
        const plan = parseEventPlan(text, candidates, STEPS);
        if (plan?.split == null) return true;
        return plan.split.shares.every((share) => offered.has(share.party));
      }),
    );
  });
});
