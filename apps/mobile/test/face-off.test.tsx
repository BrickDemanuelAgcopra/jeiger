/**
 * The phone arena's face-off (TASK-302, PRD §12 q1505): the app keeps the clock
 * and hands the page one whole state at a time. A new cycle result plays a
 * round and then the live pose again; a result the arena opened on does not;
 * nothing is sent before the page is ready; and a page that cannot draw, or
 * never answers, gives way to the 2D arena.
 */
import { act, render, screen } from '@testing-library/react-native';
import {
  DEFAULT_ARENA_SKIN_ID,
  type PhoneArenaState,
  type RpsCycleResult,
  type ScenePose,
} from '@jeiger/contracts';
import { ThemeProvider } from '@jeiger/ui-native';

import { FaceOff, READY_MS, ROUND_HOLD_MS, type FaceOffStage } from '@/components/play/FaceOff';
import ARENA from '../assets/arena/arena-page.json';

const mockScripts: string[] = [];
jest.mock('react-native-webview', () => {
  const React = require('react') as typeof import('react');
  const { View } = require('react-native') as typeof import('react-native');
  return {
    WebView: ({ ref, ...props }: { ref?: React.Ref<unknown>; testID?: string }) => {
      React.useImperativeHandle(ref, () => ({
        injectJavaScript: (script: string) => mockScripts.push(script),
      }));
      return React.createElement(View, props);
    },
  };
});

const { timings } = ARENA;
const hidden = { kind: null, sealed: false, shown: false, lit: 'none' } as const;
const pose: ScenePose = {
  me: hidden,
  opponent: hidden,
  ring: 0.5,
  urgent: false,
  mood: 'commit',
  skin: DEFAULT_ARENA_SKIN_ID,
  glow: { me: null, opponent: null },
};
const skin = { id: DEFAULT_ARENA_SKIN_ID, floor: '#111111', grid: '#222222', accent: '#333333' };

const result = (cycleNo: number, outcome: RpsCycleResult['outcome'] = 'win'): RpsCycleResult => ({
  cycleNo,
  myPick: 'paper',
  opponentPick: outcome === 'draw' ? 'paper' : 'rock',
  outcome,
  reason: 'played',
});

const stages: FaceOffStage[] = [];
const unavailable = jest.fn();

const draw = (cycle: RpsCycleResult | undefined) => (
  <ThemeProvider>
    <FaceOff
      pose={pose}
      skin={{ ...skin, glow: null }}
      hands={{ me: null, opponent: null }}
      result={cycle}
      picked={null}
      armed={false}
      onStage={(stage) => stages.push(stage)}
      onUnavailable={unavailable}
    />
  </ThemeProvider>
);

const HIDDEN = { includeHiddenElements: true };
const page = () => screen.getByTestId('rps-face-off-page', HIDDEN).props;
const say = (data: string) =>
  act(async () => page()['onMessage']({ nativeEvent: { data } }) as undefined);
const pass = (ms: number) =>
  act(async () => {
    jest.advanceTimersByTime(ms);
  });
/** The last state the page was handed. */
const sent = (): PhoneArenaState => {
  const script = mockScripts.at(-1) ?? '';
  const [, json = 'null'] = /^globalThis\.jeigerArena\.set\((.*)\);true;$/su.exec(script) ?? [];
  return JSON.parse(json) as PhoneArenaState;
};

beforeEach(() => {
  jest.useFakeTimers();
  mockScripts.length = 0;
  stages.length = 0;
  unavailable.mockReset();
});
afterEach(() => jest.useRealTimers());

describe('FaceOff (phone)', () => {
  it('waits for the page, then plays a round from the server’s result', async () => {
    const view = await render(draw(undefined));
    expect(mockScripts).toStrictEqual([]);
    await say('{"type":"ready"}');
    expect(sent()).toMatchObject({ round: null, live: { me: { act: 'idle' } } });

    await view.rerender(draw(result(1)));
    expect(sent().round).toMatchObject({
      cycleNo: 1,
      seats: { me: { act: 'win', kind: 'paper' }, opponent: { act: 'lose', kind: 'rock' } },
    });
    await pass(timings.burstAtMs - 1);
    expect(stages).toStrictEqual(['live', 'round']);
    await pass(1);
    expect(stages.at(-1)).toBe('show');
    await pass(timings.showWinnerMs);
    expect(stages.at(-1)).toBe('live');
    expect(sent().round).toBeNull();
    await view.unmount();
  });

  it('tells a draw when nothing bursts', async () => {
    const view = await render(draw(undefined));
    await view.rerender(draw(result(1, 'draw')));
    await pass(timings.drawnAtMs);
    expect(stages.at(-1)).toBe('show');
    await view.unmount();
  });

  it('does not replay a result the arena opened on', async () => {
    const view = await render(draw(result(2)));
    await say('{"type":"ready"}');
    expect(sent().round).toBeNull();
    expect(stages).toStrictEqual(['live']);
    await view.unmount();
  });

  it('gives way when the page cannot draw, goes away or never answers', async () => {
    const view = await render(draw(undefined));
    await say('not json');
    await say('{"type":"win"}');
    expect(unavailable).not.toHaveBeenCalled();
    await say('{"type":"failed"}');
    expect(unavailable).toHaveBeenCalledTimes(1);
    await act(async () => page()['onRenderProcessGone']() as undefined);
    expect(unavailable).toHaveBeenCalledTimes(2);
    await pass(READY_MS);
    expect(unavailable).toHaveBeenCalledTimes(3);
    await view.unmount();
  });

  it('goes nowhere and carries everything it needs', async () => {
    const view = await render(draw(undefined));
    const may = page()['onShouldStartLoadWithRequest'] as (request: { url: string }) => boolean;
    expect(may({ url: 'about:blank' })).toBe(true);
    expect(may({ url: 'https://example.com/' })).toBe(false);
    expect(ARENA.html).toContain("default-src 'none'");
    expect(ARENA.html).not.toMatch(/https?:\/\//u);
    expect(ROUND_HOLD_MS).toBeGreaterThan(timings.burstAtMs);
    await view.unmount();
  });
});
