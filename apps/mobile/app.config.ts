/**
 * The Expo app config (`P34 · TASK-034`, CLAUDE.md Mobile, PDD §2).
 *
 * A function rather than `app.json`, because three things here have to be
 * *computed*: the profile (`JEIGER_PROFILE`) decides whether certificate
 * pinning applies, the runtime origins come from the `EXPO_PUBLIC_*` values the
 * shared env schema already validates, and the build number is supplied by EAS
 * rather than committed.
 *
 * ## What must never end up here
 *
 * Anything secret. Everything in this file is readable in the shipped bundle
 * and in `expo config`, which is why the four runtime values are
 * `EXPO_PUBLIC_*` and why tokens live in `expo-secure-store` at runtime
 * (CLAUDE.md, Mobile). The FCM service account and the APNs signing key belong
 * to `apps/api`; the *app* needs neither — it registers the token the OS hands
 * it and the server does the sending.
 *
 * ## Deep links are the route table
 *
 * `scheme: 'jeiger'` plus the universal-link association below mean
 * `jeiger://events/1` and `https://jeiger.com/events/1` both resolve to
 * `app/events/1`, because Expo Router maps a URL path to a file path. That is
 * the reason the route tree mirrors `apps/web`'s: one stored path, built by
 * `buildDeepLinks` in `@jeiger/contracts`, has to open the right screen on both
 * surfaces (PDD §12's last line).
 *
 * `autoVerify` on the Android intent filter is what makes the https link open
 * the app rather than the browser; it requires `.well-known/assetlinks.json` on
 * `jeiger.com`, which is the web deployment's job (PRD §12).
 */

import type { ConfigContext, ExpoConfig } from 'expo/config';

/** Both stores key an app by this, so it is committed rather than computed. */
const BUNDLE_ID = 'com.jeiger.consumer';

/** The universal-link host. The `web_base_url` config row must agree with it. */
const APP_HOST = 'jeiger.com';

/**
 * Which EAS profile is building.
 *
 * Read from the environment rather than inferred from `NODE_ENV`: a TestFlight
 * or internal-distribution build is a *production*-signed app pointed at
 * staging, so `NODE_ENV` says nothing useful about it — the same reason
 * `APNS_ENVIRONMENT` is explicit on the API side.
 */
const profile = (process.env['JEIGER_PROFILE'] ?? 'development') as
  'development' | 'preview' | 'staging' | 'production';

/**
 * The profiles a person installs on a phone pointed at production (TASK-226).
 *
 * `preview` is the internal-distribution build: an APK to sideload and an iOS
 * ad-hoc build. It is signed like a store build — ad-hoc provisioning carries
 * the production `aps-environment` — so APNs and the Detox wiring follow
 * `production`. It is **unpinned** until TASK-109a3 settles the next-key
 * procedure: a pinned build bricks at the first certificate renewal.
 */
const shipsToPhones = profile === 'production' || profile === 'preview';

/**
 * R8, and the rules that keep it from breaking the app.
 *
 * CLAUDE.md requires ProGuard/R8 on Android. The rules are the minimum that
 * shrinking a React Native app needs: Hermes and the JSI bridge resolve native
 * classes reflectively, so R8's usage analysis cannot see them and strips them.
 * Each `-keep` below is a class the runtime looks up by name.
 */
const PROGUARD_RULES = `
# React Native's JSI/TurboModule bridge resolves these reflectively, so R8
# cannot see the reference and would strip them. A stripped ReactModule shows
# up as "Native module cannot be null" at runtime, in release builds only.
-keep class com.facebook.jni.** { *; }
-keep class com.facebook.react.turbomodule.** { *; }
-keep class com.facebook.hermes.unicode.** { *; }
-keepclassmembers class * { @com.facebook.react.bridge.ReactMethod <methods>; }
-keep @com.facebook.react.module.annotations.ReactModule class * { *; }

# Expo modules are discovered from a generated manifest by class name.
-keep class expo.modules.** { *; }
-keep class **.*Module { *; }

# okhttp/okio ship optional platform classes; the warnings are expected.
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn javax.annotation.**
`.trim();

/** The mark's tile, regolith-50 (`oklch(0.13 0.013 45)` in sRGB): the adaptive icon and splash ground. */
const MARK_TILE = '#0C0604';

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: profile === 'production' ? 'JEIGER' : `JEIGER (${profile})`,
  slug: 'jeiger',
  owner: 'brickagcopra',
  version: '0.1.0',
  orientation: 'portrait',
  // Dark, like every screen (`ThemeProvider` defaults to dark, TASK-117t), so
  // native pickers, alerts and the keyboard match the app rather than the OS.
  // TASK-304: Settings ▸ Appearance chooses; `dark` here would pin the OS to dark.
  userInterfaceStyle: 'automatic',
  // The design system is dark-first (`packages/ui-native/src/theme.ts`), so the
  // native window behind a screen has to be too — otherwise a white flash
  // shows through during navigation.
  backgroundColor: '#0B0B0F',

  // Deep links. One scheme, matching `notification.deep_link_scheme`.
  scheme: 'jeiger',

  // TASK-231: the J mark on regolith-50 (`JEIGER_MARK_PATH`, @jeiger/contracts),
  // full-bleed — both stores round the corners themselves.
  icon: './assets/brand/icon.png',

  ios: {
    bundleIdentifier: BUNDLE_ID,
    supportsTablet: true,
    // Universal links. Needs `apple-app-site-association` served from
    // https://jeiger.com/.well-known/ — the web deployment's job.
    associatedDomains: [`applinks:${APP_HOST}`],
    infoPlist: {
      // Face ID, and the passcode fallback `AUTH-4` requires: iOS shows the
      // device passcode sheet itself when biometry fails, provided
      // `disableDeviceFallback` is false — see `src/lib/biometrics.ts`.
      NSFaceIDUsageDescription:
        'Unlock JEIGER, and confirm actions that involve money or your account.',
      // A notification that arrives while the app is foregrounded still has to
      // be delivered to the JS handler so the router can act on its deep link.
      UIBackgroundModes: ['remote-notification'],
    },
  },

  android: {
    package: BUNDLE_ID,
    // TASK-109a2 · MASVS-STORAGE-2: no Google Drive backup of app data. The
    // default (`true`) excluded only SecureStore's own preferences, so the
    // rest of the app's storage was backed up off the device.
    allowBackup: false,
    // TASK-231: the J inside the adaptive icon's safe zone, on the mark's tile colour.
    adaptiveIcon: {
      foregroundImage: './assets/brand/adaptive-icon.png',
      backgroundColor: MARK_TILE,
    },
    // Universal links. `autoVerify` is what stops the chooser dialog from
    // appearing; it needs `.well-known/assetlinks.json` on the host.
    intentFilters: [
      {
        action: 'VIEW',
        autoVerify: true,
        data: [{ scheme: 'https', host: APP_HOST, pathPrefix: '/' }],
        category: ['BROWSABLE', 'DEFAULT'],
      },
    ],
    permissions: [
      'android.permission.POST_NOTIFICATIONS',
      'android.permission.USE_BIOMETRIC',
      // P73 · dating: the selfie, voice notes, the deck's GPS fix.
      'android.permission.CAMERA',
      'android.permission.RECORD_AUDIO',
      'android.permission.ACCESS_COARSE_LOCATION',
      'android.permission.ACCESS_FINE_LOCATION',
      // TASK-104d · calls: the incoming ring vibrates until it is answered or gone.
      'android.permission.VIBRATE',
    ],
  },

  plugins: [
    'expo-router',
    // TASK-231: the J on the canvas while the first screen loads.
    [
      'expo-splash-screen',
      { image: './assets/brand/splash-icon.png', imageWidth: 120, backgroundColor: MARK_TILE },
    ],
    'expo-secure-store',
    'expo-web-browser',
    // P78 · `PAY-1` mobile: StoreKit 2 and Play Billing (ADR-086 §7). No
    // options: JEIGER uses neither Onside nor the Amazon/Horizon stores.
    'expo-iap',
    [
      'expo-local-authentication',
      { faceIDPermission: 'Unlock JEIGER and confirm sensitive actions with Face ID.' },
    ],
    /*
     * P73 · dating. Each permission is asked at the moment its feature is used
     * (the selfie, the voice note, the deck's one GPS fix), never at launch.
     * The camera takes stills only, so it asks for no microphone; location is
     * foreground-only (`location-report.ts`: one reading, spoof detection).
     * **Audio before camera, and the order matters**: the camera plugin's
     * `microphonePermission: false` deletes `NSMicrophoneUsageDescription`, and
     * with the camera listed first the voice note's string never reached the
     * resolved Info.plist (`expo config --type introspect` showed it missing).
     */
    // P94g: one string for every use (P87f) — the voice note, voice search and,
    // since TASK-104d, a voice or video call (the call's WebView asks the same grant).
    [
      'expo-audio',
      {
        microphonePermission:
          'Talk in voice and video calls, record voice notes for your matches, and say searches out loud. Nothing is recorded, and nobody hears you, until you press the button.',
      },
    ],
    [
      'expo-camera',
      {
        // Both uses, because `NSCameraUsageDescription` is one string and the
        // sentence a person is shown has to describe what the app will actually
        // do with the camera. P87f added the second one (Instant Match at an
        // event, `EVT-10`), P94f the third (a photo of a job you want quoted,
        // `SVC-1`), TASK-104d the fourth (a video call), TASK-312 the fifth
        // (a customer's gift code at the counter, `HOME-5`).
        cameraPermission:
          'Show yourself in video calls, take the selfie that verifies your profile photos, scan an Instant Match code at an event or a customer’s gift code, and photograph a job you want quoted.',
        microphonePermission: false,
        recordAudioAndroid: false,
      },
    ],
    [
      'expo-location',
      {
        // One string for every use (P87f's rule): the dating fix, and since
        // TASK-336 a brand's "Find the nearest", asked only by that button.
        locationWhenInUsePermission:
          'Check that your location matches where you say you are, to keep dating safe, and find the nearest location of a brand when you ask for it.',
        locationAlwaysAndWhenInUsePermission: false,
        locationAlwaysPermission: false,
        isAndroidBackgroundLocationEnabled: false,
      },
    ],
    [
      'expo-notifications',
      {
        color: '#FB6C2B',
        // The APNs environment the *app* is signed for. Independent of the
        // API's `APNS_ENVIRONMENT`, which says which host the server talks to;
        // both have to agree, and the README says so.
        mode: shipsToPhones ? 'production' : 'development',
      },
    ],
    [
      'expo-build-properties',
      {
        android: {
          // CLAUDE.md, Mobile: "ProGuard/R8". `enableMinifyInReleaseBuilds` is
          // the current option name for R8 — verified against the installed
          // `expo-build-properties` types, not remembered.
          enableMinifyInReleaseBuilds: true,
          enableShrinkResourcesInReleaseBuilds: true,
          extraProguardRules: PROGUARD_RULES,
        },
      },
    ],
    // Certificate pinning, applied for staging and production only. See the
    // plugin's own header for why a development build is excluded.
    ['./plugins/with-tls-pinning', { profile }],
    // Detox's Android instrumentation, restated for SDK 57 (P73; `.detoxrc.cjs`).
    ['./plugins/with-detox', { profile }],
    // TASK-226: BlurView is on JitPack only; a 429 from Maven Central ended two builds.
    './plugins/with-jitpack-only',
  ],

  experiments: { typedRoutes: true },

  extra: {
    // Surfaced through `expo-constants` so a screen can show which deployment
    // it is talking to without reading `process.env` at runtime.
    profile,
    // TASK-226: the EAS project (`eas init`, 2026-11-08). Not a secret — every
    // build embeds it. Under the owner's personal Expo account until Jeiger
    // LLC's organization exists; EAS transfers a project between accounts
    // with its ID unchanged.
    eas: { projectId: '6c085a51-8228-44ec-b51f-aec6dd9f9991' },
  },
});
