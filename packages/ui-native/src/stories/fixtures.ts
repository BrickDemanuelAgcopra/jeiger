import type { CostShareRow, FeedProduct } from '@jeiger/contracts';

/**
 * Demo data for the story screen.
 *
 * Ported from `ExampleApp.tsx` in `docs/design/Jeiger.zip`, with prices moved to
 * integer minor units and an ISO currency — a fixture that modelled `$48` as
 * `48` would teach every consumer of this data the wrong shape.
 *
 * **No app imports this.** It is reachable only through
 * `@jeiger/ui-native/stories`, and `test/exports.test.ts` fails if it ever
 * leaks into the package barrel.
 */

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
];

export const filters = ['Near me', 'Open now', 'Under $50', 'Venue-capable'] as const;

export const shareRows: readonly CostShareRow[] = [
  { id: 'ava', name: 'Ava Reyes', role: 'Organizer', percent: 40 },
  { id: 'ravi', name: 'You (Ravi)', percent: 30 },
  { id: 'lena', name: 'Lena Kowalski', percent: 30, status: 'Accepted' },
];

/** $48 product + $24 venue, the same worked example the web stories use. */
export const eventTotalMinor = 7200;

export const viewer = { name: 'Ava Reyes', verified: true } as const;
