/**
 * TASK-117d · feature map §6, §12, §13: the masonry's More sheet is the
 * design's five — Like, Wishlist, Rate, Gift this, and Create Event ▸ Meetup /
 * Date — drawn from the server's availability map.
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
  it('opens with the five actions, named for a screen reader', async () => {
    const view = await draw();
    for (const name of [
      'Like',
      'Wishlist',
      'Rate',
      'Gift this',
      'Create Meetup',
      'Set Up a Date',
    ]) {
      expect(screen.getByRole('button', { name })).toBeOnTheScreen();
    }
    expect(screen.getByRole('header', { name: 'Create event' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'View product' })).toBeNull();
    expect(screen.queryByTestId('card-action-share')).toBeNull();
    await view.unmount();
  });

  it('sends the pressed action with the product it was opened for', async () => {
    const pressed: string[] = [];
    const view = await draw(ALLOWED, (action, product) => pressed.push(`${action}:${product.id}`));
    await fireEvent.press(screen.getByTestId('card-action-wishlist'));
    await fireEvent.press(screen.getByTestId('card-action-create-date-event'));
    expect(pressed).toEqual(['wishlist:p-1', 'create-date-event:p-1']);
    await view.unmount();
  });

  it('says a gated action needs an upgrade, and draws no Create event heading with nothing under it', async () => {
    const view = await draw({
      gift: 'upgrade',
      'create-meetup-event': 'hide',
      'create-date-event': 'hide',
    });
    expect(screen.getByRole('button', { name: 'Gift this — upgrade required' })).toBeOnTheScreen();
    expect(screen.queryByText('Create event')).toBeNull();
    expect(screen.queryByTestId('card-action-create-meetup-event')).toBeNull();
    await view.unmount();
  });
});
