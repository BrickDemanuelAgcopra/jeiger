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

import {
  createEventReasons,
  createResumeHref,
  createSignInHref,
  createUnavailableKey,
  resumeOf,
} from '@/lib/create-event-view';
import {
  cardAvailability,
  cardCreateEventDenials,
  cardQuotaResets,
  SIGNED_OUT_AVAILABILITY,
} from '@/lib/server/feed';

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
  it('offers the ungated writes and Gift this as sign-in entries (TASK-117n, q1301)', () => {
    // `upgrade` signed out means "an account": the entry is drawn, and the
    // feed sends the visitor to sign in.
    for (const action of ['like', 'wishlist', 'rate', 'gift'] as const) {
      expect(SIGNED_OUT_AVAILABILITY[action]).toBe('upgrade');
    }
  });

  it('offers both Create Event children as sign-in entries too (TASK-200, q1254)', () => {
    // Owner, 2026-10-26: everyone sees Create Event on every product card. A
    // signed-out press signs in and comes back to the product's create flow.
    expect(SIGNED_OUT_AVAILABILITY['create-meetup-event']).toBe('upgrade');
    expect(SIGNED_OUT_AVAILABILITY['create-date-event']).toBe('upgrade');
  });

  it('hides nothing a visitor could be offered', () => {
    expect(Object.values(SIGNED_OUT_AVAILABILITY)).not.toContain('hide');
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

describe('cardCreateEventDenials (TASK-200, q1254)', () => {
  it('names the reason for each child can() refused outright', () => {
    expect(
      cardCreateEventDenials({
        'create-meetup-event': deny('role'),
        'create-date-event': deny('mode'),
      }),
    ).toEqual({ 'create-meetup-event': 'role', 'create-date-event': 'mode' });
    for (const reason of ['flag', 'geo', 'mode', 'role'] as const) {
      expect(cardCreateEventDenials({ 'create-date-event': deny(reason) })).toEqual({
        'create-date-event': reason,
      });
    }
  });

  it('says nothing for an allowed child or one an upgrade reaches', () => {
    // Those are drawn as before: plain, or marked Upgrade (TASK-127).
    expect(
      cardCreateEventDenials({
        'create-meetup-event': allow(),
        'create-date-event': deny('plan'),
      }),
    ).toEqual({});
    expect(cardCreateEventDenials({ 'create-meetup-event': deny('quota') })).toEqual({});
  });

  it('reads only the two Create Event children', () => {
    expect(cardCreateEventDenials({ gift: deny('flag'), like: deny('role') })).toEqual({});
  });

  it('turns a signed-in refusal into a disabled child with its reason, never a hidden one', () => {
    const actions = { 'create-meetup-event': allow(), 'create-date-event': deny('mode') };
    const availability = cardAvailability(actions);
    const reasons = createEventReasons(cardCreateEventDenials(actions), (key) => `say:${key}`);

    // The card draws a child with a reason disabled whatever `availability` says.
    expect(availability['create-date-event']).toBe('hide');
    expect(reasons).toEqual({ 'create-date-event': 'say:dateMode' });
    expect(availability['create-meetup-event']).toBe('allow');
    expect(reasons['create-meetup-event']).toBeUndefined();
  });
});

describe('the create-event view (TASK-200, q1254)', () => {
  it('picks Date Mode for a date refused for mode, and the reason itself otherwise', () => {
    expect(createUnavailableKey('create-date-event', 'mode')).toBe('dateMode');
    expect(createUnavailableKey('create-meetup-event', 'mode')).toBe('meetupMode');
    for (const reason of ['flag', 'geo', 'role'] as const) {
      expect(createUnavailableKey('create-date-event', reason)).toBe(reason);
    }
  });

  it('signs in to come back to the product’s own create flow', () => {
    expect(createResumeHref('p-1', 'create-date-event')).toBe('/products/p-1?create=date');
    expect(createResumeHref('p-1', 'create-meetup-event')).toBe('/products/p-1?create=meetup');
    expect(createSignInHref('p-1', 'create-date-event')).toBe(
      `/login?next=${encodeURIComponent('/products/p-1?create=date')}`,
    );
  });

  it('resumes only the two values it writes', () => {
    expect(resumeOf('date')).toBe('create-date-event');
    expect(resumeOf('meetup')).toBe('create-meetup-event');
    for (const value of [undefined, '', 'gift', ['date'], 'DATE']) {
      expect(resumeOf(value)).toBeUndefined();
    }
  });
});
