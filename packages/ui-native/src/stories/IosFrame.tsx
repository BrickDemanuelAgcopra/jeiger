import type { ReactNode } from 'react';
import { Text, View } from 'react-native';

import { useTheme } from '../ThemeProvider';

export interface IosFrameProps {
  children: ReactNode;
  /** The screen's name, printed above the frame so a sheet of them reads. */
  label?: string;
  width?: number;
  height?: number;
  testID?: string;
}

/**
 * Story chrome: a 390 × 844 phone-shaped box with a status bar and a home
 * indicator.
 *
 * A port of `ui_kits/consumer-mobile/ios-frame.jsx` from the Claude Design
 * project, cut down to what a *native* story needs. The original is a web mock
 * of an iOS device — bezel, dynamic island, liquid-glass nav pills, a full
 * keyboard — because on the web there is no device to render into. On a phone
 * there is: the frame exists here only so `RpsStoryScreen` can show several
 * screens side by side at their real size on a tablet or in a test.
 *
 * **Never exported from the package barrel.** `test/exports.test.ts`-style
 * coverage aside, the rule is simple: shipping a fake iPhone inside a React
 * Native design system would invite somebody to render a real screen inside it.
 * It is reachable only through `@jeiger/ui-native/stories`.
 */
export function IosFrame({
  children,
  label,
  width = FRAME_WIDTH,
  height = FRAME_HEIGHT,
  testID,
}: IosFrameProps) {
  const theme = useTheme();

  return (
    <View testID={testID} style={{ gap: theme.space[2] }}>
      {label ? (
        <Text
          accessibilityRole="header"
          style={{ ...theme.type.label, color: theme.colors.foregroundSubtle }}
        >
          {label}
        </Text>
      ) : null}

      <View
        style={{
          width,
          height,
          borderRadius: theme.radius['2xl'],
          overflow: 'hidden',
          borderWidth: 1,
          borderColor: theme.colors.borderStrong,
          backgroundColor: theme.colors.canvas,
        }}
      >
        <StatusBar />
        <View style={{ flex: 1 }}>{children}</View>
        <HomeIndicator />
      </View>
    </View>
  );
}

/** The design's own frame size — an iPhone 15/16 logical viewport. */
const FRAME_WIDTH = 390;
const FRAME_HEIGHT = 844;

function StatusBar() {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        flexDirection: 'row',
        justifyContent: 'space-between',
        paddingHorizontal: theme.space[6],
        paddingTop: theme.space[3],
        paddingBottom: theme.space[1],
      }}
    >
      <Text style={{ ...theme.type.caption, color: theme.colors.foreground }}>9:41</Text>
      <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
        ▮▮▮ ᯤ 100%
      </Text>
    </View>
  );
}

function HomeIndicator() {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ alignItems: 'center', paddingBottom: theme.space[2], paddingTop: theme.space[2] }}
    >
      <View
        style={{
          width: INDICATOR_WIDTH,
          height: INDICATOR_HEIGHT,
          borderRadius: theme.radius.pill,
          backgroundColor: theme.colors.foregroundSubtle,
        }}
      />
    </View>
  );
}

const INDICATOR_WIDTH = 139;
const INDICATOR_HEIGHT = 5;
