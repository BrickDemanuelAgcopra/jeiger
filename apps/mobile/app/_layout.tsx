/**
 * The app root: fonts, theme, safe area, session, push.
 *
 * Expo Router mounts this above every route, so it is the one place each of
 * these can be done once. The order below is not arbitrary:
 *
 * 1. **The foreground push handler is installed at module scope.**
 *    `setNotificationHandler` is global state, and a push that arrives during
 *    the first render would otherwise be swallowed by the default behaviour
 *    before any effect had run.
 * 2. **The splash screen is held until the fonts, the keychain and the
 *    storefront (`GET /brand`, TASK-107h) are ready.**
 *    Two reasons, and the second is the important one: a font that loads late
 *    reflows every screen, and a session that loads late shows the sign-in
 *    screen to somebody who is already signed in — and then navigates away
 *    from it, which on a phone is a visible, confusing flash.
 * 3. **Push registration happens after the session, not before.** A device row
 *    belongs to an account; registering first would have nothing to attach it
 *    to, and the permission sheet would appear on the splash screen with
 *    nothing to explain it.
 *
 * ## The router is the deep-link table
 *
 * `jeiger://events/1` and `https://jeiger.com/events/1` both resolve to
 * `app/events/1` because Expo Router maps a URL path to a file path
 * (`app.config.ts` registers the scheme and the universal-link association).
 * What it does *not* handle is a push payload's `data.deepLink`, which no OS
 * ever turns into a URL — so `lib/push/handlers.ts` routes those, and this
 * layout is where its two cases are wired: the cold-start tap and the
 * while-running tap.
 */

import { useCallback, useEffect, useState } from 'react';
import { Stack, router } from 'expo-router';
import { useFonts } from 'expo-font';
import * as SplashScreen from 'expo-splash-screen';
import { LogBox } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { SchemePreference } from '@jeiger/ui-native';

import { BiometricLock } from '@/components/BiometricLock';
import { StorefrontProvider } from '@/components/brand/Storefront';
import { CallGate } from '@/components/calls/CallGate';
import { SystemBars } from '@/components/SystemBars';
import { installAnalyticsFlush } from '@/lib/analytics';
import { readStorefront, type StorefrontView } from '@/lib/api/brand';
import { loadAppearance } from '@/lib/appearance';
import { isEndToEndRun } from '@/lib/env';
import { FONT_ASSETS } from '@/lib/fonts';
import { announceDatingChanged, datingPathOf } from '@/lib/dating/refresh';
import {
  installForegroundHandler,
  pathFromColdStartNotification,
  watchForegroundNotifications,
  watchForNotificationTaps,
} from '@/lib/push/handlers';
import { hydrateSession } from '@/lib/session/session-store';

// Module scope, deliberately. See the header.
installForegroundHandler();

// A Detox run (P73): LogBox's development toast covers the tab bar and takes
// the test's taps. Warnings still reach the Metro console.
if (__DEV__ && isEndToEndRun()) LogBox.ignoreAllLogs(true);

/*
 * Keep the native splash up until the app can render its first real screen.
 *
 * `catch` because `preventAutoHideAsync` rejects if the splash has already
 * gone — which happens on a fast refresh — and an unhandled rejection at module
 * scope is a red screen for a cosmetic problem.
 */
void SplashScreen.preventAutoHideAsync().catch(() => undefined);

export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts(FONT_ASSETS);
  const [sessionReady, setSessionReady] = useState(false);
  const [storefront, setStorefront] = useState<StorefrontView | null>(null);
  const [appearance, setAppearance] = useState<SchemePreference | null>(null);

  useEffect(() => {
    let cancelled = false;

    const hydrate = async (): Promise<void> => {
      await hydrateSession();
      if (!cancelled) setSessionReady(true);
    };

    /*
     * TASK-107h · `MON-4`: the storefront this build is on (`GET /brand`,
     * bounded by `STOREFRONT_TIMEOUT_MS` and never throwing — a failure is the
     * core), read beside the keychain so the first screen is drawn in the
     * brand's look rather than flashing the core's.
     */
    const brand = async (): Promise<void> => {
      const view = await readStorefront();
      if (!cancelled) setStorefront(view);
    };

    // TASK-304: the remembered theme, so a light app never opens dark first.
    const look = async (): Promise<void> => {
      const scheme = await loadAppearance();
      if (!cancelled) setAppearance(scheme);
    };

    void brand();

    void look();

    void hydrate();

    return () => {
      cancelled = true;
    };
  }, []);

  /*
   * `fontError` counts as ready.
   *
   * A font that failed to load is a screen in the system face — wrong, and
   * legible. Holding the splash forever because a `.ttf` is corrupt would turn
   * that into an app that never starts, which is the worse failure.
   */
  const ready =
    (fontsLoaded || fontError !== null) &&
    sessionReady &&
    storefront !== null &&
    appearance !== null;

  const onLayout = useCallback(() => {
    if (ready) void SplashScreen.hideAsync().catch(() => undefined);
  }, [ready]);

  // Nothing is rendered until the splash can be replaced by a real screen.
  if (!ready || storefront === null || appearance === null) return null;

  return (
    // The gesture root wraps everything: a pan handler (the dating deck's card)
    // only receives touches inside it, and one at the root is what the library
    // documents — a second one lower down would split the gesture tree.
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider onLayout={onLayout}>
        {/* The theme, painted with the storefront's colours (TASK-107h). */}
        <StorefrontProvider initial={storefront} appearance={appearance}>
          <SystemBars />
          <PushRouting />
          {/*
          TASK-104d · `SOC-3`: calls wrap the navigator, so a ring reaches any
          screen and moving between screens never drops a call. `CallGate`
          mounts the provider only where calling is open for this person.
        */}
          {/*
          TASK-109a2 · `AUTH-4`: the biometric lock the settings switch turns on,
          enforced on launch and on every return from the background. Outside
          the calls gate so a ring cannot draw over a locked app.
        */}
          <BiometricLock>
            <CallGate>
              <Stack
                screenOptions={{
                  // Every screen draws its own header through `ScreenHeader`, which
                  // is what keeps a title styled by the design system rather than by
                  // the navigator's defaults.
                  headerShown: false,
                  animation: 'slide_from_right',
                }}
              />
            </CallGate>
          </BiometricLock>
        </StorefrontProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

/**
 * The two notification-tap cases, as an effect.
 *
 * A component rather than an effect in `RootLayout` because it must mount
 * *inside* the router: `router.push` before the navigator exists is a no-op
 * that loses the deep link, and a cold-start tap is exactly when that happens.
 */
function PushRouting() {
  useEffect(() => {
    let cancelled = false;

    // Case 3 in `handlers.ts`: the tap that launched the app. The listener
    // below cannot see it, because the app was not running to subscribe.
    const openColdStart = async (): Promise<void> => {
      const path = await pathFromColdStartNotification();
      if (!cancelled && path !== null) router.push(path as never);
    };

    void openColdStart();

    return () => {
      cancelled = true;
    };
  }, []);

  // Case 2: a tap while the app is running.
  useEffect(() => watchForNotificationTaps((path) => router.push(path as never)), []);

  // P89 · `ANA-1`: send queued page views and clicks when the app leaves the foreground.
  useEffect(() => installAnalyticsFlush(), []);

  // Case 4: a dating push while the app is open re-reads what is on screen.
  useEffect(
    () =>
      watchForegroundNotifications((data) => {
        const path = datingPathOf(data);
        if (path !== null) announceDatingChanged(path);
      }),
    [],
  );

  return null;
}
