- [x] TASK-272 · 2026-12-06 · BIZ-3, MED-1 · A product's photos save the moment they upload

**Report (owner, prod):** on `/b/760c1561-…/products/new` → the product page, a photo was uploaded and the
product published, and the photo did not show. **Cause:** the uploader sat inside the content form and only
pushed the media id into hidden `images` inputs; the id reached the product only on **Save**, and **Publish** is
a separate form. Read on prod (signed-in, read-only): the product "Lechon" had no `images` inputs and no
`<img>` — the row carried `images: []`. The panel also drew a bare count ("1") and no thumbnail, so nothing
said the photo was unsaved. The feed (`product-feed.source.ts`) needs `array_length(images,1) >= 1` and an
approved first photo, so the product could never show a picture.

**Change**

- `actions/product.actions.ts`: `saveProductImagesAction` — `PATCH …/products/:id` with `{ images }` only
  (`ProductImagesSchema`: uuids, ≤ 20, no repeats, empty allowed).
- `components/products/product-photos.tsx` (new): its own panel; every upload, Remove and Make main saves the
  whole list at once; thumbnails, "Main photo" on the first (the card's), "Awaiting review" for a photo
  moderation holds, a ceiling sentence at 20.
- `components/products/product-editor.tsx`: the uploader and the hidden `images` inputs are gone, so the
  content Save never writes the list (`parseProductForm` writes `images` only when the form has it).
- `lib/server/media.ts`: `productGallery` (`/galleries/product/:id`, widened for the manager, pending included).
- `app/(dashboard)/b/[businessId]/products/[productId]/page.tsx`: Photos panel; `photosOf` keeps the row's order
  and keeps an id the gallery did not answer (no thumbnail) so a save never drops it.
- `products/new/page.tsx`: says photos are added on the next screen.
- `components/media/media-uploader.tsx`: passes the upload's `status` through.
- Messages en/es: `products.photos*`, `photo*`.

**Tests:** `test/unit/product-photos.test.ts` (photos-only PATCH in order, empty list, refusals before any
request, content form writes no list); `e2e/claim-to-masonry.spec.ts` now uploads without pressing Save and
asserts the photo after a reload. Locally: typecheck, oxlint, prettier clean; suites on CI.
