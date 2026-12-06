- [x] TASK-273b · 2026-12-06 · TAX-1, HOME-1 · Yelp's names for the roots that are Yelp groups; an icon for every root

**Owner (PRD §12 q1490):** "rename them to Yelp's names", generate icons for the groups that drew the grid, and
yes — Public Services & Government, Religious Organizations and Mass Media belong (kept; nothing removed).

**Change**

- `apps/api/src/migrations/1789017600000-YelpRootNames.ts`: both trees — `sports-recreation` → Active Life,
  `events-venues` → Event Planning & Services, `arts-experiences` → Arts & Entertainment, `food-drink` → Food,
  `hotels-lodging` → Hotels & Travel. Only a name a migration or the launch catalogue gave is replaced (an
  administrator's rename is kept); slugs unchanged; `down()` restores each tree's name. Fashion & Accessories is no
  Yelp group and keeps its name; Coffee & Tea and Flowers & Gifts already match.
- `launch-catalogue.data.ts`: the same names for a fresh seed.
- `packages/ui` icon set: 16 lucide 1.53.0 icons (drama, car, bike, graduation-cap, banknote, croissant,
  stethoscope, house, wrench, newspaper, martini, paw-print, briefcase, landmark, key-round, church), each name
  checked in the installed `lucide-react.d.ts`; stories snapshot entries generated from lucide's own render (the
  generator reproduced the existing trophy entry byte for byte first).
- `apps/web/src/lib/product-categories.ts`: all 26 roots mapped to distinct icons.

**Tests:** `yelp-root-names.integration.test.ts` (both trees renamed, down/up, an admin rename kept); 195b
integration expects the new root names; web `product-categories.test.ts` (every root has its own icon, never the
grid); `add-business.spec.ts` uses the new paths.

**Evidence:** CI run 47706278944 green on `c9044a76`; `v0.7.107`, deploy run 47708665381 success. Prod:
`GET /taxonomy/categories` (product and business) → the five roots carry Yelp's names; `https://jeiger.com/` draws
Active Life, Event Planning & Services, Food, Arts & Entertainment with `lucide-trophy`, `lucide-party-popper`,
`lucide-croissant`, `lucide-drama` (the one `layout-grid` is the "All" chip).
