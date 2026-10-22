import { describe, expect, it } from 'vitest';

import {
  COST_SHARE_SCHEMES,
  DATE_EVENT_INVITEE_REFUSAL_MESSAGES,
  DATE_EVENT_INVITEE_REFUSALS,
  EVENT_STATES,
  EVENT_STATE_LABELS,
  PRODUCT_CARD_ACTIONS,
  PRODUCT_CARD_ACTION_FEATURE_KEYS,
  TERMINAL_EVENT_STATES,
  TWO_PARTY_SCHEMES,
  costShareRowSchema,
  costShareSchemeSchema,
  eventStateSchema,
  feedProductSchema,
  isTerminalEventState,
  PRODUCT_CARD_ACTION_QUOTA_KEYS,
  PRODUCT_CARD_MODE_PROMPT_ACTIONS,
  productCardActionDecision,
  productCardActionSchema,
  productCardModePrompts,
  schemeDefersApportionment,
} from '../src/event.js';
import { COST_SHARE_ERROR_CODES } from '../src/cost-share.js';
import { DENY_REASONS } from '../src/entitlement.js';
import { FEATURE_KEYS } from '../src/feature-keys.js';

describe('event state (PDD §8.1)', () => {
  it('carries exactly the six documented states, spelled as the PDD spells them', () => {
    expect(EVENT_STATES).toStrictEqual([
      'Draft',
      'Sent',
      'PartiallyAccepted',
      'Confirmed',
      'Cancelled',
      'Expired',
    ]);
  });

  it('rejects a state the document does not name', () => {
    // The web package previously used a lowercase `partial`; the rename is the
    // point of promoting this into contracts, so the old spelling must fail.
    expect(eventStateSchema.safeParse('partial').success).toBe(false);
    expect(eventStateSchema.safeParse('Partial').success).toBe(false);
    expect(eventStateSchema.safeParse('PartiallyAccepted').success).toBe(true);
  });

  it('labels every state', () => {
    for (const state of EVENT_STATES) {
      expect(EVENT_STATE_LABELS[state], state).toBeTruthy();
    }
    expect(EVENT_STATE_LABELS.PartiallyAccepted).toBe('Partially accepted');
  });

  it('treats confirmed, cancelled and expired as terminal, and nothing else', () => {
    for (const state of EVENT_STATES) {
      expect(isTerminalEventState(state), state).toBe(
        (TERMINAL_EVENT_STATES as readonly string[]).includes(state),
      );
    }
    expect(isTerminalEventState('Draft')).toBe(false);
    expect(isTerminalEventState('PartiallyAccepted')).toBe(false);
    expect(isTerminalEventState('Confirmed')).toBe(true);
  });
});

describe('cost-share scheme (PDD §8.3)', () => {
  it('carries exactly the five schemes in the apportionment engine', () => {
    expect(COST_SHARE_SCHEMES.toSorted()).toStrictEqual([
      'CUSTOM',
      'EQUAL',
      'FIFTY_FIFTY',
      'ORGANIZER_ALL',
      'RPS_CHALLENGE',
    ]);
    expect(costShareSchemeSchema.safeParse('SPLIT_EVENLY').success).toBe(false);
  });

  it('marks the two-participant schemes, which are the Date Event ones', () => {
    expect(TWO_PARTY_SCHEMES.toSorted()).toStrictEqual(['FIFTY_FIFTY', 'RPS_CHALLENGE']);
  });

  it('defers apportionment only under RPS_CHALLENGE', () => {
    // §8.3 returns `share_pct: null` for RPS and a number for everything else,
    // so a table has nothing to validate against 100% under that one scheme.
    for (const scheme of COST_SHARE_SCHEMES) {
      expect(schemeDefersApportionment(scheme), scheme).toBe(scheme === 'RPS_CHALLENGE');
    }
  });
});

describe('costShareRowSchema', () => {
  const row = { id: 'ravi', name: 'Ravi Menon', percent: 30 };

  it('accepts a whole-number percent inside 0…100', () => {
    expect(costShareRowSchema.safeParse(row).success).toBe(true);
    expect(costShareRowSchema.safeParse({ ...row, percent: 0 }).success).toBe(true);
    expect(costShareRowSchema.safeParse({ ...row, percent: 100 }).success).toBe(true);
  });

  it('refuses a fractional or out-of-range share', () => {
    expect(costShareRowSchema.safeParse({ ...row, percent: 33.3 }).success).toBe(false);
    expect(costShareRowSchema.safeParse({ ...row, percent: 101 }).success).toBe(false);
    expect(costShareRowSchema.safeParse({ ...row, percent: -1 }).success).toBe(false);
  });
});

describe('feedProductSchema (feature map §6)', () => {
  const product = {
    id: '1',
    name: 'Tonkotsu ramen set for two',
    business: 'Kōya Izakaya',
    priceMinor: 4800,
    currency: 'USD',
  };

  it('accepts an integer minor-unit price with an ISO 4217 currency', () => {
    expect(feedProductSchema.safeParse(product).success).toBe(true);
  });

  it('refuses float money, which CLAUDE.md forbids everywhere', () => {
    expect(feedProductSchema.safeParse({ ...product, priceMinor: 48.5 }).success).toBe(false);
  });

  it('refuses a currency that is not an ISO 4217 code', () => {
    expect(feedProductSchema.safeParse({ ...product, currency: 'usd' }).success).toBe(false);
    expect(feedProductSchema.safeParse({ ...product, currency: '$' }).success).toBe(false);
  });

  it('accepts the optional feed fields the masonry layout needs', () => {
    const parsed = feedProductSchema.safeParse({
      ...product,
      aspect: 1.25,
      featured: true,
      imageUrl: 'https://cdn.example.com/a.webp',
    });
    expect(parsed.success).toBe(true);
  });
});

describe('product card actions (feature map §6)', () => {
  it('covers every affordance the feature map lists on the card', () => {
    // Share and Visit Site as icons; Like, Wishlist, Rate, Gift this and
    // Create Event ▸ Meetup / Date in the meatball menu; plus opening the card.
    expect(PRODUCT_CARD_ACTIONS.toSorted()).toStrictEqual([
      'create-date-event',
      'create-meetup-event',
      'gift',
      'like',
      'open',
      'rate',
      'share',
      'visit',
      'wishlist',
    ]);
  });

  it('splits Create Event into its two kinds rather than one action plus a flag', () => {
    // A Meetup and a Date Event take different forms and different
    // entitlements, so a caller must not be able to handle "create" generically.
    expect(productCardActionSchema.safeParse('create_event').success).toBe(false);
    expect(productCardActionSchema.safeParse('create-meetup-event').success).toBe(true);
    expect(productCardActionSchema.safeParse('create-date-event').success).toBe(true);
  });

  it('maps the gated actions onto real feature keys', () => {
    for (const [action, key] of Object.entries(PRODUCT_CARD_ACTION_FEATURE_KEYS)) {
      expect(PRODUCT_CARD_ACTIONS as readonly string[]).toContain(action);
      expect(FEATURE_KEYS as readonly string[]).toContain(key);
    }
    expect(PRODUCT_CARD_ACTION_FEATURE_KEYS['create-date-event']).toBe('event.create.date');
  });

  it('leaves the ungated actions out of the map rather than mapping them to nothing', () => {
    expect(PRODUCT_CARD_ACTION_FEATURE_KEYS.open).toBeUndefined();
    expect(PRODUCT_CARD_ACTION_FEATURE_KEYS.share).toBeUndefined();
  });
});

describe('Date Event invitee refusals (P61, date_event.require_match)', () => {
  it('names the three ways the rule refuses, each with its own sentence', () => {
    expect(DATE_EVENT_INVITEE_REFUSALS).toStrictEqual([
      'not_an_account',
      'no_match_check',
      'not_a_match',
    ]);
    expect(Object.keys(DATE_EVENT_INVITEE_REFUSAL_MESSAGES).toSorted()).toStrictEqual(
      [...DATE_EVENT_INVITEE_REFUSALS].toSorted(),
    );
    const sentences = Object.values(DATE_EVENT_INVITEE_REFUSAL_MESSAGES);
    expect(new Set(sentences).size).toBe(sentences.length);
  });

  it('gives cost share field codes for the challenge and the match rule', () => {
    expect(COST_SHARE_ERROR_CODES).toEqual(
      expect.arrayContaining(['invitee_needs_account', 'invitee_not_a_match']),
    );
  });
});

describe('productCardActionDecision (TASK-127, HOME-3)', () => {
  const allowed = { allowed: true } as const;

  it('peeks the allowance a Meetup spends on publish', () => {
    expect(PRODUCT_CARD_ACTION_QUOTA_KEYS['create-meetup-event']).toBe('events.per_month');
  });

  it('shows the entry while the allowance lasts', () => {
    expect(productCardActionDecision(allowed, allowed)).toEqual(allowed);
    expect(productCardActionDecision(allowed, undefined)).toEqual(allowed);
  });

  it('marks it once the allowance is used up, or when the plan grants none', () => {
    const used = { allowed: false, reason: 'quota', resetsAt: '2026-11-01T00:00:00.000Z' } as const;
    expect(productCardActionDecision(allowed, used)).toEqual(used);
    const none = { allowed: false, reason: 'plan' } as const;
    expect(productCardActionDecision(allowed, none)).toEqual(none);
  });

  it('keeps the action\'s own refusal: not allowed at all is not "used up"', () => {
    const own = { allowed: false, reason: 'geo' } as const;
    expect(productCardActionDecision(own, { allowed: false, reason: 'quota' })).toEqual(own);
  });
});

describe('productCardModePrompts (TASK-145, HOME-3, q1238)', () => {
  it('lists Date Event alone', () => {
    expect(PRODUCT_CARD_MODE_PROMPT_ACTIONS).toStrictEqual(['create-date-event']);
  });

  it('prompts a Date Event refused for mode, and nothing refused for any other step', () => {
    for (const reason of DENY_REASONS) {
      const prompts = productCardModePrompts({
        'create-date-event': { allowed: false, reason },
        'create-meetup-event': { allowed: false, reason },
        gift: { allowed: false, reason },
      });
      expect(prompts).toStrictEqual(reason === 'mode' ? ['create-date-event'] : []);
    }
  });

  it('prompts nothing that is allowed or absent', () => {
    expect(productCardModePrompts({ 'create-date-event': { allowed: true } })).toStrictEqual([]);
    expect(productCardModePrompts({})).toStrictEqual([]);
  });
});
