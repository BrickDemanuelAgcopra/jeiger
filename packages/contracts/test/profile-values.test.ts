/**
 * `validateProfileFieldValue` — one test per field type, plus the four rules
 * that are not about types (`PROF-2`, `PROF-3`).
 *
 * This is P18's first acceptance criterion, "validation tests per field type",
 * and it lives here rather than in `apps/api` because the validator is pure and
 * shared: `apps/web` renders the form from the same function the server refuses
 * with, and a test that only exercised the HTTP path would leave the clients
 * unasserted.
 *
 * The four non-type rules, each with its own block below:
 *
 * - **options** — an answer must name a real choice, whether the field's
 *   choices are inline or a content catalogue this file never reads.
 * - **`maxSelections`** — where `PROF-2`'s stated limits (intentions 2, prompts
 *   3, Opening Moves 3, Spotify 10) are actually enforced.
 * - **region availability** — a field the caller's country hides is refused on
 *   *write*, not merely omitted from the form.
 * - **media ownership** — a photo prompt may only point at the answerer's own
 *   photo.
 */

import { describe, expect, it } from 'vitest';

import {
  NO_REGION_RULES,
  PROFILE_FIELDS,
  profileFieldSeed,
  type ProfileField,
  type ProfileFieldRegionRules,
  type ProfileFieldType,
} from '../src/profile-fields.js';
import { validateProfileFieldValue, type ProfileFieldValueContext } from '../src/profile-values.js';

const MEDIA_A = '11111111-2222-4333-8444-555555555555';
const MEDIA_B = '22222222-2222-4333-8444-555555555555';

const CONTEXT: ProfileFieldValueContext = {
  country: 'US',
  textMaxLength: 200,
  numberMin: 0,
  numberMax: 500,
};

/** A catalogue row, defaulted to the least restrictive shape. */
function field(overrides: Partial<ProfileField> & { type: ProfileFieldType }): ProfileField {
  return {
    id: 'field-1',
    key: overrides.key ?? 'test_field',
    label: 'Test',
    section: 'basics',
    required: false,
    filterable: false,
    premium: false,
    recSignal: false,
    sensitive: false,
    visibilityDefault: 'public',
    maxSelections: null,
    unit: null,
    options: { source: 'none' },
    regionRules: NO_REGION_RULES,
    position: 0,
    status: 'active',
    createdAt: '2026-09-09T00:00:00.000Z',
    updatedAt: '2026-09-09T00:00:00.000Z',
    ...overrides,
  };
}

const ok = (
  subject: ProfileField,
  value: unknown,
  context: Partial<ProfileFieldValueContext> = {},
) => validateProfileFieldValue(subject, value, { ...CONTEXT, ...context });

/*
 * ---------------------------------------------------------------------------
 * One block per type
 * ---------------------------------------------------------------------------
 */

describe('the nine field types', () => {
  it('`date` takes a calendar date and refuses an instant', () => {
    const subject = field({ type: 'date', key: 'birthdate' });

    expect(ok(subject, '1994-03-17').ok).toBe(true);
    // A birthdate is not a moment: accepting an ISO datetime would store an
    // hour nobody meant and make two equal birthdays compare unequal.
    expect(ok(subject, '1994-03-17T00:00:00.000Z').ok).toBe(false);
    expect(ok(subject, '17/03/1994').ok).toBe(false);
    expect(ok(subject, 1994).ok).toBe(false);
  });

  it('`text` takes one string, bounded by the configured ceiling', () => {
    const subject = field({ type: 'text', key: 'occupation' });

    expect(ok(subject, 'Structural engineer').ok).toBe(true);
    expect(ok(subject, 'x'.repeat(200)).ok).toBe(true);
    expect(ok(subject, 'x'.repeat(201)).ok).toBe(false);
    // The ceiling is `profile.field_text_max_length`, not a constant: the same
    // value passes or fails depending on what the caller supplies.
    expect(ok(subject, 'x'.repeat(201), { textMaxLength: 500 }).ok).toBe(true);
    // Empty is a deletion, not a value.
    expect(ok(subject, '').ok).toBe(false);
    expect(ok(subject, '   ').ok).toBe(false);
  });

  it('`number` takes an integer inside the configured range', () => {
    const subject = field({ type: 'number', key: 'height', unit: 'cm' });

    expect(ok(subject, 178).ok).toBe(true);
    expect(ok(subject, 178.5).ok).toBe(false);
    expect(ok(subject, -1).ok).toBe(false);
    expect(ok(subject, 501).ok).toBe(false);
    expect(ok(subject, '178').ok).toBe(false);
  });

  it('`single_select` takes one option key', () => {
    const subject = field({
      type: 'single_select',
      key: 'gender',
      options: { source: 'inline', options: [{ key: 'woman', label: 'Woman', position: 0 }] },
    });

    expect(ok(subject, 'woman').ok).toBe(true);
    expect(ok(subject, ['woman']).ok).toBe(false);
  });

  it('`multi_select` takes a non-empty list of option keys', () => {
    const subject = field({
      type: 'multi_select',
      key: 'pronouns',
      options: {
        source: 'inline',
        options: [
          { key: 'she_her', label: 'she/her', position: 0 },
          { key: 'they_them', label: 'they/them', position: 1 },
        ],
      },
    });

    expect(ok(subject, ['she_her', 'they_them']).ok).toBe(true);
    expect(ok(subject, 'she_her').ok).toBe(false);
    // `[]` is a deletion, and a stored empty list would be indistinguishable
    // from absence while counting differently in the completion engine.
    expect(ok(subject, []).ok).toBe(false);
  });

  it('`prompt_answers` takes prompt/answer pairs', () => {
    const subject = field({
      type: 'prompt_answers',
      key: 'prompts',
      options: { source: 'catalog', catalog: 'prompts' },
    });
    const catalogKeys = ['ideal_sunday'];

    expect(
      ok(subject, [{ prompt: 'ideal_sunday', answer: 'Long walk.' }], { catalogKeys }).ok,
    ).toBe(true);
    // The written half may not be empty, and the shape is strict.
    expect(ok(subject, [{ prompt: 'ideal_sunday', answer: '' }], { catalogKeys }).ok).toBe(false);
    expect(ok(subject, [{ prompt: 'ideal_sunday' }], { catalogKeys }).ok).toBe(false);
    expect(ok(subject, ['Long walk.'], { catalogKeys }).ok).toBe(false);
  });

  it('`photo_prompt_answers` takes a prompt and a media id', () => {
    const subject = field({
      type: 'photo_prompt_answers',
      key: 'photo_prompts',
      options: { source: 'catalog', catalog: 'photo_prompts' },
    });
    const context = { catalogKeys: ['pet'], ownedMediaIds: [MEDIA_A] };

    expect(ok(subject, [{ prompt: 'pet', mediaId: MEDIA_A }], context).ok).toBe(true);
    // Not a free-text answer, and not an arbitrary string in the id slot.
    expect(ok(subject, [{ prompt: 'pet', answer: 'my dog' }], context).ok).toBe(false);
    expect(ok(subject, [{ prompt: 'pet', mediaId: 'not-a-uuid' }], context).ok).toBe(false);
  });

  it('`opening_moves` takes a prompt and the message it sends', () => {
    const subject = field({
      type: 'opening_moves',
      key: 'opening_moves',
      options: { source: 'catalog', catalog: 'opening_moves' },
    });
    const catalogKeys = ['best_meal'];

    expect(
      ok(subject, [{ prompt: 'best_meal', message: 'Best meal you have had?' }], { catalogKeys })
        .ok,
    ).toBe(true);
    // `message`, not `answer`: an Opening Move is not a statement about the
    // user, it is the first thing their match receives.
    expect(ok(subject, [{ prompt: 'best_meal', answer: 'Ramen' }], { catalogKeys }).ok).toBe(false);
  });

  it('`external_list` takes third-party items with an id and a name', () => {
    const subject = field({ type: 'external_list', key: 'spotify_artists' });

    expect(ok(subject, [{ id: '4Z8W4', name: 'Radiohead' }]).ok).toBe(true);
    expect(
      ok(subject, [
        { id: '4Z8W4', name: 'Radiohead', url: 'https://open.spotify.com/artist/4Z8W4' },
      ]).ok,
    ).toBe(true);
    // Strict: a field nobody decided to store cannot arrive in `value_json`.
    expect(ok(subject, [{ id: '4Z8W4', name: 'Radiohead', popularity: 88 }]).ok).toBe(false);
    expect(ok(subject, ['Radiohead']).ok).toBe(false);
  });
});

/*
 * ---------------------------------------------------------------------------
 * Options
 * ---------------------------------------------------------------------------
 */

describe('options', () => {
  it('refuses a key the field does not offer', () => {
    const subject = field({
      type: 'single_select',
      options: { source: 'inline', options: [{ key: 'a', label: 'A', position: 0 }] },
    });

    const refused = ok(subject, 'b');
    expect(refused.ok).toBe(false);
    expect(refused.ok === false && refused.errors[0]?.code).toBe('unknown_option');
  });

  it('says so plainly when a field has no options yet', () => {
    // The state every inline field and every catalogue ships in (ADR-023):
    // "not an option" would be true and useless.
    const subject = field({ type: 'single_select', options: { source: 'inline', options: [] } });

    const refused = ok(subject, 'anything');
    expect(refused.ok === false && refused.errors[0]?.code).toBe('no_options');
  });

  it('checks a catalogue-backed field against the keys it is given', () => {
    const subject = field({
      type: 'multi_select',
      options: { source: 'catalog', catalog: 'interests' },
    });

    expect(ok(subject, ['climbing'], { catalogKeys: ['climbing', 'pottery'] }).ok).toBe(true);
    expect(ok(subject, ['fencing'], { catalogKeys: ['climbing', 'pottery'] }).ok).toBe(false);
  });

  it('checks nothing for a field whose choices are not a list JEIGER holds', () => {
    // `source: 'none'` — a date, a number, free text, the Spotify list.
    const subject = field({ type: 'text' });
    expect(ok(subject, 'anything at all').ok).toBe(true);
  });

  it('refuses the same choice twice rather than de-duplicating it', () => {
    const subject = field({
      type: 'multi_select',
      options: {
        source: 'inline',
        options: [{ key: 'a', label: 'A', position: 0 }],
      },
    });

    const refused = ok(subject, ['a', 'a']);
    expect(refused.ok === false && refused.errors[0]?.code).toBe('duplicate_choice');
  });
});

/*
 * ---------------------------------------------------------------------------
 * maxSelections — PROF-2's four stated limits
 * ---------------------------------------------------------------------------
 */

describe('maxSelections', () => {
  it.each([
    ['intentions', 2],
    ['prompts', 3],
    ['opening_moves', 3],
    ['spotify_artists', 10],
  ])('enforces the catalogue limit on %s (%i)', (key, cap) => {
    // The seed's number, not a repeated literal: if `PROFILE_FIELDS` ever
    // disagreed with PROF-2 this test would still pass and the seed test would
    // fail, which is the right division of labour.
    expect(profileFieldSeed(key)?.maxSelections).toBe(cap);

    const seed = PROFILE_FIELDS.find((entry) => entry.key === key);
    expect(seed).toBeDefined();
    const subject = field({ ...seed!, id: 'x', createdAt: '', updatedAt: '', sensitive: false });

    const item = (index: number): unknown => {
      switch (subject.type) {
        case 'prompt_answers':
          return { prompt: `p${index}`, answer: 'a' };
        case 'opening_moves':
          return { prompt: `p${index}`, message: 'm' };
        case 'external_list':
          return { id: `i${index}`, name: 'n' };
        default:
          return `o${index}`;
      }
    };

    const catalogKeys = Array.from({ length: cap + 1 }, (_v, index) => `p${index}`);
    const options = Array.from({ length: cap + 1 }, (_v, index) => ({
      key: `o${index}`,
      label: `O${index}`,
      position: index,
    }));
    const withOptions =
      subject.options.source === 'inline'
        ? { ...subject, options: { source: 'inline' as const, options } }
        : subject;

    const atCap = Array.from({ length: cap }, (_v, index) => item(index));
    const overCap = Array.from({ length: cap + 1 }, (_v, index) => item(index));

    expect(ok(withOptions, atCap, { catalogKeys }).ok).toBe(true);

    const refused = ok(withOptions, overCap, { catalogKeys });
    expect(refused.ok).toBe(false);
    expect(refused.ok === false && refused.errors[0]?.code).toBe('too_many');
  });

  it('does not claim a scalar may have at most one of itself', () => {
    // `maxSelections` is `1` on every single-answer field, and the cap only
    // applies to a list — otherwise `birthdate` would be a one-element array.
    const subject = field({ type: 'date', maxSelections: 1 });
    expect(ok(subject, '1994-03-17').ok).toBe(true);
  });
});

/*
 * ---------------------------------------------------------------------------
 * Region availability — the second acceptance criterion's write half
 * ---------------------------------------------------------------------------
 */

describe('region availability', () => {
  const hiddenInFrance: ProfileFieldRegionRules = {
    hiddenIn: ['FR'],
    visibleOnlyIn: [],
    requiredIn: [],
  };

  it('refuses a write to a field the caller’s country hides', () => {
    const subject = field({ type: 'text', regionRules: hiddenInFrance });

    expect(ok(subject, 'value', { country: 'DE' }).ok).toBe(true);

    const refused = ok(subject, 'value', { country: 'FR' });
    expect(refused.ok).toBe(false);
    expect(refused.ok === false && refused.errors[0]?.code).toBe('region_unavailable');
  });

  it('refuses a write from a caller whose country is unknown, for an allow-listed field', () => {
    // Fails closed in the same direction the read side does: showing the form
    // because geolocation was briefly unavailable is the failure that cannot be
    // undone once the answer is stored.
    const subject = field({
      type: 'text',
      regionRules: { hiddenIn: [], visibleOnlyIn: ['US'], requiredIn: [] },
    });

    expect(ok(subject, 'value', { country: 'US' }).ok).toBe(true);
    expect(ok(subject, 'value', { country: undefined }).ok).toBe(false);
  });

  it('refuses a write to a disabled field, with a different reason', () => {
    const subject = field({ type: 'text', status: 'disabled' });

    const refused = ok(subject, 'value');
    expect(refused.ok === false && refused.errors[0]?.code).toBe('field_disabled');
  });
});

/*
 * ---------------------------------------------------------------------------
 * Media ownership
 * ---------------------------------------------------------------------------
 */

describe('photo prompts and media ownership', () => {
  const subject = field({
    type: 'photo_prompt_answers',
    key: 'photo_prompts',
    options: { source: 'catalog', catalog: 'photo_prompts' },
  });

  it('refuses a media id the answerer does not own', () => {
    const refused = ok(subject, [{ prompt: 'pet', mediaId: MEDIA_B }], {
      catalogKeys: ['pet'],
      ownedMediaIds: [MEDIA_A],
    });

    expect(refused.ok).toBe(false);
    expect(refused.ok === false && refused.errors[0]?.code).toBe('media_not_owned');
  });

  it('checks nothing when the caller did not supply an ownership list', () => {
    // `undefined` is the caller asserting it checked elsewhere; `[]` is "this
    // account owns no media", and the two must not be the same.
    expect(ok(subject, [{ prompt: 'pet', mediaId: MEDIA_B }], { catalogKeys: ['pet'] }).ok).toBe(
      true,
    );
    expect(
      ok(subject, [{ prompt: 'pet', mediaId: MEDIA_B }], {
        catalogKeys: ['pet'],
        ownedMediaIds: [],
      }).ok,
    ).toBe(false);
  });
});

/*
 * ---------------------------------------------------------------------------
 * Error shape
 * ---------------------------------------------------------------------------
 */

describe('the errors it returns', () => {
  it('roots every path under the field, so a form can bind the message', () => {
    const subject = field({ type: 'prompt_answers', key: 'prompts' });

    const refused = ok(subject, [{ prompt: 'p', answer: '' }]);
    expect(refused.ok).toBe(false);
    expect(refused.ok === false && refused.errors[0]?.path.startsWith('fields.prompts')).toBe(true);
  });
});
