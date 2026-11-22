/**
 * The venue type editor's reader (TASK-240, PRD TAX-5, q1347).
 *
 * Field lists are rows of boxes posted as JSON; these pin that a row becomes
 * exactly the definition `VenueFieldDefSchema` judges (only its type's boxes),
 * that a stored definition round-trips through the boxes unchanged, and that a
 * refusal keeps the schema's own `facilityFields.N…` path for the row to draw.
 */

import { VENUE_TYPE_SEED, VenueFieldListSchema } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  draftOfField,
  draftsOfJson,
  emptyFieldDraft,
  fieldOfDraft,
  optionsOfText,
  readVenueTypeCreateForm,
  readVenueTypePatchForm,
  rowErrors,
  venueTypeOutcomeOf,
  type VenueFieldDraft,
} from '@/lib/venue-types';

const CATEGORY = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5b6c';

function form(
  entries: Record<string, string | string[]>,
  lists: { facilityFields?: VenueFieldDraft[]; eventFields?: VenueFieldDraft[] } = {},
): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) {
    for (const entry of Array.isArray(value) ? value : [value]) data.append(key, entry);
  }
  data.append('facilityFields', JSON.stringify(lists.facilityFields ?? []));
  data.append('eventFields', JSON.stringify(lists.eventFields ?? []));
  return data;
}

/** The seeded pickleball court's "Play" field, as the editor's row. */
const PLAY = (VENUE_TYPE_SEED.find((seed) => seed.key === 'pickleball-court')?.eventFields ?? [])
  .filter((field) => field.key === 'play')
  .map(draftOfField);

const BASE = {
  key: 'pickleball-court',
  kind: 'sport',
  name: 'Pickleball court',
  unitNoun: 'court',
};

describe('fieldOfDraft', () => {
  it('sends only the boxes the type uses', () => {
    const draft: VenueFieldDraft = {
      ...emptyFieldDraft(),
      key: 'players',
      label: 'Players',
      type: 'boolean',
      options: 'a|A\nb|B',
      min: '1',
      maxLength: '20',
    };
    expect(fieldOfDraft(draft)).toEqual({
      key: 'players',
      label: 'Players',
      type: 'boolean',
      required: false,
    });
  });

  it('reads a number row as whole numbers with its unit', () => {
    const draft: VenueFieldDraft = {
      ...emptyFieldDraft(),
      key: 'courts',
      label: 'Courts',
      type: 'number',
      required: true,
      min: '1',
      max: '50',
      unit: 'courts',
    };
    expect(fieldOfDraft(draft)).toMatchObject({ min: 1, max: 50, unit: 'courts', required: true });
  });

  it('passes a box that is not a whole number through for the schema to name', () => {
    const draft: VenueFieldDraft = {
      ...emptyFieldDraft(),
      key: 'n',
      label: 'N',
      type: 'number',
      min: 'two',
    };
    expect(fieldOfDraft(draft)['min']).toBe('two');
  });
});

describe('optionsOfText', () => {
  it('reads key|label per line and skips blank lines', () => {
    expect(optionsOfText('singles | Singles\n\n doubles|Doubles \n')).toEqual([
      { key: 'singles', label: 'Singles' },
      { key: 'doubles', label: 'Doubles' },
    ]);
  });

  it('uses a line with no bar as its own key and label', () => {
    expect(optionsOfText('Indoor')).toEqual([{ key: 'Indoor', label: 'Indoor' }]);
  });
});

describe('draftOfField round trip', () => {
  it('writes every seeded field list back unchanged', () => {
    for (const seed of VENUE_TYPE_SEED) {
      for (const fields of [seed.facilityFields, seed.eventFields]) {
        const back = VenueFieldListSchema.parse(fields.map(draftOfField).map(fieldOfDraft));
        expect(back).toEqual(fields);
      }
    }
  });
});

describe('readVenueTypeCreateForm', () => {
  it('builds the write from the boxes and both lists', () => {
    const read = readVenueTypeCreateForm(
      form(
        { ...BASE, categoryIds: [CATEGORY, CATEGORY], position: '3', description: '' },
        { eventFields: PLAY },
      ),
    );
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.input).toMatchObject({
      key: 'pickleball-court',
      position: 3,
      description: null,
      categoryIds: [CATEGORY],
      facilityFields: [],
    });
    expect(read.input.eventFields).toHaveLength(1);
  });

  it('keeps the row path of a refused field', () => {
    const read = readVenueTypeCreateForm(
      form(BASE, {
        facilityFields: [
          { ...emptyFieldDraft(), key: 'lights', label: 'Lights' },
          {
            ...emptyFieldDraft(),
            key: 'surface',
            label: 'Surface',
            type: 'single_select',
            options: 'hard|Hard',
          },
        ],
      }),
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(rowErrors(read.fieldErrors, 'facilityFields', 1).map((error) => error.path)).toEqual([
      'facilityFields.1.options',
    ]);
    expect(rowErrors(read.fieldErrors, 'facilityFields', 0)).toEqual([]);
  });

  it('refuses a list it cannot read rather than sending none', () => {
    const data = form(BASE);
    data.set('eventFields', '{not json');
    const read = readVenueTypeCreateForm(data);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.fieldErrors.map((error) => error.path)).toEqual(['eventFields']);
  });
});

describe('readVenueTypePatchForm', () => {
  it('never sends the key', () => {
    const read = readVenueTypePatchForm(form({ ...BASE, status: 'disabled' }));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.input).not.toHaveProperty('key');
    expect(read.input.status).toBe('disabled');
  });
});

describe('draftsOfJson and outcomes', () => {
  it('reads nothing from a malformed list', () => {
    expect(draftsOfJson('[{"key":1}]')).toBeUndefined();
    expect(draftsOfJson(null)).toBeUndefined();
  });

  it('accepts only the closed outcomes', () => {
    expect(venueTypeOutcomeOf('venue_type_created')).toBe('venue_type_created');
    expect(venueTypeOutcomeOf('anything')).toBeUndefined();
    expect(venueTypeOutcomeOf(['venue_type_saved'])).toBeUndefined();
  });
});
