/**
 * React Native Testing Library v14 registers its Jest matchers on import
 * (`dist/index.js` does `import './matchers/extend-expect'`), so there is no
 * `extend-expect` entry point to pull in and nothing to do here but make the
 * intent explicit.
 *
 * Two things this file does own.
 *
 * **Awaited cleanup.** `cleanup()` returns a promise in v14 (it unmounts inside
 * `act`), and RNTL's own auto-cleanup hook does not await it. Without this,
 * the next test starts while the previous unmount is still committing, React
 * logs "overlapping act() calls", and queries resolve against a half-torn-down
 * tree — which shows up as tests that pass alone and fail in a suite.
 *
 * **A stand-in for FlashList**, the one native module Jest cannot provide.
 */
import { cleanup } from '@testing-library/react-native';

afterEach(async () => {
  await cleanup();
});

// `@shopify/flash-list` renders through a native recycler that jest-expo does
// not provide. The list's *layout* is not what these tests assert — the cards
// it renders are — so it stands in as a plain view that renders every item.
jest.mock('@shopify/flash-list', () => {
  const React = require('react') as typeof import('react');
  const { View: RNView } = require('react-native') as typeof import('react-native');
  return {
    FlashList: <T>({
      data,
      renderItem,
      ListHeaderComponent,
      ListFooterComponent,
      testID,
    }: {
      data?: readonly T[] | null;
      renderItem?: (info: { item: T; index: number; target: string }) => React.ReactNode;
      ListHeaderComponent?: React.ReactNode;
      ListFooterComponent?: React.ReactNode;
      testID?: string;
    }) =>
      React.createElement(
        RNView,
        { testID },
        ListHeaderComponent,
        ...(data ?? []).map((item, index) =>
          React.createElement(
            React.Fragment,
            { key: index },
            renderItem?.({ item, index, target: 'Cell' }),
          ),
        ),
        ListFooterComponent,
      ),
  };
});
