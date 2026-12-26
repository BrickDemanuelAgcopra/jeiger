/**
 * `@jeiger/ui` — the JEIGER design system.
 *
 * The single source of design truth for `apps/web` (consumer), `apps/business`
 * (dashboard), `apps/admin` (Super Admin) and, for tokens only, `apps/mobile`
 * (see `docs/adr/ADR-012-design-system.md`).
 *
 * Imported from the Claude Design project
 * `411fa410-99a3-4930-866b-3f80064b90e5` by P04b · TASK-004b. The shadcn/ui
 * primitives from P03 remain the base; the imported kit's components extend
 * them rather than sitting alongside a second implementation.
 *
 * Scope: presentation and accessibility only. No data fetching, no feature
 * gating — a component never decides whether the user may do something; that is
 * the `can()` Decision from `@jeiger/contracts`, resolved by the caller. A
 * component that hid a control based on a plan would be exactly the client-side
 * plan conditional CLAUDE.md forbids.
 *
 * Two things are **not** exported here, on purpose:
 *
 * - `./fixtures` — demo data for Storybook. Reachable only through its own
 *   entry point so an app cannot import it by accident.
 * - Raw token values. Surfaces name Tailwind utilities, which the preset
 *   resolves; `./tokens` exists for `apps/mobile` and the token stories.
 *
 * Stylesheets, in order:
 *
 *   @import 'tailwindcss';
 *   @import '@jeiger/config/tailwind/preset.css';
 *   @import '@jeiger/ui/styles.css';
 */

export { cn, type ClassValue } from './lib/cn.js';
export {
  glassChrome,
  glassControl,
  glassFloat,
  glassFrameOff,
  glassFrames,
  glassPanel,
  glassSurface,
} from './lib/glass.js';
export { chipVariants, sidebarLinkVariants, type ChipVariantProps } from './lib/chip.js';
export { formatMoney, formatMoneyCompact, shareOf } from './lib/money.js';

export {
  ADMIN_OVERRIDE_PREFIX,
  COST_SHARE_SCHEMES,
  EVENT_STATES,
  MASONRY_ADMIN_SURFACE,
  THEMES,
  THEME_ATTRIBUTE,
  jeigerTokens,
  masonryDefaults,
  type ColorToken,
  type CostShareScheme,
  type EventState,
  type JeigerTokens,
  type MasonryBreakpoint,
  type MasonryColumns,
  type MasonryToken,
  type PaletteToken,
  type RadiusToken,
  type TextSize,
  type Theme,
  type TypeRole,
} from './tokens.js';

/* --- Core ---------------------------------------------------------------- */

export { Icon, ICON_NAMES, type IconName, type IconProps } from './components/icon.js';
export { Wordmark, type WordmarkProps } from './components/wordmark.js';
export {
  JeigerLogo,
  JeigerMark,
  type JeigerLogoProps,
  type JeigerMarkProps,
} from './components/jeiger-logo.js';
export { Button, buttonVariants, type ButtonProps } from './components/button.js';
export { IconButton, iconButtonVariants, type IconButtonProps } from './components/icon-button.js';
export { Badge, type BadgeProps } from './components/badge.js';
export { Tag, type TagProps } from './components/tag.js';
export { Avatar, type AvatarProps } from './components/avatar.js';
export {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  cardVariants,
  type CardProps,
} from './components/card.js';
export { Skeleton, type SkeletonProps } from './components/skeleton.js';

/* --- Forms --------------------------------------------------------------- */

export { Input, type InputProps } from './components/input.js';
export { Select, type SelectOption, type SelectProps } from './components/select.js';
export { Checkbox, type CheckboxProps } from './components/checkbox.js';
export { Switch, type SwitchProps } from './components/switch.js';
export { RadioGroup, type RadioGroupProps, type RadioOption } from './components/radio-group.js';
export {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  useFormField,
} from './components/form.js';
export {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  type TabsListProps,
  type TabsTriggerProps,
} from './components/tabs.js';

/* --- Overlay ------------------------------------------------------------- */

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
  type DialogContentProps,
} from './components/dialog.js';
export {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetPortal,
  SheetTitle,
  SheetTrigger,
  type SheetContentProps,
} from './components/sheet.js';
export {
  NotificationToast,
  Toaster,
  notify,
  toast,
  type NotificationToastProps,
  type ToasterProps,
} from './components/toast.js';

/* --- Feed and commerce (feature map §5, §6, §9) --------------------------- */

export { MasonryGrid, MasonryItem, type MasonryGridProps } from './components/masonry-grid.js';
export {
  ProductCard,
  type FeedProduct,
  type ProductCardAction,
  type ProductCardAvailability,
  type CreateEventAction,
  type ProductCardProps,
} from './components/product-card.js';
export {
  CreateEventMenu,
  type CreateEventMenuChild,
  type CreateEventMenuProps,
} from './components/create-event-menu.js';
export { ReactionIcon, type ReactionIconProps } from './components/reaction-icon.js';
export { RatingStars, type RatingStarsProps } from './components/rating-stars.js';

/* --- Analytics (P89 · ANA-1, HOME-6) -------------------------------------- */

export {
  BarChart,
  BreakdownBars,
  type BarChartPoint,
  type BarChartProps,
  type BreakdownBarsProps,
  type BreakdownBarsRow,
} from './components/bar-chart.js';

/* --- Account surfaces (P30 · PROF-*, SOC-1, NOT-1) ----------------------- */

export { CompletionMeter, type CompletionMeterProps } from './components/completion-meter.js';
export {
  FundraisingProgress,
  type FundraisingProgressProps,
} from './components/fundraising-progress.js';
export { PersonRow, type PersonRowProps } from './components/person-row.js';
export { MessageBubble, type MessageBubbleProps } from './components/message-bubble.js';
export { ConversationRow, type ConversationRowProps } from './components/conversation-row.js';
export { NotificationRow, type NotificationRowProps } from './components/notification-row.js';
export {
  MediaLibraryGrid,
  type MediaLibraryGridProps,
  type MediaLibraryItem,
} from './components/media-library-grid.js';
export {
  SensitiveCover,
  type SensitiveCoverLabels,
  type SensitiveCoverProps,
} from './components/sensitive-cover.js';
export { AppHeader, type AppHeaderProps, type NavItem } from './components/app-header.js';
export { APP_HEADER_NAV_LIST_CLASS, appHeaderLinkClass } from './components/app-header-link.js';
export { SearchBar, type SearchBarProps } from './components/search-bar.js';
export { FilterBar, type FilterBarProps, type FilterOption } from './components/filter-bar.js';
export {
  BusinessCard,
  type BusinessCardProps,
  type BusinessOpenState,
  type BusinessSummary,
} from './components/business-card.js';

/* --- Events, cost sharing and invitations (feature map §11, §12) ---------- */

export { EventCard, type EventCardProps, type EventSummary } from './components/event-card.js';
export {
  CostShareTable,
  type CostShareRow,
  type CostShareTableProps,
} from './components/cost-share-table.js';
export {
  InvitationSummary,
  type InvitationDetail,
  type InvitationSummaryProps,
} from './components/invitation-summary.js';
export {
  InvitationDecisionBar,
  type InvitationDecision,
  type InvitationDecisionBarProps,
} from './components/invitation-decision-bar.js';
export {
  CounterProposalPanel,
  type CounterProposalKind,
  type CounterProposalPanelProps,
} from './components/counter-proposal-panel.js';
export { InvitationOutcome, type InvitationOutcomeProps } from './components/invitation-outcome.js';

/* --- Game — Rock-Paper-Scissors (PDD §9, feature map §13) ----------------- */

export { CountdownRing, type CountdownRingProps } from './game/countdown-ring.js';
export { RpsHand, type RpsHandProps } from './game/rps-hand.js';
export { MechGlyph, type MechGlyphProps } from './game/mech-glyph.js';
export {
  RpsBurst,
  RpsCharacter,
  type RpsCharacterMood,
  type RpsCharacterProps,
} from './game/rps-character.js';
export { RPS_SKIN } from './game/rps-hand-pose.js';
export { RPS_HAND_POSE, type RpsHandPose } from '@jeiger/contracts';
export {
  FRAME_GAP_MS,
  RIG_BEAT_S,
  RIG_THROW_S,
  RpsRig,
  stepRigs,
  type RpsRigAct,
  type RpsRigOptions,
} from './game/rps-rig.js';
export {
  BOUT_CLINCH_S,
  BOUT_S,
  BOUT_SIZE,
  RPS_BOUT,
  RPS_MOVES,
  type RpsBlow,
  type RpsBlowMove,
  type RpsMove,
} from './game/rps-bout.js';
export { ArenaFloor, type ArenaFloorProps, type ArenaTone } from './game/arena-floor.js';
export { RpsHud, type RpsHudProps } from './game/rps-hud.js';
export { RpsArena2D, type RpsArena2DProps, type RpsFeedback } from './game/rps-arena-2d.js';
export { RpsPickPanel, type RpsPickPanelProps } from './game/rps-pick-panel.js';
export { RpsChallengeCard, type RpsChallengeCardProps } from './game/rps-challenge-card.js';
export { RpsResultSheet, type RpsResultSheetProps } from './game/rps-result-sheet.js';
export { RpsVictoryBurst, type RpsVictoryBurstProps } from './game/rps-victory-burst.js';
export { RpsFallbackNotice, type RpsFallbackNoticeProps } from './game/rps-fallback-notice.js';
export { RpsHistoryRow, type RpsHistoryRowProps } from './game/rps-history-row.js';
export {
  RpsStatsGrid,
  RpsLeaderboardTable,
  RPS_STAT_KEYS,
  type RpsStatsGridProps,
  type RpsLeaderboardTableProps,
  type RpsStatLabels,
  type RpsLeaderboardLabels,
} from './game/rps-standings.js';
export {
  useRpsSender,
  type RpsIntent,
  type RpsMessageComposer,
  type RpsSender,
} from './game/messages.js';

/* --- Data display -------------------------------------------------------- */

export {
  DataTable,
  createColumnHelper,
  flexRender,
  tableFeatures,
  useTable,
  type ColumnDef,
  type DataTableProps,
  type ReactTable,
  type RowData,
  type TableFeatures,
} from './components/data-table.js';
