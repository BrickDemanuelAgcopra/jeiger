/**
 * TASK-240 · a venue type's event fields, drawn from data on the phone
 * (`EVT-21`, PRD §12 q1347).
 *
 * The definitions are the contracts' seed (pickleball, beach resort), so a
 * control is chosen by `VenueFieldDef.type` and nothing here names a field the
 * component knows about:
 *
 * - number → a number box that hands over a whole number, or the typed text
 *   when it is not one (so `venueDetailsProblems` names it), and nothing when
 *   emptied;
 * - single_select → a radio list, with "No preference" only when optional;
 * - multi_select → toggle chips, kept in the definition's order;
 * - boolean → Yes / No chips, the chosen one pressed again taking it back;
 * - text → a text box with the definition's `maxLength`;
 * - required fields say so in their label, and a problem is drawn beside its
 *   control.
 */

import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import {
  VENUE_TYPE_SEED,
  venueDetailsProblems,
  type VenueDetailValue,
  type VenueFieldDef,
} from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

import { VenueDetailFields } from '@/components/events/VenueDetailFields';
import {
  fieldErrorsByField,
  numberAnswerOf,
  numberHint,
  problemsByField,
  themesRuleText,
  venueTypesHint,
  withAnswer,
  type VenueDetailsDraft,
} from '@/lib/venue-details';

function seeded(key: string): readonly VenueFieldDef[] {
  const type = VENUE_TYPE_SEED.find((each) => each.key === key);
  if (type === undefined) throw new Error(`No seeded venue type ${key}`);
  return type.eventFields;
}

const PICKLEBALL = seeded('pickleball-court');
const BEACH = seeded('beach-resort');

const NO_ANSWERS: VenueDetailsDraft = {};
const NO_ERRORS: Readonly<Record<string, string>> = {};

/** The section's own arrangement: it owns the draft, the component reports changes. */
function Harness({
  fields,
  initial = NO_ANSWERS,
  errors = NO_ERRORS,
  onDraft,
}: {
  readonly fields: readonly VenueFieldDef[];
  readonly initial?: VenueDetailsDraft;
  readonly errors?: Readonly<Record<string, string>>;
  readonly onDraft: (draft: VenueDetailsDraft) => void;
}) {
  const [draft, setDraft] = useState<VenueDetailsDraft>(initial);
  return (
    <ThemeProvider>
      <VenueDetailFields
        fields={fields}
        details={draft}
        errors={errors}
        onChange={(key: string, value: VenueDetailValue | undefined) => {
          const next = withAnswer(draft, key, value);
          setDraft(next);
          onDraft(next);
        }}
      />
    </ThemeProvider>
  );
}

describe('VenueDetailFields', () => {
  it('draws one control per field, by type, with required fields marked', async () => {
    const view = await render(<Harness fields={PICKLEBALL} onDraft={() => undefined} />);

    // number
    expect(screen.getByTestId('venue-detail-courts')).toBeTruthy();
    expect(screen.getByText('Courts needed (required)')).toBeTruthy();
    // single_select, required: no "No preference"
    expect(screen.getByLabelText('Play (required)')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Singles' })).toBeTruthy();
    // single_select, optional: "No preference" is offered
    expect(screen.getByLabelText('Partners')).toBeTruthy();
    expect(screen.getAllByRole('radio', { name: 'No preference' })).toHaveLength(1);
    // text
    expect(screen.getByTestId('venue-detail-skill_range')).toBeTruthy();
    // boolean
    expect(screen.getByTestId('venue-detail-paddle_rental-yes')).toBeTruthy();
    expect(screen.getByTestId('venue-detail-paddle_rental-no')).toBeTruthy();

    await view.unmount();
  });

  it('draws nothing for a type with no event fields', async () => {
    const view = await render(
      <ThemeProvider>
        <VenueDetailFields fields={[]} details={{}} errors={{}} onChange={() => undefined} />
      </ThemeProvider>,
    );
    expect(screen.queryByTestId('venue-detail-fields')).toBeNull();
    await view.unmount();
  });

  it('turns a typed number into a whole number, keeps anything else as typed, and drops an empty box', async () => {
    const drafts: VenueDetailsDraft[] = [];
    const view = await render(
      <Harness fields={PICKLEBALL} onDraft={(draft) => drafts.push(draft)} />,
    );
    const box = screen.getByTestId('venue-detail-courts');

    await fireEvent.changeText(box, '2');
    expect(drafts.at(-1)).toEqual({ courts: 2 });

    await fireEvent.changeText(box, '2.5');
    expect(drafts.at(-1)).toEqual({ courts: '2.5' });

    await fireEvent.changeText(box, '');
    expect(drafts.at(-1)).toEqual({});

    await view.unmount();
  });

  it('chooses one option of a single select, and takes an optional answer back', async () => {
    const drafts: VenueDetailsDraft[] = [];
    const view = await render(
      <Harness fields={PICKLEBALL} onDraft={(draft) => drafts.push(draft)} />,
    );

    await fireEvent.press(screen.getByRole('radio', { name: 'Doubles' }));
    expect(drafts.at(-1)).toEqual({ play: 'doubles' });

    await fireEvent.press(screen.getByRole('radio', { name: 'Rotating' }));
    expect(drafts.at(-1)).toEqual({ play: 'doubles', partners: 'rotating' });

    await fireEvent.press(screen.getByRole('radio', { name: 'No preference' }));
    expect(drafts.at(-1)).toEqual({ play: 'doubles' });

    await view.unmount();
  });

  it('toggles multi-select chips in the definition order', async () => {
    const drafts: VenueDetailsDraft[] = [];
    const view = await render(<Harness fields={BEACH} onDraft={(draft) => drafts.push(draft)} />);

    await fireEvent.press(screen.getByTestId('venue-detail-activities-jet_ski'));
    await fireEvent.press(screen.getByTestId('venue-detail-activities-kayak'));
    expect(drafts.at(-1)).toEqual({ activities: ['kayak', 'jet_ski'] });

    await fireEvent.press(screen.getByTestId('venue-detail-activities-jet_ski'));
    expect(drafts.at(-1)).toEqual({ activities: ['kayak'] });

    await fireEvent.press(screen.getByTestId('venue-detail-activities-kayak'));
    expect(drafts.at(-1)).toEqual({});

    await view.unmount();
  });

  it('answers a yes / no field, and the chosen answer pressed again takes it back', async () => {
    const drafts: VenueDetailsDraft[] = [];
    const view = await render(
      <Harness fields={PICKLEBALL} onDraft={(draft) => drafts.push(draft)} />,
    );

    await fireEvent.press(screen.getByTestId('venue-detail-paddle_rental-no'));
    expect(drafts.at(-1)).toEqual({ paddle_rental: false });

    await fireEvent.press(screen.getByTestId('venue-detail-paddle_rental-yes'));
    expect(drafts.at(-1)).toEqual({ paddle_rental: true });

    await fireEvent.press(screen.getByTestId('venue-detail-paddle_rental-yes'));
    expect(drafts.at(-1)).toEqual({});

    await view.unmount();
  });

  it('gives a text field the definition’s length', async () => {
    const view = await render(<Harness fields={PICKLEBALL} onDraft={() => undefined} />);
    expect(screen.getByTestId('venue-detail-skill_range').props.maxLength).toBe(40);
    await view.unmount();
  });

  it('draws each problem beside the control it names', async () => {
    const problems = venueDetailsProblems(PICKLEBALL, { courts: 0, play: 'triples' });
    const view = await render(
      <Harness fields={PICKLEBALL} errors={problemsByField(problems)} onDraft={() => undefined} />,
    );

    expect(screen.getByText('Between 1 and 50.')).toBeTruthy();
    expect(screen.getByTestId('venue-detail-play-error')).toHaveTextContent(
      'Not one of the options.',
    );
    expect(screen.getByTestId('venue-detail-session-error')).toHaveTextContent(
      'Session is required.',
    );

    await view.unmount();
  });
});

describe('venue-details helpers', () => {
  it('reads a number box', () => {
    expect(numberAnswerOf(' 4 ')).toBe(4);
    expect(numberAnswerOf('')).toBeUndefined();
    expect(numberAnswerOf('-1')).toBe('-1');
    expect(numberAnswerOf('four')).toBe('four');
  });

  it('keys problems and API field errors by field', () => {
    expect(
      problemsByField([
        { path: 'details.courts', message: 'Between 1 and 50.' },
        { path: 'venueTypeId', message: 'The venue does not offer that venue type.' },
      ]),
    ).toEqual({
      courts: 'Between 1 and 50.',
      venueTypeId: 'The venue does not offer that venue type.',
    });
    expect(fieldErrorsByField({ 'details.play': 'Not one of the options.' })).toEqual({
      play: 'Not one of the options.',
    });
  });

  it('states a number’s range and unit', () => {
    const courts = PICKLEBALL.find((field) => field.key === 'courts');
    if (courts === undefined) throw new Error('courts');
    expect(numberHint(courts)).toBe('Whole number, 1 to 50 courts');
  });

  it('names the venue types on a search row and the Themes rule', () => {
    expect(venueTypesHint([])).toBeUndefined();
    expect(
      venueTypesHint([
        { name: 'Pickleball court', units: 4, unitNoun: 'court' },
        { name: 'Function room', units: 1, unitNoun: 'room' },
      ]),
    ).toBe('Pickleball court (4 courts) · Function room (1 room)');
    expect(themesRuleText(1)).toBe('Add at least 1 Theme product');
    expect(themesRuleText(2)).toBe('Add at least 2 Theme products');
  });
});
