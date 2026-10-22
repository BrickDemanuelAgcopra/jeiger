/**
 * `HOME-3`'s card-action availability, as this app resolves it.
 *
 * `MasonryPage.actions` is a full `Decision` per action, and `ProductCard`
 * takes a `GateOutcome` — because a component may not read a deny reason.
 * `cardAvailability` is the conversion, and `SIGNED_OUT_AVAILABILITY` is the
 * answer for a visitor there is nobody to ask about.
 *
 * The property worth protecting is the *direction* of every default: an action
 * with no answer must not render as allowed. That is the same posture every
 * step of the PDD §6 pipeline takes, and it is the one a refactor quietly
 * inverts.
 */

import { describe, expect, it } from 'vitest';
import { PRODUCT_CARD_ACTIONS, allow, deny } from '@jeiger/contracts';

import { cardAvailability, cardQuotaResets, SIGNED_OUT_AVAILABILITY } from '@/lib/server/feed';

describe('cardAvailability', () => {
  it('maps an allow to allow', () => {
    expect(cardAvailability({ like: allow() }).like).toBe('allow');
  });

  it('maps the denials a user can act on to an upgrade prompt', () => {
    // `plan` and `quota` are things somebody can do something about; the rest
    // are not. `gateOutcome` owns that split and this must not restate it.
    expect(cardAvailability({ gift: deny('plan') }).gift).toBe('upgrade');
    expect(cardAvailability({ gift: deny('quota') }).gift).toBe('upgrade');
  });

  it('hides the denials a user cannot act on', () => {
    // A disabled control with no explanation advertises an unreleased feature,
    // names a country restriction, or tells somebody what a colleague can do.
    for (const reason of ['flag', 'geo', 'mode', 'role'] as const) {
      expect(cardAvailability({ gift: deny(reason) }).gift).toBe('hide');
    }
  });

  it('leaves an action the page said nothing about undefined, which renders it', () => {
    // The ungated actions — `open`, `share`, `visit` — have no entry to look
    // up, and a card that hard-coded which entries have a gate is the branch
    // that goes stale the day one gains one.
    expect(cardAvailability({}).share).toBeUndefined();
  });

  it('converts every action the page carries', () => {
    const decisions = Object.fromEntries(PRODUCT_CARD_ACTIONS.map((action) => [action, allow()]));

    expect(Object.keys(cardAvailability(decisions))).toHaveLength(PRODUCT_CARD_ACTIONS.length);
  });
});

describe('cardQuotaResets (TASK-130b)', () => {
  it('names the actions refused only for a spent allowance, with when it comes back', () => {
    const resetsAt = '2026-11-01T00:00:00.000Z';
    expect(
      cardQuotaResets({
        'create-meetup-event': deny('quota', { resetsAt }),
        gift: deny('quota'),
        'create-date-event': deny('plan'),
        like: allow(),
      }),
    ).toEqual({ 'create-meetup-event': resetsAt, gift: null });
  });
});

describe('SIGNED_OUT_AVAILABILITY', () => {
  it('offers the ungated writes as sign-in entries (TASK-117n)', () => {
    // `upgrade` signed out means "an account": the entry is drawn, marked, and
    // the feed sends the visitor to sign in.
    for (const action of ['like', 'wishlist', 'rate'] as const) {
      expect(SIGNED_OUT_AVAILABILITY[action]).toBe('upgrade');
    }
  });

  it('hides what a flag may have switched off', () => {
    expect(SIGNED_OUT_AVAILABILITY.gift).toBe('hide');
    expect(SIGNED_OUT_AVAILABILITY['create-meetup-event']).toBe('hide');
    expect(SIGNED_OUT_AVAILABILITY['create-date-event']).toBe('hide');
  });

  it('leaves open, share and visit alone', () => {
    // A directory a visitor cannot share is not a directory, and those three
    // are the reason `/` is public in `lib/routes.ts`.
    expect(SIGNED_OUT_AVAILABILITY.open).toBeUndefined();
    expect(SIGNED_OUT_AVAILABILITY.share).toBeUndefined();
    expect(SIGNED_OUT_AVAILABILITY.visit).toBeUndefined();
  });

  it('names only real card actions', () => {
    const catalogued = new Set<string>(PRODUCT_CARD_ACTIONS);
    for (const action of Object.keys(SIGNED_OUT_AVAILABILITY)) {
      expect(catalogued).toContain(action);
    }
  });
});
