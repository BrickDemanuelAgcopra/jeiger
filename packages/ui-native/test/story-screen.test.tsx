import { screen } from '@testing-library/react-native';

import { SECTIONS, StoryScreen, type SectionName } from '../src/stories/StoryScreen';
import { products, shareRows } from '../src/stories/fixtures';
import * as barrel from '../src/index';
import * as fixtures from '../src/stories/fixtures';
import { THEMES, renderThemed } from './helpers';

/**
 * The story screen is the design system's reference rendering, and P34 mounts
 * it under a dev route.
 *
 * Testing it here is what makes "Storybook, but a component" a real trade
 * rather than a shortcut: the gallery has to actually render every section, in
 * both themes, in CI — which a Storybook runtime could not do without a
 * simulator.
 */

describe('StoryScreen', () => {
  it('renders the whole gallery', async () => {
    await renderThemed(<StoryScreen />);
    expect(screen.getByTestId('story-screen')).toBeOnTheScreen();
  });

  for (const section of SECTIONS) {
    it(`renders the ${section} section on its own`, async () => {
      await renderThemed(<StoryScreen only={section} />);
      expect(screen.getByTestId('story-screen')).toBeOnTheScreen();
    });
  }

  it('shows the imported kit content the fixtures carry', async () => {
    await renderThemed(<StoryScreen only="Commerce" />);
    expect(screen.getByText('Ramen night before the late show')).toBeOnTheScreen();
    // $48 product + $24 venue, in integer minor units.
    expect(screen.getByText('$72.00')).toBeOnTheScreen();
  });

  it('offers a theme toggle, which is how the kit demonstrates both schemes', async () => {
    await renderThemed(<StoryScreen only="Foundations" />);
    expect(screen.getByRole('button', { name: 'Switch to light theme' })).toBeOnTheScreen();
  });

  it('shows the glass chips as a section switcher (TASK-117u4)', async () => {
    await renderThemed(<StoryScreen only="Core" />);
    expect(screen.getByTestId('story-glass-chips').props.accessibilityRole).toBe('tablist');
    expect(screen.getByRole('tab', { name: 'People' }).props.accessibilityState).toMatchObject({
      selected: true,
    });
    expect(screen.getByRole('tab', { name: 'Discover' })).toBeOnTheScreen();
  });

  it('renders the RPS 2D fallback pieces', async () => {
    await renderThemed(<StoryScreen only="Game" />);
    expect(screen.getByRole('button', { name: 'Pick rock' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Pick paper' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Pick scissors' })).toBeOnTheScreen();
  });

  it('names every section it advertises', () => {
    const sections: readonly SectionName[] = SECTIONS;
    expect(sections).toStrictEqual(['Foundations', 'Core', 'Forms', 'Overlay', 'Commerce', 'Game']);
  });

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(<StoryScreen only="Core" />, { theme });
      expect(screen.getByTestId('story-screen')).toBeOnTheScreen();
    });
  }
});

describe('fixtures', () => {
  it('models money as integer minor units, like the rest of the system', () => {
    // A fixture that wrote `48` for $48 would teach every consumer of this data
    // the wrong shape.
    for (const product of products) {
      expect(Number.isInteger(product.priceMinor)).toBe(true);
      expect(product.currency).toMatch(/^[A-Z]{3}$/);
    }
  });

  it('carries shares that total 100, so the table renders balanced', () => {
    expect(shareRows.reduce((sum, row) => sum + row.percent, 0)).toBe(100);
  });

  it('varies the aspect ratios, so the masonry is actually masonry', () => {
    expect(new Set(products.map((product) => product.aspect)).size).toBeGreaterThan(3);
  });

  it('stays out of the package barrel, so no app can import it by accident', () => {
    const leaked = Object.keys(fixtures).filter((name) => name in barrel);
    expect(leaked).toStrictEqual([]);
  });
});

describe('package surface', () => {
  it('exports every component the kit shipped', () => {
    for (const name of [
      'ThemeProvider',
      'useTheme',
      'useThemeScheme',
      'Icon',
      'Wordmark',
      'Button',
      'IconButton',
      'Badge',
      'Tag',
      'Avatar',
      'Input',
      'Select',
      'Checkbox',
      'Radio',
      'Switch',
      'Tabs',
      'Sheet',
      'Toast',
      'Card',
      'ProductCard',
      'MasonryFeed',
      'CostShareTable',
      'CountdownRing',
      'RpsHand',
      'RpsPickPanel',
    ]) {
      expect(barrel).toHaveProperty(name);
    }
  });

  it('exports the theme surface an app needs to boot', () => {
    for (const name of ['makeTheme', 'REQUIRED_FONTS', 'PLATFORM_OVERRIDES', 'palette', 'colors']) {
      expect(barrel).toHaveProperty(name);
    }
  });

  it('never reaches for AsyncStorage, which CLAUDE.md forbids', () => {
    // `scripts/check-tokens.mjs` enforces this across the source tree; this
    // asserts it about the built surface as well.
    expect(JSON.stringify(Object.keys(barrel))).not.toContain('AsyncStorage');
  });
});
