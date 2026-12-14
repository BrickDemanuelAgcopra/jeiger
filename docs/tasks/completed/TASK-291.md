- [x] TASK-291 · 2026-12-14 · TAX-3, BIZ-2 · Yelp amenities and per-category services seeded, scoped per attribute · files: see Built below (commit a8809432; save fix 3ebf215b) · verification: CI runs 49172719313 (a8809432) and 49201062674 (3ebf215b) green; released v0.7.117 (deploy run 49199281785) and v0.7.118 (deploy run 49203858800); on prod `GET /taxonomy/attributes` serves 102 attributes (dietary 0) and `?categoryId=` scopes Barbers vs Filipino restaurants correctly; browser walk on jeiger.com 2026-12-14 with Barbers temporarily primary on the test listing: the editor asked only the barber set, saved Online appointments = Yes, Walk-ins welcome and Haircut + Haircut and shave (read back from the API and on reload), and /biz/brick-agcopra showed "Services offered" and "Amenities and more" with Book in the action row; every answer then cleared (DELETE path) and the categories restored to Pickleball Courts only.

Opened as: TASK-291 · TAX-3, BIZ-2 · **Seed Yelp's amenities and services checkboxes.** The attribute catalogue
      (`attribute_groups → attributes → attribute_options`, `category_attribute_groups`) ships its 11 groups
      empty (`apps/api/src/modules/taxonomy/seed/attribute-group-defaults.ts`: "no document names one"), so a
      listing's Amenities and Services boxes offer nothing. The owner asked (2026-12-12) for Yelp's own lists to
      be seeded; PRD §12 q1499 records it. Yelp's published sources are the document the seeder lacked.
- **Scope:**
  1. **Research, cited:** the attribute names and values Yelp publishes: the Places/Fusion business-details
     `attributes` (https://docs.developer.yelp.com/reference/v3_business_info), the search filters
     (`reservation`, `waitlist_reservation`, `wheelchair_accessible`, `accepts_credit_cards`…), the keys
     of the Yelp Open Dataset's `attributes` (yelp.com/dataset: `BusinessAcceptsCreditCards`, `WiFi`,
     `GoodForKids`, `NoiseLevel`, `HairSpecializesIn`, `ByAppointmentOnly`…), and Yelp's "Amenities and
     More" section on real listings for each Yelp group. **Services are listed per category** ("Your
     services are specific to the category", business.yelp.com/resources/articles/5-free-things-home-service-businesses-should-set-up-on-yelp/);
     the list is behind biz.yelp.com's sign-in, so read it in the browser with the owner's permission (as
     q1498 was) for the groups JEIGER's merchants use first: Beauty & Spas (barbers, hair salons), Automotive
     (tires), Shopping, Food, Restaurants, Home Services, Active Life. Write the findings to
     `docs/research/yelp-attributes.md`, each name marked as read on a Yelp page or the dataset, never
     invented.
  2. **Seed:** the attributes and their options into the existing groups (an attribute Yelp has that fits no
     group is raised in §12 first, not given a twelfth group by hand), and `category_attribute_groups` rows
     linking each group to the Yelp groups (roots) and kinds it applies to, so the listing page
     (`apps/business/.../listing/page.tsx`, `attributeGroupIds(categoryId)`) offers a barber Services
     checkboxes like "Beard trim" and a restaurant Amenities like "Outdoor seating". Same rule as the group
     seeder: `ON CONFLICT DO NOTHING`, never undoing an administrator's edit; applied by a migration and
     by `pnpm db:seed`. Labels in en and es.
  3. **Show:** the listing's answers under "Amenities and more" and "Services offered" on the web listing
     and the phone, yes/no answers as Yelp shows them, and the seeded attributes reachable as search filters
     where `TAX-3` maps them (feature map line 105's filter list).
- **Not in scope:** product-level attributes (that is q1500, open), service prices or durations (Yelp has
  none on a service).
- **Acceptance:** a barber's and a restaurant's listing editors offer the seeded checkboxes for their
  category and nothing from other categories; the answers show on web and phone; a re-seed leaves an
  administrator's relabelled option alone (integration test); every seeded name traces to a line of
  `docs/research/yelp-attributes.md`; CI green.

Part: Part G

## Built (2026-12-13, not yet committed)

- **Research** — `docs/research/yelp-attributes.md`: sources Y (88 yelp.com listings' `organizedProperties`,
  21 "Services offered" searches), DS (Yelp Open Dataset `attributes` keys), F (Yelp Fusion search filters and
  business-details examples); a table per JEIGER family naming each seeded key, label, type, options, the Yelp
  name it came from, its sources and its categories; the 21 per-leaf service lists; limitations (biz.yelp.com's
  owner picklist was not read — the lists are what the top listings showed).
- **Seed** — `apps/api/src/modules/taxonomy/seed/yelp-attribute-defaults.ts` (102 attributes: 81 amenities,
  payments, accessibility, parking, Wi-Fi, pets, tipping, ambience and dietary; 21 `services_<leaf>` lists;
  the action keys `raq`, `appointments`, `reservations`, `waitlist`; 12 filter mappings; price level left to the
  listing's `priceLevel`), applied by migration `apps/api/src/migrations/1789018500000-YelpAttributes.ts` (new
  table `category_attributes`) and by `pnpm db:seed` (`apps/api/src/infra/database/scripts/seed.ts`).
  `ON CONFLICT DO NOTHING`; options and links only for attributes the run created.
- **Scope** — `scopeAttributeTree` / `attributeAppliesToCategory` (`packages/contracts/src/taxonomy.ts`) over
  `CategoryStore.attributeScope` (category + ancestors); used by `GET /taxonomy/attributes?categoryId=`,
  `GET /admin/attribute-groups?categoryId=` and the search filter panel (`AttributeService.tree({ scope })`).
- **Show** — `listingAttributeSections` (`packages/contracts/src/listing-attributes.ts`); web
  `components/business/attribute-sections.tsx` on `/biz/:slug` (en/es headings and Yes/No in
  `apps/web/messages/*.json`); phone `apps/mobile/src/components/AttributeSections.tsx` on `app/biz/[slug]`.
- **Tests written (not run locally, owner rule)** — `packages/contracts/test/attribute-scope.test.ts`,
  `apps/api/test/modules/taxonomy/yelp-attribute-defaults.test.ts`,
  `apps/api/test/integration/taxonomy-yelp-attributes.integration.test.ts`; fakes updated in
  `taxonomy.controllers.test.ts`, `search-service*.test.ts` and four mobile screen suites.
- **Docs** — PRD §12 q1499 (outcome) and q1501 (Eco-friendly/ownership under `amenities`, English labels);
  PDD §11; feature map §3 row; `.claude/rules/api-platform.md` pattern.
- **Review change (parent):** the five dietary options moved from the `dietary` family to `amenities` (Yelp files them
  under "Amenities"; `dietary` is the menu dish-mark vocabulary, q885), held by a seed test.
- **Verified locally (2026-12-13):** `typecheck` and `lint` exit 0 for contracts, api, web, business and mobile;
  prettier exit 0 on every touched file. Tests run on CI only.
- **Walk on v0.7.117 (2026-12-14):** deploy run 49199281785 succeeded. `GET /taxonomy/attributes` serves 102 attributes,
  `dietary` 0. Scoping is right on prod: `?categoryId=` Barbers gives `services_barbers`, `appointments`,
  `by_appointment_only` (By appointment only / Walk-ins welcome) and no reservations or outdoor seating; Filipino
  restaurants give `reservations`, `outdoor_seating` and `vegan_options` and no barber services. With Barbers made
  primary on the test listing, the dashboard editor asked exactly the barber set. **Every save failed** with 400
  `whitelistValidation` "property value should not exist": `PutAttributeDto.value` had no class-validator
  decorator, so `forbidNonWhitelisted` refused the only field. Answering an attribute had never worked, and nobody
  noticed because the prod catalogue was empty. Fixed with `@IsDefined()`, held by
  `apps/api/test/modules/business/attribute-put-pipe.test.ts` through the real `createValidationPipe()`. The public
  sections and Book (TASK-296) still need the next release's walk.
- **Walk on v0.7.118 (2026-12-14):** saves work. Follow-up seen, not fixed: right after Save, the Services
  checkboxes draw unticked until the page reloads (the stored answer is right). Book on the product page and
  the services sections are evidenced in the closing line.
