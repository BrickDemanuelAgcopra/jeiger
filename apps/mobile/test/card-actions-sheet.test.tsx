/**
 * TASK-117d · feature map §6, §12, §13: the masonry's More sheet is the
 * design's five — Like, Wishlist, Rate, Gift this, and Create Event ▸ Create
 * Meetup Event / Set Up a Date (a row that expands, PRD §12 q1290, TASK-180) —
 * drawn from the server's availability map.
 */

import { fireEvent, render, screen } from '@testing-library/react-native';
import { PRODUCT_CARD_ACTIONS, type FeedProduct, type GateOutcome } from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

import { CardActionsSheet, PLACEMENT, sheetActionsFor } from '@/components/CardActionsSheet';

const PRODUCT: FeedProduct = {
  id: 'p-1',
  name: 'Tonkotsu ramen set for two',
  business: 'Kōya Izakaya',
  priceMinor: 4800,
  currency: 'USD',
};

const ALLOWED: Partial<Record<(typeof PRODUCT_CARD_ACTIONS)[number], GateOutcome>> = {};

async function draw(
  availability = ALLOWED,
  onAction: (action: string, product: FeedProduct) => void = () => undefined,
) {
  return render(
    <ThemeProvider>
      <CardActionsSheet
        product={PRODUCT}
        availability={availability}
        onAction={onAction}
        onClose={() => undefined}
      />
    </ThemeProvider>,
  );
}

describe('sheetActionsFor', () => {
  it('places every action contracts lists, and nothing else', () => {
    expect(new Set(Object.keys(PLACEMENT))).toEqual(new Set(PRODUCT_CARD_ACTIONS));
  });

  it('answers the design’s five when nothing is hidden: four quick, then Meetup and Date', () => {
    expect(sheetActionsFor({})).toEqual({
      quick: ['like', 'wishlist', 'rate', 'gift'],
      create: ['create-meetup-event', 'create-date-event'],
    });
  });

  it('never offers what the tile or the tap already does', () => {
    const { quick, create } = sheetActionsFor({});
    for (const action of ['open', 'share', 'visit'] as const) {
      expect([...quick, ...create]).not.toContain(action);
    }
  });

  it('drops exactly the hidden ones, and keeps an upgrade', () => {
    expect(sheetActionsFor({ 'create-date-event': 'hide', gift: 'hide', rate: 'upgrade' })).toEqual(
      { quick: ['like', 'wishlist', 'rate'], create: ['create-meetup-event'] },
    );
  });
});

describe('CardActionsSheet', () => {
  it('opens with the four quick actions and Create Event, named for a screen reader', async () => {
    const view = await draw();
    for (const name of ['Like', 'Wishlist', 'Rate', 'Gift this', 'Create Event']) {
      expect(screen.getByRole('button', { name })).toBeOnTheScreen();
    }
    // q1290: the two events wait under Create Event until it is expanded.
    expect(screen.queryByTestId('card-action-create-meetup-event')).toBeNull();
    expect(screen.queryByRole('button', { name: 'View product' })).toBeNull();
    expect(screen.queryByTestId('card-action-share')).toBeNull();
    await view.unmount();
  });

  it('expands Create Event to Create Meetup Event and Set Up a Date, and collapses it again', async () => {
    const view = await draw();
    const row = screen.getByTestId('card-action-create-event');
    expect(row).toBeCollapsed();

    await fireEvent.press(row);
    expect(screen.getByTestId('card-action-create-event')).toBeExpanded();
    for (const name of ['Create Meetup Event', 'Set Up a Date']) {
      expect(screen.getByRole('button', { name })).toBeOnTheScreen();
    }

    await fireEvent.press(screen.getByTestId('card-action-create-event'));
    expect(screen.queryByTestId('card-action-create-date-event')).toBeNull();
    await view.unmount();
  });

  it('sends the pressed action with the product it was opened for', async () => {
    const pressed: string[] = [];
    const view = await draw(ALLOWED, (action, product) => pressed.push(`${action}:${product.id}`));
    await fireEvent.press(screen.getByTestId('card-action-wishlist'));
    await fireEvent.press(screen.getByTestId('card-action-create-event'));
    await fireEvent.press(screen.getByTestId('card-action-create-date-event'));
    expect(pressed).toEqual(['wishlist:p-1', 'create-date-event:p-1']);
    await view.unmount();
  });

  it('keeps each child’s own gate and padlock', async () => {
    const view = await draw({ 'create-meetup-event': 'upgrade', 'create-date-event': 'hide' });
    await fireEvent.press(screen.getByTestId('card-action-create-event'));
    expect(
      screen.getByRole('button', { name: 'Create Meetup Event — upgrade required' }),
    ).toBeOnTheScreen();
    expect(screen.queryByTestId('card-action-create-date-event')).toBeNull();
    // The row itself is not gated: it holds a child that is.
    expect(screen.getByRole('button', { name: 'Create Event' })).toBeOnTheScreen();
    await view.unmount();
  });

  it('says a gated action needs an upgrade, and draws no Create Event with nothing under it', async () => {
    const view = await draw({
      gift: 'upgrade',
      'create-meetup-event': 'hide',
      'create-date-event': 'hide',
    });
    expect(screen.getByRole('button', { name: 'Gift this — upgrade required' })).toBeOnTheScreen();
    expect(screen.queryByTestId('card-action-create-event')).toBeNull();
    expect(screen.queryByTestId('card-action-create-meetup-event')).toBeNull();
    await view.unmount();
  });
});
