/**
 * `BIZ-5`'s action row, as a decision rather than fourteen hand-written `if`s.
 *
 * The properties worth protecting are the ones a component would quietly get
 * wrong:
 *
 * - **the table is total** — a button `BIZ-5` names with no entry here is a
 *   button that silently never renders;
 * - **a missing precondition hides, it does not disable** — the `<Gate>`
 *   argument, applied to a listing rather than to an entitlement;
 * - **a precondition is checked before the account**, so a listing with no
 *   phone number does not show a signed-out visitor a sign-in wall in front of
 *   a Call button that would not exist anyway;
 * - **`anyOf` takes the best outcome**, so a viewer entitled to one kind of
 *   event still gets Create Event here.
 */

import { describe, expect, it } from 'vitest';

import {
  BUSINESS_ACTIONS,
  BUSINESS_ACTION_DEFINITIONS,
  declaredAttributeKeys,
  resolveBusinessActions,
  visibleBusinessActions,
  type BusinessActionContext,
} from '../src/business-actions.js';
import { FEATURE_KEYS } from '../src/feature-keys.js';
import { FLAG_KEYS } from '../src/flag-keys.js';

/** Signed in, a listing with nothing on it, no attributes, every flag off. */
function context(overrides: Partial<BusinessActionContext> = {}): BusinessActionContext {
  return {
    listing: {},
    attributeKeys: [],
    flags: {},
    features: {},
    signedIn: true,
    ...overrides,
  };
}

describe('the catalogue', () => {
  it('has an entry for every action and no others', () => {
    expect(Object.keys(BUSINESS_ACTION_DEFINITIONS).toSorted()).toEqual(
      [...BUSINESS_ACTIONS].toSorted(),
    );
  });

  it('names only real feature keys', () => {
    const keys = Object.values(BUSINESS_ACTION_DEFINITIONS).flatMap((definition) =>
      'anyOf' in definition.requires ? definition.requires.anyOf : [],
    );

    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(FEATURE_KEYS).toContain(key);
  });

  it('names only real flag keys', () => {
    const flags = Object.values(BUSINESS_ACTION_DEFINITIONS).flatMap((definition) =>
      definition.requires.kind === 'flag' ? [definition.requires.flag] : [],
    );

    expect(flags.length).toBeGreaterThan(0);
    const catalogued = new Set<string>(FLAG_KEYS.map((entry) => entry.key));
    for (const flag of flags) expect(catalogued).toContain(flag);
  });

  it('gives every action exactly one precondition', () => {
    // The union makes this true by construction; the test is here so a later
    // change to an object literal cannot quietly add a second condition.
    for (const definition of Object.values(BUSINESS_ACTION_DEFINITIONS)) {
      expect(Object.keys(definition.requires)).toHaveLength(
        definition.requires.kind === 'always' ? 1 : 2,
      );
    }
  });
});

describe('listing preconditions', () => {
  it('hides Call, Directions and Website on a listing that carries none of them', () => {
    const outcomes = resolveBusinessActions(context());

    expect(outcomes.call).toBe('hide');
    expect(outcomes.directions).toBe('hide');
    expect(outcomes.website).toBe('hide');
  });

  it('shows each one the moment the listing carries it', () => {
    const outcomes = resolveBusinessActions(
      context({ listing: { phone: true, website: true, location: true } }),
    );

    expect(outcomes.call).toBe('allow');
    expect(outcomes.directions).toBe('allow');
    expect(outcomes.website).toBe('allow');
  });

  it('lets a signed-out visitor call, get directions and open the website', () => {
    // None of the three needs an account. A directory that made you sign in to
    // read a phone number would not be a directory.
    const outcomes = resolveBusinessActions(
      context({ signedIn: false, listing: { phone: true, website: true, location: true } }),
    );

    expect(outcomes.call).toBe('allow');
    expect(outcomes.directions).toBe('allow');
    expect(outcomes.website).toBe('allow');
  });
});

describe('attribute preconditions', () => {
  it('hides all four while the taxonomy catalogues nothing — TAX-3 ships empty', () => {
    const outcomes = resolveBusinessActions(context());

    expect(outcomes.request_quote).toBe('hide');
    expect(outcomes.book).toBe('hide');
    expect(outcomes.reserve).toBe('hide');
    expect(outcomes.join_waitlist).toBe('hide');
  });

  it('shows one as soon as the listing declares its attribute', () => {
    const outcomes = resolveBusinessActions(context({ attributeKeys: ['reservations'] }));

    expect(outcomes.reserve).toBe('allow');
    // And only that one — declaring reservations does not imply waitlist.
    expect(outcomes.join_waitlist).toBe('hide');
  });

  it('asks a signed-out visitor to sign in rather than hiding a real capability', () => {
    const outcomes = resolveBusinessActions(
      context({ signedIn: false, attributeKeys: ['reservations'] }),
    );

    expect(outcomes.reserve).toBe('signin');
  });
});

describe('Order (P98c, PRD §12 q887)', () => {
  it('is keyed on the ordering links, never on the delivery attribute', () => {
    // Declaring delivery with nothing to open is a button with nothing behind it.
    expect(resolveBusinessActions(context({ attributeKeys: ['delivery'] })).order).toBe('hide');
    expect(resolveBusinessActions(context({ listing: { ordering: true } })).order).toBe('allow');
  });

  it('needs no account — the tap records a surface, never a person', () => {
    const outcomes = resolveBusinessActions(
      context({ signedIn: false, listing: { ordering: true } }),
    );

    expect(outcomes.order).toBe('allow');
  });
});

describe('flag preconditions', () => {
  it('hides Check-in while qr_checkin is off, including when it is simply absent', () => {
    expect(resolveBusinessActions(context()).check_in).toBe('hide');
    expect(resolveBusinessActions(context({ flags: { qr_checkin: false } })).check_in).toBe('hide');
  });

  it('shows it when the flag is on', () => {
    expect(resolveBusinessActions(context({ flags: { qr_checkin: true } })).check_in).toBe('allow');
  });
});

describe('venue preconditions', () => {
  /** A bookable venue — the listing half of Create Event here. */
  const venue = { venue: true } as const;

  it('hides Create Event here when neither kind is allowed', () => {
    expect(resolveBusinessActions(context({ listing: venue })).create_event).toBe('hide');
  });

  it('hides it on a listing that is not a bookable venue, whatever the viewer may create', () => {
    // P44. The button used to render on every listing, so a dentist's page
    // offered a flow that ended in "That business is not a bookable venue".
    const outcomes = resolveBusinessActions(
      context({ features: { 'event.create.meetup': 'allow', 'event.create.date': 'allow' } }),
    );
    expect(outcomes.create_event).toBe('hide');

    const upgrade = resolveBusinessActions(
      context({ signedIn: false, features: { 'event.create.meetup': 'upgrade' } }),
    );
    expect(upgrade.create_event).toBe('hide');
  });

  it('shows it when either kind is allowed', () => {
    const meetupOnly = resolveBusinessActions(
      context({
        listing: venue,
        features: { 'event.create.meetup': 'allow', 'event.create.date': 'hide' },
      }),
    );
    const dateOnly = resolveBusinessActions(
      context({
        listing: venue,
        features: { 'event.create.meetup': 'hide', 'event.create.date': 'allow' },
      }),
    );

    expect(meetupOnly.create_event).toBe('allow');
    expect(dateOnly.create_event).toBe('allow');
  });

  it('prompts an upgrade when a plan is the only thing in the way', () => {
    const outcomes = resolveBusinessActions(
      context({
        listing: venue,
        features: { 'event.create.meetup': 'upgrade', 'event.create.date': 'hide' },
      }),
    );

    expect(outcomes.create_event).toBe('upgrade');
  });

  it('prefers allow over upgrade when the two keys disagree', () => {
    const outcomes = resolveBusinessActions(
      context({
        listing: venue,
        features: { 'event.create.meetup': 'upgrade', 'event.create.date': 'allow' },
      }),
    );

    expect(outcomes.create_event).toBe('allow');
  });
});

describe('the ungated actions', () => {
  it('always offers Share and View products, signed in or not', () => {
    const out = resolveBusinessActions(context({ signedIn: false }));

    expect(out.share).toBe('allow');
    expect(out.view_products).toBe('allow');
  });

  it('needs an account for Save and Message', () => {
    expect(resolveBusinessActions(context({ signedIn: false })).save).toBe('signin');
    expect(resolveBusinessActions(context({ signedIn: false })).message).toBe('signin');
    expect(resolveBusinessActions(context()).save).toBe('allow');
    expect(resolveBusinessActions(context()).message).toBe('allow');
  });
});

describe('visibleBusinessActions', () => {
  it('drops the hidden ones and keeps BIZ-5’s order', () => {
    const outcomes = resolveBusinessActions(
      context({ listing: { phone: true }, attributeKeys: ['raq'] }),
    );

    expect(visibleBusinessActions(outcomes)).toEqual([
      'call',
      'message',
      'request_quote',
      'save',
      'share',
      'view_products',
    ]);
  });

  it('keeps an upgrade and a sign-in prompt visible — they are not denials to hide', () => {
    const outcomes = resolveBusinessActions(
      context({ listing: { venue: true }, features: { 'event.create.date': 'upgrade' } }),
    );

    expect(visibleBusinessActions(outcomes)).toContain('create_event');
  });
});

describe('declaredAttributeKeys', () => {
  /*
   * P94e: the rule the web's listing and the phone's both ask before
   * Reserve and Join Waitlist exist. A row is not a declaration — "no, we do
   * not take reservations" is a row too.
   */
  const keys = new Map([
    ['a1', 'reservations'],
    ['a2', 'waitlist'],
    ['a3', 'raq'],
    ['a4', 'appointments'],
    ['a5', 'delivery'],
    ['a6', 'wifi'],
  ]);

  it('counts a truthy value and nothing else', () => {
    expect(
      declaredAttributeKeys(
        {
          attributes: [
            { attributeId: 'a1', value: true },
            { attributeId: 'a2', value: false },
            { attributeId: 'a3', value: 0 },
            { attributeId: 'a4', value: '  ' },
            { attributeId: 'a5', value: [] },
            { attributeId: 'a6', value: ['opt'] },
          ],
        },
        keys,
      ),
    ).toEqual(['reservations', 'wifi']);
  });

  it('ignores an attribute the catalogue does not know', () => {
    expect(
      declaredAttributeKeys({ attributes: [{ attributeId: 'unknown', value: true }] }, keys),
    ).toEqual([]);
  });
});
