/**
 * The design tokens, as data.
 *
 * `@jeiger/config/tailwind-preset` is where every value is written; this module
 * re-exports it under the name the *component* side of the system uses, and
 * adds the two things only components need: the masonry defaults and the
 * theme-attribute contract.
 *
 * **Web and dashboard surfaces should not import from here.** They name Tailwind
 * utilities (`bg-surface`, `type-h1`, `rounded-button`), which the preset
 * already resolves, and a component that reaches for a raw token value has
 * usually found a gap in the utility layer instead. The legitimate consumers
 * are:
 *
 * - `apps/mobile` (P34), where React Native has no Tailwind theme to compile
 *   against and needs the numbers themselves;
 * - the Storybook token stories, which render the palette and scale;
 * - `test/tokens.test.ts`, which proves no component hard-codes a colour.
 */

import { jeigerTokens } from '@jeiger/config/tailwind-preset';

export { jeigerTokens };
export type {
  ColorToken,
  JeigerTokens,
  MasonryToken,
  PaletteToken,
  RadiusToken,
  TextSize,
  TypeRole,
} from '@jeiger/config/tailwind-preset';

/**
 * How a surface pins its theme.
 *
 * Absent the attribute the OS preference decides, which is the default every
 * app should ship. `data-theme` is for an explicit user choice, and it must win
 * over the OS in both directions — the preset's `:not([data-theme='dark'])`
 * guard is what makes "light" beat an OS dark preference.
 */
export const THEME_ATTRIBUTE = 'data-theme' as const;
export const THEMES = ['dark', 'light'] as const;
export type Theme = (typeof THEMES)[number];

/**
 * Masonry layout defaults for the home feed (PDD §7, feature map §6).
 *
 * These are **defaults, not layout constants.** Feature map §6 puts
 * "column/breakpoint config" under Super Admin (P23 `/admin/feed/rules`), so
 * `MasonryGrid` takes them as props and writes them to CSS custom properties on
 * the grid element; when the admin surface lands it passes the configured values
 * down and nothing in this package changes.
 *
 * No entry exists in `CONFIG_KEYS` for them yet, deliberately: the feature map
 * names the capability but no config key and no numbers, and
 * `packages/contracts/src/config-keys.ts` catalogues nothing that the documents
 * do not name. Recorded as PRD §12 open question 9.
 *
 * `colMin` is the imported system's own mechanism — the column count derives
 * from a minimum column width, so the feed reflows continuously rather than
 * snapping at four breakpoints. The `columns` ladder is the override path for
 * an admin who wants fixed counts.
 */
export const masonryDefaults = {
  /** Minimum column width; the browser fits as many columns as this allows. */
  colMin: jeigerTokens.masonry['col-min'],
  gap: jeigerTokens.masonry.gap,
  /** Fixed-count ladder, used only when an admin configures one. */
  columns: {
    sm: Number(jeigerTokens.masonry['columns-sm']),
    md: Number(jeigerTokens.masonry['columns-md']),
    lg: Number(jeigerTokens.masonry['columns-lg']),
    xl: Number(jeigerTokens.masonry['columns-xl']),
  },
} as const;

export type MasonryColumns = typeof masonryDefaults.columns;
export type MasonryBreakpoint = keyof MasonryColumns;

/** Where the admin edits the values above, once P23 exists. */
export const MASONRY_ADMIN_SURFACE = '/admin/feed/rules' as const;

/**
 * The Super Admin override namespace (feature map §38 Central Settings).
 *
 * Writing `--jeiger-brand` (or any ramp step, font or radius role) into a
 * `:root` block restyles every surface with no rebuild, and survives a
 * light/dark flip because the override sits outside the theme blocks. A CMS
 * that emits a `<style>` tag of these is the whole mechanism.
 */
export const ADMIN_OVERRIDE_PREFIX = '--jeiger-' as const;

/**
 * The event state machine and the cost-share schemes are **domain** values, not
 * design tokens: PDD §8.1 and §8.3 define them, `apps/api` validates them, and
 * `packages/ui-native` renders the same badge and the same table. They live in
 * `@jeiger/contracts` and are re-exported here so a surface importing from
 * `@jeiger/ui` still finds them next to the components that consume them.
 */
export {
  COST_SHARE_SCHEMES,
  EVENT_STATES,
  EVENT_STATE_LABELS,
  PRODUCT_CARD_ACTIONS,
  isTerminalEventState,
  schemeDefersApportionment,
} from '@jeiger/contracts';
export type {
  CostShareRow,
  CostShareScheme,
  EventState,
  FeedProduct,
  ProductCardAction,
} from '@jeiger/contracts';
