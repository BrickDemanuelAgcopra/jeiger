/**
 * Demo data for the design-system reference implementation.
 *
 * Ported from `ui_kits/_data.js` in the Claude Design project
 * `411fa410-99a3-4930-866b-3f80064b90e5`.
 *
 * ## This is not application data
 *
 * It exists so Storybook can render the consumer-web kit and so the story
 * snapshot and axe tests have something stable to assert against. **No app may
 * import it.** It is deliberately excluded from the package's root barrel
 * (`src/index.ts`) and reachable only through the explicit `@jeiger/ui/fixtures`
 * entry point; `test/fixtures.test.ts` fails if it ever leaks into the barrel.
 *
 * The one substantive change from the imported file: prices are integers in
 * minor units with an explicit currency, because CLAUDE.md forbids
 * floating-point money and a fixture that modelled `$48` as `48` would teach
 * every consumer of this data the wrong shape.
 */

import type { BusinessSummary } from '../components/business-card.js';
import type { FeedProduct } from '../components/product-card.js';

const USD = 'USD';

export const products: readonly FeedProduct[] = [
  {
    id: '1',
    name: 'Tonkotsu ramen set for two',
    business: 'Kōya Izakaya',
    priceMinor: 4800,
    currency: USD,
    aspect: 1.25,
    featured: true,
  },
  {
    id: '2',
    name: 'Ceramic pour-over kit',
    business: 'Basalt Coffee',
    priceMinor: 6800,
    currency: USD,
    aspect: 0.85,
  },
  {
    id: '3',
    name: 'Bouldering day pass',
    business: 'Regolith Climb',
    priceMinor: 3200,
    currency: USD,
    aspect: 1.5,
    sponsored: true,
  },
  {
    id: '4',
    name: 'Sunset kayak rental',
    business: 'Tidewater Co.',
    priceMinor: 5500,
    currency: USD,
    aspect: 1.1,
  },
  {
    id: '5',
    name: 'Omakase counter · 8 courses',
    business: 'Umi Sushi',
    priceMinor: 14_000,
    currency: USD,
    aspect: 1.35,
  },
  {
    id: '6',
    name: 'Vinyl listening booth · 1h',
    business: 'Orbit Records',
    priceMinor: 1800,
    currency: USD,
    aspect: 0.95,
  },
  {
    id: '7',
    name: 'Rooftop cinema ticket',
    business: 'Skyline Screens',
    priceMinor: 2200,
    currency: USD,
    aspect: 1.6,
    featured: true,
  },
  {
    id: '8',
    name: 'Pottery wheel taster',
    business: 'Kiln & Co.',
    priceMinor: 4500,
    currency: USD,
    aspect: 1.2,
  },
  {
    id: '9',
    name: 'Natural wine flight',
    business: 'Cellar 42',
    priceMinor: 3600,
    currency: USD,
    aspect: 1,
  },
  {
    id: '10',
    name: 'Night trail run · guided',
    business: 'Ridgeline Runners',
    priceMinor: 2500,
    currency: USD,
    aspect: 1.4,
  },
  {
    id: '11',
    name: 'Neon glass workshop',
    business: 'Lumen Studio',
    priceMinor: 12_000,
    currency: USD,
    aspect: 0.9,
  },
  {
    id: '12',
    name: 'Board-game table · 3h',
    business: 'Meeple House',
    priceMinor: 1500,
    currency: USD,
    aspect: 1.3,
    sponsored: true,
  },
  {
    id: '13',
    name: 'Espresso martini masterclass',
    business: 'Basalt Coffee',
    priceMinor: 4200,
    currency: USD,
    aspect: 1.15,
  },
  {
    id: '14',
    name: 'Planetarium late show',
    business: 'Observatory Hall',
    priceMinor: 2800,
    currency: USD,
    aspect: 1.45,
  },
  {
    id: '15',
    name: 'Hand-pulled noodle class',
    business: 'Kōya Izakaya',
    priceMinor: 6000,
    currency: USD,
    aspect: 1,
  },
  {
    id: '16',
    name: 'Sauna + cold plunge session',
    business: 'Thermal Yard',
    priceMinor: 3800,
    currency: USD,
    aspect: 1.3,
  },
];

/** Product categories, as the imported fixture assigns them. */
export const productCategories: Readonly<Record<string, string>> = {
  '1': 'Food',
  '2': 'Coffee',
  '3': 'Sport',
  '4': 'Outdoors',
  '5': 'Food',
  '6': 'Music',
  '7': 'Film',
  '8': 'Craft',
  '9': 'Drinks',
  '10': 'Sport',
  '11': 'Craft',
  '12': 'Games',
  '13': 'Drinks',
  '14': 'Science',
  '15': 'Food',
  '16': 'Wellness',
};

export const venues: readonly BusinessSummary[] = [
  {
    id: 'v1',
    name: 'Kōya Izakaya',
    category: 'Izakaya',
    capacity: 24,
    venueFeeMinor: 0,
    currency: USD,
    distance: '0.8 km',
    venueCapable: true,
    rating: 4.6,
    reviewCount: 218,
  },
  {
    id: 'v2',
    name: 'Cellar 42',
    category: 'Wine bar',
    capacity: 40,
    venueFeeMinor: 8000,
    currency: USD,
    distance: '1.2 km',
    venueCapable: true,
    rating: 4.4,
    reviewCount: 96,
  },
  {
    id: 'v3',
    name: 'Observatory Hall',
    category: 'Event space',
    capacity: 120,
    venueFeeMinor: 25_000,
    currency: USD,
    distance: '3.4 km',
    venueCapable: true,
    rating: 4.8,
    reviewCount: 41,
  },
];

/**
 * `BIZ-6`'s result card in full — rating, price, distance, open/closed, a
 * sponsored label, badges and a snippet.
 *
 * Separate from `venues`, which is the *venue picker*'s shape (capacity and
 * hire fee). A search result and a venue candidate are two different reads of
 * the same listing and a fixture that tried to be both would be neither.
 */
export const searchResults: readonly BusinessSummary[] = [
  {
    id: 's1',
    name: 'Kōya Izakaya',
    category: 'Izakaya',
    distance: '0.8 km',
    rating: 4.6,
    reviewCount: 218,
    priceLevel: 2,
    openState: { state: 'open', label: 'Closes 23:00' },
    sponsored: true,
    badges: ['claimed', 'verified'],
    snippet: 'Charcoal grill and a short, changing sake list.',
  },
  {
    id: 's2',
    name: 'Cellar 42',
    category: 'Wine bar',
    distance: '1.2 km',
    rating: 4.4,
    reviewCount: 96,
    priceLevel: 3,
    openState: { state: 'closed', label: 'Opens 17:00' },
    badges: ['hot_and_new'],
  },
  {
    id: 's3',
    name: 'The Long Room',
    category: 'Pub',
    distance: '2.0 km',
    // Below `review.min_reviews_for_display`: the aggregate is withheld and the
    // count beside it is still the honest number. `REV-1`.
    rating: null,
    reviewCount: 2,
    priceLevel: 1,
    openState: { state: 'closed_permanently' },
  },
];

export interface FixturePerson {
  id: string;
  name: string;
  email: string;
  phone: string;
}

export const people: readonly FixturePerson[] = [
  { id: 'p1', name: 'Ravi Menon', email: 'ravi@example.com', phone: '+1 415 555 0134' },
  { id: 'p2', name: 'Lena Kowalski', email: 'lena@example.com', phone: '+1 415 555 0177' },
  { id: 'p3', name: 'Noor Haddad', email: 'noor@example.com', phone: '+1 415 555 0198' },
];

export const filters = [
  { id: 'near-me', label: 'Near me' },
  { id: 'open-now', label: 'Open now' },
  { id: 'under-50', label: 'Under $50' },
  { id: 'venue-capable', label: 'Venue-capable' },
  { id: 'featured', label: 'Featured' },
  { id: 'food', label: 'Food' },
  { id: 'sport', label: 'Sport' },
  { id: 'craft', label: 'Craft' },
  { id: 'drinks', label: 'Drinks' },
  { id: 'film', label: 'Film' },
] as const;

export const nav = [
  { id: 'home', label: 'Home', href: '/', current: true },
  { id: 'places', label: 'Places', href: '/places' },
  { id: 'groups', label: 'Groups', href: '/groups' },
  { id: 'events', label: 'Events', href: '/events' },
  { id: 'play', label: 'Play', href: '/play' },
] as const;

/** The signed-in demo account. */
export const viewer = { name: 'Ava Reyes', verified: true } as const;
