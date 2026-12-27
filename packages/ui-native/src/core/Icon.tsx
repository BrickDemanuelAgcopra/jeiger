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
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Divide,
  Ellipsis,
  ExternalLink,
  Eye,
  FileText,
  Flag,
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
  Mic,
  Moon,
  Package,
  PartyPopper,
  Percent,
  Phone,
  PhoneOff,
  Plus,
  Repeat,
  Scissors,
  Search,
  Send,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Star,
  Sun,
  ThumbsUp,
  Trophy,
  Users,
  Video,
  Volume2,
  VolumeX,
  WifiOff,
  X,
  type LucideProps,
} from 'lucide-react-native';

import { useTheme } from '../ThemeProvider';

/**
 * The icon set, by name.
 *
 * ## Two corrections to the imported kit
 *
 * The kit did `import { icons } from "lucide-react-native"` and typed names as
 * `keyof typeof icons`. Neither works: **`lucide-react-native@1.41.0` exports no
 * `icons` object** — its entry point exports named components,
 * `createLucideIcon` and the types only — so the kit would not have compiled.
 * And even where such an object exists, a ~1,600-member union makes every
 * `<Icon>` a slow type-check for no benefit.
 *
 * So the icons the design system actually uses are imported by name and
 * registered here. Adding one is a line; a typo is a type error; the bundler
 * drops what no screen references.
 *
 * ## Names match the web
 *
 * Keys are the **kebab-case names `@jeiger/ui` uses**, not lucide's PascalCase.
 * One icon vocabulary across both platforms is the point: a design that says
 * "share-2" means the same glyph on either.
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
  // TASK-304: the back button, and an open description.
  'chevron-left': ChevronLeft,
  'chevron-right': ChevronRight,
  'chevron-up': ChevronUp,
  clock: Clock,
  divide: Divide,
  'external-link': ExternalLink,
  eye: Eye,
  // TASK-094h: the legal documents in Settings.
  'file-text': FileText,
  flag: Flag,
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
  mic: Mic,
  moon: Moon,
  'more-horizontal': Ellipsis,
  package: Package,
  // TASK-251b: Host a Party / Get a Friendly Game Going.
  'party-popper': PartyPopper,
  percent: Percent,
  // q987 · a sponsored card's call-tracking number.
  phone: Phone,
  'phone-off': PhoneOff,
  plus: Plus,
  repeat: Repeat,
  scissors: Scissors,
  search: Search,
  send: Send,
  'share-2': Share2,
  'sliders-horizontal': SlidersHorizontal,
  sparkles: Sparkles,
  star: Star,
  sun: Sun,
  'thumbs-up': ThumbsUp,
  trophy: Trophy,
  users: Users,
  video: Video,
  'volume-2': Volume2,
  'volume-x': VolumeX,
  'wifi-off': WifiOff,
  x: X,
} as const;

export type IconName = keyof typeof ICONS;

/** Every registered name, for the story screen's icon sheet. */
export const ICON_NAMES = Object.keys(ICONS) as readonly IconName[];

export interface IconProps extends Omit<LucideProps, 'size' | 'color'> {
  name: IconName;
  size?: number;
  /** Defaults to the foreground colour, so an icon inherits the surface it sits on. */
  color?: string;
}

/**
 * An icon is decoration by default.
 *
 * `accessibilityElementsHidden` and `importantForAccessibility` keep it out of
 * the accessibility tree unless the caller names it, because an icon beside a
 * visible label would otherwise be announced twice. An icon that carries
 * meaning on its own belongs in an `IconButton`, which requires a label.
 */
export function Icon({ name, size = 20, color, strokeWidth = 1.75, ...rest }: IconProps) {
  const theme = useTheme();
  const Glyph = ICONS[name];
  const labelled = rest.accessibilityLabel !== undefined;

  return (
    <Glyph
      size={size}
      color={color ?? theme.colors.foreground}
      strokeWidth={strokeWidth}
      accessibilityElementsHidden={!labelled}
      importantForAccessibility={labelled ? 'yes' : 'no-hide-descendants'}
      {...rest}
    />
  );
}
