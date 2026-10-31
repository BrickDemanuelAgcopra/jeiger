/**
 * "Events with this product" on the product screen (TASK-132b · `HOME-8`), with
 * the API mocked at `@/lib/api/discovery`: the first page drawn as rows that
 * open the event screen, "More events" appending the next keyset page, an
 * empty answer said in a sentence, and a failed read drawing nothing.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { GroupEventSummary, ProductEventPage } from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

const PRODUCT = '13b00000-0000-4000-8000-000000000001';
const FIRST = '13b00000-0000-4000-8000-0000000000e1';
const SECOND = '13b00000-0000-4000-8000-0000000000e2';

const mockDiscovery = { productEvents: jest.fn() };
jest.mock('@/lib/api/discovery', () => ({
  productEvents: (...a: unknown[]) => mockDiscovery.productEvents(...a),
}));
const mockRouter = { push: jest.fn() };
jest.mock('expo-router', () => ({
  router: mockRouter,
  useFocusEffect: (effect: () => void | (() => void)) => {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => effect(), [effect]);
  },
}));

import { ProductEvents } from '@/components/ProductEvents';

const summary = (id: string, title: string): GroupEventSummary => ({
  id,
  type: 'meetup',
  status: 'published',
  title,
  startsAt: '2030-06-01T17:00:00.000Z',
  durationMin: 90,
  timezone: 'Europe/London',
  format: 'in_person',
  isPaid: false,
});

const page = (items: GroupEventSummary[], nextAfter: string | null): ProductEventPage => ({
  items,
  nextAfter,
});

const draw = async () =>
  render(
    <ThemeProvider>
      <ProductEvents productId={PRODUCT} />
    </ThemeProvider>,
  );

beforeEach(() => {
  jest.clearAllMocks();
});

describe('the product screen’s events (TASK-132b)', () => {
  it('draws the first page and opens an event on a press', async () => {
    mockDiscovery.productEvents.mockResolvedValue(page([summary(FIRST, 'Pottery evening')], null));
    const view = await draw();

    expect(await screen.findByText('Pottery evening')).toBeOnTheScreen();
    expect(mockDiscovery.productEvents).toHaveBeenCalledWith(PRODUCT);
    expect(screen.queryByTestId('product-events-more')).toBeNull();

    await fireEvent.press(screen.getByTestId(`product-event-${FIRST}`));
    expect(mockRouter.push).toHaveBeenCalledWith(`/events/${FIRST}`);
    await view.unmount();
  });

  it('appends the next keyset page on More events', async () => {
    mockDiscovery.productEvents
      .mockResolvedValueOnce(page([summary(FIRST, 'Pottery evening')], FIRST))
      .mockResolvedValueOnce(page([summary(SECOND, 'Glaze night')], null));
    const view = await draw();

    await fireEvent.press(await screen.findByTestId('product-events-more'));

    expect(await screen.findByText('Glaze night')).toBeOnTheScreen();
    expect(screen.getByText('Pottery evening')).toBeOnTheScreen();
    expect(mockDiscovery.productEvents).toHaveBeenLastCalledWith(PRODUCT, FIRST);
    await waitFor(() => expect(screen.queryByTestId('product-events-more')).toBeNull());
    await view.unmount();
  });

  it('says so when no event uses the product', async () => {
    mockDiscovery.productEvents.mockResolvedValue(page([], null));
    const view = await draw();

    expect(await screen.findByText('No events use this product yet.')).toBeOnTheScreen();
    await view.unmount();
  });

  it('draws nothing when the read fails', async () => {
    mockDiscovery.productEvents.mockRejectedValue(new Error('offline'));
    const view = await draw();

    await waitFor(() => expect(mockDiscovery.productEvents).toHaveBeenCalled());
    expect(screen.queryByTestId('product-events')).toBeNull();
    await view.unmount();
  });
});
