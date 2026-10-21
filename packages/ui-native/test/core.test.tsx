import { EVENT_STATES } from '@jeiger/contracts';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { Avatar } from '../src/core/Avatar';
import { Badge } from '../src/core/Badge';
import { Button } from '../src/core/Button';
import { ICON_NAMES, Icon } from '../src/core/Icon';
import { IconButton, iconButtonColor } from '../src/core/IconButton';
import { Tag } from '../src/core/Tag';
import { Wordmark, monogram } from '../src/core/Wordmark';
import { makeTheme } from '../src/theme';
import { MIN_TARGET, THEMES, effectiveTarget, flattenStyle, renderThemed } from './helpers';

/**
 * One render per test, always awaited.
 *
 * `render` and `unmount` both return promises in React Native Testing Library
 * v14. A second render in the same test — or a bare `unmount()` — opens a new
 * `act` scope before the previous one has settled, and React then logs
 * "overlapping act() calls" while queries resolve against a half-built tree.
 * The awaited cleanup in `test/setup.ts` tears each render down between tests.
 *
 * `fireEvent` is a promise in v14 too, so every interaction is awaited — an
 * un-awaited press appears to work until the assertion needs the state update
 * it triggered.
 */

describe('Icon', () => {
  // `react-native-svg` does not forward `testID` to its host view, so these
  // assert on the rendered tree rather than looking a test id up.
  it('renders a registered glyph', async () => {
    await renderThemed(<Icon name="search" />);
    expect(screen.toJSON()).toBeTruthy();
  });

  it('stays out of the accessibility tree when it is decoration', async () => {
    // An icon beside a visible label would otherwise be announced twice.
    await renderThemed(<Icon name="bell" />);
    const tree = screen.toJSON() as { props: Record<string, unknown> };
    expect(tree.props.accessibilityElementsHidden).toBe(true);
    expect(tree.props.importantForAccessibility).toBe('no-hide-descendants');
  });

  it('joins the accessibility tree once it is named', async () => {
    await renderThemed(<Icon name="bell" accessibilityLabel="Notifications" />);
    const tree = screen.toJSON() as { props: Record<string, unknown> };
    expect(tree.props.accessibilityElementsHidden).toBe(false);
    expect(tree.props.accessibilityLabel).toBe('Notifications');
  });

  it('names icons the way the web names them, so one vocabulary covers both', () => {
    // Kebab case, not lucide's PascalCase. The kit typed names as
    // `keyof typeof icons`, but lucide-react-native exports no `icons` object.
    expect(ICON_NAMES).toContain('share-2');
    expect(ICON_NAMES).toContain('more-horizontal');
    expect(ICON_NAMES.every((name) => name === name.toLowerCase())).toBe(true);
  });

  it('registers the glyphs a call draws (TASK-104d), named as the web names them', () => {
    for (const name of ['phone', 'phone-off', 'video'] as const) {
      expect(ICON_NAMES).toContain(name);
    }
  });

  it('registers the glyphs Q&A and voice search draw (TASK-094g)', () => {
    for (const name of ['mic', 'thumbs-up', 'flag'] as const) {
      expect(ICON_NAMES).toContain(name);
    }
  });

  it('registers the glyph the legal documents draw (TASK-094h)', () => {
    expect(ICON_NAMES).toContain('file-text');
  });

  it('registers the glyphs the game fallback needs', () => {
    for (const name of ['grab', 'hand', 'scissors'] as const) {
      expect(ICON_NAMES).toContain(name);
    }
  });

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(<Icon name="check" />, { theme });
      expect(screen.toJSON()).toBeTruthy();
    });
  }
});

describe('Button', () => {
  it('exposes its label as the accessible name', async () => {
    await renderThemed(<Button onPress={() => undefined}>Send invitations</Button>);
    expect(screen.getByRole('button', { name: 'Send invitations' })).toBeOnTheScreen();
  });

  it('calls onPress', async () => {
    const onPress = jest.fn();
    await renderThemed(<Button onPress={onPress}>Create event</Button>);
    await fireEvent.press(screen.getByRole('button', { name: 'Create event' }));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('does not fire while disabled', async () => {
    const onPress = jest.fn();
    await renderThemed(
      <Button disabled onPress={onPress} testID="off">
        Off
      </Button>,
    );
    await fireEvent.press(screen.getByTestId('off'));
    expect(onPress).not.toHaveBeenCalled();
  });

  it('does not fire while loading', async () => {
    const onPress = jest.fn();
    await renderThemed(
      <Button loading onPress={onPress} testID="busy">
        Busy
      </Button>,
    );
    await fireEvent.press(screen.getByTestId('busy'));
    expect(onPress).not.toHaveBeenCalled();
  });

  it('announces busy and disabled rather than only looking that way', async () => {
    await renderThemed(
      <Button loading onPress={() => undefined} testID="busy">
        Sending
      </Button>,
    );
    expect(screen.getByTestId('busy').props.accessibilityState).toMatchObject({
      busy: true,
      disabled: true,
    });
  });

  for (const size of ['sm', 'md', 'lg', 'xl'] as const) {
    it(`keeps a ${MIN_TARGET}pt target at size ${size}`, async () => {
      await renderThemed(
        <Button size={size} onPress={() => undefined} testID="btn">
          Go
        </Button>,
      );
      expect(effectiveTarget(screen.getByTestId('btn').props)).toBeGreaterThanOrEqual(MIN_TARGET);
    });
  }

  it('takes its plate from the theme, not from a literal', async () => {
    await renderThemed(
      <Button variant="primary" onPress={() => undefined} testID="press">
        Play
      </Button>,
    );
    // iOS (the preset's platform) blurs, so the tint sits above the blur.
    const fill = screen.getByTestId('press-fill', { includeHiddenElements: true });
    expect(flattenStyle(fill.props.style).backgroundColor).toBe(
      makeTheme('dark').glass.plates.brand,
    );
  });

  it('offers both of the imported accents as separate variants', async () => {
    await renderThemed(
      <Button variant="uv" onPress={() => undefined} testID="uv">
        Suggest a date
      </Button>,
    );
    const fill = screen.getByTestId('uv-fill', { includeHiddenElements: true });
    expect(flattenStyle(fill.props.style).backgroundColor).toBe(makeTheme('dark').glass.plates.uv);
  });

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(
        <Button onPress={() => undefined} testID="themed">
          Play
        </Button>,
        { theme },
      );
      const fill = screen.getByTestId('themed-fill', { includeHiddenElements: true });
      expect(flattenStyle(fill.props.style).backgroundColor).toBe(
        makeTheme(theme).glass.plates.brand,
      );
    });
  }
});

describe('IconButton', () => {
  it('requires and exposes an accessible name', async () => {
    await renderThemed(
      <IconButton label="Notifications">
        <Icon name="bell" />
      </IconButton>,
    );
    expect(screen.getByRole('button', { name: 'Notifications' })).toBeOnTheScreen();
  });

  for (const size of ['sm', 'md', 'lg'] as const) {
    it(`pads the ${size} circle out to a ${MIN_TARGET}pt target`, async () => {
      await renderThemed(
        <IconButton label="Filters" size={size} testID="ib">
          <Icon name="sliders-horizontal" />
        </IconButton>,
      );
      expect(effectiveTarget(screen.getByTestId('ib').props)).toBeGreaterThanOrEqual(MIN_TARGET);
    });
  }

  it('reports a toggled control as selected', async () => {
    await renderThemed(
      <IconButton label="Like" active testID="liked">
        <Icon name="heart" />
      </IconButton>,
    );
    expect(screen.getByTestId('liked').props.accessibilityState.selected).toBe(true);
  });

  it('gives a glyph the right colour for its variant', () => {
    // The icon is the caller's child, so the button cannot colour it; leaving
    // each call site to guess is how a UV button gets a foreground glyph.
    const theme = makeTheme('dark');
    expect(iconButtonColor(theme, 'primary')).toBe(theme.colors.brandForeground);
    expect(iconButtonColor(theme, 'uv')).toBe(theme.colors.uvForeground);
    expect(iconButtonColor(theme, 'ghost')).toBe(theme.colors.foreground);
    expect(iconButtonColor(theme, 'ghost', true)).toBe(theme.colors.brand);
  });

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(
        <IconButton label="Bell" testID="themed">
          <Icon name="bell" />
        </IconButton>,
        { theme },
      );
      expect(screen.getByTestId('themed')).toBeOnTheScreen();
    });
  }
});

describe('Badge', () => {
  for (const state of EVENT_STATES) {
    it(`labels the ${state} state from the contract`, async () => {
      await renderThemed(<Badge state={state} />);
      // `PartiallyAccepted` is the only state whose label is not its own name.
      const expected = state === 'PartiallyAccepted' ? 'Partially accepted' : state;
      expect(screen.getByText(expected)).toBeOnTheScreen();
    });
  }

  it('pairs the state colour with a written label, never colour alone', async () => {
    await renderThemed(<Badge state="Confirmed" testID="badge" />);
    // The text is what carries the meaning (WCAG 1.4.1) …
    expect(screen.getByText('Confirmed')).toBeOnTheScreen();
    // … and the dot is the state's own colour, not a generic tone.
    expect(JSON.stringify(screen.getByTestId('badge'))).toContain(
      makeTheme('dark').colors.stateConfirmed,
    );
  });

  it('renders a plain tone when no state is given', async () => {
    await renderThemed(<Badge tone="uv">round 1 / 3</Badge>);
    expect(screen.getByText('round 1 / 3')).toBeOnTheScreen();
  });

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(<Badge state="Sent" testID="themed" />, { theme });
      expect(screen.getByTestId('themed')).toBeOnTheScreen();
    });
  }
});

describe('Tag', () => {
  it('reports its selection state', async () => {
    await renderThemed(
      <Tag selected testID="chip">
        Near me
      </Tag>,
    );
    expect(screen.getByTestId('chip').props.accessibilityState.selected).toBe(true);
  });

  it('toggles uncontrolled and reports the next value', async () => {
    const onToggle = jest.fn();
    await renderThemed(
      <Tag onToggle={onToggle} testID="chip">
        Open now
      </Tag>,
    );
    await fireEvent.press(screen.getByTestId('chip'));
    expect(onToggle).toHaveBeenCalledWith(true);
  });

  it('gives the remove control its own name and its own press', async () => {
    // The imported kit nested this inside the chip's own Pressable, which is
    // unreliable on Android and unreachable by a screen reader.
    const onRemove = jest.fn();
    const onToggle = jest.fn();
    await renderThemed(
      <Tag removable onRemove={onRemove} onToggle={onToggle}>
        Food
      </Tag>,
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Remove Food' }));
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it(`keeps a ${MIN_TARGET}pt target at the small size`, async () => {
    await renderThemed(
      <Tag size="sm" testID="chip">
        Food
      </Tag>,
    );
    expect(effectiveTarget(screen.getByTestId('chip').props)).toBeGreaterThanOrEqual(MIN_TARGET);
  });

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(
        <Tag testID="themed" selected>
          Food
        </Tag>,
        { theme },
      );
      expect(screen.getByTestId('themed')).toBeOnTheScreen();
    });
  }
});

describe('Avatar', () => {
  it('falls back to initials when there is no photo', async () => {
    await renderThemed(<Avatar name="Ava Reyes" />);
    expect(screen.getByText('AR')).toBeOnTheScreen();
  });

  it('takes one letter from a single-word name', async () => {
    await renderThemed(<Avatar name="Ravi" />);
    expect(screen.getByText('R')).toBeOnTheScreen();
  });

  it('states verified and online in text, since a ring and a dot say nothing aloud', async () => {
    await renderThemed(<Avatar name="Ava Reyes" verified online testID="avatar" />);
    expect(screen.getByTestId('avatar').props.accessibilityLabel).toBe(
      'Ava Reyes, verified, online',
    );
  });

  it('names the avatar even when it renders a photo', async () => {
    // The kit put the label on the inner Image, so a photoless avatar had none.
    await renderThemed(<Avatar name="Ravi Menon" src="https://example.com/a.jpg" testID="photo" />);
    expect(screen.getByTestId('photo').props.accessibilityLabel).toBe('Ravi Menon');
  });

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(<Avatar name="Ava Reyes" testID="themed" />, { theme });
      expect(screen.getByTestId('themed')).toBeOnTheScreen();
    });
  }
});

describe('Wordmark', () => {
  it('announces the lockup once, not letter then word', async () => {
    await renderThemed(<Wordmark testID="mark" />);
    expect(screen.getByTestId('mark').props.accessibilityLabel).toBe('JEIGER');
  });

  it('keeps its name when only the monogram shows', async () => {
    await renderThemed(<Wordmark variant="mark" testID="mark" />);
    expect(screen.getByTestId('mark').props.accessibilityLabel).toBe('JEIGER');
  });

  it("draws a brand's name, its first letter or digit in the tile", async () => {
    await renderThemed(<Wordmark name="Northwind Market" testID="mark" />);
    expect(screen.getByTestId('mark').props.accessibilityLabel).toBe('Northwind Market');
    expect(screen.getByText('Northwind Market', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByText('N', { includeHiddenElements: true })).toBeTruthy();
  });

  it.each([
    ['  élan', 'É'],
    ['7 Seas', '7'],
    ['— !', 'J'],
    ['', 'J'],
  ])('the monogram of %j is %s', (name, tile) => {
    expect(monogram(name)).toBe(tile);
  });

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(<Wordmark testID="themed" />, { theme });
      expect(screen.getByTestId('themed')).toBeOnTheScreen();
    });
  }
});

describe('ThemeProvider', () => {
  it('refuses to render a component placed outside it', async () => {
    // Rendering unstyled would be worse than failing loudly: an app that
    // forgot the provider would ship screens with no design system on them.
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(render(<Badge state="Draft" />)).rejects.toThrow(
      /must be used inside <ThemeProvider>/,
    );
    spy.mockRestore();
  });

  it('resolves the scheme it is given', async () => {
    await renderThemed(<Badge state="Draft" testID="pinned" />, { theme: 'light' });
    expect(screen.getByTestId('pinned')).toBeOnTheScreen();
  });

  it('builds each theme once, so a render never rebuilds the token tree', () => {
    expect(makeTheme('light')).toBe(makeTheme('light'));
    expect(makeTheme('light')).not.toBe(makeTheme('dark'));
  });
});
