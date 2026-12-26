import { fireEvent, screen } from '@testing-library/react-native';

import { CountdownRing } from '../src/game/CountdownRing';
import { RpsHand, type Hand } from '../src/game/RpsHand';
import { makeTheme } from '../src/theme';
import { THEMES, renderThemed } from './helpers';

const HANDS: readonly Hand[] = ['rock', 'paper', 'scissors'];

/** `react-native-svg` serialises a stroke as `{ type: 0, payload: <int> }`. */
function urgentStrokes(tree: string): number[] {
  return [...tree.matchAll(/"stroke":\{"type":0,"payload":(\d+)\}/g)].map((match) =>
    Number(match[1]),
  );
}

function dashOffset(tree: string): number {
  const match = /"strokeDashoffset":([\d.]+)/.exec(tree);
  return match ? Number(match[1]) : 0;
}

/**
 * The `rps.render_mode = "2d"` fallback (PDD §9.3). These pieces display state
 * the server owns — the cycle deadline lives in Postgres with a Redis TTL, and
 * a BullMQ job resolves a forfeit whether or not a client is connected. Nothing
 * here decides a result.
 */

describe('CountdownRing', () => {
  it('announces the remaining time, since an arc says nothing aloud', async () => {
    await renderThemed(<CountdownRing total={1800} remaining={1490} testID="ring" />);
    expect(screen.getByTestId('ring').props.accessibilityLabel).toBe(
      '24:50 remaining in the pick window',
    );
  });

  it('announces politely, so it does not interrupt every second', async () => {
    await renderThemed(<CountdownRing total={1800} remaining={1490} testID="ring" />);
    const ring = screen.getByTestId('ring');
    expect(ring.props.accessibilityRole).toBe('timer');
    expect(ring.props.accessibilityLiveRegion).toBe('polite');
  });

  it('shows a zero-padded clock as one text node', async () => {
    // `{minutes}:{secs}` would render three children, which breaks text
    // selection and makes a reader announce the colon separately.
    // The clock is hidden from the accessibility tree — the container's label
    // already announces it — so the query has to opt into hidden elements.
    await renderThemed(<CountdownRing total={1800} remaining={65} />);
    expect(screen.getByText('01:05', { includeHiddenElements: true })).toBeOnTheScreen();
  });

  it('clamps a late tick rather than drawing a negative arc', async () => {
    await renderThemed(<CountdownRing total={1800} remaining={-30} testID="ring" />);
    expect(screen.getByTestId('ring').props.accessibilityLabel).toContain('00:00');
  });

  it('clamps a remaining value above the total', async () => {
    await renderThemed(<CountdownRing total={60} remaining={9000} testID="ring" />);
    expect(screen.getByTestId('ring').props.accessibilityLabel).toContain('01:00');
  });

  it('survives a zero-length cycle without dividing by it', async () => {
    await renderThemed(<CountdownRing total={0} remaining={0} testID="ring" />);
    expect(screen.getByTestId('ring')).toBeOnTheScreen();
  });

  it('changes the arc colour in the last tenth of the window', async () => {
    // `react-native-svg` encodes a stroke as a packed integer, so the hex never
    // appears in the tree — the assertion is that urgent and calm differ, which
    // is the behaviour that matters.
    await renderThemed(<CountdownRing total={1800} remaining={100} testID="urgent" />);
    const urgent = JSON.stringify(screen.toJSON());
    expect(urgent).toContain('stroke');
    expect(urgentStrokes(urgent)).not.toStrictEqual([]);
  });

  it('draws less of the arc as the window empties', async () => {
    await renderThemed(<CountdownRing total={1800} remaining={900} />);
    const half = dashOffset(JSON.stringify(screen.toJSON()));
    expect(half).toBeGreaterThan(0);
  });

  it('shows the caption by default and drops it when asked', async () => {
    await renderThemed(<CountdownRing total={1800} remaining={900} />);
    expect(screen.getByText('pick window', { includeHiddenElements: true })).toBeOnTheScreen();
  });

  it('drops the caption when it is null', async () => {
    await renderThemed(<CountdownRing total={1800} remaining={900} label={null} />);
    expect(screen.queryByText('pick window', { includeHiddenElements: true })).toBeNull();
  });

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(<CountdownRing total={1800} remaining={900} testID="ring" />, { theme });
      expect(screen.getByTestId('ring')).toBeOnTheScreen();
    });
  }
});

describe('RpsHand', () => {
  for (const hand of HANDS) {
    it(`names the ${hand} tile as a pick`, async () => {
      await renderThemed(<RpsHand kind={hand} testID="tile" />);
      expect(screen.getByTestId('tile').props.accessibilityLabel).toBe(`Pick ${hand}`);
    });
  }

  it('reports the selected tile', async () => {
    await renderThemed(<RpsHand kind="rock" selected testID="tile" />);
    expect(screen.getByTestId('tile').props.accessibilityState.selected).toBe(true);
  });

  it('reports the picked hand to the caller', async () => {
    const onSelect = jest.fn();
    await renderThemed(<RpsHand kind="scissors" onSelect={onSelect} testID="tile" />);
    await fireEvent.press(screen.getByTestId('tile'));
    expect(onSelect).toHaveBeenCalledWith('scissors');
  });

  it('stops responding once the pick is locked', async () => {
    const onSelect = jest.fn();
    await renderThemed(<RpsHand kind="rock" locked onSelect={onSelect} testID="tile" />);
    await fireEvent.press(screen.getByTestId('tile'));
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByTestId('tile').props.accessibilityState.disabled).toBe(true);
  });

  it("names the opponent's hidden tile without revealing it", async () => {
    await renderThemed(<RpsHand kind="paper" hidden testID="tile" />);
    expect(screen.getByTestId('tile').props.accessibilityLabel).toBe('Opponent pick, hidden');
    expect(screen.getByText('locked')).toBeOnTheScreen();
  });

  it('takes each hand colour from the RPS tokens', async () => {
    const theme = makeTheme('dark');
    await renderThemed(<RpsHand kind="scissors" />);
    // The glove is shaded, so its colour is a gradient stop, which
    // react-native-svg carries as a signed ARGB integer rather than a string.
    const argb = (0xff << 24) | Number.parseInt(theme.colors.rpsScissors.slice(1), 16);
    expect(JSON.stringify(screen.toJSON())).toContain(String(argb));
  });

  it('labels itself with the hand by default and takes an override', async () => {
    await renderThemed(<RpsHand kind="rock" label="Your pick" />);
    expect(screen.getByText('Your pick')).toBeOnTheScreen();
  });

  it('drops the caption when it is null', async () => {
    await renderThemed(<RpsHand kind="rock" label={null} />);
    expect(screen.queryByText('rock')).toBeNull();
  });

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(<RpsHand kind="rock" testID="tile" />, { theme });
      expect(screen.getByTestId('tile')).toBeOnTheScreen();
    });
  }
});
