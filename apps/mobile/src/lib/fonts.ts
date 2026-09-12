/**
 * The typefaces the design system's type roles name.
 *
 * `REQUIRED_FONTS` in `@jeiger/ui-native` is a list of **family names** —
 * `Sora_600SemiBold`, `Manrope_400Regular` — derived from the type tokens
 * themselves. `useFonts` needs a map from those names to the asset modules, and
 * only the app can build it: `require()`-ing a `.ttf` is Metro's job, and a
 * library that did it would ship the font bytes into every consumer.
 *
 * ## The assertion is the point of this file
 *
 * `theme.ts` says it plainly: *"a missing family silently falls back to the
 * system face, which is the most common way a native design system looks subtly
 * wrong"* — and it is invisible in review, because the text still renders. So
 * {@link assertFontsCoverTypeRoles} compares this map against `REQUIRED_FONTS`
 * and `test/fonts.test.ts` runs it. Adding a type role that reaches for a
 * weight nobody loaded then fails a test rather than shipping.
 */

import {
  JetBrainsMono_400Regular,
  JetBrainsMono_500Medium,
  JetBrainsMono_600SemiBold,
  JetBrainsMono_700Bold,
} from '@expo-google-fonts/jetbrains-mono';
import {
  Manrope_400Regular,
  Manrope_500Medium,
  Manrope_600SemiBold,
  Manrope_700Bold,
  Manrope_800ExtraBold,
} from '@expo-google-fonts/manrope';
import {
  Sora_400Regular,
  Sora_500Medium,
  Sora_600SemiBold,
  Sora_700Bold,
  Sora_800ExtraBold,
} from '@expo-google-fonts/sora';
import { REQUIRED_FONTS } from '@jeiger/ui-native';

/**
 * Every face, keyed by the family name the tokens use.
 *
 * Deliberately the *whole* set of weights the three families offer at the
 * weights the tokens reference, rather than only the ones a screen happens to
 * use today: a type role added later would otherwise fall back silently, and
 * the bytes are a few hundred kilobytes against an app bundle.
 */
export const FONT_ASSETS: Readonly<Record<string, number>> = {
  Sora_400Regular,
  Sora_500Medium,
  Sora_600SemiBold,
  Sora_700Bold,
  Sora_800ExtraBold,
  Manrope_400Regular,
  Manrope_500Medium,
  Manrope_600SemiBold,
  Manrope_700Bold,
  Manrope_800ExtraBold,
  JetBrainsMono_400Regular,
  JetBrainsMono_500Medium,
  JetBrainsMono_600SemiBold,
  JetBrainsMono_700Bold,
};

/**
 * Which families the type roles need and this map does not carry.
 *
 * Returns the names rather than throwing, so the test can report all of them at
 * once and the app can log them without refusing to start — a missing weight is
 * a cosmetic failure, and crashing on it would be worse than the fallback.
 */
export function missingFontFamilies(
  assets: Readonly<Record<string, number>> = FONT_ASSETS,
  required: readonly string[] = REQUIRED_FONTS,
): readonly string[] {
  return required.filter((family) => assets[family] === undefined);
}

/** @throws when a type role names a face nobody loaded. Used by the test. */
export function assertFontsCoverTypeRoles(): void {
  const missing = missingFontFamilies();
  if (missing.length === 0) return;

  throw new Error(
    `The design system's type roles name font families this app does not load: ${missing.join(', ')}. ` +
      'Add them to FONT_ASSETS in src/lib/fonts.ts — a missing family falls back to the system ' +
      'face silently.',
  );
}
