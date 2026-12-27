/**
 * The storefront at the app root (TASK-107h · `MON-4`): what `GET /brand`
 * said, painted on the theme and offered to every screen.
 *
 * The root layout reads the storefront before it hides the splash (beside the
 * keychain), so the first screen is drawn in the brand's look rather than
 * flashing the core's; this provider then keeps it, and asks again each time
 * the app returns to the foreground — an operator's new colours, or a launch
 * that was offline, reach the phone without a cold start. A re-read that draws
 * the same changes nothing, so the theme is not rebuilt.
 */

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { AppState, Image, View } from 'react-native';
import {
  JeigerLogo,
  JeigerMark,
  ThemeProvider,
  useTheme,
  Wordmark,
  type SchemePreference,
} from '@jeiger/ui-native';

import {
  CORE_STOREFRONT_VIEW,
  readStorefront,
  sameStorefront,
  type StorefrontView,
} from '@/lib/api/brand';
import { DEFAULT_APPEARANCE, rememberAppearance } from '@/lib/appearance';

const StorefrontContext = createContext<StorefrontView>(CORE_STOREFRONT_VIEW);

/** The storefront this build is on; the core's outside a provider. */
export function useStorefront(): StorefrontView {
  return useContext(StorefrontContext);
}

export function StorefrontProvider({
  initial,
  appearance = DEFAULT_APPEARANCE,
  children,
}: {
  initial: StorefrontView;
  /** The remembered Light / Dark / System choice (TASK-304). */
  appearance?: SchemePreference;
  children: ReactNode;
}) {
  const [view, setView] = useState(initial);

  useEffect(() => {
    let mounted = true;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      const reread = async (): Promise<void> => {
        const next = await readStorefront();
        if (mounted) setView((current) => (sameStorefront(current, next) ? current : next));
      };
      void reread();
    });
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);

  return (
    <StorefrontContext.Provider value={view}>
      {/* Dark until the person chooses otherwise in Settings, whatever the OS prefers. */}
      <ThemeProvider
        initial={appearance}
        brandColors={view.colors}
        onSchemeChange={rememberAppearance}
      >
        {children}
      </ThemeProvider>
    </StorefrontContext.Provider>
  );
}

/** The logo's box: the header's title row is this tall. */
const LOGO_HEIGHT = 28;
const LOGO_MAX_WIDTH = 120;

/**
 * The storefront's mark in a screen header: the operator's logo when it is on
 * the CDN and loads, otherwise the wordmark's tile with the name's first
 * letter. Decorative — the header's title beside it says the name — so it is
 * hidden from the accessibility tree.
 */
export function BrandMark({ testID = 'brand-mark' }: { testID?: string }) {
  const storefront = useStorefront();
  const [failed, setFailed] = useState<string | null>(null);
  const logo =
    storefront.logoUrl !== null && failed !== storefront.logoUrl ? storefront.logoUrl : null;

  return (
    <View
      testID={testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {logo === null && isCore(storefront) ? (
        <JeigerMark size={24} testID={`${testID}-jeiger`} />
      ) : logo === null ? (
        <Wordmark variant="mark" size={20} name={storefront.name} testID={`${testID}-wordmark`} />
      ) : (
        <Image
          testID={`${testID}-logo`}
          source={{ uri: logo }}
          resizeMode="contain"
          style={{ height: LOGO_HEIGHT, width: LOGO_MAX_WIDTH }}
          onError={() => setFailed(logo)}
        />
      )}
    </View>
  );
}

/**
 * The core under its own name (TASK-231): JEIGER's own logo and mark are drawn
 * only there. A brand, or a core an administrator renamed, keeps its name's
 * wordmark.
 */
export function isCore(storefront: StorefrontView): boolean {
  return (
    storefront.brand === null &&
    storefront.logoUrl === null &&
    storefront.name === CORE_STOREFRONT_VIEW.name
  );
}

/** The logo's height above a sign-in screen; the pictures beside it keep clear of it. */
export const HERO_LOGO_HEIGHT = 64;

/**
 * JEIGER's handwritten logo above a sign-in screen, traced over and over
 * (TASK-231) — on the core only; a brand's screens start with their header.
 * The header below says the screen's name, so this is hidden from the
 * accessibility tree rather than read as a second heading.
 */
export function BrandHero({ testID = 'brand-hero' }: { testID?: string }) {
  const storefront = useStorefront();
  const theme = useTheme();
  if (!isCore(storefront)) return null;
  return (
    <View
      testID={testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ alignItems: 'center', paddingTop: theme.space[6], paddingBottom: theme.space[2] }}
    >
      <JeigerLogo animated height={HERO_LOGO_HEIGHT} />
    </View>
  );
}
