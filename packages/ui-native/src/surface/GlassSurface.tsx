import type { ReactNode } from 'react';
import { Pressable, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import {
  GlassMaterial,
  InsideGlass,
  frameFill,
  useGlassLayers,
  usePressScale,
} from './GlassMaterial';

export type GlassDepth = 'lg' | 'float';
export type GlassBlur = 'glass' | 'overlay';

export interface GlassSurfaceProps {
  children?: ReactNode;
  /** `float` for chrome that hovers over the page (bars); `lg`, the default, for panels. */
  depth?: GlassDepth;
  /** `glass` (18px, the default) or the lighter `overlay` (8px) — `blur.*` tokens. */
  blur?: GlassBlur;
  /** Inner padding. Defaults to the 20pt step, as `Card`'s does. */
  padding?: number;
  radius?: number;
  onPress?: () => void;
  /** Required when the surface is pressable — a surface with no name is an unlabelled button. */
  accessibilityLabel?: string;
  /**
   * Forces the opaque surface. Left out, the device's Reduce Transparency
   * setting decides; a prop so a test can drive both without a native module.
   */
  reducedTransparency?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * The floating glass panel (TASK-117u) — `expo-blur` under the `glass` token.
 *
 * From the bottom up (`GlassMaterial`): the native blur (intensity from
 * `blur.glass`, tint per theme), the `glass` tint — the web's own alpha over a
 * drawn blur, the `PLATFORM_OVERRIDES` alpha where nothing blurs — the
 * top-down `glass-sheen` light, a 1pt edge light along the top (the web's
 * `shadow-edge`), the luminous 1pt `glass-border` outline, the card radius and
 * the `lg` or `float` shadow (TASK-117u2).
 *
 * `Card variant="glass"` stays what it was — a translucent fill with no blur —
 * for the places that need a glass *colour* without a native view per cell.
 *
 * Accessibility: decorative layers are hidden from assistive technology; a
 * pressable surface is one named button with a 44pt minimum target.
 */
export function GlassSurface({
  children,
  depth = 'lg',
  blur = 'glass',
  padding,
  radius,
  onPress,
  accessibilityLabel,
  reducedTransparency,
  style,
  testID,
}: GlassSurfaceProps) {
  const theme = useTheme();
  const layers = useGlassLayers(reducedTransparency);
  const scale = usePressScale();
  const cornerRadius = radius ?? theme.radius.glass;
  const fill = layers.reduced
    ? theme.colors.surface
    : layers.blurred
      ? theme.glass.fill
      : theme.glass.unblurredFill;

  const frame: StyleProp<ViewStyle> = [
    {
      borderRadius: cornerRadius,
      padding: padding ?? theme.space[5],
      backgroundColor: frameFill(layers, fill),
    },
    theme.shadows[depth],
    style,
  ];

  const material = (pressed: boolean) => (
    <GlassMaterial
      pressed={pressed}
      layers={layers}
      radius={cornerRadius}
      fill={fill}
      border={layers.reduced ? theme.colors.borderStrong : theme.glass.border}
      intensity={blur === 'glass' ? theme.glass.intensity : theme.glass.overlayIntensity}
      {...(testID === undefined ? {} : { testID })}
    />
  );

  if (!onPress) {
    return (
      <InsideGlass.Provider value>
        <View testID={testID} style={frame}>
          {material(false)}
          {children}
        </View>
      </InsideGlass.Provider>
    );
  }

  return (
    <InsideGlass.Provider value>
      <Pressable
        testID={testID}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        style={({ pressed }) => [
          frame,
          { minHeight: theme.control.hitTarget },
          { transform: [{ scale: scale(pressed) }] },
        ]}
      >
        {({ pressed }) => (
          <>
            {material(pressed)}
            {children}
          </>
        )}
      </Pressable>
    </InsideGlass.Provider>
  );
}
