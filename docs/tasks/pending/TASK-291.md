- [ ] TASK-291 · TAX-3, BIZ-2 · **Seed Yelp's amenities and services checkboxes.** The attribute catalogue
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
