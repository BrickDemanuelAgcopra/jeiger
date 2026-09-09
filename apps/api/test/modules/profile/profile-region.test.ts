/**
 * P18's second acceptance criterion: **Opening Moves is mandatory in CA**
 * (feature map §2, `PROF-3`).
 *
 * The rule is one seeded `requiredIn: ['CA']` and one pure function, and it has
 * to hold in four places that could each disagree: the form a client renders,
 * the completion report, the refusal to clear an answer, and the write path
 * that must not accept an answer to a field the caller's region hides. All four
 * are asserted here against the **real** catalogue seed, so a change to
 * `PROFILE_FIELDS` fails this rather than quietly changing the rule.
 *
 * `CA` is read as ISO-3166-1 alpha-2 — **Canada** — which is ADR-023's working
 * answer to PRD §12 question 42, because that is the only alphabet
 * `region_rules_json` speaks. One administrator edit changes it if California
 * was meant.
 */

import { describe, expect, it } from 'vitest';
import { profileFieldSeed, validateProfileFieldValue } from '@jeiger/contracts';

import { ProfileValueService } from '../../../src/modules/profile/fields/profile-value.service.js';
import { RequiredFieldError } from '../../../src/modules/profile/fields/profile-value.service.js';
import { ProfileCompletionService } from '../../../src/modules/profile/completion/profile-completion.service.js';
import {
  CATALOGUE,
  FakeFieldService,
  FakeProfileStore,
  USER,
  fakeCatalogs,
  fakeConfig,
  fakeMedia,
  fieldFrom,
} from './support/fakes.js';

const OPENING_MOVES = 'opening_moves';
const CATALOG_KEYS = { opening_moves: ['best_meal'] };

const move = [{ prompt: 'best_meal', message: 'Best meal you have had?' }];

function service(store = new FakeProfileStore()) {
  const fields = new FakeFieldService();
  return {
    store,
    fields,
    values: new ProfileValueService(
      fields as never,
      fakeCatalogs(CATALOG_KEYS),
      store as never,
      fakeConfig(),
      fakeMedia(),
    ),
  };
}

describe('the seeded rule', () => {
  it('is one `requiredIn` entry and nothing else in the catalogue', () => {
    const seed = profileFieldSeed(OPENING_MOVES);
    expect(seed?.regionRules).toEqual({ hiddenIn: [], visibleOnlyIn: [], requiredIn: ['CA'] });

    // The *only* seeded region rule on the platform. A second one appearing
    // silently would mean a jurisdiction rule nobody reviewed.
    const withRules = CATALOGUE.filter(
      (field) =>
        field.regionRules.hiddenIn.length > 0 ||
        field.regionRules.visibleOnlyIn.length > 0 ||
        field.regionRules.requiredIn.length > 0,
    );
    expect(withRules.map((field) => field.key)).toEqual([OPENING_MOVES]);
  });
});

describe('the form a client renders', () => {
  it('marks Opening Moves required in CA and optional elsewhere', async () => {
    const { fields } = service();

    const inCanada = await fields.forCountry('CA');
    expect(inCanada.find((field) => field.key === OPENING_MOVES)?.required).toBe(true);

    const inGermany = await fields.forCountry('DE');
    expect(inGermany.find((field) => field.key === OPENING_MOVES)?.required).toBe(false);
  });

  it('still requires it of a caller whose country could not be established', async () => {
    // Feature map §2 calls the rule regulatory ("geo-regulatory rules"), so the
    // unknown fails *towards* the obligation: the cost of being wrong is one
    // extra prompt, and the cost the other way is a rule waived by an outage.
    const { fields } = service();
    const unlocated = await fields.forCountry(undefined);

    expect(unlocated.find((field) => field.key === OPENING_MOVES)?.required).toBe(true);
  });

  it('is case-insensitive about the country the request resolved', async () => {
    const { fields } = service();
    expect((await fields.forCountry('ca')).find((f) => f.key === OPENING_MOVES)?.required).toBe(
      true,
    );
  });
});

describe('the completion report', () => {
  it('lists Opening Moves as missing in CA and not in DE', async () => {
    const store = new FakeProfileStore();
    await store.ensure(USER);
    const { fields } = service(store);

    const completion = new ProfileCompletionService(fakeConfig(), fakeMedia());
    const input = {
      profile: (await store.find(USER)) as never,
      values: [],
    };

    const inCanada = await completion.compute({
      ...input,
      fields: await fields.forCountry('CA'),
      country: 'CA',
    });
    expect(inCanada.missingRequired).toContain(OPENING_MOVES);

    const inGermany = await completion.compute({
      ...input,
      fields: await fields.forCountry('DE'),
      country: 'DE',
    });
    expect(inGermany.missingRequired).not.toContain(OPENING_MOVES);
    // `birthdate` is the one field required everywhere, so DE is not simply
    // an empty list — which would make the CA assertion above prove nothing.
    expect(inGermany.missingRequired).toContain('birthdate');
  });
});

describe('clearing an answer', () => {
  it('is refused in CA while Date Mode is on, and allowed with it off', async () => {
    const store = new FakeProfileStore();
    const { values } = service(store);

    const actor = { userId: USER, country: 'CA', datingEnabled: true };
    await values.put(actor, OPENING_MOVES, { value: move });

    await expect(values.remove(actor, OPENING_MOVES)).rejects.toBeInstanceOf(RequiredFieldError);

    // Turning Date Mode off is the way out, which is the rule PROF-2 implies:
    // the dating extension binds on somebody using the dating product.
    await expect(values.remove({ ...actor, datingEnabled: false }, OPENING_MOVES)).resolves.toBe(
      true,
    );
  });

  it('is allowed in a country with no rule, even while Date Mode is on', async () => {
    const store = new FakeProfileStore();
    const { values } = service(store);

    const actor = { userId: USER, country: 'DE', datingEnabled: true };
    await values.put(actor, OPENING_MOVES, { value: move });

    await expect(values.remove(actor, OPENING_MOVES)).resolves.toBe(true);
  });
});

describe('writing to a field a region hides', () => {
  it('is refused, not merely absent from the form', async () => {
    // The write half of the same rule, on a field an administrator has hidden.
    // P16 only omitted such a field from `GET /profile-fields`; a client that
    // sent one anyway had nothing stopping it until P18.
    const hidden = fieldFrom(
      {
        ...profileFieldSeed('religion')!,
        regionRules: { hiddenIn: ['FR'], visibleOnlyIn: [], requiredIn: [] },
        options: { source: 'inline', options: [{ key: 'none', label: 'None', position: 0 }] },
      },
      0,
    );

    const store = new FakeProfileStore();
    const fields = new FakeFieldService([hidden]);
    const values = new ProfileValueService(
      fields as never,
      fakeCatalogs(),
      store as never,
      fakeConfig(),
      fakeMedia(),
    );

    await expect(
      values.put({ userId: USER, country: 'FR', datingEnabled: false }, 'religion', {
        value: 'none',
      }),
    ).rejects.toThrow(/not available in your region/u);

    await expect(
      values.put({ userId: USER, country: 'DE', datingEnabled: false }, 'religion', {
        value: 'none',
      }),
    ).resolves.toBeDefined();
  });
});

describe('the one rule, in one place', () => {
  it('is the same function the validator and the form both call', () => {
    // Two implementations of "is Opening Moves required here" would eventually
    // put a form and its own submit handler in disagreement, which is why
    // `resolveProfileFieldForCountry` is pure and shared.
    const field = CATALOGUE.find((entry) => entry.key === OPENING_MOVES)!;

    const refusedNowhere = validateProfileFieldValue(field, move, {
      country: 'CA',
      catalogKeys: CATALOG_KEYS.opening_moves,
      textMaxLength: 200,
      numberMin: 0,
      numberMax: 500,
    });

    // Required does not mean unwritable: the rule governs *clearing*, not
    // answering, and answering is exactly how the requirement is satisfied.
    expect(refusedNowhere.ok).toBe(true);
  });
});
