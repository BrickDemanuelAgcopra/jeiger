/**
 * The profile field catalogue (`PROF-3`, PDD §5.2 `profile_fields`).
 *
 * The first test is P16's acceptance criterion — "field catalog seed test
 * asserts limits (2/3/3/10)" — and the rest guard the four rules the catalogue
 * header states: every field is named by feature map §2, option lists ship
 * empty, pricing ships off, and the region rules fail closed in the direction
 * that keeps each rule true.
 */

import { describe, expect, it } from 'vitest';

import { CONTENT_CATALOGS } from '../src/content-catalogs.js';
import {
  NO_REGION_RULES,
  PREMIUM_FILTER_FIELD_KEYS,
  PROFILE_FIELDS,
  PROFILE_FIELD_CATALOGS,
  PROFILE_FIELD_COUNT,
  PROFILE_FIELD_TYPES,
  PROFILE_FIELD_VISIBILITIES,
  ProfileFieldRegionRulesSchema,
  ProfileFieldUpdateSchema,
  SENSITIVE_PROFILE_FIELD_KEYS,
  isSensitiveProfileField,
  profileFieldSeed,
  resolveProfileFieldForCountry,
  type ProfileFieldSeed,
} from '../src/profile-fields.js';

const seed = (key: string): ProfileFieldSeed => {
  const entry = profileFieldSeed(key);
  if (entry === undefined) throw new Error(`the catalogue has no ${key}`);
  return entry;
};

describe('the four limits PROF-2 states', () => {
  it('caps intentions at 2, prompts at 3, Opening Moves at 3 and Spotify at 10', () => {
    expect(seed('intentions').maxSelections).toBe(2);
    expect(seed('prompts').maxSelections).toBe(3);
    expect(seed('opening_moves').maxSelections).toBe(3);
    expect(seed('spotify_artists').maxSelections).toBe(10);
  });

  it('leaves every other multi-select uncapped, because §2 states no other number', () => {
    // A cap nobody wrote down would be a product decision shipped as behaviour;
    // `maxSelections` is an editable column precisely so one can be added.
    for (const key of ['pronouns', 'languages', 'orientation', 'interests', 'ethnicity']) {
      expect(seed(key).maxSelections, key).toBeNull();
    }
  });
});

describe('the catalogue', () => {
  it('covers every field feature map §2 names, and nothing beyond it', () => {
    expect(PROFILE_FIELDS.map((entry) => entry.key)).toEqual([
      'birthdate',
      'gender',
      'pronouns',
      'relationship_status',
      'life_phase',
      'job_area',
      'education',
      'occupation',
      'height',
      'languages',
      'drinking',
      'smoking',
      'exercise',
      'star_sign',
      'children',
      'religion',
      'political_views',
      'orientation',
      'who_i_want_to_date',
      'intentions',
      'interests',
      'favourite_interest',
      'qualities_admired',
      'causes_communities',
      'looking_to',
      'ethnicity',
      'prompts',
      'photo_prompts',
      'opening_moves',
      'spotify_artists',
    ]);
    expect(PROFILE_FIELD_COUNT).toBe(30);
  });

  it('holds no duplicate keys and names a source for every field', () => {
    expect(new Set(PROFILE_FIELDS.map((entry) => entry.key)).size).toBe(PROFILE_FIELD_COUNT);
    for (const entry of PROFILE_FIELDS) expect(entry.source, entry.key).toMatch(/Feature map §2/u);
  });

  it('uses only catalogued types, visibilities and content catalogues', () => {
    for (const entry of PROFILE_FIELDS) {
      expect(PROFILE_FIELD_TYPES, entry.key).toContain(entry.type);
      expect(PROFILE_FIELD_VISIBILITIES, entry.key).toContain(entry.visibilityDefault);
      if (entry.options.source === 'catalog') {
        expect(CONTENT_CATALOGS, entry.key).toContain(entry.options.catalog);
      }
    }
    expect(PROFILE_FIELD_CATALOGS).toEqual(
      expect.arrayContaining(['interests', 'qualities', 'causes', 'looking_to', 'prompts']),
    );
  });

  it('ships every inline option list empty, because no document writes one', () => {
    // Rule 3 in the catalogue header. Seeding a list of genders or ethnicities
    // would ship a product — and for several of these, a legal — decision.
    for (const entry of PROFILE_FIELDS) {
      if (entry.options.source !== 'inline') continue;
      expect(entry.options.options, entry.key).toEqual([]);
    }
  });

  it('ships premium off everywhere except the nine fields feature map §15 prices', () => {
    // The `entitlements` precedent: PRD §12 question 33 seeds no cell — and
    // the one place a document *does* state the price is §15's "advanced/
    // premium (height, exercise, education, religion, politics, drinking,
    // smoking, children, intentions)", seeded as `PREMIUM_FILTER_FIELD_KEYS`
    // at P65 (rule 4's third exception; PRD §12 q43 narrowed).
    expect(
      PROFILE_FIELDS.filter((entry) => entry.premium)
        .map((entry) => entry.key)
        .toSorted(),
    ).toEqual([...PREMIUM_FILTER_FIELD_KEYS].toSorted());
  });

  it('requires exactly one field, and it is the one age gating depends on', () => {
    expect(PROFILE_FIELDS.filter((entry) => entry.required).map((entry) => entry.key)).toEqual([
      'birthdate',
    ]);
  });

  it('derives filterable from the type rather than choosing it field by field', () => {
    for (const entry of PROFILE_FIELDS) {
      const structured = ['date', 'number', 'single_select', 'multi_select'].includes(entry.type);
      expect(entry.filterable, entry.key).toBe(structured);
    }
  });

  it('never makes ethnicity a recommendation signal, and hides it by default', () => {
    const ethnicity = seed('ethnicity');
    expect(ethnicity.recSignal).toBe(false);
    // §2's own words are "Ethnicity (show/hide) — Optional".
    expect(ethnicity.visibilityDefault).toBe('hidden');
    // Still filterable: §2 offers it as a field, and the two flags mean
    // different things.
    expect(ethnicity.filterable).toBe(true);
  });

  it('carries exactly one seeded region rule — Opening Moves', () => {
    const withRules = PROFILE_FIELDS.filter(
      (entry) =>
        entry.regionRules.hiddenIn.length > 0 ||
        entry.regionRules.visibleOnlyIn.length > 0 ||
        entry.regionRules.requiredIn.length > 0,
    );

    expect(withRules.map((entry) => entry.key)).toEqual(['opening_moves']);
    expect(seed('opening_moves').regionRules.requiredIn).toEqual(['CA']);
  });
});

describe('region rules', () => {
  const base = { required: false, status: 'active' as const };

  it('is visible and optional everywhere when no rule is written', () => {
    const field = { ...base, regionRules: NO_REGION_RULES };
    expect(resolveProfileFieldForCountry(field, 'DE')).toEqual({ visible: true, required: false });
    expect(resolveProfileFieldForCountry(field, undefined)).toEqual({
      visible: true,
      required: false,
    });
  });

  it('makes Opening Moves mandatory in CA and optional elsewhere', () => {
    const field = { ...base, regionRules: { hiddenIn: [], visibleOnlyIn: [], requiredIn: ['CA'] } };

    expect(resolveProfileFieldForCountry(field, 'CA')).toEqual({ visible: true, required: true });
    expect(resolveProfileFieldForCountry(field, 'de')).toEqual({ visible: true, required: false });
  });

  it('still requires it when the country could not be established', () => {
    // Fail closed in the direction that keeps a regulatory rule true: the cost
    // of being wrong is one extra prompt, not a waived obligation.
    const field = { ...base, regionRules: { hiddenIn: [], visibleOnlyIn: [], requiredIn: ['CA'] } };
    expect(resolveProfileFieldForCountry(field, undefined)).toEqual({
      visible: true,
      required: true,
    });
  });

  it('hides a field in an excluded country', () => {
    const field = { ...base, regionRules: { hiddenIn: ['FR'], visibleOnlyIn: [], requiredIn: [] } };
    expect(resolveProfileFieldForCountry(field, 'FR').visible).toBe(false);
    expect(resolveProfileFieldForCountry(field, 'BE').visible).toBe(true);
  });

  it('hides an allow-listed field from a caller whose country is unknown', () => {
    // The other fail-closed direction: an availability rule several of these
    // fields will be written for exists because a jurisdiction forbids
    // collecting the answer at all.
    const field = { ...base, regionRules: { hiddenIn: [], visibleOnlyIn: ['US'], requiredIn: [] } };

    expect(resolveProfileFieldForCountry(field, 'US').visible).toBe(true);
    expect(resolveProfileFieldForCountry(field, 'CA').visible).toBe(false);
    expect(resolveProfileFieldForCountry(field, undefined).visible).toBe(false);
  });

  it('never requires a field it does not show', () => {
    const field = {
      ...base,
      regionRules: { hiddenIn: ['CA'], visibleOnlyIn: [], requiredIn: ['CA'] },
    };
    expect(resolveProfileFieldForCountry(field, 'CA')).toEqual({ visible: false, required: false });
  });

  it('hides a disabled field wherever it is asked about', () => {
    expect(
      resolveProfileFieldForCountry(
        { required: true, status: 'disabled', regionRules: NO_REGION_RULES },
        'US',
      ),
    ).toEqual({ visible: false, required: false });
  });

  it('refuses a rule set that both hides a country and allows only it', () => {
    expect(
      ProfileFieldRegionRulesSchema.safeParse({
        hiddenIn: ['US'],
        visibleOnlyIn: ['US'],
        requiredIn: [],
      }).success,
    ).toBe(false);
  });
});

describe('what an administrator may change', () => {
  it('will not let a field change its key or its type', () => {
    // A stored `value_json` is shaped by the type, so changing it reinterprets
    // every answer already given.
    expect(ProfileFieldUpdateSchema.safeParse({ type: 'text' }).success).toBe(false);
    expect(ProfileFieldUpdateSchema.safeParse({ key: 'height_cm' }).success).toBe(false);
  });

  it('lets it change everything PROF-3 lists', () => {
    const parsed = ProfileFieldUpdateSchema.safeParse({
      required: true,
      filterable: false,
      premium: true,
      recSignal: true,
      visibilityDefault: 'matches',
      maxSelections: 5,
      options: { source: 'inline', options: [{ key: 'woman', label: 'Woman', position: 0 }] },
      regionRules: { hiddenIn: ['FR'], visibleOnlyIn: [], requiredIn: [] },
      status: 'disabled',
    });

    expect(parsed.success).toBe(true);
  });
});

describe('the four sensitive fields (P18)', () => {
  it('names exactly the four the P18 prompt does', () => {
    expect([...SENSITIVE_PROFILE_FIELD_KEYS].toSorted()).toEqual([
      'ethnicity',
      'orientation',
      'political_views',
      'religion',
    ]);
  });

  it('is a list every one of whose members is a real catalogue field', () => {
    // A typo here would be a field that is quietly *not* protected, which is
    // the failure mode a derived list has instead of a column.
    for (const key of SENSITIVE_PROFILE_FIELD_KEYS) {
      expect(profileFieldSeed(key), key).toBeDefined();
    }
  });

  it('ships every one of them hidden and off the recommendation signal', () => {
    // Both are forced by `defineField` after the spread, so a row cannot opt
    // out by stating its own value — which three of these four did before P18.
    for (const key of SENSITIVE_PROFILE_FIELD_KEYS) {
      const entry = profileFieldSeed(key);
      expect(entry?.visibilityDefault, key).toBe('hidden');
      expect(entry?.recSignal, key).toBe(false);
    }
  });

  it('leaves every other field alone', () => {
    // The rule applies to four rows, not to a section: `star_sign` and
    // `children` sit beside religion and political views and are not sensitive.
    expect(profileFieldSeed('star_sign')?.visibilityDefault).toBe('public');
    expect(profileFieldSeed('children')?.recSignal).toBe(true);
    expect(isSensitiveProfileField('star_sign')).toBe(false);
  });
});
