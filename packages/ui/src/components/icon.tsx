import {
  ArrowLeft,
  ArrowRight,
  Bell,
  Bookmark,
  Building2,
  Calendar,
  CalendarHeart,
  CalendarPlus,
  Check,
  ChevronDown,
  Clock,
  Divide,
  ExternalLink,
  Eye,
  Gamepad2,
  Gift,
  Grab,
  Hand,
  HandCoins,
  Heart,
  LayoutGrid,
  Lock,
  MapPin,
  MessageCircle,
  Moon,
  MoreHorizontal,
  Package,
  Percent,
  Plus,
  Repeat,
  Scissors,
  Search,
  Send,
  Share,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Star,
  Sun,
  Users,
  WifiOff,
  X,
  type LucideProps,
} from 'lucide-react';
import { cn } from '../lib/cn.js';

/**
 * The icon set, by name.
 *
 * The imported design system reaches into a global `window.lucide` UMD bundle
 * and looks icons up at render time. That cannot work here for three reasons:
 * it needs a global, it defeats tree-shaking, and it fails silently — a typo in
 * a name renders a placeholder circle instead of an error.
 *
 * So the icons the kit actually uses are imported by name and registered here.
 * `IconName` is the union of the keys, so a typo is a type error, the bundler
 * drops what no surface references, and adding an icon is one line.
 *
 * Names are the kebab-case ones the design uses, not lucide's PascalCase, so a
 * design file and a component agree on what to call things.
 */
const ICONS = {
  'arrow-left': ArrowLeft,
  'arrow-right': ArrowRight,
  bell: Bell,
  bookmark: Bookmark,
  'building-2': Building2,
  calendar: Calendar,
  'calendar-heart': CalendarHeart,
  'calendar-plus': CalendarPlus,
  check: Check,
  'chevron-down': ChevronDown,
  clock: Clock,
  divide: Divide,
  'external-link': ExternalLink,
  eye: Eye,
  'gamepad-2': Gamepad2,
  gift: Gift,
  grab: Grab,
  hand: Hand,
  'hand-coins': HandCoins,
  heart: Heart,
  'layout-grid': LayoutGrid,
  lock: Lock,
  'map-pin': MapPin,
  'message-circle': MessageCircle,
  moon: Moon,
  'more-horizontal': MoreHorizontal,
  package: Package,
  percent: Percent,
  plus: Plus,
  repeat: Repeat,
  scissors: Scissors,
  search: Search,
  send: Send,
  share: Share,
  'share-2': Share2,
  'sliders-horizontal': SlidersHorizontal,
  sparkles: Sparkles,
  star: Star,
  sun: Sun,
  users: Users,
  'wifi-off': WifiOff,
  x: X,
} as const;

export type IconName = keyof typeof ICONS;

/** Every registered name, for the Storybook icon sheet. */
export const ICON_NAMES = Object.keys(ICONS) as readonly IconName[];

export interface IconProps extends Omit<LucideProps, 'ref' | 'size'> {
  name: IconName;
  /**
   * Rendered size. Defaults to `1em` so an icon tracks the type it sits beside
   * — the imported kit passes an explicit pixel size at each call site, which
   * puts a length outside the token layer.
   */
  size?: LucideProps['size'];
}

/**
 * An icon is decoration by default.
 *
 * `aria-hidden` is on unless the caller supplies an accessible name, because an
 * icon next to a visible label is read twice otherwise. An icon that carries
 * meaning on its own belongs in an `IconButton`, which names it.
 */
export function Icon({ name, size = '1em', className, ...props }: IconProps) {
  const Glyph = ICONS[name];
  const labelled = props['aria-label'] !== undefined || props['aria-labelledby'] !== undefined;

  return (
    <Glyph
      data-slot="icon"
      aria-hidden={labelled ? undefined : true}
      focusable={false}
      size={size}
      strokeWidth={1.75}
      className={cn('shrink-0', className)}
      {...props}
    />
  );
}
