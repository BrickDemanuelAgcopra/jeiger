/**
 * Jest setup, mirroring `packages/ui-native/test/setup.ts`.
 *
 * Two things, and the second is the one that is easy to be surprised by.
 *
 * **Awaited cleanup.** `cleanup()` returns a promise in RNTL v14 (it unmounts
 * inside `act`), and the library's own auto-cleanup hook does not await it.
 * Without this the next test starts while the previous unmount is still
 * committing, React logs "overlapping act() calls", and queries resolve against
 * a half-torn-down tree — tests that pass alone and fail in a suite.
 *
 * **A stand-in for FlashList.** `@shopify/flash-list` ships ESM and renders
 * through a native recycler Jest cannot provide, so *any* module that reaches
 * `@jeiger/ui-native`'s barrel — which is most of them, because that is where
 * `REQUIRED_FONTS` and every component live — fails with `Must use import to
 * load ES Module` pointing at a file in `node_modules`. The same mock is in
 * `packages/ui-native`; duplicated rather than shared because a Jest setup file
 * must be resolvable from the package that uses it and `@jeiger/config` ships
 * no runtime JavaScript.
 */

import { cleanup } from '@testing-library/react-native';

afterEach(async () => {
  await cleanup();
});

/*
 * The list's *layout* is not what these tests assert — the cards it renders
 * are — so it stands in as a plain view that renders every item.
 */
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

/*
 * `react-native-webview` (TASK-104d, the call's room) asks for its native
 * module on import, which Jest has none of — so every screen that can reach a
 * call (the thread, through `CallButtons`) failed to load. It stands in as a
 * plain view; `p104d-calls.test.tsx` mocks it again to keep the props.
 */
jest.mock('react-native-webview', () => {
  const React = require('react') as typeof import('react');
  const { View: RNView } = require('react-native') as typeof import('react-native');
  return {
    WebView: ({ testID }: { testID?: string }) => React.createElement(RNView, { testID }),
  };
});

/*
 * Reanimated and its worklets runtime, as their own Jest mocks (TASK-180).
 * The worklets module installs native unpackers when it loads, which Jest has
 * no runtime for (`Cannot read properties of undefined (reading
 * 'loadUnpackers')`), so any screen that draws `CardActionsSheet` — the feed,
 * the product screen — failed to load. The mocks run animations to their end
 * at once, which is what these tests want: they assert what is drawn, not how
 * it eases in.
 */
jest.mock('react-native-worklets', () => require('react-native-worklets/src/mock'));
jest.mock('react-native-reanimated', () => require('react-native-reanimated/mock'));

/*
 * The back button (TASK-304) asks the router whether there is history, and it is
 * in every `ScreenHeader` — so each screen test's own `expo-router` stand-in
 * would have to answer for it. `task-304-back-button.test.tsx` draws the real one.
 */
jest.mock('@/components/BackButton', () => ({ BackButton: () => null, goBack: jest.fn() }));
