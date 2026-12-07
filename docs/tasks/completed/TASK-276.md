- [x] TASK-276 · 2026-12-07 · BIZ-3 · photos chosen while adding a product

**Owner:** "check why in /b/c409ff7f-…/products/new there is no image upload". The create screen had none by
design — a product's media is owned by `(product, id)` — and said only "You can add photos on the next screen".

**Change**

- `components/products/staged-photos.tsx`: the create form holds up to 20 chosen photos in the browser
  (thumbnails, order kept, the first marked Main photo, each removable).
- `product-editor.tsx`: with photos chosen, Add a product calls `createProductAction` with `photosStaged=1`
  (which returns the new id instead of redirecting), uploads each photo against it in order, saves them with
  `saveProductImagesAction`, and opens the product; a photo that failed is said on the product's Photos panel
  (`?photos=failed`). With none chosen, create behaves as before.
- `lib/client/upload-media.ts`: the `/api/media` fetch, shared with `MediaUploader`.
- en/es messages; the "next screen" line removed.

**Tests:** `staged-photos.test.tsx`; `claim-to-masonry.spec.ts` creates a product with a photo chosen on the
create screen and finds it on the product. `stock-vocabulary.test.tsx` gained a router mock (CI run
47733862072 failed on it: the editor now uses `useRouter`).

**Evidence:** `v0.7.111`, deploy run 47733866458 success; CI run 47736619446 success after the test fix. Prod:
`/b/c409ff7f-…/products/new` draws the Photos section (multiple, `image/*`, the hint).
