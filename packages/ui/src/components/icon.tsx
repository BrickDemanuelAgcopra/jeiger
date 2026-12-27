import {
  ArrowLeft,
  ArrowRight,
  Bell,
  Bookmark,
  Building2,
  Calendar,
  CalendarCheck,
  CalendarHeart,
  CalendarPlus,
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  CircleUser,
  Clock,
  Copy,
  Crosshair,
  Divide,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Flag,
  Gamepad2,
  Gift,
  Globe,
  Grab,
  Hand,
  HandCoins,
  Heart,
  Image,
  ImagePlus,
  Info,
  LayoutGrid,
  Link,
  List,
  ListOrdered,
  LoaderCircle,
  Lock,
  Map,
  MapPin,
  Menu,
  MessageCircle,
  Mic,
  Minus,
  Moon,
  MoreHorizontal,
  Navigation,
  Package,
  Pencil,
  Percent,
  Phone,
  PhoneOff,
  Plus,
  QrCode,
  Repeat,
  Reply,
  Scissors,
  Search,
  Send,
  Share,
  Share2,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
  Star,
  Store,
  Sun,
  ThumbsUp,
  Trash2,
  TriangleAlert,
  UserPlus,
  Users,
  Utensils,
  Video,
  Volume2,
  VolumeX,
  WifiOff,
  X,
  type LucideProps,
  BedDouble,
  Coffee,
  Flower2,
  Palette,
  PartyPopper,
  Shirt,
  Trophy,
  Drama,
  Car,
  Bike,
  GraduationCap,
  Banknote,
  Croissant,
  Stethoscope,
  House,
  Wrench,
  Newspaper,
  Martini,
  PawPrint,
  Briefcase,
  Landmark,
  KeyRound,
  Church,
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
  'bed-double': BedDouble,
  coffee: Coffee,
  'flower-2': Flower2,
  palette: Palette,
  'party-popper': PartyPopper,
  shirt: Shirt,
  trophy: Trophy,
  // TASK-273b: one per Yelp group a category root mirrors (sparkles is above).
  drama: Drama,
  car: Car,
  bike: Bike,
  'graduation-cap': GraduationCap,
  banknote: Banknote,
  croissant: Croissant,
  stethoscope: Stethoscope,
  house: House,
  wrench: Wrench,
  newspaper: Newspaper,
  martini: Martini,
  'paw-print': PawPrint,
  briefcase: Briefcase,
  landmark: Landmark,
  'key-round': KeyRound,
  church: Church,
  'arrow-left': ArrowLeft,
  'arrow-right': ArrowRight,
  bell: Bell,
  bookmark: Bookmark,
  'building-2': Building2,
  calendar: Calendar,
  'calendar-check': CalendarCheck,
  'calendar-heart': CalendarHeart,
  'calendar-plus': CalendarPlus,
  camera: Camera,
  check: Check,
  'chevron-down': ChevronDown,
  'chevron-left': ChevronLeft,
  'chevron-right': ChevronRight,
  'chevron-up': ChevronUp,
  'circle-alert': CircleAlert,
  'circle-check': CircleCheck,
  'circle-user': CircleUser,
  clock: Clock,
  copy: Copy,
  crosshair: Crosshair,
  divide: Divide,
  'external-link': ExternalLink,
  eye: Eye,
  'eye-off': EyeOff,
  'file-text': FileText,
  flag: Flag,
  'gamepad-2': Gamepad2,
  gift: Gift,
  globe: Globe,
  grab: Grab,
  hand: Hand,
  'hand-coins': HandCoins,
  heart: Heart,
  image: Image,
  'image-plus': ImagePlus,
  info: Info,
  'layout-grid': LayoutGrid,
  link: Link,
  list: List,
  'list-ordered': ListOrdered,
  'loader-circle': LoaderCircle,
  lock: Lock,
  map: Map,
  'map-pin': MapPin,
  'message-circle': MessageCircle,
  // P83d · `SRCH-2`'s voice search control.
  mic: Mic,
  menu: Menu,
  minus: Minus,
  moon: Moon,
  'more-horizontal': MoreHorizontal,
  navigation: Navigation,
  package: Package,
  pencil: Pencil,
  percent: Percent,
  phone: Phone,
  // TASK-104b · `SOC-3`'s calls: hang up, and the video call.
  'phone-off': PhoneOff,
  plus: Plus,
  'qr-code': QrCode,
  repeat: Repeat,
  reply: Reply,
  scissors: Scissors,
  search: Search,
  send: Send,
  share: Share,
  'share-2': Share2,
  'shopping-bag': ShoppingBag,
  'sliders-horizontal': SlidersHorizontal,
  sparkles: Sparkles,
  star: Star,
  store: Store,
  sun: Sun,
  'thumbs-up': ThumbsUp,
  'trash-2': Trash2,
  'triangle-alert': TriangleAlert,
  'user-plus': UserPlus,
  users: Users,
  utensils: Utensils,
  video: Video,
  'volume-2': Volume2,
  'volume-x': VolumeX,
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
