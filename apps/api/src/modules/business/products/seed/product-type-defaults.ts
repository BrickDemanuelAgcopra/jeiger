/**
 * The product types and their specification fields, as read on Lazada's PH
 * product pages — TASK-292 (`BIZ-12` A, PDD §8.15, PRD §12 q1500).
 *
 * Each type is one Lazada product leaf from `docs/research/product-details-by-
 * category.md` §6 ("Specifications of …"), with the fields that page showed;
 * §5 adds the ones a leaf's own examples call for (a lechon's serving size and
 * days ahead, a tire's size parts, which Lazada folds into the title). A field
 * is `required` only where the value is structural — a tire's width, aspect
 * ratio and rim, a phone's brand and storage — because a required field blocks
 * publishing.
 *
 * Each type is linked to the Yelp **product** categories (TASK-273 tree) it is
 * sold under, as `[root, kind]`; a `null` kind links the root, which covers
 * every kind beneath it. A slug that is not in the tree links nothing.
 *
 * One function with two callers, as `insertAttributeGroupDefaults` has: the
 * migration that creates the tables, and `pnpm db:seed`. `ON CONFLICT DO
 * NOTHING` throughout, so an administrator's relabelling survives a re-run.
 */

import type { ProductSpecInput, ProductTypeKind } from '@jeiger/contracts';

import type { ParameterisedQuery } from '../../../config/seed/config-defaults.js';

interface SeedField {
  readonly key: string;
  readonly label: string;
  readonly input: ProductSpecInput;
  readonly units?: readonly string[];
  readonly options?: readonly (readonly [key: string, label: string])[];
  readonly allowCustom?: boolean;
  readonly required?: boolean;
}

interface SeedType {
  readonly key: string;
  readonly label: string;
  readonly path: string | null;
  readonly kind: ProductTypeKind;
  readonly suggestedAxes: readonly string[];
  readonly categories: readonly (readonly [root: string, kind: string | null])[];
  readonly fields: readonly SeedField[];
}

const CONDITION: SeedField = {
  key: 'condition',
  label: 'Condition',
  input: 'single_select',
  options: [
    ['new', 'New'],
    ['used', 'Used'],
    ['refurbished', 'Refurbished'],
  ],
};

const BRAND: SeedField = { key: 'brand', label: 'Brand', input: 'text' };

const SCENT: SeedField = {
  key: 'scent',
  label: 'Scent',
  input: 'single_select',
  allowCustom: true,
  options: [
    ['unscented', 'Unscented'],
    ['floral', 'Floral'],
    ['fruity', 'Fruity'],
    ['fresh', 'Fresh'],
    ['herbal', 'Herbal'],
  ],
};

const STORAGE_TYPE: SeedField = {
  key: 'storage_type',
  label: 'Storage type',
  input: 'single_select',
  options: [
    ['cupboard', 'Cupboard'],
    ['chilled', 'Chilled'],
    ['frozen', 'Frozen'],
  ],
};

export const PRODUCT_TYPE_SEED: readonly SeedType[] = [
  {
    key: 'canned_fish_seafood',
    label: 'Canned Fish & Seafood',
    path: 'Groceries › Food Staples › Canned Food › Canned Fish & Seafood',
    kind: 'goods',
    suggestedAxes: [],
    categories: [
      ['food-drink', 'grocery'],
      ['food-drink', 'convenience'],
      ['food-drink', 'seafoodmarkets'],
      ['food-drink', 'intlgrocery'],
      ['food-drink', 'importedfood'],
      ['shopping', 'wholesale-stores'],
      ['shopping', 'deptstores'],
    ],
    fields: [
      BRAND,
      {
        key: 'seafood_variety',
        label: 'Seafood variety',
        input: 'single_select',
        allowCustom: true,
        options: [
          ['sardines', 'Sardines'],
          ['tuna', 'Tuna'],
          ['mackerel', 'Mackerel'],
          ['salmon', 'Salmon'],
          ['bangus', 'Bangus (milkfish)'],
          ['squid', 'Squid'],
          ['anchovies', 'Anchovies'],
          ['crab', 'Crab'],
        ],
      },
      { key: 'net_weight', label: 'Net weight', input: 'quantity', units: ['g', 'kg'] },
      {
        key: 'packaging_type',
        label: 'Packaging type',
        input: 'single_select',
        allowCustom: true,
        options: [
          ['can', 'Can'],
          ['pouch', 'Pouch'],
          ['jar', 'Jar'],
          ['bottle', 'Bottle'],
        ],
      },
      STORAGE_TYPE,
      {
        key: 'pack_type',
        label: 'Pack type',
        input: 'single_select',
        options: [
          ['single', 'Single'],
          ['multipack', 'Multipack'],
          ['bundle', 'Bundle'],
        ],
      },
      {
        key: 'dietary_claims',
        label: 'Dietary claims & certifications',
        input: 'multi_select',
        options: [
          ['halal', 'Halal'],
          ['organic', 'Organic'],
          ['no_msg', 'No MSG'],
          ['low_sodium', 'Low sodium'],
          ['no_preservatives', 'No preservatives'],
        ],
      },
      { key: 'expiry_date', label: 'Expiry date', input: 'date' },
      { key: 'whats_in_the_box', label: "What's in the box", input: 'text' },
    ],
  },
  {
    key: 'fresh_fruit',
    label: 'Fresh Fruit',
    path: 'Groceries › Fruit & Vegetables › Fresh Fruit',
    kind: 'goods',
    suggestedAxes: [],
    categories: [
      ['food-drink', 'markets'],
      ['food-drink', 'farmersmarket'],
      ['food-drink', 'grocery'],
      ['food-drink', 'organic-stores'],
    ],
    fields: [
      {
        key: 'fruit_variety',
        label: 'Fruit variety',
        input: 'single_select',
        allowCustom: true,
        options: [
          ['cavendish', 'Cavendish banana'],
          ['lakatan', 'Lakatan banana'],
          ['latundan', 'Latundan banana'],
          ['saba', 'Saba banana'],
          ['carabao_mango', 'Carabao mango'],
          ['indian_mango', 'Indian mango'],
          ['pineapple', 'Pineapple'],
          ['papaya', 'Papaya'],
        ],
      },
      {
        key: 'ripeness',
        label: 'Ripeness',
        input: 'single_select',
        options: [
          ['unripe', 'Unripe'],
          ['semi_ripe', 'Semi-ripe'],
          ['ripe', 'Ripe'],
        ],
      },
      {
        key: 'cut_type',
        label: 'Fruit cut type',
        input: 'single_select',
        options: [
          ['whole', 'Whole'],
          ['sliced', 'Sliced'],
          ['peeled', 'Peeled'],
          ['cubed', 'Cubed'],
        ],
      },
      {
        key: 'farming_method',
        label: 'Farming method',
        input: 'single_select',
        options: [
          ['conventional', 'Conventional'],
          ['natural', 'Natural farming'],
          ['organic', 'Organic'],
        ],
      },
      { key: 'origin', label: 'Origin', input: 'text' },
    ],
  },
  {
    key: 'fresh_meat',
    label: 'Fresh Meat',
    path: 'Groceries › Meat & Seafood › Fresh Meat',
    kind: 'goods',
    suggestedAxes: ['Size'],
    categories: [
      ['food-drink', 'butcher'],
      ['food-drink', 'meats'],
      ['food-drink', 'grocery'],
      ['food-drink', 'farmersmarket'],
    ],
    fields: [
      BRAND,
      {
        key: 'meat_type',
        label: 'Meat',
        input: 'single_select',
        allowCustom: true,
        options: [
          ['pork', 'Pork'],
          ['beef', 'Beef'],
          ['chicken', 'Chicken'],
          ['goat', 'Goat'],
        ],
      },
      {
        key: 'cut_type',
        label: 'Cut type',
        input: 'single_select',
        allowCustom: true,
        options: [
          ['whole_lechon', 'Whole lechon'],
          ['belly', 'Belly (liempo)'],
          ['shoulder', 'Shoulder (kasim)'],
          ['leg', 'Leg (pigue)'],
          ['ribs', 'Ribs'],
          ['chops', 'Chops'],
          ['ground', 'Ground'],
          ['whole', 'Whole'],
        ],
      },
      {
        key: 'packaging_type',
        label: 'Packaging type',
        input: 'single_select',
        allowCustom: true,
        options: [
          ['plastic_wrap', 'Plastic wrap'],
          ['vacuum_packed', 'Vacuum packed'],
          ['tray', 'Tray'],
        ],
      },
      { key: 'weight', label: 'Weight', input: 'quantity', units: ['kg', 'g'] },
      STORAGE_TYPE,
    ],
  },
  {
    key: 'prepared_food',
    label: 'Prepared Food',
    path: null,
    kind: 'goods',
    suggestedAxes: ['Size'],
    categories: [
      ['restaurants', null],
      ['food-drink', 'restaurants'],
      ['food-drink', 'foodtrucks'],
      ['food-drink', 'smokehouse'],
      ['food-drink', 'streetvendors'],
      ['food-drink', 'fooddeliveryservices'],
      ['events-venues', 'catering'],
    ],
    fields: [
      {
        key: 'dish',
        label: 'Dish',
        input: 'single_select',
        allowCustom: true,
        options: [
          ['lechon', 'Lechon'],
          ['lechon_belly', 'Lechon belly'],
          ['lechon_manok', 'Lechon manok'],
        ],
      },
      { key: 'serving_size', label: 'Serving size', input: 'quantity', units: ['kg', 'g', 'pax'] },
      { key: 'made_to_order', label: 'Made to order', input: 'boolean' },
      { key: 'days_ahead', label: 'Order days ahead', input: 'number' },
      {
        key: 'fulfilment',
        label: 'Pickup or delivery',
        input: 'multi_select',
        options: [
          ['pickup', 'Pickup'],
          ['delivery', 'Delivery'],
        ],
      },
    ],
  },
  {
    key: 'passenger_car_tires',
    label: 'Passenger Car Tires',
    path: 'Automotive › Cars › Tires & Wheels › Tires › Passenger Car',
    kind: 'goods',
    suggestedAxes: ['Tire Size'],
    categories: [
      ['automotive', 'tires'],
      ['automotive', 'autopartssupplies'],
    ],
    fields: [
      BRAND,
      { key: 'tire_model', label: 'Tire model', input: 'text' },
      { key: 'tire_width', label: 'Tire width (mm)', input: 'number', required: true },
      { key: 'aspect_ratio', label: 'Aspect ratio', input: 'number', required: true },
      {
        key: 'rim_diameter',
        label: 'Rim diameter',
        input: 'quantity',
        units: ['in'],
        required: true,
      },
      { key: 'load_index', label: 'Load index', input: 'number' },
      {
        key: 'speed_rating',
        label: 'Speed rating',
        input: 'single_select',
        options: [
          ['q', 'Q (160 km/h)'],
          ['r', 'R (170 km/h)'],
          ['s', 'S (180 km/h)'],
          ['t', 'T (190 km/h)'],
          ['h', 'H (210 km/h)'],
          ['v', 'V (240 km/h)'],
          ['w', 'W (270 km/h)'],
          ['y', 'Y (300 km/h)'],
        ],
      },
      {
        key: 'season',
        label: 'Season',
        input: 'single_select',
        options: [
          ['all_season', 'All-season'],
          ['summer', 'Summer'],
          ['winter', 'Winter'],
        ],
      },
      CONDITION,
    ],
  },
  {
    key: 'dresses',
    label: 'Dresses',
    path: "Women's Clothing › Dresses",
    kind: 'goods',
    suggestedAxes: ['Color Family', 'Size'],
    categories: [
      ['fashion-accessories', 'womenscloth'],
      ['fashion-accessories', 'formalwear'],
      ['fashion-accessories', 'plus-size-fashion'],
      ['fashion-accessories', 'maternity'],
      ['fashion-accessories', 'vintage-clothing'],
      ['fashion-accessories', 'clothingrental'],
      ['fashion-accessories', 'deptstores'],
      ['shopping', 'deptstores'],
    ],
    fields: [
      {
        key: 'dress_length',
        label: 'Dress length',
        input: 'single_select',
        options: [
          ['mini', 'Mini'],
          ['knee_length', 'Knee length'],
          ['midi', 'Midi'],
          ['maxi', 'Maxi'],
        ],
      },
      {
        key: 'dress_type',
        label: 'Dress type',
        input: 'single_select',
        allowCustom: true,
        options: [
          ['a_line', 'A-line'],
          ['bodycon', 'Bodycon'],
          ['shift', 'Shift'],
          ['wrap', 'Wrap'],
          ['shirt', 'Shirt dress'],
          ['slip', 'Slip'],
          ['sundress', 'Sundress'],
          ['ball_gown', 'Ball gown'],
        ],
      },
      {
        key: 'sleeves_length',
        label: 'Sleeves length',
        input: 'single_select',
        options: [
          ['sleeveless', 'Sleeveless'],
          ['short', 'Short sleeve'],
          ['three_quarter', 'Three-quarter sleeve'],
          ['long', 'Long sleeve'],
        ],
      },
      {
        key: 'neckline',
        label: 'Neckline',
        input: 'single_select',
        allowCustom: true,
        options: [
          ['round', 'Round neck'],
          ['v_neck', 'V-neck'],
          ['square', 'Square neck'],
          ['halter', 'Halter'],
          ['off_shoulder', 'Off-shoulder'],
          ['collared', 'Collared'],
          ['sweetheart', 'Sweetheart'],
        ],
      },
      {
        key: 'clothing_material',
        label: 'Clothing material',
        input: 'multi_select',
        allowCustom: true,
        options: [
          ['cotton', 'Cotton'],
          ['linen', 'Linen'],
          ['polyester', 'Polyester'],
          ['rayon', 'Rayon'],
          ['silk', 'Silk'],
          ['chiffon', 'Chiffon'],
          ['denim', 'Denim'],
          ['spandex', 'Spandex'],
        ],
      },
      {
        key: 'pattern',
        label: 'Pattern',
        input: 'single_select',
        allowCustom: true,
        options: [
          ['solid', 'Solid'],
          ['floral', 'Floral'],
          ['striped', 'Striped'],
          ['polka_dot', 'Polka dot'],
          ['plaid', 'Plaid'],
          ['printed', 'Printed'],
        ],
      },
      {
        key: 'occasion',
        label: 'Occasion',
        input: 'multi_select',
        options: [
          ['casual', 'Casual'],
          ['party', 'Party'],
          ['office', 'Office'],
          ['beach', 'Beach'],
          ['formal', 'Formal'],
          ['wedding', 'Wedding'],
        ],
      },
      {
        key: 'fit_type',
        label: 'Fit type',
        input: 'single_select',
        options: [
          ['regular', 'Regular'],
          ['slim', 'Slim'],
          ['loose', 'Loose'],
          ['oversized', 'Oversized'],
        ],
      },
      {
        key: 'condition',
        label: 'Condition',
        input: 'single_select',
        options: [
          ['new', 'New'],
          ['used', 'Used'],
        ],
      },
    ],
  },
  {
    key: 'smartphones',
    label: 'Smartphones',
    path: 'Mobiles & Tablets › Smartphones',
    kind: 'goods',
    suggestedAxes: ['Color Family', 'Storage Capacity'],
    categories: [
      ['shopping', 'mobilephones'],
      ['shopping', 'electronics'],
      ['shopping', 'deptstores'],
    ],
    fields: [
      {
        key: 'brand',
        label: 'Brand',
        input: 'single_select',
        allowCustom: true,
        required: true,
        options: [
          ['apple', 'Apple'],
          ['samsung', 'Samsung'],
          ['xiaomi', 'Xiaomi'],
          ['oppo', 'OPPO'],
          ['vivo', 'vivo'],
          ['realme', 'realme'],
          ['huawei', 'Huawei'],
          ['infinix', 'Infinix'],
          ['tecno', 'TECNO'],
        ],
      },
      { key: 'model', label: 'Model', input: 'text' },
      {
        key: 'storage',
        label: 'Storage capacity',
        input: 'quantity',
        units: ['GB', 'TB'],
        required: true,
      },
      { key: 'ram', label: 'RAM', input: 'quantity', units: ['GB'] },
      { key: 'screen_size', label: 'Screen size', input: 'quantity', units: ['in'] },
      { key: 'battery_capacity', label: 'Battery capacity', input: 'quantity', units: ['mAh'] },
      { key: 'sim_slots', label: 'SIM slots', input: 'number' },
      {
        key: 'network',
        label: 'Network',
        input: 'single_select',
        options: [
          ['four_g', '4G LTE'],
          ['five_g', '5G'],
        ],
      },
      {
        key: 'operating_system',
        label: 'Operating system',
        input: 'single_select',
        allowCustom: true,
        options: [
          ['android', 'Android'],
          ['ios', 'iOS'],
          ['harmonyos', 'HarmonyOS'],
        ],
      },
      CONDITION,
      {
        key: 'warranty_type',
        label: 'Warranty type',
        input: 'single_select',
        options: [
          ['local_manufacturer', 'Local manufacturer warranty'],
          ['international_manufacturer', 'International manufacturer warranty'],
          ['local_supplier', 'Local supplier warranty'],
          ['none', 'No warranty'],
        ],
      },
      {
        key: 'warranty_period',
        label: 'Warranty period',
        input: 'quantity',
        units: ['months', 'years'],
      },
    ],
  },
  {
    key: 'hair_care',
    label: 'Hair Care',
    path: 'Beauty › Personal Care › Hair Care',
    kind: 'goods',
    suggestedAxes: ['Variant'],
    categories: [
      ['beauty-spas', 'cosmetics'],
      ['beauty-spas', 'hair'],
      ['shopping', 'cosmetics'],
      ['shopping', 'drugstores'],
      ['food-drink', 'grocery'],
      ['food-drink', 'convenience'],
    ],
    fields: [
      BRAND,
      {
        key: 'hair_types',
        label: 'Hair types',
        input: 'multi_select',
        options: [
          ['all', 'All hair types'],
          ['straight', 'Straight'],
          ['wavy', 'Wavy'],
          ['curly', 'Curly'],
          ['dry', 'Dry'],
          ['oily', 'Oily'],
          ['damaged', 'Damaged'],
          ['colour_treated', 'Colour-treated'],
        ],
      },
      SCENT,
      {
        key: 'hair_care_benefits',
        label: 'Hair care benefits',
        input: 'multi_select',
        options: [
          ['moisturising', 'Moisturising'],
          ['anti_dandruff', 'Anti-dandruff'],
          ['anti_frizz', 'Anti-frizz'],
          ['hair_fall_control', 'Hair fall control'],
          ['colour_protection', 'Colour protection'],
          ['volumising', 'Volumising'],
          ['smoothening', 'Smoothening'],
          ['repair', 'Repair'],
        ],
      },
      { key: 'volume', label: 'Volume', input: 'quantity', units: ['ml', 'l'] },
      {
        key: 'ingredient_preference',
        label: 'Ingredient preference',
        input: 'multi_select',
        options: [
          ['paraben_free', 'Paraben-free'],
          ['sulfate_free', 'Sulfate-free'],
          ['silicone_free', 'Silicone-free'],
          ['natural', 'Natural'],
          ['vegan', 'Vegan'],
          ['organic', 'Organic'],
        ],
      },
    ],
  },
  {
    key: 'bath_body',
    label: 'Bath & Body',
    path: 'Beauty › Bath & Body',
    kind: 'goods',
    suggestedAxes: [],
    categories: [
      ['beauty-spas', 'cosmetics'],
      ['beauty-spas', 'skincare'],
      ['shopping', 'cosmetics'],
      ['shopping', 'drugstores'],
      ['food-drink', 'grocery'],
      ['food-drink', 'convenience'],
    ],
    fields: [
      BRAND,
      {
        key: 'skin_type',
        label: 'Skin type',
        input: 'multi_select',
        options: [
          ['all', 'All skin types'],
          ['normal', 'Normal'],
          ['dry', 'Dry'],
          ['oily', 'Oily'],
          ['combination', 'Combination'],
          ['sensitive', 'Sensitive'],
        ],
      },
      { key: 'volume', label: 'Volume', input: 'quantity', units: ['ml', 'l', 'g'] },
      SCENT,
    ],
  },
  {
    key: 'barber_salon_services',
    label: 'Barber & Salon Services',
    path: 'Digital Goods › Beauty and Wellness › Salon',
    kind: 'service',
    suggestedAxes: [],
    categories: [
      ['beauty-spas', 'barbers'],
      ['beauty-spas', 'hair'],
      ['beauty-spas', 'hairstylists'],
      ['beauty-spas', 'menshair'],
      ['beauty-spas', 'kidshairsalons'],
      ['beauty-spas', 'blowoutservices'],
      ['beauty-spas', 'othersalons'],
      ['beauty-spas', 'nailtechnicians'],
      ['beauty-spas', 'spas'],
    ],
    fields: [
      {
        key: 'service_types',
        label: 'Type of service',
        input: 'multi_select',
        options: [
          ['haircut', 'Haircut'],
          ['beard_trim', 'Beard trim'],
          ['shave', 'Shave'],
          ['colour', 'Colour'],
          ['treatment', 'Treatment'],
          ['nails', 'Nails'],
          ['spa', 'Spa'],
        ],
      },
    ],
  },
];

/** How many types the seed writes — used in the `db:seed` log line. */
export const PRODUCT_TYPE_COUNT = PRODUCT_TYPE_SEED.length;

/**
 * Insert the seeded types, their fields and their category links, leaving every
 * existing row alone. Three statements, each a `jsonb_to_recordset` over the
 * whole seed, so a re-run is three no-ops.
 */
export async function insertProductTypeDefaults(executor: ParameterisedQuery): Promise<void> {
  await executor.query(
    `INSERT INTO product_types (key, label, path, kind, suggested_axes, status, position)
     SELECT s.key, s.label, s.path, s.kind,
            ARRAY(SELECT jsonb_array_elements_text(s.axes)), 'active', s.position
       FROM jsonb_to_recordset($1::jsonb)
            AS s(key text, label text, path text, kind text, axes jsonb, position int)
     ON CONFLICT (key) DO NOTHING`,
    [
      JSON.stringify(
        PRODUCT_TYPE_SEED.map((type, index) => ({
          key: type.key,
          label: type.label,
          path: type.path,
          kind: type.kind,
          axes: type.suggestedAxes,
          position: index,
        })),
      ),
    ],
  );

  await executor.query(
    `INSERT INTO product_spec_fields
            (product_type_id, key, label, input, units, options, allow_custom, required, position)
     SELECT t.id, f.key, f.label, f.input,
            ARRAY(SELECT jsonb_array_elements_text(f.units)), f.options,
            f.allow_custom, f.required, f.position
       FROM jsonb_to_recordset($1::jsonb)
            AS f(type_key text, key text, label text, input text, units jsonb, options jsonb,
                 allow_custom boolean, required boolean, position int)
       JOIN product_types t ON t.key = f.type_key
     ON CONFLICT (product_type_id, key) DO NOTHING`,
    [
      JSON.stringify(
        PRODUCT_TYPE_SEED.flatMap((type) =>
          type.fields.map((field, index) => ({
            type_key: type.key,
            key: field.key,
            label: field.label,
            input: field.input,
            units: field.units ?? [],
            options: (field.options ?? []).map(([key, label]) => ({ key, label })),
            allow_custom: field.allowCustom ?? false,
            required: field.required ?? false,
            position: index,
          })),
        ),
      ),
    ],
  );

  // A root link (`kind` null) is the root itself; a kind link is the kind of
  // that slug under that root. Product tree only — the business tree has the
  // same slugs, and a product is never filed there.
  await executor.query(
    `INSERT INTO product_type_categories (product_type_id, category_id)
     SELECT t.id, c.id
       FROM jsonb_to_recordset($1::jsonb) AS l(type_key text, root text, kind text)
       JOIN product_types t ON t.key = l.type_key
       JOIN categories r ON r.kind = 'product' AND r.parent_id IS NULL AND r.slug = l.root
       JOIN categories c ON c.kind = 'product'
                        AND ((l.kind IS NULL AND c.id = r.id)
                          OR (c.parent_id = r.id AND c.slug = l.kind))
     ON CONFLICT DO NOTHING`,
    [
      JSON.stringify(
        PRODUCT_TYPE_SEED.flatMap((type) =>
          type.categories.map(([root, kind]) => ({ type_key: type.key, root, kind })),
        ),
      ),
    ],
  );
}
