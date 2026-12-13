- [x] TASK-295 · 2026-12-13 · BIZ-12 · permits patterned on Shopee (D) · files: see Built below (commits 255d7afb, 5b22047b, 65a6083b) · verification: CI run 49070720069 green on 65a6083b; released v0.7.116 (deploy run 49149330511); browser walk on jeiger.com 2026-12-13 with test values: Publish on a Canned Fish & Seafood draft was refused naming FDA CPR (missing) and FDA LTO (missing); a CPR filed from the product editor and an LTO from /permits (number, expiry, one proof image) reached the admin queue; Reject with an empty note was refused; both approved; the product then published and its public page listed both permits under Specifications; product archived (404) and both permits withdrawn (cancelled), the product reading blocked again.

Opened as: TASK-295 · BIZ-12 · **Permits patterned on Shopee (D).** PDD §8.15 D, PRD §12 q1500, research §7. Tables: `product_type_permits`, `business_permits` (FDA LTO, Mayor's permit) and `product_permits` (FDA CPR, FDA CPN, NMIS, DTI PS/ICC, NTC). Each permit carries a number, an expiry date and proof files. Its review runs `reviewing → approved | rejected`, and the business may cancel one. The dashboard uploads permits, and the admin console reviews them. Publishing is refused while a required permit is not approved or has expired (`permit_required`). A daily job moves a product with an expired permit back to `draft` and notifies the business. Shoppers see the permit kind and number, never the proof.

- **Seeded rules:**
  - Canned fish and packaged prepared food: seller FDA LTO and product FDA CPR.
  - Hair care, bath and body: seller FDA LTO and product FDA CPN.
  - Fresh meat: NMIS.
  - Tires: DTI PS/ICC.
  - Smartphones: NTC, not required (Shopee prohibits unregistered phones but shows no listing field; q1500).
  - Fresh fruit, dresses, services: none.
- **Acceptance:** sardines cannot be published without an approved CPR. An expired CPR moves the product to draft. A proof file is never shown on the public page. CI is green.

Part: Part G

**Built 2026-12-12 (not yet verified by CI; tests not run locally per owner rule).**

- Contracts: `packages/contracts/src/product-permits.ts` — `PERMIT_KINDS` (level, label, issuer in
  `PERMIT_KIND_INFO`), `PERMIT_LEVELS`, `PERMIT_STATUSES`, `PERMIT_REQUIRED`, the `.strict()` file / decision /
  permit / admin page / product state / public schemas, and the pure `permitBlocks(required, business, product,
today)` (+ `isPermitLive`, `permitToday`, `formatPermit`). `ProductSchema.permits` (public single read only).
  `MEDIA_OWNER_TYPES` gains `permit` (private; `media.public_owner_types` refuses it). Config keys
  `product.permit_sweep_cron` (`40 0 * * *` UTC) and `product.permit_expiry_notice_days` (30). Four catalogued
  notification placeholders, seeded off and empty: `business.permit_approved`, `business.permit_rejected`,
  `business.permit_expiring`, `business.permit_expired`. Test: `packages/contracts/test/product-permits.test.ts`.
- Migrations: `1789018300000-ProductPermits` (`product_type_permits`, `business_permits`, `product_permits`, the
  seed), `1789018310000-PermitMediaOwner` (widens `media_owner_type_check`), `1789018320000-PermitNotificationTemplates`.
  Seed `modules/business/products/seed/product-type-permit-defaults.ts`, also applied by `pnpm db:seed`.
- API (`modules/business/products`): `product-permit.store.ts` (raw SQL), `product-permit.service.ts` (filing,
  replace-while-reviewing, withdraw, review audited in its transaction, the publish check, the public projection,
  notices), `permit-enforcement.service.ts` (daily sweep + unpublish after withdrawing an approved permit, through
  `ProductService.setStatus`), `permit-media-owner.contributor.ts`, `product-permits.controller.ts`
  (`/businesses/:businessId/permits` on `permission.business.edit`; `/businesses/:businessId/products/:productId/permits`
  on `permission.product.manage`), `admin-product-permits.controller.ts` (`GET /admin/permits` on
  `permission.business.read`, `PATCH /admin/permits/:level/:permitId` on `permission.business.verify`),
  `product-permit.jobs.ts` (the sweep is a named job on the existing `product-stats` queue, drained by
  `ProductStatsProcessor` in `api-worker`; the scheduler is worker-only). `ProductService.setStatus('active')` (dashboard
  and admin approval) and a type change on a live product refuse with 422 `permit_required`. Public `GET /products/:id`
  carries `permits` (kind, label, number, issuer — never a proof). OpenAPI digest and check-catalogues snapshot updated.
  Tests: `test/modules/business/product-permits.test.ts`, `test/integration/product-permits.integration.test.ts`.

- Dashboard (`apps/business`): Permits section on the product page (requirements, status chips, file form with
  image proofs via `uploadMedia(file, 'permit', businessId)`, withdraw), `/b/[businessId]/permits` (seller permits, nav
  node on `permission.business.edit`), `permit_required` on Publish links to `#permits`; `lib/permit-form.ts`,
  `lib/server/permits.ts`, `actions/permit.actions.ts`, `components/permits/permit-forms.tsx`, en/es. Test:
  `test/unit/product-permits.test.tsx`.
- Admin (`apps/admin`): `/businesses/products/permits` review queue (a sub-page linked from Products — §40 gives
  Businesses fixed children), status/kind filters, signed proof thumbnails, approve/reject with a note on
  `permission.business.verify`. Files: `lib/permit-consoles.ts`, `lib/server/permits.ts`, `actions/permits.actions.ts`,
  `components/businesses/permit-decision.tsx`. Test: `test/unit/permit-consoles.test.ts`.
- Web and phone: a Permits line in the Specifications block (`formatPermit`, issuer beside it). Tests extended:
  `apps/web/test/unit/theme-product-view.test.ts`, `apps/mobile/test/task-182-product-toggles.test.tsx`.

**Working defaults and follow-ups.**

- **Prepared food lists FDA LTO and CPR as optional (`required = false`).** Shopee's CPR rule is about _packaged_
  food; a restaurant's plated dish or a bakery's counter goods carry no CPR, so requiring one would refuse every
  restaurant's menu product. A business selling packaged prepared food can still file both; an administrator can set
  `required` per type. Smartphones list NTC, not required (q1500).
- **Proofs are images only.** The media pipeline sniffs images, video and audio; a PDF scan is refused at upload, so
  the form asks for a photo or scan saved as an image.
- **Expiry is judged on the UTC calendar day** (`permitToday`); a permit is valid through its `expires_on`. A PH-zone
  day would differ by eight hours at most — follow-up if the owner wants the listing's zone.
- **Expiring-soon is sent once, on the day exactly `product.permit_expiry_notice_days` before expiry** (keyed by
  permit and date); a sweep that misses that day sends none.
- **The sweep moves only products whose required approval lapsed** (PDD wording). A product already live before
  this task with a required permit never filed is not moved; it is refused only at its next publish. Withdrawing an
  approved permit unpublishes what it stood behind at once.
- The OpenAPI digest entries were written by hand from the decorators (the snapshot is regenerated only by running
  the contract test); CI's `openapi-contract.e2e.test.ts` is the check.
- No `@Requires`: §29 sells no tier of filing a permit; the permission is the gate.
