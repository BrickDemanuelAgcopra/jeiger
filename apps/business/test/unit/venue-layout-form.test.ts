/**
 * Courts & spaces (TASK-241a/b, `RST-5`): the editor's tree becomes the body the
 * action parses with the API's own schema. A saved layout round-trips to the same
 * ids; a space nothing stands on is dropped; a unit's cells are sent ascending.
 */

import { VenueLayoutWriteSchema, type VenueLayout } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { draftOf, layoutBodyOf } from '@/components/venue/venue-layout-form';

const TYPE = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5b6c';
const GYM = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5b01';
const SPARE = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5b02';
const HALF_A = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5c01';
const OLD = '0193a7c2-5d1e-7b3f-8a9c-1d2e3f4a5c02';

const LAYOUT: VenueLayout = {
  spaces: [
    { id: GYM, name: 'Main gym', cells: 4, position: 0 },
    { id: SPARE, name: 'Old court', cells: 1, position: 1 },
  ],
  units: [
    {
      id: HALF_A,
      venueTypeId: TYPE,
      spaceId: GYM,
      label: 'Half A',
      cells: [2, 1],
      status: 'active',
      position: 0,
    },
    {
      id: OLD,
      venueTypeId: TYPE,
      spaceId: SPARE,
      label: 'Old court',
      cells: [1],
      status: 'retired',
      position: 1,
    },
  ],
};

describe('the layout editor’s body', () => {
  it('keeps ids, drops retired units and the spaces only they stood on', () => {
    const draft = draftOf(LAYOUT);
    const body = layoutBodyOf(draft.spaces, draft.units);

    expect(body).toEqual({
      spaces: [{ id: GYM, ref: GYM, name: 'Main gym', cells: 4 }],
      units: [{ id: HALF_A, venueTypeId: TYPE, spaceRef: GYM, label: 'Half A', cells: [1, 2] }],
    });
    expect(VenueLayoutWriteSchema.safeParse(body).success).toBe(true);
  });

  it('sends a new space and its units by ref, which the schema accepts', () => {
    const draft = draftOf({ spaces: [], units: [] });
    const body = layoutBodyOf(
      [...draft.spaces, { key: 'space-new-1', id: null, name: 'Hall', cells: 4 }],
      [
        {
          key: 'unit-new-1',
          id: null,
          venueTypeId: TYPE,
          spaceKey: 'space-new-1',
          label: 'Pickleball 1',
          cells: [1],
        },
      ],
    );
    expect(body.spaces).toEqual([{ id: null, ref: 'space-new-1', name: 'Hall', cells: 4 }]);
    expect(VenueLayoutWriteSchema.safeParse(body).success).toBe(true);
  });

  it('is refused by the schema when a unit names a cell its space does not have', () => {
    const body = layoutBodyOf(
      [{ key: 'gym', id: null, name: 'Gym', cells: 2 }],
      [{ key: 'u', id: null, venueTypeId: TYPE, spaceKey: 'gym', label: 'A', cells: [3] }],
    );
    const parsed = VenueLayoutWriteSchema.safeParse(body);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.path).toEqual(['units', 0, 'cells']);
  });
});
