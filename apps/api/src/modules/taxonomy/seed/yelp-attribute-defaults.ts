/**
 * Yelp's "Amenities and more" and "Services offered" as `attributes` rows —
 * TASK-291 (`TAX-3`, `BIZ-2`; PRD §12 q1499, q1501).
 *
 * `attribute-group-defaults.ts` seeds the eleven families `TAX-3` names and
 * nothing inside them, because no document named an attribute. Yelp's
 * published lists are that document (owner, 2026-12-12): every attribute,
 * option and scope below traces to a row of `docs/research/yelp-attributes.md`,
 * which says where each name was read — a yelp.com listing (`Y`), the Yelp Open
 * Dataset (`DS`) or Yelp Fusion's documentation (`F`). Labels are Yelp's own
 * words, in English, like the Yelp category tree (q1490); an administrator
 * relabels them in the console.
 *
 * ## Where each one is asked
 *
 * Every attribute names the **business-kind** categories it belongs to, as
 * `root` or `root/leaf` slugs of the Yelp tree (`1789017500000-YelpCategoryTree`):
 * a general amenity the roots it was seen under on yelp.com, a restaurant-only
 * one Restaurants / Food / Nightlife, a Services list the one leaf it was read
 * on. The seeder writes those as `category_attributes` rows and links each
 * family to the union of its attributes' categories in `category_attribute_groups`,
 * so `scopeAttributeTree` offers a barber "Beard trim only" and never "Drain".
 * A category that does not exist (a renamed slug, an older tree) is skipped,
 * never an error.
 *
 * ## Never undoing an administrator
 *
 * `ON CONFLICT DO NOTHING` everywhere, and the options and links are written
 * **only for attributes this run created**: a relabelled option keeps its
 * label, a removed option stays removed and an unlinked family stays unlinked
 * on every later `db:seed`. The one thing a re-run puts back is a seeded
 * attribute an administrator **deleted** — the same posture as the group
 * seeder; `status: 'disabled'` is how the console retires one for good.
 *
 * One function with two callers, as `insertAttributeGroupDefaults` has: the
 * migration that created `category_attributes`, and `pnpm db:seed`.
 */

import type {
  AttributeFilterControl,
  AttributeFilterKind,
  AttributeGroupSeedKey,
  AttributeType,
} from '@jeiger/contracts';

import type { ParameterisedQuery } from '../../config/seed/config-defaults.js';

/** Where a harvested listing came from: the business groups of the yelp.com searches. */
const SEEN_ROOTS = {
  BAR: ['beauty-spas'], // barbers
  HAI: ['beauty-spas'], // hair salons
  NAI: ['beauty-spas'], // nail salons
  SPA: ['beauty-spas'], // day spas
  RES: ['restaurants'],
  NIT: ['nightlife'], // bars
  COF: ['coffee-tea'],
  TIR: ['automotive'], // tires
  AUT: ['automotive'], // auto repair
  GRO: ['food-drink'], // grocery
  SHO: ['shopping', 'fashion-accessories'], // women's clothing, mobile phones
  HOM: ['home-services'], // plumbers, electricians
  ACT: ['sports-recreation'], // pickleball, gyms
  HOT: ['hotels-lodging'],
  HEA: ['health-medical'], // dentists
  EVT: ['events-venues'], // event planning
} as const satisfies Record<string, readonly string[]>;

type SeenCode = keyof typeof SEEN_ROOTS;

/** `'BAR,HAI'` → the roots those listings were filed under, de-duplicated. */
function seen(codes: string, ...extra: readonly string[]): readonly string[] {
  const roots = new Set<string>();
  for (const code of codes.split(',')) {
    for (const root of SEEN_ROOTS[code.trim() as SeenCode]) roots.add(root);
  }
  for (const category of extra) roots.add(category);
  return [...roots];
}

export interface YelpSeedAttribute {
  readonly group: AttributeGroupSeedKey;
  readonly key: string;
  readonly label: string;
  readonly type: AttributeType;
  readonly options?: readonly (readonly [key: string, label: string])[];
  readonly filter?: {
    readonly kind: AttributeFilterKind;
    readonly control: AttributeFilterControl;
  };
  /** `root` or `root/leaf` slugs of the business tree. */
  readonly categories: readonly string[];
}

const YES_NO = 'boolean' as const;
const TOGGLE = { kind: 'boolean', control: 'toggle' } as const;
const CHECKBOXES = { kind: 'terms', control: 'checkbox' } as const;

/** A service list's option key: the label in snake case (`Haircut and shave` → `haircut_and_shave`). */
export function serviceOptionKey(label: string): string {
  return label
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '_')
    .replaceAll(/^_+|_+$/gu, '');
}

/**
 * One "Services offered" list per leaf, read on yelp.com listings (research §4).
 * Handyman's appliance brand names are left out: they are brands, not services.
 */
const SERVICE_LISTS: readonly (readonly [category: string, labels: readonly string[]])[] = [
  [
    'beauty-spas/barbers',
    ['Beard trim only', 'Haircut', 'Haircut and beard trim', 'Haircut and shave', 'Shave only'],
  ],
  [
    'beauty-spas/hair',
    [
      'Chemical treatment',
      'Color only',
      'Cut and color',
      'Hair extension coloring',
      'Bridal hair services',
      'Applying hair extensions',
      'Blowout',
      'Straightening',
      'Curling',
      'Updo',
      'Perm',
      'Haircut',
      'Hair styling',
      'Hair extension removal',
    ],
  ],
  [
    'beauty-spas/othersalons',
    [
      'Manicure and pedicure',
      'Nail fill-in',
      'Manicure',
      'Nail polish change',
      'Nail polish removal',
      'Pedicure',
      'Eyelash extensions',
      'Eyelash extension refill or touch-up',
      'Threading',
      'Waxing',
    ],
  ],
  [
    'beauty-spas/spas',
    [
      'Deep tissue massage',
      'Swedish massage',
      'Aromatherapy massage',
      'Shiatsu massage',
      'Reflexology massage',
      'Hot stone massage',
      'Lymphatic drainage massage',
      'Prenatal massage',
      'Acne treatment',
      'Anti-aging',
      'Pore cleansing',
      'Skin brightening',
      'Wrinkle treatment',
      'Acupuncture',
      'Therapeutic massage',
      'Foot massage',
    ],
  ],
  [
    'beauty-spas/massage',
    [
      'Deep tissue massage',
      'Aromatherapy massage',
      'Foot massage',
      'Hot stone massage',
      'Prenatal massage',
      'Myofascial massage',
      'Shiatsu massage',
      'Swedish massage',
    ],
  ],
  [
    'automotive/tires',
    [
      'Tire balancing',
      'Tire installation',
      'Tire repair',
      'Tire rotation',
      'Tire Pressure Monitoring System repair',
      'All-season',
      'Summer',
      'Run-flat',
      'Winter',
      'Wheel alignment',
      'Auto brake repair',
      'Brake pads',
      'Auto engine repair',
      'Auto exhaust repair',
      'Auto fluids and filters maintenance',
      'Auto general diagnosis',
    ],
  ],
  [
    'automotive/autorepair',
    [
      'Auto battery or electrical system repair',
      'Battery',
      'Auto brake repair',
      'Auto engine repair',
      'Auto fluids and filters maintenance',
      'Auto general diagnosis',
      'Alternator',
      'Battery cable',
      'Ignition switch',
      'Tire balancing',
      'Tire installation',
      'Tire Pressure Monitoring System repair',
      'Tire repair',
      'Tire rotation',
      'Flat tire repair',
      'Flat tire replacement',
      'Fuel delivery',
      'Jump-start service',
      'Vehicle lockout services',
    ],
  ],
  [
    'home-services/plumbing',
    [
      'Plumbing installation or replacement',
      'Plumbing repair',
      'Plumbing inspection',
      'Drain',
      'Sewer',
      'Water heater installation',
      'Water heater repair',
      'Garbage disposal',
      'Shower',
      'Water heater',
      'Gas line',
      'Sink',
      'Toilet',
      'Water pipe',
      'Faucet',
      'Backflow preventer',
      'Hot water recirculation pump',
      'Sump pump',
      'Bathtub',
      'Hydro-jetting',
    ],
  ],
  [
    'home-services/electricians',
    [
      'Electric installation or replacement',
      'Electric repair',
      'Electric inspection',
      'Circuit breakers',
      'Electrical panels',
      'Outlet',
      'Wiring',
      'Electric vehicle charging station',
      'Light fixture',
      'Switches',
    ],
  ],
  [
    'home-services/hvac',
    [
      'HVAC installation or replacement',
      'Air ducts',
      'Mini split or ductless system',
      'HVAC system maintenance',
      'HVAC system repair',
      'AC and furnace split system',
      'Electric furnace',
      'Gas furnace',
      'Heat pump and air handler split system',
      'Heater',
      'Heat pump and furnace split system',
      'Air duct cleaning',
      'Air duct sanitization',
    ],
  ],
  [
    'home-services/roofing',
    [
      'New roof installation',
      'Reroofing',
      'Asphalt shingles',
      'Concrete tile',
      'Clay tile',
      'Roof repair',
      'Roof replacement',
      'Wood shakes',
      'Slate tile',
      'Metal',
      'Roof inspection',
      'Skylight installation',
      'Attic inspection',
      'Roof cleaning',
    ],
  ],
  [
    'home-services/homecleaning',
    [
      'Deep cleaning',
      'Maid services',
      'Regular home cleaning',
      'Move-in or move-out cleaning',
      'Commercial deep cleaning',
      'Post-construction cleaning',
    ],
  ],
  [
    'home-services/movers',
    ['In-state moving', 'Out-of-state moving', 'Packing', 'Packing supply sales', 'Unpacking'],
  ],
  [
    'home-services/landscaping',
    [
      'Construction or installation',
      'Driveway',
      'Steps',
      'Concrete or cinder block',
      'Retaining wall',
      'Walkway or pathway',
      'Concrete',
      'Greenscape construction',
      'Landscape design',
      'Landscaping building construction',
      'Patio, porch, or terrace',
      'Brick',
      'Stamped concrete',
      'Gravel',
      'Textured concrete',
      'Exterior wall',
      'Earthmoving or regrading',
      'Stone',
      'Irrigation construction',
      'Gardening',
      'Disease management - shrubs',
      'Insect management - shrubs',
      'Shrub planting',
      'Shrub pruning or trimming',
      'Artificial turf installation',
    ],
  ],
  [
    'home-services/handyman',
    [
      'Handyman assembly',
      'Childproofing',
      'Cabinet repair',
      'Handyman caulking',
      'Appliance installation',
      'Cooktop',
      'Dryer',
      'Garbage disposal',
      'Microwave',
      'Dishwasher',
      'Freezer',
      'Ice maker',
      'Furniture',
      'Wall hangings',
      'Shelving',
      'Drywall installation or replacement',
      'Drywall repair',
      'Electric installation or replacement',
      'Door installation',
      'Range',
      'Refrigerator',
      'Trash compactor',
      'Oven',
      'Range hood',
      'Stove',
      'Washer',
      'Electric repair',
      'Floor installation',
    ],
  ],
  [
    'home-services/locksmiths',
    [
      'Installing or replacing locks',
      'Smart lock',
      'Key extraction',
      'Key duplication',
      'Key programming',
      'Lock rekeying',
      'Key repair',
      'Lock repair',
      'Lockout services',
    ],
  ],
  [
    'home-services/contractors',
    [
      'Guest house or ADU construction',
      'Balcony addition',
      'Detached garage construction',
      'Construction design services',
      'Deck construction',
      'New room addition',
      'Remodeling',
      'Manufactured home construction',
      'Modular home construction',
      'New story addition',
      'Design services',
      'Driveway',
      'Interior wall',
      'Retaining wall',
      'Walkway or pathway',
      'Exterior wall',
      'Patio, porch, or terrace',
      'Steps',
      'Construction or installation',
      'Masonry/concrete removal',
      'Masonry/concrete repair',
    ],
  ],
  [
    'local-services/pest-control',
    [
      'Mice or rats',
      'Pest preventative services',
      'Pest extermination',
      'Ants',
      'Fleas',
      'Spiders',
      'Cockroaches',
      'Hornets or wasps',
      'Pest inspection',
      'Ticks or mites',
      'Termites',
      'Bedbugs',
      'Wildlife control or removal',
      'Mosquitos',
      'Honeybees',
      'Insulation installation',
      'Insulation removal',
      'Insulation replacement',
    ],
  ],
  [
    'events-venues/photographers',
    [
      'Engagement photos',
      'Family portraits',
      'Event photography',
      'Wedding',
      'Couples photography',
      'Headshots',
      'Boudoir photography',
      'Ceremony',
      'Party',
      'Senior portraits',
      'Videography',
      'Prom or school dance',
      'Fundraiser',
      'Product launch',
    ],
  ],
  [
    'events-venues/catering',
    [
      'Allergy-friendly catering',
      'Attended food stations',
      'Catering',
      'Drop-off',
      'Food truck',
      'Plated',
      'Self-serve food stations',
      'Buffet',
      'Cocktail',
      'Family style',
      "Passed hors d'oeuvres",
      'Reception',
      'Table service',
      'Gluten-free catering',
      'Halal catering',
      'Kosher catering',
      'Organic catering',
    ],
  ],
  [
    'events-venues/djs',
    [
      'DJ services',
      'Lighting',
      'Party',
      'Ceremony',
      'Wedding',
      'Latin',
      'Pop',
      'Photo booth rental',
      'Class reunion',
      'Silent disco',
      'Country',
      'House',
      'Oldies',
      'Rap and hip-hop',
      'Fundraiser',
      'Prom or school dance',
      'Disco and funk',
      'Rock and roll',
      'Hosting',
    ],
  ],
];

/** `local-services/pest-control` → `services_pest_control`. */
export function servicesAttributeKey(category: string): string {
  const leaf = category.slice(category.indexOf('/') + 1);
  return `services_${leaf.replaceAll('-', '_')}`;
}

const SERVICE_ATTRIBUTES: readonly YelpSeedAttribute[] = SERVICE_LISTS.map(
  ([category, labels]) => ({
    group: 'services',
    key: servicesAttributeKey(category),
    label: 'Services offered',
    type: 'multi_select',
    options: labels.map((label) => [serviceOptionKey(label), label] as const),
    categories: [category],
  }),
);

/**
 * Every seeded attribute, in the order the console lists them within a group.
 *
 * Price level is deliberately absent: Yelp's `RestaurantsPriceRange2` is the
 * listing's own `priceLevel` column (1–4) and its `priceLevels` search filter
 * already, and an attribute beside it would be a second answer to one question.
 */
export const YELP_ATTRIBUTE_SEED: readonly YelpSeedAttribute[] = [
  /* ----------------------------------------------------- amenities: header */
  {
    group: 'amenities',
    key: 'reservations',
    label: 'Takes reservations',
    type: YES_NO,
    filter: TOGGLE,
    categories: seen('RES,NIT,ACT', 'hotels-lodging'),
  },
  {
    group: 'amenities',
    key: 'waitlist',
    label: 'Waitlist',
    type: YES_NO,
    filter: TOGGLE,
    categories: seen('RES,NIT'),
  },
  {
    group: 'amenities',
    key: 'raq',
    label: 'Request a quote',
    type: YES_NO,
    filter: TOGGLE,
    categories: seen('HOM,AUT,EVT', 'local-services'),
  },
  {
    group: 'amenities',
    key: 'appointments',
    label: 'Online appointments',
    type: YES_NO,
    categories: seen('TIR,AUT,BAR,HAI,NAI,SPA', 'health-medical', 'home-services'),
  },
  {
    group: 'amenities',
    key: 'by_appointment_only',
    label: 'By appointment only',
    type: 'single_select',
    options: [
      ['by_appointment_only', 'By appointment only'],
      ['walk_ins_welcome', 'Walk-ins welcome'],
    ],
    categories: seen('BAR,HAI,NAI,SHO,SPA'),
  },
  {
    group: 'amenities',
    key: 'delivery',
    label: 'Offers delivery',
    type: YES_NO,
    filter: TOGGLE,
    categories: seen('RES,NIT,COF,GRO,ACT'),
  },
  {
    group: 'amenities',
    key: 'takeout',
    label: 'Offers take-out',
    type: YES_NO,
    filter: TOGGLE,
    categories: seen('RES,NIT,COF,ACT'),
  },
  {
    group: 'amenities',
    key: 'caters',
    label: 'Offers catering',
    type: YES_NO,
    categories: seen('RES,NIT,COF,GRO,ACT'),
  },

  /* -------------------------------------------------- amenities: features */
  {
    group: 'amenities',
    key: 'good_for_meal',
    label: 'Good for',
    type: 'multi_select',
    options: [
      ['breakfast', 'Breakfast'],
      ['brunch', 'Brunch'],
      ['lunch', 'Lunch'],
      ['dinner', 'Dinner'],
      ['dessert', 'Dessert'],
      ['latenight', 'Late night'],
    ],
    categories: seen('RES,NIT'),
  },
  {
    group: 'amenities',
    key: 'outdoor_seating',
    label: 'Outdoor seating',
    type: YES_NO,
    filter: TOGGLE,
    categories: seen('RES,NIT,COF,ACT'),
  },
  {
    group: 'amenities',
    key: 'covered_outdoor_seating',
    label: 'Covered outdoor seating',
    type: YES_NO,
    categories: seen('RES,NIT,COF,ACT'),
  },
  {
    group: 'amenities',
    key: 'heated_outdoor_seating',
    label: 'Heated outdoor seating',
    type: YES_NO,
    categories: seen('RES,NIT,COF,ACT'),
  },
  {
    group: 'amenities',
    key: 'private_dining',
    label: 'Private dining',
    type: YES_NO,
    categories: seen('RES,NIT,ACT'),
  },
  {
    group: 'amenities',
    key: 'waiter_service',
    label: 'Waiter service',
    type: YES_NO,
    categories: seen('RES,NIT,ACT'),
  },
  {
    group: 'amenities',
    key: 'alcohol',
    label: 'Alcohol',
    type: 'single_select',
    options: [
      ['beer_and_wine', 'Beer & wine only'],
      ['full_bar', 'Full bar'],
      ['none', 'None'],
    ],
    categories: seen('RES,NIT,ACT'),
  },
  {
    group: 'amenities',
    key: 'happy_hour_specials',
    label: 'Happy hour specials',
    type: YES_NO,
    filter: TOGGLE,
    categories: seen('RES,NIT,ACT'),
  },
  { group: 'amenities', key: 'tv', label: 'TV', type: YES_NO, categories: seen('RES,NIT,ACT') },
  {
    group: 'amenities',
    key: 'drive_thru',
    label: 'Drive-thru',
    type: YES_NO,
    categories: seen('RES,NIT,ACT'),
  },
  {
    group: 'amenities',
    key: 'pool_table',
    label: 'Pool table',
    type: YES_NO,
    categories: seen('NIT'),
  },
  {
    group: 'amenities',
    key: 'good_for_dancing',
    label: 'Good for dancing',
    type: YES_NO,
    categories: seen('NIT'),
  },
  {
    group: 'amenities',
    key: 'good_for_groups',
    label: 'Good for groups',
    type: YES_NO,
    categories: seen('RES,NIT,ACT'),
  },
  {
    group: 'amenities',
    key: 'good_for_kids',
    label: 'Good for kids',
    type: YES_NO,
    filter: TOGGLE,
    categories: seen('BAR,HAI,RES,NIT,COF,GRO,ACT'),
  },
  {
    group: 'amenities',
    key: 'good_for_working',
    label: 'Good for working',
    type: YES_NO,
    categories: seen('COF'),
  },
  {
    group: 'amenities',
    key: 'one_on_one_sessions',
    label: '1:1 sessions available',
    type: YES_NO,
    categories: seen('ACT'),
  },
  {
    group: 'amenities',
    key: 'gender_neutral_restrooms',
    label: 'Gender-neutral restrooms',
    type: YES_NO,
    categories: seen('BAR,HAI,NAI,RES,NIT,COF,TIR,AUT,ACT,HEA,SPA'),
  },
  {
    group: 'amenities',
    key: 'open_to_all',
    label: 'Open to All',
    type: YES_NO,
    categories: seen('BAR,HAI,NAI,RES,NIT,COF,AUT,SHO,HOM,ACT,HOT,EVT'),
  },
  {
    group: 'amenities',
    key: 'military_discount',
    label: 'Offers military discount',
    type: YES_NO,
    categories: seen('BAR,AUT,SHO,HOM,HOT,EVT'),
  },

  /* ------------------------------------------------ amenities: ownership */
  {
    group: 'amenities',
    key: 'asian_owned',
    label: 'Asian-owned',
    type: YES_NO,
    categories: seen('BAR,NAI,RES,AUT,SPA,EVT'),
  },
  {
    group: 'amenities',
    key: 'black_owned',
    label: 'Black-owned',
    type: YES_NO,
    categories: seen('BAR,NIT'),
  },
  {
    group: 'amenities',
    key: 'latinx_owned',
    label: 'Latinx-owned',
    type: YES_NO,
    categories: seen('BAR,HAI,SHO,ACT'),
  },
  {
    group: 'amenities',
    key: 'lgbtq_owned',
    label: 'LGBTQ-owned',
    type: YES_NO,
    categories: seen('BAR,HAI,NIT'),
  },
  {
    group: 'amenities',
    key: 'veteran_owned',
    label: 'Veteran-owned',
    type: YES_NO,
    categories: seen('BAR,AUT,SHO,HOM,EVT'),
  },
  {
    group: 'amenities',
    key: 'women_owned',
    label: 'Women-owned',
    type: YES_NO,
    categories: seen('BAR,HAI,NAI,RES,NIT,COF,SHO,HEA,SPA,EVT'),
  },

  /* ---------------------------------------------- amenities: eco-friendly */
  {
    group: 'amenities',
    key: 'bring_your_own_container',
    label: 'Bring your own container allowed',
    type: YES_NO,
    categories: seen('RES,COF,GRO'),
  },
  {
    group: 'amenities',
    key: 'compostable_containers',
    label: 'Compostable containers available',
    type: YES_NO,
    categories: seen('RES,COF,GRO,ACT'),
  },
  {
    group: 'amenities',
    key: 'plastic_free_packaging',
    label: 'Plastic-free packaging',
    type: YES_NO,
    categories: seen('RES,COF,SHO'),
  },
  {
    group: 'amenities',
    key: 'reusable_tableware',
    label: 'Provides reusable tableware',
    type: YES_NO,
    categories: seen('RES,NIT,COF'),
  },
  {
    group: 'amenities',
    key: 'ev_charging_station',
    label: 'EV charging station available',
    type: YES_NO,
    categories: seen('HAI,ACT'),
  },

  /* ------------------------------------------ amenities: Yelp "Amenities" */
  {
    group: 'amenities',
    key: 'at_home_services',
    label: 'At-home services',
    type: YES_NO,
    categories: seen('AUT'),
  },
  {
    group: 'amenities',
    key: 'financing',
    label: 'Financing',
    type: YES_NO,
    categories: seen('TIR,AUT'),
  },
  {
    group: 'amenities',
    key: 'service_observation_window',
    label: 'Service observation window',
    type: YES_NO,
    categories: seen('TIR,AUT'),
  },
  {
    group: 'amenities',
    key: 'shop_products_online',
    label: 'Shop products online',
    type: YES_NO,
    categories: seen('TIR'),
  },
  {
    group: 'amenities',
    key: 'waiting_rooms',
    label: 'Waiting rooms',
    type: YES_NO,
    categories: seen('TIR,AUT'),
  },

  /* ------------------------------------------------------------ services */
  ...SERVICE_ATTRIBUTES,
  {
    group: 'services',
    key: 'hair_specializes_in',
    label: 'Specializes in',
    type: 'multi_select',
    options: [
      ['africanamerican', 'African-American hair'],
      ['asian', 'Asian hair'],
      ['curly', 'Curly hair'],
      ['perms', 'Perms'],
      ['extensions', 'Extensions'],
      ['straightperms', 'Straight perms'],
      ['coloring', 'Coloring'],
      ['kids', "Kids' hair"],
    ],
    categories: ['beauty-spas/hair'],
  },

  /* ----------------------------------------------------- payment methods */
  {
    group: 'payment_methods',
    key: 'accepts_credit_cards',
    label: 'Accepts credit cards',
    type: YES_NO,
    categories: seen('BAR,HAI,NAI,RES,NIT,COF,TIR,AUT,GRO,SHO,HOM,ACT,HOT,HEA,SPA,EVT'),
  },
  {
    group: 'payment_methods',
    key: 'accepts_cash',
    label: 'Accepts cash',
    type: YES_NO,
    categories: seen('BAR,HAI,NAI,RES,AUT,SHO,HOM,SPA,EVT'),
  },
  {
    group: 'payment_methods',
    key: 'accepts_apple_pay',
    label: 'Accepts Apple Pay',
    type: YES_NO,
    categories: seen('BAR,HAI,NAI,RES,NIT,COF,GRO,SHO,ACT,HOT,SPA,EVT'),
  },
  {
    group: 'payment_methods',
    key: 'accepts_android_pay',
    label: 'Accepts Android Pay',
    type: YES_NO,
    categories: seen('BAR,HAI,NAI,RES,NIT,COF,GRO,SHO,ACT,HOT,SPA,EVT'),
  },
  {
    group: 'payment_methods',
    key: 'accepts_cash_app',
    label: 'Accepts Cash App',
    type: YES_NO,
    categories: seen('BAR,HAI,AUT,SHO,HOM,HEA,SPA,EVT'),
  },
  {
    group: 'payment_methods',
    key: 'accepts_paypal',
    label: 'Accepts PayPal',
    type: YES_NO,
    categories: seen('BAR,HAI,NAI,AUT,SHO,HOM,HEA,SPA,EVT'),
  },
  {
    group: 'payment_methods',
    key: 'accepts_venmo',
    label: 'Accepts Venmo',
    type: YES_NO,
    categories: seen('BAR,HAI,NAI,AUT,SHO,HOM,HEA,SPA,EVT'),
  },
  {
    group: 'payment_methods',
    key: 'accepts_zelle',
    label: 'Accepts Zelle',
    type: YES_NO,
    categories: seen('BAR,HAI,NAI,AUT,SHO,HOM,HEA,SPA,EVT'),
  },
  {
    group: 'payment_methods',
    key: 'accepts_cryptocurrency',
    label: 'Accepts cryptocurrency',
    type: YES_NO,
    categories: seen('BAR,HAI,NAI,NIT,COF,GRO,SHO,HOM,ACT,HOT,SPA,EVT'),
  },
  {
    group: 'payment_methods',
    key: 'accepts_insurance',
    label: 'Accepts insurance',
    type: YES_NO,
    categories: seen('HEA,SPA'),
  },

  /* -------------------------------------------------------- accessibility */
  {
    group: 'accessibility',
    key: 'wheelchair_accessible',
    label: 'Wheelchair accessible',
    type: YES_NO,
    filter: TOGGLE,
    categories: seen('BAR,HAI,NAI,RES,NIT,COF,GRO,SHO,ACT,HOT,SPA'),
  },
  {
    group: 'accessibility',
    key: 'accessible_parking',
    label: 'Accessible parking near entrance',
    type: YES_NO,
    categories: seen('BAR,HAI,NAI,RES,NIT,COF,TIR,AUT,GRO,SHO,ACT,HOT,HEA,SPA,EVT'),
  },
  {
    group: 'accessibility',
    key: 'ada_compliant_entrance',
    label: 'ADA-compliant main entrance',
    type: YES_NO,
    categories: seen('BAR,HAI,NAI,RES,NIT,COF,TIR,AUT,GRO,SHO,ACT,HOT,HEA,SPA,EVT'),
  },
  {
    group: 'accessibility',
    key: 'ada_compliant_restroom',
    label: 'ADA-compliant restroom',
    type: YES_NO,
    categories: seen('BAR,HAI,NAI,RES,NIT,COF,TIR,AUT,GRO,ACT,HOT,HEA,SPA,EVT'),
  },
  {
    group: 'accessibility',
    key: 'no_steps_or_stairs',
    label: 'No steps or stairs',
    type: YES_NO,
    categories: seen('BAR,HAI,NAI,RES,NIT,COF,TIR,AUT,GRO,SHO,ACT,HOT,HEA,SPA,EVT'),
  },
  {
    group: 'accessibility',
    key: 'asl_proficient',
    label: 'ASL proficient',
    type: YES_NO,
    categories: seen('BAR,HAI,NAI,RES,TIR,AUT,SHO,HOM,ACT,HEA,SPA,EVT'),
  },
  {
    group: 'accessibility',
    key: 'closed_captioning_on_tvs',
    label: 'Closed captioning on TVs',
    type: YES_NO,
    categories: seen('RES,NIT,COF,GRO,ACT'),
  },
  {
    group: 'accessibility',
    key: 'braille_menus',
    label: 'Braille menus available',
    type: YES_NO,
    categories: seen('RES,ACT'),
  },
  {
    group: 'accessibility',
    key: 'qr_code_menus',
    label: 'QR code menus available',
    type: YES_NO,
    categories: seen('RES,NIT,COF,ACT'),
  },

  /* -------------------------------------------------------------- parking */
  {
    group: 'parking',
    key: 'parking',
    label: 'Parking',
    type: 'multi_select',
    options: [
      ['street', 'Street parking'],
      ['lot', 'Private lot parking'],
      ['garage', 'Garage parking'],
      ['valet', 'Valet parking'],
      ['validated', 'Validated parking'],
    ],
    filter: CHECKBOXES,
    categories: seen('BAR,HAI,NAI,RES,NIT,COF,GRO,SHO,ACT,SPA'),
  },
  {
    group: 'parking',
    key: 'bike_parking',
    label: 'Bike parking',
    type: YES_NO,
    categories: seen('BAR,HAI,NAI,RES,NIT,COF,GRO,SHO,ACT,SPA'),
  },

  /* ----------------------------------------------------------------- wifi */
  {
    group: 'wifi',
    key: 'wifi',
    label: 'Wi-Fi',
    type: 'single_select',
    options: [
      ['free', 'Free Wi-Fi'],
      ['paid', 'Paid Wi-Fi'],
      ['no', 'No Wi-Fi'],
    ],
    filter: CHECKBOXES,
    categories: seen('BAR,HAI,NAI,RES,NIT,COF,TIR,AUT,ACT,HOT,HEA,SPA,EVT'),
  },

  /* ----------------------------------------------------------------- pets */
  {
    group: 'pets',
    key: 'dogs_allowed',
    label: 'Dogs allowed',
    type: YES_NO,
    filter: TOGGLE,
    categories: seen('RES,NIT,COF,GRO,SHO,ACT,HOT'),
  },

  /* -------------------------------------------------------------- tipping */
  {
    group: 'tipping',
    key: 'tips',
    label: 'Tipping',
    type: 'single_select',
    options: [
      ['tipping_optional', 'Tipping optional'],
      ['no_tipping', '"No tipping" policy'],
      ['tip_included', 'Tip automatically included'],
    ],
    categories: seen('BAR,HAI,NAI,RES,NIT,COF,GRO,ACT,SPA'),
  },
  {
    group: 'tipping',
    key: 'large_parties_gratuity',
    label: 'Tipping for large parties',
    type: 'single_select',
    options: [
      ['tipping_optional', 'Tipping optional for large parties'],
      ['tip_included', 'Tip auto included for large parties'],
      ['no_tipping', '"No tipping" policy for large parties'],
    ],
    categories: seen('RES,NIT,COF,GRO,HOT,EVT'),
  },

  /* ------------------------------------------------------------- ambience */
  {
    group: 'ambience',
    key: 'ambience',
    label: 'Ambience',
    type: 'multi_select',
    options: [
      ['casual', 'Casual'],
      ['trendy', 'Trendy'],
      ['intimate', 'Intimate'],
      ['romantic', 'Romantic'],
      ['classy', 'Classy'],
      ['upscale', 'Upscale'],
      ['hipster', 'Hipster'],
      ['divey', 'Divey'],
      ['touristy', 'Touristy'],
    ],
    categories: seen('RES,NIT,ACT'),
  },
  {
    group: 'ambience',
    key: 'noise_level',
    label: 'Noise level',
    type: 'single_select',
    options: [
      ['quiet', 'Quiet'],
      ['average', 'Moderate noise'],
      ['loud', 'Loud'],
      ['very_loud', 'Very loud'],
    ],
    categories: seen('BAR,HAI,NAI,RES,NIT,COF,GRO,ACT,SPA'),
  },
  {
    group: 'ambience',
    key: 'attire',
    label: 'Attire',
    type: 'single_select',
    options: [
      ['casual', 'Casual dress'],
      ['dressy', 'Dressy'],
      ['formal', 'Formal'],
    ],
    categories: seen('RES,NIT'),
  },
  {
    group: 'ambience',
    key: 'music',
    label: 'Music',
    type: 'multi_select',
    options: [
      ['live', 'Live music'],
      ['dj', 'DJ'],
      ['jukebox', 'Jukebox'],
      ['karaoke', 'Karaoke'],
      ['background_music', 'Background music'],
      ['video', 'Video'],
      ['no_music', 'No music'],
    ],
    categories: seen('ACT,RES,NIT'),
  },
  {
    group: 'ambience',
    key: 'best_nights',
    label: 'Best nights',
    type: 'multi_select',
    options: [
      ['monday', 'Monday'],
      ['tuesday', 'Tuesday'],
      ['wednesday', 'Wednesday'],
      ['thursday', 'Thursday'],
      ['friday', 'Friday'],
      ['saturday', 'Saturday'],
      ['sunday', 'Sunday'],
    ],
    categories: seen('NIT'),
  },
  {
    group: 'ambience',
    key: 'smoking',
    label: 'Smoking',
    type: 'single_select',
    options: [
      ['outdoor', 'Smoking outside only'],
      ['yes', 'Yes'],
      ['no', 'No'],
    ],
    categories: seen('NIT,ACT'),
  },
  {
    group: 'ambience',
    key: 'ages_allowed',
    label: 'Ages allowed',
    type: 'single_select',
    options: [
      ['allages', 'All ages'],
      ['18plus', '18+'],
      ['21plus', '21+'],
    ],
    categories: seen('NIT'),
  },

  /* ------------------------------------- dietary options (Yelp's Amenities) */
  // Filed under `amenities`, not the `dietary` family: Yelp shows them in its
  // "Amenities" section, and `dietary` is the menu's dish-mark vocabulary
  // (q885, `dietaryMarksOf`) — "Vegan options" is not a mark a dish carries.
  {
    group: 'amenities',
    key: 'vegan_options',
    label: 'Vegan options',
    type: YES_NO,
    categories: seen('RES,NIT,COF,ACT'),
  },
  {
    group: 'amenities',
    key: 'vegetarian_options',
    label: 'Vegetarian options',
    type: 'single_select',
    options: [
      ['limited', 'Limited vegetarian options'],
      ['many', 'Many vegetarian options'],
    ],
    categories: seen('RES,NIT'),
  },
  {
    group: 'amenities',
    key: 'gluten_free_options',
    label: 'Gluten-free options',
    type: YES_NO,
    categories: seen('COF'),
  },
  {
    group: 'amenities',
    key: 'pescatarian_options',
    label: 'Pescatarian options',
    type: YES_NO,
    categories: seen('RES'),
  },
  {
    group: 'amenities',
    key: 'dietary_restrictions',
    label: 'Dietary restrictions',
    type: 'multi_select',
    options: [
      ['dairy_free', 'Dairy-free'],
      ['gluten_free', 'Gluten-free'],
      ['vegan', 'Vegan'],
      ['kosher', 'Kosher'],
      ['halal', 'Halal'],
      ['soy_free', 'Soy-free'],
      ['vegetarian', 'Vegetarian'],
    ],
    categories: seen('RES'),
  },
];

/** The filters `TAX-3` maps (feature map §5's business list), in panel order. */
const FILTER_ORDER = [
  'reservations',
  'waitlist',
  'raq',
  'delivery',
  'takeout',
  'wheelchair_accessible',
  'outdoor_seating',
  'happy_hour_specials',
  'dogs_allowed',
  'wifi',
  'parking',
  'good_for_kids',
] as const;

/** How many attributes the seed writes — used in the `db:seed` log line. */
export const YELP_ATTRIBUTE_COUNT = YELP_ATTRIBUTE_SEED.length;

/** `root` or `root/leaf` → the two slugs the category lookup joins on. */
function splitCategory(category: string): { root: string; leaf: string } {
  const slash = category.indexOf('/');
  return slash === -1
    ? { root: category, leaf: '' }
    : { root: category.slice(0, slash), leaf: category.slice(slash + 1) };
}

function filterMappingOf(attribute: YelpSeedAttribute): string | null {
  if (attribute.filter === undefined) return null;
  const position = (FILTER_ORDER as readonly string[]).indexOf(attribute.key);
  return JSON.stringify({
    field: attribute.key,
    kind: attribute.filter.kind,
    control: attribute.filter.control,
    position: position === -1 ? FILTER_ORDER.length : position,
  });
}

/**
 * Insert the seed, leaving every existing row alone — see the header.
 *
 * Four statements: the attributes (returning which this run created), then,
 * for those only, their options, their `category_attributes` rows and their
 * families' `category_attribute_groups` links. Categories are looked up in the
 * **business** tree by root slug and, for a leaf, by its slug under that root;
 * a category that is not there is simply not linked.
 */
export async function insertYelpAttributeDefaults(executor: ParameterisedQuery): Promise<void> {
  const created = (await executor.query(
    `INSERT INTO attributes (group_id, key, label, type, filter_mapping_json, position, status)
     SELECT g.id, s.key, s.label, s.type, s.filter::jsonb, s.position, 'active'
       FROM jsonb_to_recordset($1::jsonb)
            AS s(group_key text, key text, label text, type text, filter text, position int)
       JOIN attribute_groups g ON g.key = s.group_key
     ON CONFLICT (key) DO NOTHING
     RETURNING key`,
    [
      JSON.stringify(
        YELP_ATTRIBUTE_SEED.map((attribute, index) => ({
          group_key: attribute.group,
          key: attribute.key,
          label: attribute.label,
          type: attribute.type,
          filter: filterMappingOf(attribute),
          position: index,
        })),
      ),
    ],
  )) as readonly { key: string }[];

  const createdKeys = new Set(created.map((row) => row.key));
  const fresh = YELP_ATTRIBUTE_SEED.filter((attribute) => createdKeys.has(attribute.key));
  if (fresh.length === 0) return;

  await executor.query(
    `INSERT INTO attribute_options (attribute_id, key, label, position, status)
     SELECT a.id, o.key, o.label, o.position, 'active'
       FROM jsonb_to_recordset($1::jsonb)
            AS o(attribute_key text, key text, label text, position int)
       JOIN attributes a ON a.key = o.attribute_key
                        AND a.type IN ('single_select', 'multi_select')
     ON CONFLICT (attribute_id, key) DO NOTHING`,
    [
      JSON.stringify(
        fresh.flatMap((attribute) =>
          (attribute.options ?? []).map(([key, label], position) => ({
            attribute_key: attribute.key,
            key,
            label,
            position,
          })),
        ),
      ),
    ],
  );

  const links = fresh.flatMap((attribute) =>
    attribute.categories.map((category) => ({
      attribute_key: attribute.key,
      group_key: attribute.group,
      ...splitCategory(category),
    })),
  );

  // The category, found in the business tree: the root itself when no leaf is
  // named, else the leaf of that slug under it. An inner join, so a missing
  // root or leaf drops the row instead of failing the statement.
  const resolved = `
    SELECT l.attribute_key, l.group_key, c.id AS category_id
      FROM jsonb_to_recordset($1::jsonb)
           AS l(attribute_key text, group_key text, root text, leaf text)
      JOIN categories root
        ON root.kind = 'business' AND root.parent_id IS NULL AND root.slug = l.root
      JOIN categories c
        ON (l.leaf = '' AND c.id = root.id)
        OR (l.leaf <> '' AND c.parent_id = root.id AND c.slug = l.leaf)`;

  await executor.query(
    `INSERT INTO category_attributes (category_id, attribute_id)
     SELECT r.category_id, a.id
       FROM (${resolved}) r
       JOIN attributes a ON a.key = r.attribute_key
     ON CONFLICT DO NOTHING`,
    [JSON.stringify(links)],
  );

  await executor.query(
    `INSERT INTO category_attribute_groups (category_id, group_id, position)
     SELECT DISTINCT r.category_id, g.id, g.position
       FROM (${resolved}) r
       JOIN attribute_groups g ON g.key = r.group_key
     ON CONFLICT DO NOTHING`,
    [JSON.stringify(links)],
  );
}
