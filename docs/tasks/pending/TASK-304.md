- [ ] TASK-304 · HOME-1, HOME-8, HOME-9 · **The phone's product page as a Pinterest Pin, a back button, and light or dark** (owner, 2026-12-26; PRD §12 q1507). `apps/mobile/app/products/[productId].tsx`, `src/components/products/PhotoHero.tsx` and `CommentsSheet.tsx`, `src/lib/use-related-products.ts`, `product-photos.ts`, `masonry.ts`, `appearance.ts`, `src/components/BackButton.tsx`; `packages/ui-native` `ProductCard`, `MasonryFeed`, `ThemeProvider`. No API change.
- **Acceptance:**
  - The product's photos take three quarters of the screen, with Like, Comment, Share, the meatball and Save right under them; two lines of description, the rest behind a dropdown; related products and businesses below.
  - Two masonry columns on a phone, on Home and on the product page.
  - A back button on every pushed screen, none on a tab.
  - Light, Dark and System in Settings, remembered over a restart.
  - Lint, typecheck and tests green; seen on an Android emulator in both themes.
  - Seen on a real phone by the owner (needs a new build: `userInterfaceStyle` is native).

Part: Part H
