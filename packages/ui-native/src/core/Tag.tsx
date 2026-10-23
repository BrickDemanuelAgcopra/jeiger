import { useState, type ReactNode } from 'react';
import { Pressable, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { useTheme } from '../ThemeProvider';
import {
  GlassMaterial,
  InsideGlass,
  frameFill,
  useGlassLayers,
  usePressScale,
} from '../surface/GlassMaterial';
import { Icon } from './Icon';
import { glassChipRecipe, glassFill, glassForeground } from './glassRecipe';

export interface TagProps {
  children: string;
  /** Controlled selection. Omit for an uncontrolled chip. */
  selected?: boolean;
  defaultSelected?: boolean;
  onToggle?: (selected: boolean) => void;
  icon?: ReactNode;
  /** Show a remove affordance. Renders a *sibling* control, never a nested one. */
  removable?: boolean;
  onRemove?: () => void;
  /** Names the remove control, e.g. `Remove Food filter`. */
  removeLabel?: string;
  size?: 'sm' | 'md';
  /**
   * `button` (the default) for a filter or a choice; `tab` when the chips are
   * a section switcher inside a `tablist` (the dating sections).
   */
  accessibilityRole?: 'button' | 'tab';
  /** Overrides the name, which is otherwise the visible text. */
  accessibilityLabel?: string;
  /** Forces the opaque fallback; left out, the device's Reduce Transparency setting decides. */
  reducedTransparency?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * A selectable chip: search filters, topics, interests, event theme products,
 * section switchers.
 *
 * **Glass (TASK-117u4).** Off, the chip is the neutral control glass — blur
 * where the platform draws one, the `glass-control` tint, the rim, lens and
 * inner light (`GlassMaterial`). On, it inverts rather than tints
 * (`glassChipRecipe`): at chip size a tint is too weak to read as "on", and
 * inversion holds up in both themes without a second colour.
 *
 * The imported kit nested the remove control **inside** the chip's `Pressable`.
 * Nested pressables on Android give the inner one an unpredictable share of the
 * touch, and a screen reader reaches only the outer. Here they are siblings
 * inside one glass pill, each with its own role and name.
 */
export function Tag({
  children,
  selected,
  defaultSelected = false,
  onToggle,
  icon,
  removable,
  onRemove,
  removeLabel,
  size = 'md',
  accessibilityRole = 'button',
  accessibilityLabel,
  reducedTransparency,
  style,
  testID,
}: TagProps) {
  const theme = useTheme();
  const layers = useGlassLayers(reducedTransparency);
  const scale = usePressScale();
  const [uncontrolled, setUncontrolled] = useState(defaultSelected);
  const on = selected ?? uncontrolled;
  const recipe = glassChipRecipe(theme, on);

  const height =
    size === 'sm' ? theme.space[6] + theme.space[1] : theme.space[8] + theme.space[1] / 2;
  const padding =
    size === 'sm' ? theme.space[2] + theme.space[1] / 2 : theme.space[3] + theme.space[1] / 2;
  const border = layers.reduced ? recipe.solid.border : recipe.border;
  const radius = theme.radius.pill;

  const label = (
    <Text
      style={{
        ...theme.type.bodySm,
        fontFamily: theme.fonts.body.medium,
        fontSize: size === 'sm' ? theme.type.caption.fontSize : theme.type.bodySm.fontSize,
        color: glassForeground(recipe, layers),
      }}
    >
      {children}
    </Text>
  );

  const press = () => {
    if (selected === undefined) setUncontrolled(!on);
    onToggle?.(!on);
  };

  if (!removable) {
    return (
      <Pressable
        testID={testID}
        accessibilityRole={accessibilityRole}
        accessibilityState={{ selected: on }}
        accessibilityLabel={accessibilityLabel ?? children}
        hitSlop={Math.max(0, (theme.control.hitTarget - height) / 2)}
        onPress={press}
        style={({ pressed }) => [
          {
            flexDirection: 'row',
            alignItems: 'center',
            gap: theme.space[2] - theme.space[1] / 2,
            height,
            paddingHorizontal: padding,
            borderRadius: radius,
            backgroundColor: frameFill(layers, glassFill(recipe, layers, pressed)),
            alignSelf: 'flex-start',
            transform: [{ scale: scale(pressed) }],
          },
          style,
        ]}
      >
        {({ pressed }) => (
          <>
            <GlassMaterial
              layers={layers}
              radius={radius}
              fill={glassFill(recipe, layers, pressed)}
              border={border}
              pressed={pressed}
              compact
              intensity={theme.glass.overlayIntensity}
              {...(testID === undefined ? {} : { testID })}
            />
            {icon}
            {label}
          </>
        )}
      </Pressable>
    );
  }

  // One glass pill holding two sibling controls: the chip and its remove button.
  const fill = glassFill(recipe, layers, false);
  return (
    <View
      testID={testID === undefined ? undefined : `${testID}-pill`}
      style={[
        {
          flexDirection: 'row',
          alignItems: 'center',
          alignSelf: 'flex-start',
          height,
          borderRadius: radius,
          backgroundColor: frameFill(layers, fill),
        },
        style,
      ]}
    >
      <GlassMaterial
        layers={layers}
        radius={radius}
        fill={fill}
        border={border}
        compact
        intensity={theme.glass.overlayIntensity}
        {...(testID === undefined ? {} : { testID })}
      />
      <InsideGlass.Provider value>
        <Pressable
          testID={testID}
          accessibilityRole={accessibilityRole}
          accessibilityState={{ selected: on }}
          accessibilityLabel={accessibilityLabel ?? children}
          hitSlop={Math.max(0, (theme.control.hitTarget - height) / 2)}
          onPress={press}
          style={({ pressed }) => ({
            flexDirection: 'row',
            alignItems: 'center',
            gap: theme.space[2] - theme.space[1] / 2,
            height,
            paddingLeft: padding,
            paddingRight: theme.space[1],
            transform: [{ scale: scale(pressed) }],
          })}
        >
          {icon}
          {label}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={removeLabel ?? `Remove ${children}`}
          hitSlop={theme.space[2]}
          onPress={onRemove}
          style={({ pressed }) => ({
            height,
            justifyContent: 'center',
            paddingLeft: theme.space[1],
            paddingRight: theme.space[2],
            opacity: theme.opacity.muted,
            transform: [{ scale: scale(pressed) }],
          })}
        >
          <Icon
            name="x"
            size={theme.space[4] - theme.space[1] / 2}
            color={glassForeground(recipe, layers)}
          />
        </Pressable>
      </InsideGlass.Provider>
    </View>
  );
}
