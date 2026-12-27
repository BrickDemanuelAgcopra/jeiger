/**
 * TASK-307 · the product pictures around the phone's sign-in and sign-up forms.
 *
 * - Three at a time, then three other products; the form is always there.
 * - They can be put away and brought back; under Reduce Motion one set holds.
 * - None are read while another screen covers this one, and a feed that is off
 *   leaves a plain form.
 */

import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Image, Text } from 'react-native';
import { ThemeProvider } from '@jeiger/ui-native';

const mockMasonry = jest.fn();
jest.mock('@/lib/api/feed', () => ({
  FEED_DISABLED: 'disabled',
  masonryPage: (...a: unknown[]) => mockMasonry(...a),
}));
let mockFocused = true;
jest.mock('expo-router', () => ({ useIsFocused: () => mockFocused }));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

import { LiquidProducts } from '@/components/brand/LiquidProducts';

const items = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ({
  productId: id,
  sponsored: false,
  image: { variants: [{ url: `https://cdn.test/${id}`, width: 320 }] },
}));

let prefetch: jest.SpyInstance;
const asked = (): string[] => prefetch.mock.calls.map(([url]) => String(url));
const drawn = () => screen.queryAllByTestId('liquid-picture', { includeHiddenElements: true });
const pass = async (ms: number): Promise<void> => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};

async function open(): Promise<void> {
  await render(
    <ThemeProvider>
      <LiquidProducts>
        <Text>The form</Text>
      </LiquidProducts>
    </ThemeProvider>,
  );
  await pass(0);
}

beforeEach(() => {
  jest.useFakeTimers();
  mockFocused = true;
  mockMasonry.mockReset().mockResolvedValue({ items });
  prefetch = jest.spyOn(Image, 'prefetch').mockResolvedValue(true);
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('shows three products, then the three others', async () => {
  await open();
  expect(screen.getByText('The form')).toBeTruthy();
  expect(drawn()).toHaveLength(3);
  const first = asked();
  expect(new Set(first).size).toBe(3);

  await pass(4_600);
  const second = asked().slice(3);
  expect(second).toHaveLength(3);
  expect(second.filter((url) => first.includes(url))).toEqual([]);
});

it('can be put away, and brought back', async () => {
  await open();
  await fireEvent.press(screen.getByText('Hide pictures'));
  await pass(10_000);
  expect(drawn()).toEqual([]);

  await fireEvent.press(screen.getByText('Show pictures'));
  await pass(0);
  expect(drawn()).toHaveLength(3);
});

it('holds one still set under Reduce Motion', async () => {
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  await open();
  const count = asked().length;
  expect(drawn()).toHaveLength(3);
  expect(screen.queryByText('Hide pictures')).toBeNull();
  await pass(20_000);
  expect(asked()).toHaveLength(count);
});

it('loads nothing while another screen covers it', async () => {
  mockFocused = false;
  await open();
  await pass(10_000);
  expect(asked()).toEqual([]);
  expect(drawn()).toEqual([]);
});

it('leaves a plain form when the feed is off', async () => {
  mockMasonry.mockResolvedValue('disabled');
  await open();
  expect(screen.getByText('The form')).toBeTruthy();
  expect(screen.queryByText('Hide pictures')).toBeNull();
  expect(drawn()).toEqual([]);
});
