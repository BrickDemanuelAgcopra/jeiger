/**
 * TASK-182 · the card sheet names Like and Wishlist by the viewer's own state
 * (PRD §12 q1292): "Liked" and "Wishlisted" when they are, so a screen reader
 * hears what a second press will take back.
 */

import { render, screen } from '@testing-library/react-native';
import type { FeedProduct } from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

jest.mock('react-native-worklets', () => require('react-native-worklets/src/mock'));
jest.mock('react-native-reanimated', () => require('react-native-reanimated/mock'));

import { CardActionsSheet } from '@/components/CardActionsSheet';

const PRODUCT: FeedProduct = {
  id: 'p-1',
  name: 'Lantern',
  business: 'Lamp Co',
  priceMinor: 1200,
  currency: 'USD',
};

async function draw(liked: boolean, wished: boolean) {
  return render(
    <ThemeProvider>
      <CardActionsSheet
        product={PRODUCT}
        availability={{}}
        liked={liked}
        wished={wished}
        onAction={() => undefined}
        onClose={() => undefined}
      />
    </ThemeProvider>,
  );
}

describe('CardActionsSheet viewer state', () => {
  it('says Liked and Wishlisted when they are', async () => {
    const view = await draw(true, true);
    expect(screen.getByRole('button', { name: 'Liked' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Wishlisted' })).toBeOnTheScreen();
    await view.unmount();
  });

  it('says Like and Wishlist when they are not', async () => {
    const view = await draw(false, false);
    expect(screen.getByRole('button', { name: 'Like' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Wishlist' })).toBeOnTheScreen();
    await view.unmount();
  });
});
