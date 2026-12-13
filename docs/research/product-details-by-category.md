# Product details by category: Yelp, Lazada, Shopee, Google (research 2026-12-12)

Owner, 2026-12-12: had JEIGER copied how Yelp captures each product's details per category (sardines,
lechon, car tires, dresses, bananas, mangoes, cellphones, hair care and toiletries, barber and salon
services), and how they are shown on web and phone? Then: "research Lazada, Shopee and Google Merchant
Center forms and draft the proposal" (PRD §12 q1500) and seed Yelp's amenities and services (q1499,
TASK-291).

Tags: **[V]** read on the platform's own page or docs; **[3P]** a third party or a mirror of the
platform's docs; **[inf]** inference. Every source was read on 2026-12-12.

## 1. JEIGER today

- **One product form for every category** (`apps/business/src/components/products/product-editor.tsx`):
  `name`, `description`, `price` + `currency`, `categoryId`, `tags`, `stockStatus`, `url`, photos.
- **`products` has no attributes, variants or units** (`1789001300000-CreateProductTables.ts`).
- **Only the stock words follow the category** (q1491): booking roots say Open / Fully booked; the rest
  say In stock / Out of stock.
- **Restaurant dishes are menus, not products** (q881): name, description, price, the taxonomy's
  `dietary` marks, popular, available, photos.
- **The attribute catalogue** (`attribute_groups → attributes → attribute_options`,
  `category_attribute_groups`) exists for **listings only**, and its 11 groups have no attributes (q1499).
- **What the pages show:**
  - Web product page: photos, shop, name, price or "Price on request", stock, rating, About
    (description), tags, reviews and comments.
  - Phone product page: name, price, description, stock and Featured. It has no gallery and no tags.

## 2. Yelp: nothing to copy at item level

- **No catalogue for retail products [V]:** an owner fills in categories (≤3), Services (checkboxes from
  a fixed list for each category), attributes ("category dependent"), Specialties (free text), hours and
  captioned photos.
  https://business.yelp.com/resources/articles/updating-your-business-information-on-yelp/
- **No menu editor for owners [V]:** full menus come from Grubhub or SinglePlatform; otherwise the owner
  gives a link and uploads dish photos with captions.
  https://biz.yelp.com/support-center/article/How-can-I-correct-my-Full-Menu
- **Popular Dishes and Popular Offerings are mined from reviews and photos**, not typed by the owner:
  [V] for Popular Dishes (https://engineeringblog.yelp.com/2019/10/discovering-popular-dishes-with-deep-learning.html);
  [3P] for Popular Offerings across more than 100 categories (TechCrunch, 2025-10-21).
- **A service has no price, duration or description [V].** Salon booking hands off to Vagaro [3P].
- **Request a Quote** is a questionnaire for each category, filled in by the customer [V]. JEIGER already
  has it (`service_questionnaires`).
- **Displayed as:** Menu, Popular Dishes, Services Offered, Amenities and More, About the Business,
  Photos, and Request a Quote / Reserve / Book.

What JEIGER can still take from Yelp is the business-level attributes and services (TASK-291), not
product fields.

## 3. Shopee and Lazada: attributes for each category, variants, PH permits

Sources:

- Shopee: v2 docs mirrored in `congminh1254/shopee-sdk` `src/schemas/product.ts` (doc comments word for
  word) [3P]; https://help.shopee.ph/portal/article/77276 [V].
- Lazada: legacy Seller Center API, https://lazada-sellercenter.readme.io/docs/createproduct [3P].
- open.shopee.com, open.lazada.com and community.lazada.com.ph could not be read without a browser
  session.

**Fields common to every product:**

- **Shopee:** `item_name`, `description`, `category_id`, `original_price`, `seller_stock`, `item_sku`,
  `weight` (kg), `dimension` (cm), `image` (1:1 or 3:4), one video, `brand`, `condition` (NEW/USED),
  `pre_order{days_to_ship}`, `wholesale` tiers, `gtin_code` ("00" = none), `size_chart_info`,
  `purchase_limit_info`.
- **Lazada:** `name`, `short_description` (highlights), `description`, `brand`, `model`, `warranty`,
  `warranty_type`, and per SKU `SellerSku`, price, `special_price` with dates, quantity, package
  dimensions and weight (all mandatory), `package_content` ("what's in the box"), and up to 8 images.

**Attributes differ for every leaf category, and the category's own list says which fields to ask:**

- **Shopee `get_attribute_tree`:**
  - Each attribute has `is_mandatory` and an `input_type`: single dropdown, single combo box (pick or
    type), free text, multi dropdown, multi combo box.
  - A value is validated as INT, STRING, FLOAT or DATE.
  - `format_type` QUANTITATIVE_WITH_UNIT is a number with a unit from `attribute_unit_list`.
  - Dates are DD/MM/YYYY or MM/YYYY.
  - `child_attribute_list` is revealed by a chosen value.
  - A typed value outside the list is sent as `value_id=0` with `original_value_name`.
- **Lazada `GetCategoryAttributes`:**
  - Each attribute has `isMandatory`, `isSaleProp` (a variant axis, always mandatory) and
    `attributeType` (`normal` per product, `sku` per variant).
  - Its `inputType` is text, richText, singleSelect, multiSelect, numeric, date or img.

**Variants:**

- **Shopee `tier_variation`:** at most 2 tiers ("color + size"), option images, and each combination
  (`model`) with its own price, SKU, stock, weight and GTIN.
- **Lazada:** each SKU is told apart by its sale props (`color_family`, `size`) and has its own price,
  stock, package and images.

**Philippine permits:**

- **Shopee `certification_info` [3P-mirror]:** "For PH product certification input. Required for some
  category and attribute option": `certification_no`, `permit_id`, `expiry_date` ("Required for PH"),
  proofs.
- **Shopee PH rules [V]:**
  - Food must be labelled with an expiry or use-by date.
  - Expired food is prohibited.
  - Telecom equipment not registered with the NTC is prohibited.
  - Used cosmetics are prohibited.
- **Lazada PH [3P]:** products not registered with the FDA are prohibited.

**Services:** neither platform lists a barber or salon service as a product. Shopee sells service
e-vouchers only as its own Digital Products. Lazada has a Digital Goods category [3P].

**Displayed as [inf]:** a "Specifications" or "Product Specifications" key/value block (category path,
brand, filled attributes), "What's in the box", the description, variant buttons with images, and a size
chart link.

**Gap:** the real attribute list for each leaf category (e.g. tire width, load index) was not read. It
needs open.shopee.com and open.lazada.com in a browser, or seller API credentials.

## 4. Google: unit pricing, apparel rules, a free-form spec table, services elsewhere

Sources:

- Spec: https://support.google.com/merchants/answer/7052112 [V]
- Unit pricing: https://support.google.com/merchants/answer/6324455 [V]
- Variants: https://support.google.com/merchants/answer/6324507 [V]
- Spec table: https://support.google.com/merchants/answer/9218260 [V]
- Unsupported content: https://support.google.com/merchants/answer/17233951 [V]
- Taxonomy: https://www.google.com/basepages/producttype/taxonomy-with-ids.en-US.txt [V]

**Required for every product:** id, title, description, link, image (≥500×500 px), availability
(`in_stock`, `out_of_stock`, `preorder` + `availability_date`, `backorder`), price, brand,
gtin/mpn/`identifier_exists`, and condition when the item is used or refurbished.

**Apparel:**

- `color`, `gender` and `age_group` are required in BR, FR, DE, JP, UK and US.
- `size` is required for clothing and shoes.
- `size_system` and `size_type` are optional.
- `material` and `pattern` are required when they tell variants apart.
- Variants share an `item_group_id`.

**Unit price:**

- `unit_pricing_measure` and `unit_pricing_base_measure` take mg, g, kg, oz, lb, ml, cl, l, floz, ct and
  so on, and are shown as "€15,92 / 100 ml".
- Recommended for food, drinks and fragrance; required in parts of the EU, the UK, AU and NZ.

**Spec table:** `product_detail` takes up to 100 `section:name:value` entries for verifiable specs,
e.g. "Specifications:Tire Size:205/55R16". `product_highlight` takes 2–100 bullets.

**Phones:** a contract phone may be priced at 0 with `subscription_cost` or `installment`. An unlocked
phone is an ordinary product.

**Services are refused:** "labor, time, effort, expertise… which do not result in ownership of a tangible
product" [V]. Google keeps them elsewhere:

- **Google Business Profile Services [V]:** a predefined or custom name, a description and a price,
  grouped into service categories (https://support.google.com/business/answer/9455399).
- **Reserve with Google's services feed [V-snippet]:** name, category, price with an interpretation, and a
  duration that is EXACT, STARTS_AT or RANGE.

**Taxonomy IDs for the owner's examples [V]:**

| Example         | Category and ID                                                            |
| --------------- | -------------------------------------------------------------------------- |
| Canned sardines | Canned Seafood 5813                                                        |
| Bananas         | 6574                                                                       |
| Mangoes         | 6646                                                                       |
| Lechon          | Prepared Meals & Entrées 499988                                            |
| Car tires       | Automotive Tires 6093 (no tire attributes, so they go in `product_detail`) |
| Dresses         | 2271                                                                       |
| Phones          | Mobile Phones 267                                                          |
| Shampoo         | 543615                                                                     |
| Bath & body     | 474                                                                        |

## 5. What each example would ask for, taken from the three

| Example               | Ask (beyond the common form)                                                                                              | Source                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Canned sardines       | brand, net weight (g), flavour or sauce, expiry date, FDA registration no., unit price per 100 g                          | Shopee QUANTITATIVE_WITH_UNIT and certification; Google unit price                           |
| Bananas, mangoes      | variety, sold by (kg / piece / bunch), origin, unit price per kg; no GTIN                                                 | Google `identifier_exists:no`, kg unit [V]; variety and origin [inf]                         |
| Lechon                | serving size or weight (kg), whole / half / per kg as a variant, made to order (days ahead), pickup or delivery           | Shopee pre-order `days_to_ship` [3P]; rest [inf], no platform page names lechon              |
| Car tires             | width, aspect ratio, rim diameter, load index, speed rating, season, DOT/manufacture date, brand, warranty                | Google `product_detail` example [V]; names [inf], no Shopee/Lazada tire list read            |
| Dresses               | size + colour as variants (each with stock and photo), material, pattern, sleeve length, size chart, gender and age group | Google apparel [V]; Shopee tiers + size chart [3P]; "Sleeve Length" seen in Shopee data [3P] |
| Cellphones            | brand, model, storage, RAM, network, condition, warranty type and period, NTC registration                                | Lazada MY attributes [3P]; NTC rule [V]; Google condition [V]                                |
| Hair care, toiletries | volume (ml), hair or skin type, expiry date, FDA notification (CPN), unit price per 100 ml; new only                      | Google ml unit [V]; Shopee "used cosmetics" prohibited [V]; CPN [3P]                         |
| Barber, salon service | duration, price type (fixed / starts at / range), description, service group; booking                                     | GBP Services [V]; Reserve with Google duration [V-snippet]                                   |
