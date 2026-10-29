/**
 * TASK-117d · feature map §6, §12, §13: the masonry's More sheet is the
 * design's five — Like, Wishlist, Rate, Gift this, and Create Event ▸ Create
 * Meetup Event / Set Up a Date (a row that expands, PRD §12 q1290, TASK-180) —
 * drawn from the server's availability map. TASK-200 (PRD §12 q1254): everyone
 * sees Create Event, and a child `can()` refused outright is drawn disabled
 * with its reason.
 */

import { fireEvent, render, screen } from '@testing-library/react-native';
import {
  PRODUCT_CARD_ACTIONS,
  allow,
  deny,
  type FeedProduct,
  type GateOutcome,
} from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

import { CardActionsSheet, PLACEMENT, sheetActionsFor } from '@/components/CardActionsSheet';
import { cardCreateEventReasons, SIGNED_OUT_AVAILABILITY } from '@/lib/api/feed';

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
  createUnavailable: Partial<Record<'create-meetup-event' | 'create-date-event', string>> = {},
) {
  return render(
    <ThemeProvider>
      <CardActionsSheet
        product={PRODUCT}
        availability={availability}
        createUnavailable={createUnavailable}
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

describe('Create Event for everyone (TASK-200, q1254)', () => {
  const DATE_MODE = 'Turn on Date Mode to set up a date';

  it('keeps a refused child in the sheet', () => {
    expect(
      sheetActionsFor({ 'create-date-event': 'hide' }, { 'create-date-event': DATE_MODE }).create,
    ).toEqual(['create-meetup-event', 'create-date-event']);
  });

  it('draws a refused child disabled, with its reason, and a press does nothing', async () => {
    const pressed: string[] = [];
    const view = await draw({ 'create-date-event': 'hide' }, (action) => pressed.push(action), {
      'create-date-event': DATE_MODE,
    });
    await fireEvent.press(screen.getByTestId('card-action-create-event'));

    const date = screen.getByTestId('card-action-create-date-event');
    expect(date).toBeDisabled();
    expect(screen.getByRole('button', { name: `Set Up a Date — ${DATE_MODE}` })).toBeOnTheScreen();
    expect(screen.getByTestId('card-action-create-date-event-reason')).toHaveTextContent(DATE_MODE);
    await fireEvent.press(date);
    expect(pressed).toEqual([]);

    expect(screen.getByTestId('card-action-create-meetup-event')).not.toBeDisabled();
    await view.unmount();
  });

  it('keeps Create Event when both children are refused', async () => {
    const view = await draw(
      { 'create-meetup-event': 'hide', 'create-date-event': 'hide' },
      () => undefined,
      { 'create-meetup-event': 'Not available yet', 'create-date-event': 'Not available yet' },
    );
    expect(screen.getByTestId('card-action-create-event')).toBeOnTheScreen();
    await view.unmount();
  });
});

describe('cardCreateEventReasons (TASK-200, q1254)', () => {
  it('words each refusal no upgrade reaches, Date Mode for a date', () => {
    expect(
      cardCreateEventReasons({
        'create-meetup-event': deny('role'),
        'create-date-event': deny('mode'),
      }),
    ).toEqual({
      'create-meetup-event': 'Your account can’t create events',
      'create-date-event': 'Turn on Date Mode to set up a date',
    });
    expect(cardCreateEventReasons({ 'create-date-event': deny('flag') })).toEqual({
      'create-date-event': 'Not available yet',
    });
    expect(cardCreateEventReasons({ 'create-date-event': deny('geo') })).toEqual({
      'create-date-event': 'Not available where you are yet',
    });
  });

  it('says nothing for an allowed child or one an upgrade reaches', () => {
    expect(
      cardCreateEventReasons({
        'create-meetup-event': allow(),
        'create-date-event': deny('plan'),
        gift: deny('flag'),
      }),
    ).toEqual({});
  });

  it('offers both children to a signed-out visitor, as the web does', () => {
    expect(SIGNED_OUT_AVAILABILITY['create-meetup-event']).toBe('upgrade');
    expect(SIGNED_OUT_AVAILABILITY['create-date-event']).toBe('upgrade');
  });
});
