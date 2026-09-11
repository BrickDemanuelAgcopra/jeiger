/**
 * The dating extension form, generated from the catalogue (`PROF-2`, `PROF-3`).
 *
 * What these assert is that **no dating field is written in `apps/web`**: the
 * control, the choices, the cap and the requiredness all come from the row, and
 * a fresh installation — where every options list is empty — produces a form
 * that says so rather than a screen of dead `<select>`s.
 */

import { describe, expect, it } from 'vitest';

import {
  isAnswered,
  isComposite,
  optionsFor,
  toFormField,
  toSections,
  type CatalogueField,
} from '@/lib/profile-form';

const BASE = {
  id: '11111111-2222-4333-8444-555555555555',
  label: 'A field',
  section: 'basics',
  required: false,
  filterable: true,
  premium: false,
  recSignal: false,
  sensitive: false,
  visibilityDefault: 'public',
  unit: null,
  regionRules: { hiddenIn: [], visibleOnlyIn: [], requiredIn: [] },
  position: 0,
  status: 'active',
  visible: true,
  createdAt: '2026-09-11T10:00:00.000Z',
  updatedAt: '2026-09-11T10:00:00.000Z',
} as const;

const option = (key: string, position = 0) => ({ key, label: key.toUpperCase(), position });

function field(overrides: Partial<CatalogueField>): CatalogueField {
  return {
    ...BASE,
    key: 'a_field',
    type: 'single_select',
    maxSelections: 1,
    options: { source: 'inline', options: [] },
    ...overrides,
  } as CatalogueField;
}

describe('which control a field renders as', () => {
  it('decides the three option-free types from the type alone', () => {
    expect(toFormField(field({ type: 'date', maxSelections: 1 })).kind).toBe('date');
    expect(toFormField(field({ type: 'text', maxSelections: 1 })).kind).toBe('text');
    expect(toFormField(field({ type: 'number', unit: 'cm', maxSelections: 1 })).kind).toBe(
      'number',
    );
  });

  it('renders an external list as something you connect, not something you type', () => {
    // `spotify_artists`: the answer arrives from `POST /me/profile/spotify/connect`.
    expect(toFormField(field({ type: 'external_list', maxSelections: 10 })).kind).toBe('external');
  });

  it('splits a short choice from a long one', () => {
    const short = field({
      type: 'single_select',
      options: { source: 'inline', options: [option('a'), option('b', 1)] },
    });
    const long = field({
      type: 'single_select',
      options: {
        source: 'inline',
        options: Array.from({ length: 12 }, (_, index) => option(`o${index}`, index)),
      },
    });

    expect(toFormField(short).kind).toBe('choice');
    expect(toFormField(long).kind).toBe('choice-long');
  });

  it('renders a multi-select capped at one as a choice, not a checkbox list', () => {
    // `favourite_interest` is a `multi_select` with `maxSelections: 1`. A
    // checkbox list that refuses the second tick would be a control that
    // invites a mistake.
    const favourite = field({
      type: 'multi_select',
      maxSelections: 1,
      options: { source: 'inline', options: [option('a'), option('b', 1)] },
    });

    expect(toFormField(favourite).kind).toBe('choice');
  });

  it('renders an uncapped multi-select as a checkbox list, and a long one as a listbox', () => {
    const few = field({
      type: 'multi_select',
      maxSelections: null,
      options: { source: 'inline', options: [option('a'), option('b', 1)] },
    });
    const many = field({
      type: 'multi_select',
      maxSelections: null,
      options: {
        source: 'inline',
        options: Array.from({ length: 30 }, (_, index) => option(`o${index}`, index)),
      },
    });

    expect(toFormField(few).kind).toBe('multi');
    expect(toFormField(many).kind).toBe('multi-long');
  });
});

describe('a catalogue nobody has filled in', () => {
  it('renders every option-backed field as uncatalogued rather than as an empty control', () => {
    // The fresh-installation case: every seeded inline list is `[]` and
    // nothing seeds `catalog_items`.
    for (const type of ['single_select', 'multi_select'] as const) {
      expect(toFormField(field({ type, options: { source: 'inline', options: [] } })).kind).toBe(
        'uncatalogued',
      );
    }
    for (const type of ['prompt_answers', 'photo_prompt_answers', 'opening_moves'] as const) {
      expect(
        toFormField(field({ type, options: { source: 'catalog', catalog: 'prompts' } })).kind,
      ).toBe('uncatalogued');
    }
  });

  it('names the catalogue so the form can say which list is missing', () => {
    const prompts = field({
      type: 'prompt_answers',
      maxSelections: 3,
      options: { source: 'catalog', catalog: 'prompts' },
    });

    expect(toFormField(prompts).catalog).toBe('prompts');
  });

  it('becomes a real control the moment an administrator writes the catalogue', () => {
    const prompts = field({
      type: 'prompt_answers',
      maxSelections: 3,
      options: { source: 'catalog', catalog: 'prompts' },
    });

    const built = toFormField(prompts, {
      prompts: [option('two_truths'), option('my_simple_joy', 1)],
    });

    expect(built.kind).toBe('composite');
    expect(built.options.map((entry) => entry.key)).toEqual(['two_truths', 'my_simple_joy']);
  });

  it('keeps the field visible rather than hiding it', () => {
    // Hiding it would make the Super Admin catalogue look broken: the field is
    // catalogued, it just has nothing in it yet.
    const sections = toSections([field({ key: 'gender', type: 'single_select' })]);
    expect(sections).toHaveLength(1);
    expect(sections[0]?.fields).toHaveLength(1);
  });
});

describe('options', () => {
  it('sorts by position, then by label, so two clients render the same order', () => {
    const built = optionsFor(
      field({
        options: {
          source: 'inline',
          options: [option('c', 2), option('b', 1), option('a', 1)],
        },
      }),
    );

    expect(built.map((entry) => entry.key)).toEqual(['a', 'b', 'c']);
  });

  it('reads a catalogue-backed field from the supplied catalogue and nowhere else', () => {
    const built = optionsFor(
      field({ type: 'multi_select', options: { source: 'catalog', catalog: 'interests' } }),
      { qualities: [option('kind')] },
    );

    // The wrong catalogue is not a fallback.
    expect(built).toEqual([]);
  });

  it('gives an option-free field no options', () => {
    expect(optionsFor(field({ type: 'number', options: { source: 'none' } }))).toEqual([]);
  });
});

describe('sections', () => {
  it('groups in catalogue order and keeps the fields in position order', () => {
    const sections = toSections([
      field({ key: 'star_sign', type: 'text', section: 'lifestyle', position: 5 }),
      field({ key: 'birthdate', type: 'date', section: 'basics', position: 0 }),
      field({ key: 'height', type: 'number', section: 'basics', position: 2 }),
    ]);

    expect(sections.map((entry) => entry.section)).toEqual(['basics', 'lifestyle']);
    expect(sections[0]?.fields.map((entry) => entry.field.key)).toEqual(['birthdate', 'height']);
  });

  it('drops a disabled field even though the API should never send one', () => {
    const sections = toSections([field({ key: 'gender', type: 'text', status: 'disabled' })]);
    expect(sections).toEqual([]);
  });

  it('carries the resolved requiredness through untouched', () => {
    // `opening_moves` has `requiredIn: ['CA']`, and the API resolves it — this
    // app never looks at a country.
    const built = toSections([field({ key: 'opening_moves', type: 'text', required: true })]);
    expect(built[0]?.fields[0]?.required).toBe(true);
  });
});

describe('whether an answer counts as given', () => {
  it('treats empty string, empty array, null and undefined as unanswered', () => {
    expect(isAnswered('')).toBe(false);
    expect(isAnswered('   ')).toBe(false);
    expect(isAnswered([])).toBe(false);
    expect(isAnswered(null)).toBe(false);
    expect(isAnswered(undefined)).toBe(false);
  });

  it('treats zero as an answer', () => {
    // A height of zero is nonsense, but it is a value somebody typed — and
    // reading it as "unanswered" would make the completion meter disagree with
    // the form in front of them.
    expect(isAnswered(0)).toBe(true);
    expect(isAnswered(false)).toBe(true);
  });

  it('treats a non-empty array or string as answered', () => {
    expect(isAnswered(['a'])).toBe(true);
    expect(isAnswered('Ada')).toBe(true);
  });
});

describe('composite types', () => {
  it('names exactly the three whose answers are lists of objects', () => {
    expect(isComposite('prompt_answers')).toBe(true);
    expect(isComposite('photo_prompt_answers')).toBe(true);
    expect(isComposite('opening_moves')).toBe(true);
    expect(isComposite('multi_select')).toBe(false);
    expect(isComposite('external_list')).toBe(false);
  });
});
