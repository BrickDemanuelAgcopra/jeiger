/**
 * TASK-240 (PRD §12 q1347) — the venue type pieces of the Create Event form.
 *
 * The field renderer is built from registry data, so the tests draw the
 * launch seed's own fields and read the form back with the contracts' reader:
 * a control named wrong, or a required yes-or-no that cannot say "no", loses
 * an answer silently.
 */

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  VENUE_TYPE_SEED,
  venueDetailsFromForm,
  venueDetailsProblems,
  type VenueDetailValue,
  type VenueFieldDef,
  type VenueType,
} from '@jeiger/contracts';

import messages from '../../messages/en.json';

const router = { refresh: vi.fn(), push: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/actions/event.actions', () => ({ setEventVenueSetup: vi.fn() }));

const { VenueDetailFields, VenueTypeChips, VenueTypeSelect, venueTypeGroups } =
  await import('@/components/events/venue-type-fields');
const { VenueSetupForm, initialVenueType } = await import('@/components/events/venue-setup-form');

afterEach(cleanup);

function seeded(key: string): (typeof VENUE_TYPE_SEED)[number] {
  const seed = VENUE_TYPE_SEED.find((item) => item.key === key);
  if (seed === undefined) throw new Error(`no seed ${key}`);
  return seed;
}

function asType(key: string, id: string): VenueType {
  const seed = seeded(key);
  return {
    id,
    key: seed.key,
    kind: seed.kind,
    name: seed.name,
    description: seed.description,
    unitNoun: seed.unitNoun,
    status: 'active',
    position: 0,
    categoryIds: [],
    facilityFields: [...seed.facilityFields],
    eventFields: [...seed.eventFields],
    updatedAt: '2026-11-21T00:00:00.000Z',
  };
}

function wrap(node: React.ReactNode): React.ReactNode {
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      {node}
    </NextIntlClientProvider>
  );
}

function drawFields(
  fields: readonly VenueFieldDef[],
  values: Readonly<Record<string, VenueDetailValue>> = {},
  errorOf: (key: string) => string | undefined = () => undefined,
): HTMLFormElement {
  render(
    wrap(
      <form data-testid="form">
        <VenueDetailFields fields={fields} values={values} errorOf={errorOf} />
      </form>,
    ),
  );
  return screen.getByTestId('form') as HTMLFormElement;
}

const readBack = (fields: readonly VenueFieldDef[], form: HTMLFormElement) => {
  const data = new FormData(form);
  return venueDetailsFromForm(fields, (name) =>
    data.getAll(name).filter((value): value is string => typeof value === 'string'),
  );
};

describe('VenueDetailFields', () => {
  const pickleball = seeded('pickleball-court').eventFields;

  it('draws one control per field, each named detail.<key>, with required marked', () => {
    const form = drawFields(pickleball);
    const courts = screen.getByLabelText('Courts needed (required)');
    expect(courts).toHaveAttribute('type', 'number');
    expect(courts).toHaveAttribute('name', 'detail.courts');
    expect(courts).toHaveAttribute('min', '1');
    expect(courts).toHaveAttribute('max', '50');
    expect(screen.getByLabelText('Play (required)').tagName).toBe('SELECT');
    expect(screen.getByLabelText('Skill range (e.g. 3.0–3.5)')).toHaveAttribute('maxlength', '40');
    // An optional yes-or-no can be left unanswered.
    const paddles = screen.getByRole('group', { name: 'Paddles needed from the venue' });
    expect(within(paddles).getAllByRole('radio')).toHaveLength(3);
    for (const field of pickleball) {
      expect(form.querySelector(`[name="detail.${field.key}"]`)).not.toBeNull();
    }
  });

  it('reads back as the typed answers the contracts accept', () => {
    const form = drawFields(pickleball);
    fireEvent.change(screen.getByLabelText('Courts needed (required)'), {
      target: { value: '2' },
    });
    fireEvent.change(screen.getByLabelText('Play (required)'), { target: { value: 'doubles' } });
    fireEvent.change(screen.getByLabelText('Session (required)'), {
      target: { value: 'round_robin' },
    });
    const paddles = screen.getByRole('group', { name: 'Paddles needed from the venue' });
    fireEvent.click(within(paddles).getByLabelText('No'));

    const details = readBack(pickleball, form);
    expect(details).toEqual({
      courts: 2,
      play: 'doubles',
      session: 'round_robin',
      paddle_rental: false,
    });
    expect(venueDetailsProblems(pickleball, details)).toEqual([]);
  });

  it('lets a required yes-or-no be answered no, and has no "no answer" for it', () => {
    const field: VenueFieldDef = {
      key: 'lights',
      label: 'Lights',
      type: 'boolean',
      required: true,
    };
    const form = drawFields([field]);
    const group = screen.getByRole('group', { name: 'Lights (required)' });
    expect(within(group).getAllByRole('radio')).toHaveLength(2);
    fireEvent.click(within(group).getByLabelText('No'));
    expect(readBack([field], form)).toEqual({ lights: false });
    expect(venueDetailsProblems([field], { lights: false })).toEqual([]);
  });

  it('draws a multiple choice as boxes and sends every ticked one', () => {
    const resort = seeded('beach-resort').eventFields;
    const form = drawFields(resort);
    const group = screen.getByRole('group', { name: 'Water activities' });
    fireEvent.click(within(group).getByLabelText('Kayak'));
    fireEvent.click(within(group).getByLabelText('Jet ski'));
    expect(readBack(resort, form)['activities']).toEqual(['kayak', 'jet_ski']);
  });

  it('opens on the saved answers', () => {
    const form = drawFields(pickleball, {
      courts: 4,
      play: 'singles',
      session: 'clinic',
      partners: 'rotating',
      paddle_rental: true,
    });
    expect(screen.getByLabelText('Courts needed (required)')).toHaveValue(4);
    expect(screen.getByLabelText('Play (required)')).toHaveValue('singles');
    expect(readBack(pickleball, form)).toMatchObject({ paddle_rental: true, partners: 'rotating' });
  });

  it('puts a problem beside its own control', () => {
    drawFields(pickleball, {}, (key) => (key === 'courts' ? 'Answer this.' : undefined));
    const courts = screen.getByLabelText('Courts needed (required)');
    expect(courts).toHaveAttribute('aria-invalid', 'true');
    expect(courts).toHaveAccessibleDescription(expect.stringContaining('Answer this.'));
  });
});

describe('VenueTypeChips', () => {
  it('says each offered type with its units', () => {
    render(
      wrap(
        <VenueTypeChips
          types={[
            { id: 'a', name: 'Pickleball court', unitNoun: 'court', units: 4 },
            { id: 'b', name: 'Function room', unitNoun: 'room', units: 1 },
          ]}
        />,
      ),
    );
    const list = screen.getByRole('list', { name: messages.events.venue.typesLabel });
    expect(within(list).getByText('Pickleball court · 4 courts')).toBeInTheDocument();
    expect(within(list).getByText('Function room · 1 room')).toBeInTheDocument();
  });

  it('draws nothing for a venue that offers no type', () => {
    const { container } = render(wrap(<VenueTypeChips types={[]} />));
    expect(container).toBeEmptyDOMElement();
  });
});

describe('VenueTypeSelect', () => {
  it('groups the types by kind, Sports first', () => {
    const types = [
      { id: 'h', name: 'Hotel', kind: 'hospitality' as const },
      { id: 'p', name: 'Pickleball court', kind: 'sport' as const },
    ];
    expect(venueTypeGroups(types).map((group) => group.kind)).toEqual(['sport', 'hospitality']);
    render(
      wrap(
        <VenueTypeSelect
          id="filter"
          label="Venue type"
          emptyLabel="Any type"
          types={types}
          value=""
          onChange={() => undefined}
        />,
      ),
    );
    const select = screen.getByLabelText('Venue type');
    const groups = select.querySelectorAll('optgroup');
    expect([...groups].map((group) => group.label)).toEqual(['Sports', 'Hospitality']);
  });
});

describe('VenueSetupForm', () => {
  const pickleball = asType('pickleball-court', '11111111-1111-4111-8111-111111111111');
  const room = asType('function-room', '22222222-2222-4222-8222-222222222222');

  it('opens on the only choice there is, or on the saved one', () => {
    expect(initialVenueType([{ id: 'a' }], null)).toBe('a');
    expect(initialVenueType([{ id: 'a' }, { id: 'b' }], null)).toBe('');
    expect(initialVenueType([{ id: 'a' }, { id: 'b' }], 'b')).toBe('b');
    expect(initialVenueType([{ id: 'a' }, { id: 'b' }], 'gone')).toBe('');
  });

  it('redraws the fields for the type chosen', () => {
    render(
      wrap(
        <VenueSetupForm
          csrf="x"
          eventId="5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11"
          choices={[pickleball, room].map((type) => ({
            id: type.id,
            name: type.name,
            kind: type.kind,
          }))}
          types={[pickleball, room]}
          saved={{ venueTypeId: pickleball.id, details: { courts: 2 } }}
          locked={false}
        />,
      ),
    );
    expect(screen.getByLabelText('Courts needed (required)')).toHaveValue(2);
    fireEvent.change(screen.getByLabelText(messages.events.venueSetup.typeLabel), {
      target: { value: room.id },
    });
    expect(screen.queryByLabelText('Courts needed (required)')).toBeNull();
    expect(screen.getByLabelText('Layout (required)').tagName).toBe('SELECT');
  });

  it('names a missing required answer beside its box before sending anything', async () => {
    const { setEventVenueSetup } = await import('@/actions/event.actions');
    render(
      wrap(
        <VenueSetupForm
          csrf="x"
          eventId="5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11"
          choices={[{ id: pickleball.id, name: pickleball.name, kind: pickleball.kind }]}
          types={[pickleball]}
          saved={{ venueTypeId: null, details: {} }}
          locked={false}
        />,
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: messages.events.venueSetup.save }));
    expect(screen.getByLabelText('Courts needed (required)')).toHaveAccessibleDescription(
      expect.stringContaining(messages.events.venueSetup.problem.required),
    );
    expect(setEventVenueSetup).not.toHaveBeenCalled();
  });
});
