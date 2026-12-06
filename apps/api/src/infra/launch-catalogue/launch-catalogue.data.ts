/**
 * The launch catalogue: what jeiger.com shows before its first real merchants.
 *
 * TASK-117a · `HOME-1`, `BIZ-1` · owner's decisions 2026-10-17/18.
 *
 * Fourteen fictional New York merchants and forty-seven products (eight shops
 * at TASK-117a; six venues and courts at TASK-249), written through
 * the modules' own services by `scripts/launch-catalogue.ts` and, at launch,
 * closed the way any business that stopped trading is closed: an approved
 * permanent closure, its products `discontinued`. Nothing is deleted, so no row
 * anywhere is left pointing at something that is gone.
 *
 * The photo file names and the prompts that made them are
 * `docs/launch-catalogue/photo-prompts.md`; `launch-catalogue.data.test.ts`
 * holds this file to that one, so a renamed photo or a changed price cannot
 * drift between them.
 *
 * ## What is deliberately absent
 *
 * - **Reviews and ratings.** A review by somebody who does not exist is a fake
 *   consumer review (US FTC, 16 CFR Part 465).
 * - **Dating profiles and account photos.** The accounts own the listings and
 *   nothing else; nobody real is ever shown a person who does not exist.
 * - **Payout accounts, purchases, featured placement.** No money moves and no
 *   append-only ledger row is written; `featured` is paid placement, and none
 *   was bought.
 * - **Street addresses and phone numbers.** A listing names its neighbourhood
 *   and a point at that neighbourhood's centre, so nobody is sent to a real
 *   storefront and no call reaches a real person.
 */

/** The aspect ratios the prompts ask for, width:height. */
export const PHOTO_RATIOS = ['3:2', '4:3', '1:1', '4:5', '3:4', '2:3', '9:16'] as const;
export type PhotoRatio = (typeof PHOTO_RATIOS)[number];

/** One weekly opening, local time in `America/New_York`, `HH:MM` 24-hour. */
export interface LaunchOpening {
  /** ISO weekday, 1 = Monday … 7 = Sunday. */
  readonly days: readonly (1 | 2 | 3 | 4 | 5 | 6 | 7)[];
  readonly opens: string;
  readonly closes: string;
}

export interface LaunchProduct {
  /** Unique within its merchant; the photo is `<merchant>--<slug>.<ext>`. */
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  /** US cents. Integer minor units (CLAUDE.md: never float money). */
  readonly priceMinor: number;
  readonly ratio: PhotoRatio;
}

export interface LaunchMerchant {
  /** The listing's slug and the photo files' prefix. */
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  /** Category tree key, then subcategory key (`LAUNCH_CATEGORIES`). */
  readonly category: LaunchCategoryKey;
  readonly subcategory: string;
  readonly neighbourhood: string;
  readonly borough: 'Manhattan' | 'Brooklyn' | 'Queens';
  /** The neighbourhood's centre, never a storefront. */
  readonly point: { readonly latitude: number; readonly longitude: number };
  readonly hours: readonly LaunchOpening[];
  readonly products: readonly LaunchProduct[];
}

export const LAUNCH_CATEGORIES = {
  'food-drink': {
    name: 'Food',
    subcategories: {
      bakeries: 'Bakeries',
      restaurants: 'Restaurants',
      desserts: 'Desserts',
      // TASK-257b: products are filed on the most specific kind; a drink needs one.
      drinks: 'Drinks',
    },
  },
  'coffee-tea': {
    name: 'Coffee & Tea',
    subcategories: { 'coffee-shops': 'Coffee shops', 'tea-houses': 'Tea houses' },
  },
  'flowers-gifts': {
    name: 'Flowers & Gifts',
    subcategories: { florists: 'Florists', 'gift-shops': 'Gift shops' },
  },
  'arts-experiences': {
    name: 'Arts & Entertainment',
    subcategories: { 'workshops-classes': 'Workshops & classes', galleries: 'Galleries' },
  },
  'fashion-accessories': {
    name: 'Fashion & Accessories',
    subcategories: { jewelry: 'Jewelry', 'vintage-clothing': 'Vintage clothing' },
  },
  /*
   * TASK-249 (owner 2026-11-28): venues and courts on the home page, as
   * products a person can build an event or a date around. The slugs are the
   * business roots `VenueLodgingSportsCategories` made (TASK-195b), so a
   * listing files itself under the root that already exists; the product tree
   * gets roots of the same slugs under the names below.
   *
   * TASK-273b: every root that is a Yelp group carries Yelp's name
   * (`1789017600000-YelpRootNames`).
   */
  'events-venues': {
    name: 'Event Planning & Services',
    subcategories: {
      'function-rooms': 'Function rooms',
      'banquet-halls': 'Banquet halls',
      'rooftops-terraces': 'Rooftops & terraces',
    },
  },
  'sports-recreation': {
    name: 'Active Life',
    subcategories: {
      'basketball-courts': 'Basketball courts',
      'tennis-courts': 'Tennis courts',
      'pickleball-courts': 'Pickleball courts',
    },
  },
} as const;
export type LaunchCategoryKey = keyof typeof LAUNCH_CATEGORIES;

/** The two business photos every merchant has, in gallery order. */
export const MERCHANT_PHOTOS = ['storefront', 'interior'] as const;

export const LAUNCH_CITY = {
  country: 'US',
  currency: 'USD',
  name: 'New York',
  timezone: 'America/New_York',
  point: { latitude: 40.7128, longitude: -74.006 },
} as const;

const WEEKDAYS = [1, 2, 3, 4, 5] as const;
const WEEKEND = [6, 7] as const;
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7] as const;

export const LAUNCH_MERCHANTS: readonly LaunchMerchant[] = [
  {
    slug: 'larkspur-rye-bakehouse',
    name: 'Larkspur & Rye Bakehouse',
    description:
      'A neighbourhood bakehouse baking naturally leavened bread, laminated pastry and seasonal tarts every morning.',
    category: 'food-drink',
    subcategory: 'bakeries',
    neighbourhood: 'Carroll Gardens',
    borough: 'Brooklyn',
    point: { latitude: 40.6795, longitude: -73.9992 },
    hours: [
      { days: [2, 3, 4, 5], opens: '07:00', closes: '15:00' },
      { days: WEEKEND, opens: '08:00', closes: '16:00' },
    ],
    products: [
      {
        slug: 'sourdough-country-loaf',
        name: 'Sourdough country loaf',
        description:
          'A long-fermented country loaf with a crackling crust and an open, tangy crumb.',
        priceMinor: 900,
        ratio: '4:5',
      },
      {
        slug: 'cardamom-morning-bun',
        name: 'Cardamom morning bun',
        description: 'Laminated dough rolled with cardamom sugar and baked until glossy.',
        priceMinor: 550,
        ratio: '1:1',
      },
      {
        slug: 'seasonal-fruit-galette',
        name: 'Seasonal fruit galette',
        description: 'A rustic, flaky galette filled with whatever fruit the market has that week.',
        priceMinor: 3200,
        ratio: '3:4',
      },
      {
        slug: 'chocolate-babka',
        name: 'Chocolate babka',
        description: 'A braided loaf with deep chocolate swirls through every slice.',
        priceMinor: 1600,
        ratio: '2:3',
      },
    ],
  },
  {
    slug: 'ninth-lantern-coffee',
    name: 'Ninth Lantern Coffee',
    description:
      'A small coffee bar pouring single-origin filter coffee and espresso, with beans and brewing gear to take home.',
    category: 'coffee-tea',
    subcategory: 'coffee-shops',
    neighbourhood: 'East Village',
    borough: 'Manhattan',
    point: { latitude: 40.7265, longitude: -73.9815 },
    hours: [
      { days: WEEKDAYS, opens: '07:00', closes: '18:00' },
      { days: WEEKEND, opens: '08:00', closes: '18:00' },
    ],
    products: [
      {
        slug: 'single-origin-pour-over',
        name: 'Single-origin pour-over',
        description: 'A hand-poured cup of the week’s single-origin coffee.',
        priceMinor: 600,
        ratio: '2:3',
      },
      {
        slug: 'oat-cortado',
        name: 'Oat cortado',
        description: 'A double shot of espresso cut with steamed oat milk.',
        priceMinor: 500,
        ratio: '4:5',
      },
      {
        slug: 'ethiopia-whole-bean-12oz',
        name: 'Ethiopia whole bean, 12 oz',
        description: 'A washed Ethiopian coffee with notes of jasmine, peach and black tea.',
        priceMinor: 2200,
        ratio: '3:4',
      },
      {
        slug: 'ceramic-pour-over-set',
        name: 'Ceramic pour-over set',
        description: 'A matte ceramic dripper, carafe and two cups for brewing at home.',
        priceMinor: 4800,
        ratio: '1:1',
      },
    ],
  },
  {
    slug: 'mossgate-florals',
    name: 'Mossgate Florals',
    description:
      'A florist arranging loose, garden-style bouquets, dried wreaths and single stems from seasonal growers.',
    category: 'flowers-gifts',
    subcategory: 'florists',
    neighbourhood: 'West Village',
    borough: 'Manhattan',
    point: { latitude: 40.7358, longitude: -74.0036 },
    hours: [{ days: EVERY_DAY, opens: '09:00', closes: '19:00' }],
    products: [
      {
        slug: 'garden-style-bouquet',
        name: 'Garden-style bouquet',
        description: 'A loose bouquet of seasonal roses, ranunculus and trailing greenery.',
        priceMinor: 8500,
        ratio: '9:16',
      },
      {
        slug: 'ranunculus-bunch',
        name: 'Ranunculus bunch',
        description: 'Ten stems of blush ranunculus, wrapped and ready for a vase.',
        priceMinor: 2800,
        ratio: '4:5',
      },
      {
        slug: 'dried-flower-wreath',
        name: 'Dried flower wreath',
        description:
          'Pampas, lavender and strawflowers on a hand-bound wreath that lasts for months.',
        priceMinor: 12000,
        ratio: '1:1',
      },
      {
        slug: 'bud-vase-trio',
        name: 'Bud vase trio',
        description: 'Three small glass bud vases, each with a single seasonal stem.',
        priceMinor: 4500,
        ratio: '3:4',
      },
    ],
  },
  {
    slug: 'kilnworks-clay-studio',
    name: 'Kilnworks Clay Studio',
    description:
      'A ceramics studio running wheel-throwing classes and paint-your-own sessions, and selling the stoneware made there.',
    category: 'arts-experiences',
    subcategory: 'workshops-classes',
    neighbourhood: 'Greenpoint',
    borough: 'Brooklyn',
    point: { latitude: 40.7304, longitude: -73.9515 },
    hours: [
      { days: [3, 4, 5], opens: '12:00', closes: '21:00' },
      { days: WEEKEND, opens: '10:00', closes: '18:00' },
    ],
    products: [
      {
        slug: 'wheel-class-for-two',
        name: 'Wheel class for two',
        description:
          'A two-hour wheel-throwing class for two, with clay, glazing and firing included.',
        priceMinor: 14000,
        ratio: '4:5',
      },
      {
        slug: 'speckled-mug',
        name: 'Speckled stoneware mug',
        description: 'A hand-thrown mug in an oatmeal speckled glaze.',
        priceMinor: 3800,
        ratio: '1:1',
      },
      {
        slug: 'paint-your-own-plate',
        name: 'Paint-your-own plate',
        description:
          'A bisque plate, glazes and a table for an evening; fired and ready in a week.',
        priceMinor: 4500,
        ratio: '3:4',
      },
      {
        slug: 'stoneware-serving-bowl',
        name: 'Stoneware serving bowl',
        description: 'A wide serving bowl in a sea-green glaze, made in the studio.',
        priceMinor: 7200,
        ratio: '2:3',
      },
    ],
  },
  {
    slug: 'velvet-tern-jewelry',
    name: 'Velvet Tern Jewelry',
    description:
      'A small jewelry boutique for everyday gold, pearls and stacking rings, with engraving to order.',
    category: 'fashion-accessories',
    subcategory: 'jewelry',
    neighbourhood: 'SoHo',
    borough: 'Manhattan',
    point: { latitude: 40.7233, longitude: -74.003 },
    hours: [
      { days: [2, 3, 4, 5, 6], opens: '11:00', closes: '19:00' },
      { days: [7], opens: '12:00', closes: '18:00' },
    ],
    products: [
      {
        slug: 'gold-vermeil-hoops',
        name: 'Gold vermeil hoops',
        description: 'Small chunky hoops in gold vermeil over sterling silver.',
        priceMinor: 6800,
        ratio: '4:5',
      },
      {
        slug: 'freshwater-pearl-necklace',
        name: 'Freshwater pearl necklace',
        description: 'A single strand of freshwater pearls on a fine gold-filled chain.',
        priceMinor: 9500,
        ratio: '2:3',
      },
      {
        slug: 'stacking-rings-set',
        name: 'Stacking rings set',
        description: 'Three fine rings in gold, rose gold and silver to wear together or apart.',
        priceMinor: 5400,
        ratio: '1:1',
      },
      {
        slug: 'engraved-signet-ring',
        name: 'Engraved signet ring',
        description: 'A gold signet ring, engraved in the studio with a pattern of your choice.',
        priceMinor: 14000,
        ratio: '3:4',
      },
    ],
  },
  {
    slug: 'wren-cinder-kitchen',
    name: 'Wren & Cinder Kitchen',
    description:
      'An intimate restaurant cooking over a wood fire, with a seasonal menu and a tasting menu for two.',
    category: 'food-drink',
    subcategory: 'restaurants',
    neighbourhood: 'Lower East Side',
    borough: 'Manhattan',
    point: { latitude: 40.715, longitude: -73.9843 },
    hours: [
      { days: [2, 3, 4], opens: '17:30', closes: '22:00' },
      { days: [5, 6], opens: '17:30', closes: '23:00' },
      { days: [7], opens: '11:00', closes: '15:00' },
    ],
    products: [
      {
        slug: 'wood-fired-half-chicken',
        name: 'Wood-fired half chicken',
        description: 'Half a chicken roasted over the fire with charred lemon and herbs.',
        priceMinor: 3400,
        ratio: '4:5',
      },
      {
        slug: 'burrata-charred-peaches',
        name: 'Burrata with charred peaches',
        description: 'Creamy burrata, fire-charred peaches, basil and good olive oil.',
        priceMinor: 1900,
        ratio: '1:1',
      },
      {
        slug: 'tasting-menu-for-two',
        name: 'Tasting menu for two',
        description: 'Seven seasonal courses from the wood-fired kitchen, for two.',
        priceMinor: 18000,
        ratio: '2:3',
      },
      {
        slug: 'brown-butter-ricotta-gnocchi',
        name: 'Brown butter ricotta gnocchi',
        description: 'Pillowy ricotta gnocchi in brown butter with crisp sage and parmesan.',
        priceMinor: 2700,
        ratio: '3:4',
      },
    ],
  },
  {
    slug: 'paper-kite-gelato',
    name: 'Paper Kite Gelato',
    description:
      'A gelato shop churning small batches daily, from pistachio and stracciatella to seasonal fruit.',
    category: 'food-drink',
    subcategory: 'desserts',
    neighbourhood: 'Astoria',
    borough: 'Queens',
    point: { latitude: 40.7644, longitude: -73.9235 },
    hours: [
      { days: WEEKDAYS, opens: '12:00', closes: '22:00' },
      { days: WEEKEND, opens: '11:00', closes: '23:00' },
    ],
    products: [
      {
        slug: 'pistachio-gelato-cup',
        name: 'Pistachio gelato cup',
        description: 'A cup of pistachio gelato topped with crushed roasted pistachios.',
        priceMinor: 700,
        ratio: '3:4',
      },
      {
        slug: 'affogato',
        name: 'Affogato',
        description: 'A scoop of vanilla gelato drowned in a fresh shot of espresso.',
        priceMinor: 800,
        ratio: '4:5',
      },
      {
        slug: 'gelato-pint',
        name: 'Gelato pint',
        description: 'A pint of any flavour from the case, packed to take home.',
        priceMinor: 1400,
        ratio: '2:3',
      },
      {
        slug: 'waffle-cone-trio',
        name: 'Waffle cone trio',
        description: 'Three waffle cones with three flavours, made for sharing.',
        priceMinor: 1100,
        ratio: '1:1',
      },
    ],
  },
  {
    slug: 'second-reel-vintage',
    name: 'Second Reel Vintage',
    description:
      'A vintage shop with a tight edit of 1970s suede, worn-in denim, silk scarves and leather bags.',
    category: 'fashion-accessories',
    subcategory: 'vintage-clothing',
    neighbourhood: 'Williamsburg',
    borough: 'Brooklyn',
    point: { latitude: 40.7081, longitude: -73.9571 },
    hours: [{ days: EVERY_DAY, opens: '12:00', closes: '20:00' }],
    products: [
      {
        slug: '1970s-suede-jacket',
        name: '1970s suede jacket',
        description: 'A tan suede jacket with fringe, from the 1970s, in excellent condition.',
        priceMinor: 16500,
        ratio: '9:16',
      },
      {
        slug: 'silk-scarf',
        name: 'Vintage silk scarf',
        description: 'A silk scarf with an abstract floral print in burnt orange and teal.',
        priceMinor: 3800,
        ratio: '1:1',
      },
      {
        slug: 'denim-chore-coat',
        name: 'Denim chore coat',
        description: 'A faded indigo chore coat with worn brass buttons.',
        priceMinor: 12000,
        ratio: '4:5',
      },
      {
        slug: 'leather-crossbody-bag',
        name: 'Leather crossbody bag',
        description: 'A cognac leather crossbody with a soft, worn patina.',
        priceMinor: 8500,
        ratio: '3:4',
      },
    ],
  },

  /* ---------------------------------------- TASK-249: venues and courts */
  {
    slug: 'brasswick-hall',
    name: 'Brasswick Hall',
    description:
      'Three private function rooms in a restored Flatiron loft building, for receptions, launches, dinners and workshops.',
    category: 'events-venues',
    subcategory: 'function-rooms',
    neighbourhood: 'Flatiron',
    borough: 'Manhattan',
    point: { latitude: 40.7411, longitude: -73.9897 },
    hours: [{ days: EVERY_DAY, opens: '09:00', closes: '23:00' }],
    products: [
      {
        slug: 'lantern-room-evening',
        name: 'Lantern Room — evening hire',
        description:
          'Up to 60 guests standing or 40 seated, 6–11 pm, with tables, sound, a screen and a private bar.',
        priceMinor: 180000,
        ratio: '4:3',
      },
      {
        slug: 'gallery-loft-day',
        name: 'Gallery Loft — day hire',
        description:
          'A bright white-walled loft for workshops, launches and pop-ups, 9 am–5 pm, up to 35 guests.',
        priceMinor: 95000,
        ratio: '4:5',
      },
      {
        slug: 'private-dining-room',
        name: 'Private dining room for 12',
        description:
          'One long table for twelve, three hours, set for a birthday dinner, a team night or a first big date.',
        priceMinor: 60000,
        ratio: '1:1',
      },
    ],
  },
  {
    slug: 'calloway-banquet-house',
    name: 'Calloway Banquet House',
    description:
      'A family-run banquet house with a grand ballroom and a garden hall, for weddings, anniversaries and milestone parties.',
    category: 'events-venues',
    subcategory: 'banquet-halls',
    neighbourhood: 'Astoria',
    borough: 'Queens',
    point: { latitude: 40.7644, longitude: -73.9235 },
    hours: [{ days: EVERY_DAY, opens: '10:00', closes: '23:00' }],
    products: [
      {
        slug: 'grand-ballroom-wedding',
        name: 'Grand ballroom — wedding package',
        description:
          'Up to 120 guests for five hours: round tables, dance floor, bridal suite and a coordinator on the day.',
        priceMinor: 950000,
        ratio: '3:2',
      },
      {
        slug: 'garden-hall-celebration',
        name: 'Garden Hall — party package',
        description:
          'Up to 50 guests for four hours, dressed in flowers and greenery, for a birthday or an anniversary.',
        priceMinor: 280000,
        ratio: '4:5',
      },
    ],
  },
  {
    slug: 'skyhollow-rooftop',
    name: 'Skyhollow Rooftop',
    description:
      'An open-air rooftop terrace with skyline views, cabanas and a seasonal bar, for sunset parties and small celebrations.',
    category: 'events-venues',
    subcategory: 'rooftops-terraces',
    neighbourhood: 'Long Island City',
    borough: 'Queens',
    point: { latitude: 40.7447, longitude: -73.9485 },
    hours: [{ days: [3, 4, 5, 6, 7], opens: '16:00', closes: '23:00' }],
    products: [
      {
        slug: 'sunset-terrace-hire',
        name: 'Sunset terrace — 3-hour hire',
        description:
          'The whole terrace for up to 40 guests at golden hour, with string lights and a bartender.',
        priceMinor: 150000,
        ratio: '4:5',
      },
      {
        slug: 'rooftop-cabana-for-eight',
        name: 'Rooftop cabana for eight',
        description:
          'A shaded cabana with lounge seating for eight, two hours, bottle service available.',
        priceMinor: 40000,
        ratio: '1:1',
      },
    ],
  },
  {
    slug: 'ironpost-hoops',
    name: 'Ironpost Hoops',
    description:
      'Two indoor hardwood basketball courts in a converted Bushwick warehouse, open early to late for pickup, leagues and private games.',
    category: 'sports-recreation',
    subcategory: 'basketball-courts',
    neighbourhood: 'Bushwick',
    borough: 'Brooklyn',
    point: { latitude: 40.6944, longitude: -73.9213 },
    hours: [{ days: EVERY_DAY, opens: '06:00', closes: '23:00' }],
    products: [
      {
        slug: 'full-court-hour',
        name: 'Full court — one hour',
        description:
          'A full hardwood court for up to ten players, with a ball rack and a scoreboard.',
        priceMinor: 12000,
        ratio: '3:2',
      },
      {
        slug: 'half-court-hour',
        name: 'Half court — one hour',
        description: 'One hoop and half the floor for shooting practice or a two-on-two.',
        priceMinor: 7000,
        ratio: '4:5',
      },
      {
        slug: 'three-on-three-night',
        name: '3-on-3 night — team entry',
        description:
          'Thursday night three-on-three: a team of three, three games guaranteed, a referee on court.',
        priceMinor: 4000,
        ratio: '1:1',
      },
    ],
  },
  {
    slug: 'netherby-tennis-club',
    name: 'Netherby Tennis Club',
    description:
      'Four hard courts and a small clubhouse on the Upper West Side, with lessons for every level.',
    category: 'sports-recreation',
    subcategory: 'tennis-courts',
    neighbourhood: 'Upper West Side',
    borough: 'Manhattan',
    point: { latitude: 40.787, longitude: -73.9754 },
    hours: [{ days: EVERY_DAY, opens: '07:00', closes: '22:00' }],
    products: [
      {
        slug: 'hard-court-hour',
        name: 'Hard court — one hour',
        description: 'A floodlit hard court for singles or doubles; balls included.',
        priceMinor: 9000,
        ratio: '4:3',
      },
      {
        slug: 'private-lesson-for-two',
        name: 'Private lesson for two',
        description: 'An hour with a club coach for two players of any level, rackets provided.',
        priceMinor: 16000,
        ratio: '4:5',
      },
    ],
  },
  {
    slug: 'dinkwell-pickleball',
    name: 'Dinkwell Pickleball',
    description:
      'Six pickleball courts by the Williamsburg waterfront, with open play every evening and paddles to borrow.',
    category: 'sports-recreation',
    subcategory: 'pickleball-courts',
    neighbourhood: 'Williamsburg',
    borough: 'Brooklyn',
    point: { latitude: 40.7081, longitude: -73.9571 },
    hours: [{ days: EVERY_DAY, opens: '07:00', closes: '22:00' }],
    products: [
      {
        slug: 'court-for-four-hour',
        name: 'Court for four — one hour',
        description: 'One court for a doubles game, nets and balls ready when you arrive.',
        priceMinor: 6000,
        ratio: '3:2',
      },
      {
        slug: 'open-play-pass',
        name: 'Open play — drop-in pass',
        description: 'Two hours of rotating open play with other players at your level.',
        priceMinor: 2000,
        ratio: '1:1',
      },
      {
        slug: 'paddle-date-for-two',
        name: 'Paddles & court date for two',
        description:
          'An hour on court for two with paddles and balls included — an easy first date.',
        priceMinor: 4500,
        ratio: '4:5',
      },
    ],
  },
];

/**
 * The merchants a run covers: every one, or those `--only` names (TASK-249).
 *
 * `--only` lets a later batch (the venues and courts) be seeded on a machine
 * that holds only its photos; every step is still look-before-write, so the
 * merchants left out are untouched. An unknown slug refuses the run rather
 * than seeding fewer than somebody typed.
 */
export function launchMerchantsNamed(only: string | undefined): readonly LaunchMerchant[] {
  if (only === undefined) return LAUNCH_MERCHANTS;
  const slugs = only
    .split(',')
    .map((slug) => slug.trim())
    .filter((slug) => slug !== '');
  const unknown = slugs.filter((slug) => !LAUNCH_MERCHANTS.some((row) => row.slug === slug));
  if (slugs.length === 0 || unknown.length > 0) {
    throw new Error(`--only names no launch merchant: ${unknown.join(', ') || '(empty)'}`);
  }
  return LAUNCH_MERCHANTS.filter((row) => slugs.includes(row.slug));
}

/** A merchant photo's file, relative to the photos folder, without extension. */
export function merchantPhotoPath(
  merchant: LaunchMerchant,
  photo: (typeof MERCHANT_PHOTOS)[number],
): string {
  return `businesses/${merchant.slug}--${photo}`;
}

/** A product photo's file, relative to the photos folder, without extension. */
export function productPhotoPath(merchant: LaunchMerchant, product: LaunchProduct): string {
  return `products/${merchant.slug}--${product.slug}`;
}
