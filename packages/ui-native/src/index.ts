/**
 * `@jeiger/ui-native` — the JEIGER design system for iOS and Android.
 *
 * The native half of the system `packages/ui` renders on the web. Both derive
 * every value from one token source (`@jeiger/config/tailwind-preset`) and both
 * type their domain shapes against `@jeiger/contracts`, so a colour, a size or
 * an event state means the same thing on either platform
 * (`docs/adr/ADR-012-design-system.md`).
 *
 * Imported from `docs/design/Jeiger.zip` by **P04c · TASK-004c**, with the
 * corrections listed in `DESIGN.md`.
 *
 * Scope: presentation and accessibility only. A component never decides whether
 * the user *may* do something — that is the `can()` Decision from
 * `@jeiger/contracts`, resolved by the caller.
 *
 * ```tsx
 * import { ThemeProvider, REQUIRED_FONTS } from '@jeiger/ui-native';
 * // load REQUIRED_FONTS with expo-font's useFonts, then:
 * <ThemeProvider>{/* dark; initial="system" follows the OS *\/}<App /></ThemeProvider>
 * ```
 */

/* --- Theme --------------------------------------------------------------- */

export {
  ThemeProvider,
  useTheme,
  useThemeScheme,
  type SchemePreference,
  type ThemeProviderProps,
} from './ThemeProvider';

export {
  PLATFORM_OVERRIDES,
  REQUIRED_FONTS,
  BLUR_REDUCTION_FACTOR,
  blur,
  brandTheme,
  colors,
  control,
  fontSize,
  fonts,
  glass,
  glows,
  isIOS,
  makeTheme,
  masonry,
  motion,
  opacity,
  palette,
  radius,
  qrCode,
  scrim,
  shadows,
  space,
  tileShadowFace,
  type,
  type ColorName,
  type Colors,
  type FontFamilyGroup,
  type FontWeightName,
  type Glass,
  type Glow,
  type GlowStop,
  type Glows,
  type Shadow,
  type ShadowName,
  type Shadows,
  type Theme,
  type ThemeName,
  type TypeRoleName,
  type TypeRoleStyle,
} from './theme';

/* --- Core ---------------------------------------------------------------- */

export { ICON_NAMES, Icon, type IconName, type IconProps } from './core/Icon';
export { Wordmark, type WordmarkProps } from './core/Wordmark';
export {
  JeigerLogo,
  JeigerMark,
  type JeigerLogoProps,
  type JeigerMarkProps,
} from './core/JeigerLogo';
export { Button, type ButtonProps, type ButtonSize, type ButtonVariant } from './core/Button';
export {
  IconButton,
  iconButtonColor,
  type IconButtonProps,
  type IconButtonSize,
  type IconButtonVariant,
} from './core/IconButton';
export { Badge, type BadgeProps, type BadgeTone } from './core/Badge';
export { Tag, type TagProps } from './core/Tag';
export { Avatar, type AvatarProps, type AvatarSize } from './core/Avatar';

/* --- Forms --------------------------------------------------------------- */

export { Input, type InputProps } from './forms/Input';
export { Select, type SelectOption, type SelectProps } from './forms/Select';
export { Checkbox, type CheckboxProps } from './forms/Checkbox';
export { Radio, type RadioOption, type RadioProps } from './forms/Radio';
export { Switch, type SwitchProps } from './forms/Switch';
export { Tabs, type TabItem, type TabsProps } from './forms/Tabs';

/* --- Overlay ------------------------------------------------------------- */

export { Sheet, type SheetProps } from './overlay/Sheet';
export { Toast, type ToastProps, type ToastTone } from './overlay/Toast';

/* --- Surface — floating glass and the page behind it (TASK-117u) -------- */

export {
  GlassSurface,
  type GlassBlur,
  type GlassDepth,
  type GlassSurfaceProps,
} from './surface/GlassSurface';
export {
  GlassScene,
  ScreenBackdrop,
  useGlassTarget,
  type GlassSceneProps,
  type ScreenBackdropProps,
} from './surface/ScreenBackdrop';

/* --- Commerce (feature map §6, §9, §12) ---------------------------------- */

export { Card, type CardProps, type CardVariant } from './commerce/Card';
export {
  ProductCard,
  type FeedProduct,
  type ProductCardAction,
  type ProductCardProps,
} from './commerce/ProductCard';
export { MasonryFeed, type MasonryFeedProps } from './commerce/MasonryFeed';
export { FundraisingProgress, type FundraisingProgressProps } from './commerce/FundraisingProgress';
export {
  CostShareTable,
  type CostShareRow,
  type CostShareScheme,
  type CostShareTableProps,
} from './commerce/CostShareTable';
export {
  InvitationStyleBanner,
  NATIVE_INVITATION_FONTS,
  type InvitationStyleBannerProps,
  type InvitationStyleLook,
} from './commerce/InvitationStyleBanner';

/* --- Game — Rock-Paper-Scissors (PDD §9, feature map §13) ----------------- */

export { CountdownRing, type CountdownRingProps } from './game/CountdownRing';
export { RpsHand, type Hand, type RpsHandProps } from './game/RpsHand';
export { MechGlyph, type MechGlyphProps } from './game/MechGlyph';
export {
  RpsBurst,
  RpsCharacter,
  type RpsCharacterAct,
  type RpsCharacterMood,
  type RpsCharacterProps,
} from './game/RpsCharacter';
export { ArenaFloor, type ArenaFloorProps, type ArenaTone } from './game/ArenaFloor';
export { RpsHud, type RpsHudProps } from './game/RpsHud';
export { RpsArena2D, type RpsArena2DProps, type RpsFeedback } from './game/RpsArena2D';
export { RpsPickPanel, type RpsPickPanelProps } from './game/RpsPickPanel';
export { RpsChallengeCard, type RpsChallengeCardProps } from './game/RpsChallengeCard';
export { RpsResultSheet, type RpsResultSheetProps } from './game/RpsResultSheet';
export { RpsVictoryBurst, type RpsVictoryBurstProps } from './game/RpsVictoryBurst';
export { RpsFallbackNotice, type RpsFallbackNoticeProps } from './game/RpsFallbackNotice';
export { RpsHistoryRow, type RpsHistoryRowProps } from './game/RpsHistoryRow';
export {
  RpsStatsGrid,
  RpsLeaderboardRow,
  RPS_STAT_KEYS,
  type RpsStatsGridProps,
  type RpsLeaderboardRowProps,
  type RpsStatLabels,
} from './game/RpsStandings';
export {
  useRpsSender,
  type RpsIntent,
  type RpsMessageComposer,
  type RpsSender,
} from './game/messages';

/* --- Accessibility ------------------------------------------------------- */

export { useReducedMotion } from './lib/useReducedMotion';
export { useReducedTransparency } from './lib/useReducedTransparency';

/* --- Money --------------------------------------------------------------- */

export { formatMoney, formatMoneyCompact, shareOf } from './lib/money';
