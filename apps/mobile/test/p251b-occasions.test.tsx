/**
 * TASK-251b (PRD §12 q1479): on the phone, a venue's card sheet adds Host a
 * Party and, at a sports venue, Get a Friendly Game Going under Create Event —
 * Create Meetup Event's gate and refusal — and the event screen's details
 * panel says what was answered.
 */

import { fireEvent, render, screen } from '@testing-library/react-native';
import type { FeedProduct } from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

import { CardActionsSheet } from '@/components/CardActionsSheet';
import { linesOf } from '@/components/OccasionDetails';

const PRODUCT: FeedProduct = {
  id: 'p-1',
  name: 'Hard court — one hour',
  business: 'Netherby Tennis Club',
  priceMinor: 4800,
  currency: 'USD',
};

async function draw(
  product: FeedProduct,
  onOccasion: (occasion: string, product: FeedProduct) => void,
  createUnavailable: Partial<Record<'create-meetup-event' | 'create-date-event', string>> = {},
) {
  const view = await render(
    <ThemeProvider>
      <CardActionsSheet
        product={product}
        availability={{}}
        createUnavailable={createUnavailable}
        onAction={() => undefined}
        onOccasion={onOccasion}
        onClose={() => undefined}
      />
    </ThemeProvider>,
  );
  await fireEvent.press(screen.getByTestId('card-action-create-event'));
  return view;
}

describe('the card sheet (TASK-251b)', () => {
  it('offers nothing new on a card that is not a venue', async () => {
    const view = await draw(PRODUCT, jest.fn());
    expect(screen.queryByTestId('card-action-occasion-party')).toBeNull();
    await view.unmount();
  });

  it('offers a party at a hospitality venue, both at a sports venue, and says which was pressed', async () => {
    const pressed = jest.fn();
    const first = await draw({ ...PRODUCT, venueKind: 'hospitality' }, pressed);
    expect(screen.getByTestId('card-action-occasion-party')).toBeTruthy();
    expect(screen.queryByTestId('card-action-occasion-game')).toBeNull();
    await first.unmount();

    const second = await draw({ ...PRODUCT, venueKind: 'sport' }, pressed);
    await fireEvent.press(screen.getByTestId('card-action-occasion-game'));
    expect(pressed).toHaveBeenCalledWith('game', expect.objectContaining({ id: 'p-1' }));
    await second.unmount();
  });

  it('draws them disabled with Create Meetup Event’s refusal', async () => {
    const pressed = jest.fn();
    const view = await draw({ ...PRODUCT, venueKind: 'sport' }, pressed, {
      'create-meetup-event': 'Not open here yet',
    });
    const party = screen.getByTestId('card-action-occasion-party');
    expect(party.props.accessibilityLabel).toBe('Host a Party — Not open here yet');
    await fireEvent.press(party);
    expect(pressed).not.toHaveBeenCalled();
    await view.unmount();
  });
});

describe('the details panel', () => {
  it('names a golf game’s holes, format and tee times, and skips what was not answered', () => {
    const lines = linesOf(
      {
        occasion: 'game',
        details: {
          sport: 'golf',
          playersMin: 4,
          playersMax: 12,
          skill: 'any',
          gender: 'any',
          waitlist: true,
          hostApproval: false,
          golf: {
            holes: 9,
            format: 'scramble',
            teeTimes: 3,
            teeIntervalMin: 10,
            groupSize: 4,
            useHandicaps: true,
            transport: 'cart',
            includesGreenFee: true,
            includesCart: true,
            includesMeal: false,
          },
        },
      },
      'USD',
    );
    expect(Object.fromEntries(lines)).toMatchObject({
      Sport: 'Golf',
      Players: '4 to 12',
      Holes: '9',
      Format: 'Scramble',
      'Tee times': '3, 4 per group',
    });
    expect(lines.map(([label]) => label)).not.toContain('Cost per player');
  });
});
