- [ ] TASK-305 · HOME-1, TAX-1 · **A photo in each "Browse by category" tile** (owner, 2026-12-27; PRD §12 q1508). `apps/web/src/components/feed/category-rail.tsx`, `src/lib/category-images.ts`, `src/assets/categories/`. Web only; no API change.
- **Acceptance:**
  - Each of the seven categories on the home page shows a photo that describes it.
  - The name and its kinds pass 4.5:1 contrast over the photo, in light and in dark, on a phone and on a desktop.
  - A category with no photo keeps the plain tile and its icon.

Part: Part H
