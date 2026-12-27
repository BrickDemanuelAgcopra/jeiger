/**
 * The frame every screen sits in, and the three states every list has.
 *
 * One file rather than five, because these are the pieces that would otherwise
 * be copy-pasted into twenty screens and then diverge — which shows up as a
 * loading spinner on one tab and a blank flash on another.
 *
 * ## Why `Screen` exists at all
 *
 * Three things have to be right on every screen and are easy to forget on one:
 *
 * - **The safe area.** `edgeToEdge` is the Android default in SDK 57 and an
 *   iPhone has a notch, so a screen that does not inset its top renders under
 *   the status bar.
 * - **The background.** `theme.colors.canvas`, explicitly. A transparent root
 *   shows the native window colour, which is set in `app.config.ts` and is the
 *   *dark* value — so a light-theme screen without this flashes black on
 *   navigation.
 * - **`testID` on the root.** Detox finds a screen by it, and a journey spec
 *   that has to reach for a text label instead breaks when the copy changes.
 *
 * ## Floating glass (TASK-117u)
 *
 * The root is a `GlassScene`: the canvas with the web's two atmosphere glows,
 * which every `GlassSurface` on the screen blurs (on Android it is the view the
 * blur samples). `ScreenHeader` is one of those surfaces, inset from the edges
 * so it floats. Inside the tabs the bar floats too — absolutely positioned — so
 * a tab screen leaves `floatingTabBar().clearance` at its bottom: as the
 * scrolling content's own padding when `scroll` is on, so the list passes
 * under the glass, and as the frame's padding otherwise, so a virtualised list
 * ends above it.
 */

import { use, type ReactNode } from 'react';
import { ActivityIndicator, ScrollView, Text, View } from 'react-native';
import { BottomTabBarHeightContext } from 'expo-router/js-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, GlassScene, GlassSurface, Icon, useTheme, type IconName } from '@jeiger/ui-native';

import { BackButton } from '@/components/BackButton';
import { floatingTabBar } from '@/lib/chrome';

export interface ScreenProps {
  children?: ReactNode;
  /**
   * Wrap the content in a `ScrollView`.
   *
   * Off by default, because the screens that matter most — the masonry, a
   * conversation, a search result list — are *virtualised* lists, and nesting
   * a `FlashList` inside a `ScrollView` disables recycling and loads every
   * cell. That is the single worst performance mistake available here.
   */
  scroll?: boolean;
  /** Inset the bottom edge too. Off inside a tab screen, which has a bar. */
  insetBottom?: boolean;
  testID?: string;
}

export function Screen({ children, scroll = false, insetBottom = false, testID }: ScreenProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  // Defined only inside a tab scene, where the floating bar covers the bottom.
  const inTabs = use(BottomTabBarHeightContext) !== undefined;

  const padding = {
    paddingTop: insets.top,
    paddingBottom: inTabs
      ? floatingTabBar(theme, insets.bottom).clearance
      : insetBottom
        ? insets.bottom
        : 0,
    paddingLeft: insets.left,
    paddingRight: insets.right,
  };

  if (scroll) {
    return (
      <GlassScene>
        <ScrollView
          testID={testID}
          style={{ flex: 1 }}
          contentContainerStyle={padding}
          keyboardShouldPersistTaps="handled"
        >
          {children}
        </ScrollView>
      </GlassScene>
    );
  }

  return (
    <GlassScene testID={testID} style={padding}>
      {children}
    </GlassScene>
  );
}

/**
 * A screen title plus optional actions. On a screen that is not a tab it starts
 * with the way back (`BackButton`, TASK-304), which no screen has to ask for.
 */
export function ScreenHeader({
  title,
  subtitle,
  right,
  leading,
  testID = 'screen-header',
}: {
  title: string;
  subtitle?: string;
  right?: ReactNode;
  /** Drawn before the title — the storefront's mark on the home and sign-in screens. */
  leading?: ReactNode;
  testID?: string;
}) {
  const theme = useTheme();

  return (
    // Floating glass, inset from the edges (TASK-117u); the outline, specular
    // rim, lens and inner light are `GlassSurface`'s own (TASK-117u2, -117u3).
    <GlassSurface
      testID={testID}
      depth="float"
      padding={0}
      radius={theme.radius.glass}
      style={{
        marginHorizontal: theme.space[3],
        marginTop: theme.space[2],
        marginBottom: theme.space[3],
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space[3],
        paddingHorizontal: theme.space[4],
        paddingVertical: theme.space[3],
      }}
    >
      <BackButton />
      {leading}
      <View style={{ flex: 1 }}>
        {/* `role="header"` is what lets a screen reader jump between sections. */}
        <Text
          accessibilityRole="header"
          style={{ ...theme.type.h3, color: theme.colors.foreground }}
        >
          {title}
        </Text>
        {subtitle === undefined ? null : (
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
            {subtitle}
          </Text>
        )}
      </View>
      {right}
    </GlassSurface>
  );
}

/**
 * The three states a list can be in, as three components.
 *
 * Named rather than inline, because the distinction between them is a product
 * decision that keeps getting made wrong: **empty is not an error**. A
 * collection with nothing in it should say "nothing saved yet", and a
 * collection that could not be *fetched* should say "could not load" and offer
 * a retry. A single "no results" view for both tells a user their data is gone.
 */
export function Loading({ testID }: { testID?: string }) {
  const theme = useTheme();

  return (
    <View
      testID={testID ?? 'loading'}
      accessibilityRole="progressbar"
      accessibilityLabel="Loading"
      style={{ paddingVertical: theme.space[10], alignItems: 'center' }}
    >
      <ActivityIndicator color={theme.colors.brand} />
    </View>
  );
}

export function EmptyState({
  icon,
  title,
  message,
  action,
  testID,
}: {
  icon?: IconName;
  title: string;
  message?: string;
  action?: ReactNode;
  testID?: string;
}) {
  const theme = useTheme();

  return (
    <View
      testID={testID ?? 'empty-state'}
      style={{
        paddingVertical: theme.space[12],
        paddingHorizontal: theme.space[6],
        alignItems: 'center',
        gap: theme.space[3],
      }}
    >
      {icon === undefined ? null : (
        <Icon name={icon} size={32} color={theme.colors.foregroundSubtle} />
      )}
      <Text style={{ ...theme.type.title, color: theme.colors.foreground, textAlign: 'center' }}>
        {title}
      </Text>
      {message === undefined ? null : (
        <Text
          style={{
            ...theme.type.bodySm,
            color: theme.colors.foregroundMuted,
            textAlign: 'center',
          }}
        >
          {message}
        </Text>
      )}
      {action}
    </View>
  );
}

/**
 * A failed read, with a retry.
 *
 * The message comes from the caller because an `ApiError` carries the server's
 * own wording ("that email is already registered") and a `NetworkError` carries
 * a generic one — and the generic one is deliberately not the server's text,
 * which on Android names internal hostnames.
 */
export function ErrorState({
  message,
  onRetry,
  testID,
}: {
  message: string;
  onRetry?: () => void;
  testID?: string;
}) {
  const theme = useTheme();

  return (
    <View
      testID={testID ?? 'error-state'}
      style={{
        paddingVertical: theme.space[10],
        paddingHorizontal: theme.space[6],
        alignItems: 'center',
        gap: theme.space[4],
      }}
    >
      <Icon name="wifi-off" size={28} color={theme.colors.foregroundSubtle} />
      <Text
        accessibilityLiveRegion="polite"
        style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted, textAlign: 'center' }}
      >
        {message}
      </Text>
      {onRetry === undefined ? null : (
        <Button variant="secondary" size="sm" onPress={onRetry} testID="retry">
          Try again
        </Button>
      )}
    </View>
  );
}
