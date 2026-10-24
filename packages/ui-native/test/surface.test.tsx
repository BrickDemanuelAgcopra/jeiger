import { oklchToHex } from '@jeiger/config';
import { screen, waitFor } from '@testing-library/react-native';
import { AccessibilityInfo, Platform, Text } from 'react-native';

import { GlassSurface } from '../src/surface/GlassSurface';
import { GlassScene, ScreenBackdrop } from '../src/surface/ScreenBackdrop';
import { BLUR_REDUCTION_FACTOR, blur, colors, glass, glows } from '../src/theme';
import { MIN_TARGET, THEMES, flattenStyle, renderThemed } from './helpers';

/**
 * TASK-117u: the floating glass surface and the backdrop it floats over.
 *
 * Jest renders no blur — `jest-expo` stands `ExpoBlurView` in with a plain
 * view — so these tests assert which layers a surface **chooses** on each
 * platform and setting. That the native blur draws is the device run's job.
 */

function onPlatform(os: 'ios' | 'android'): void {
  jest.replaceProperty(Platform, 'OS', os);
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('GlassSurface', () => {
  for (const theme of THEMES) {
    it(`renders its content under the ${theme} theme`, async () => {
      await renderThemed(
        <GlassSurface testID="glass">
          <Text>Tonight near you</Text>
        </GlassSurface>,
        { theme },
      );
      expect(screen.getByText('Tonight near you')).toBeOnTheScreen();
      expect(screen.getByTestId('glass')).toBeOnTheScreen();
    });
  }

  it('blurs on iOS, whatever lies behind it', async () => {
    onPlatform('ios');
    await renderThemed(<GlassSurface testID="glass" />, { theme: 'light' });
    const view = screen.getByTestId('glass-blur', { includeHiddenElements: true });
    expect(view).toBeTruthy();
  });

  it('draws the glass colour at the platform alpha, a border-strong hairline and the float shadow', async () => {
    onPlatform('android');
    await renderThemed(<GlassSurface testID="glass" depth="float" />);
    const frame = flattenStyle(screen.getByTestId('glass').props.style);
    expect(frame.backgroundColor).toBe(colors.dark.glass);
    expect(frame.shadowRadius).toBe(48);
    // Liquid glass v3: a panel is rounder than a card (`radius-glass`, xl).
    expect(frame.borderRadius).toBe(24);
  });

  it('falls back to the opaque surface, with no blur, when transparency is reduced', async () => {
    onPlatform('ios');
    await renderThemed(<GlassSurface testID="glass" reducedTransparency />);
    expect(screen.queryByTestId('glass-blur', { includeHiddenElements: true })).toBeNull();
    expect(flattenStyle(screen.getByTestId('glass').props.style).backgroundColor).toBe(
      colors.dark.surface,
    );
  });

  it('follows the device Reduce Transparency setting when no prop decides', async () => {
    onPlatform('ios');
    // Once: the preset's mock is shared by every test, and `spyOn` on a mock
    // hands back that same mock, which `restoreAllMocks` does not reset.
    jest.mocked(AccessibilityInfo.isReduceTransparencyEnabled).mockResolvedValueOnce(true);
    await renderThemed(<GlassSurface testID="glass" />);
    await waitFor(() => {
      expect(screen.queryByTestId('glass-blur', { includeHiddenElements: true })).toBeNull();
    });
  });

  it('draws no blur on Android outside a GlassScene — only the token tint', async () => {
    onPlatform('android');
    await renderThemed(<GlassSurface testID="glass" />);
    expect(screen.queryByTestId('glass-blur', { includeHiddenElements: true })).toBeNull();
  });

  it('blurs the scene backdrop on Android inside a GlassScene', async () => {
    onPlatform('android');
    await renderThemed(
      <GlassScene>
        <GlassSurface testID="glass" />
      </GlassScene>,
    );
    const view = screen.getByTestId('glass-blur', { includeHiddenElements: true });
    expect(view.props.blurMethod).toBe('dimezisBlurViewSdk31Plus');
  });

  it('never blurs glass inside glass', async () => {
    onPlatform('ios');
    await renderThemed(
      <GlassSurface testID="outer">
        <GlassSurface testID="inner" />
      </GlassSurface>,
    );
    expect(screen.getByTestId('outer-blur', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByTestId('inner-blur', { includeHiddenElements: true })).toBeNull();
  });

  it('is one named button with a 44pt target when pressable', async () => {
    const onPress = jest.fn();
    await renderThemed(
      <GlassSurface onPress={onPress} accessibilityLabel="Open the event" testID="glass">
        <Text>Open</Text>
      </GlassSurface>,
    );
    const button = screen.getByRole('button', { name: 'Open the event' });
    expect(button).toBeOnTheScreen();
    const style = flattenStyle(
      typeof button.props.style === 'function'
        ? button.props.style({ pressed: false })
        : button.props.style,
    );
    expect(style.minHeight).toBeGreaterThanOrEqual(MIN_TARGET);
  });

  it('keeps its decorative layers out of the accessibility tree', async () => {
    await renderThemed(
      <GlassSurface testID="glass">
        <Text>Visible</Text>
      </GlassSurface>,
    );
    // Only the content is reachable; the blur lives under a hidden layer.
    expect(screen.queryByTestId('glass-blur')).toBeNull();
    expect(screen.getByText('Visible')).toBeOnTheScreen();
  });
});

describe('ScreenBackdrop and GlassScene', () => {
  for (const theme of THEMES) {
    it(`paints the canvas under the ${theme} theme, hidden from assistive technology`, async () => {
      await renderThemed(<ScreenBackdrop testID="backdrop" />, { theme });
      expect(screen.queryByTestId('backdrop')).toBeNull();
      const backdrop = screen.getByTestId('backdrop', { includeHiddenElements: true });
      expect(flattenStyle(backdrop.props.style).backgroundColor).toBe(colors[theme].canvas);
    });
  }

  it('renders its children over the backdrop', async () => {
    await renderThemed(
      <GlassScene testID="scene">
        <Text>On the glass</Text>
      </GlassScene>,
    );
    expect(screen.getByTestId('scene')).toBeOnTheScreen();
    expect(screen.getByText('On the glass')).toBeOnTheScreen();
  });
});

describe('glass and glow tokens', () => {
  it('derives the blur intensity so Android blurs by exactly the web radius', () => {
    expect(glass.dark.intensity / BLUR_REDUCTION_FACTOR).toBe(blur.glass);
    expect(glass.light.overlayIntensity / BLUR_REDUCTION_FACTOR).toBe(blur.overlay);
    expect(glass.dark.tint).toBe('dark');
    expect(glass.light.tint).toBe('light');
  });

  it('reads the horizon glow from its token, stop for stop', () => {
    const horizon = glows.dark.horizon;
    expect(horizon).toMatchObject({ cx: 0.5, cy: 1.08, rx: 1.2, ry: 0.8 });
    expect(horizon.stops).toStrictEqual([
      { offset: 0, color: oklchToHex('oklch(0.70 0.19 42)'), opacity: 0.3 },
      { offset: 0.4, color: oklchToHex('oklch(0.60 0.19 40)'), opacity: 0.12 },
      { offset: 0.72, color: oklchToHex('oklch(0.60 0.19 40)'), opacity: 0 },
    ]);
  });

  it('reads the UV glow of each theme', () => {
    expect(glows.dark.uv).toMatchObject({ cx: 0.85, cy: -0.15, rx: 0.8, ry: 0.8 });
    expect(glows.light.uv.stops[0]).toStrictEqual({
      offset: 0,
      color: oklchToHex('oklch(0.76 0.16 291)'),
      opacity: 0.17,
    });
    expect(glows.light.horizon.stops.at(-1)?.opacity).toBe(0);
  });
});
