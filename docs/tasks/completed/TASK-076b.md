- [x] TASK-076b · 2026-09-19 · PRD HOME-5, COL-2, HOME-6 (per-product gifts) · Feature map §6 (all three columns), §18 (gift registry), §40 (Money ▸ Gifts) · ADR-084 §8 (new) · **PRD §12 q474–q476 (new)** · **Acceptance: Playwright against api-core and the eight local stores. Web `gifts.spec.ts` 2/2 in Chromium and WebKit: the recipient's list, "Show code" issuing and re-issuing a Crockford code, and the checkout wording `can()` by its step; axe clean on the three gift pages. Business `gifts.spec.ts` 2/2 in both browsers: a Restaurant Host redeems a planted code typed in lower case with spaces, is told the payout has not gone through, and is refused a second time and for a foreign code; Marketing gets the permission sentence. Admin `gifts.spec.ts` 2/2 in both browsers: finance sees the charge, the payout less commission and the totals, refunds, and reads "not issued — retry"; support is refused. The regression sweeps pass (business a11y + csp 15, admin a11y + csp 12, web feed + csp 26). The card step alone is untested: no Stripe test keys (q476).** · Split from TASK-076.

  **Prompt:** P76 · **Commits** (on `p75-phase3-gate`): `d817e85` contracts, `d195c40` web, `e351b16` business, `b0141ea` admin, `a5c85be` mobile, and this record.

  ### What was built
  - **Web (`apps/web`)**
    - The masonry card's Gift this, a shared Wishlist's per-product "Gift this" (a wishlist you don't own), and the phone all lead to `/gifts/new`.
    - The page asks `can('gift.send')` first, because the quote route is ungated. It words `flag`/`plan`/`geo` and the gift module's reasons, and shows the quote: price, the gift fee for your region, the total and the expiry.
    - It takes an email or a phone number, or a wishlist's owner. `sendGift` carries an `Idempotency-Key` minted when the person commits (P56), then Stripe Elements confirms with `redirect: 'if_required'` and the page lands on `/gifts/sent?sent=1`.
    - `/gifts/sent` lists what you sent with a masked recipient and "Cancel and refund" where the API says `cancellable`.
    - `/gifts/received` and `/gifts/received/:id` are the deep-link target. "Show code" issues a fresh code and warns first that the emailed code stops working; the page is `noindex` and `no-referrer`.
    - The CSP adds Stripe's three origins only when `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` is set (tested). The key moved into `consumerEnvSchema`, optional, as the business schema's header anticipated.
    - The deps are `@stripe/stripe-js` 9.16.0 and `@stripe/react-stripe-js` 6.10.0, the business app's pins and the latest releases. en/es messages; `feed.giftUnavailable` removed.
  - **Business (`apps/business`)**
    - A **Gifts** node (`permission.gift.redeem`, TASK-076 built). The redeem form answers in words a person at a till can act on.
    - The list shows status, payout (price less commission), paid state, expiry and redemption date, with no sender and no recipient.
    - `authorise` re-reads the membership at this business before the call (P51).
  - **Admin (`apps/admin`)**
    - **Money ▸ Gifts** (TASK-076 built; the rest of Money stays TASK-095): a status filter, per-currency totals, the table and a Rules panel naming the `gift.*` keys and fee streams rather than editing them.
    - Refund (`permission.refund.issue`) and Retry payout (`permission.finance.manage`).
    - The card-actions page drops its "gifts structurally zero" note.
  - **Contracts/API**
    - `AdminGift.refundTransactionId` plus `giftAwaitsRefund`, because a refund that fails at Stripe still closes the gift. The console now says "not issued — retry" instead of implying money moved.
  - **Mobile (`apps/mobile`)**
    - Gift this (card sheet and product page) opens the web checkout in the system browser (q474).
    - `jeiger://gifts/received/:giftId` shows the gift and a native "Show code".

  ### Found on the way
  - With the flag on, this local database's Free plan grants `gift.send`, left by an earlier seed. The web spec therefore accepts either of the pipeline's two answers after the flag: `plan`, or payments not available in this build.
  - Sourcing all of `apps/api/.env` before a Playwright run exports `NODE_ENV=development` into `next build`, which then fails prerendering `/_global-error` ("reading 'useContext'"). Export only `DATABASE_URL` and `REDIS_URL`, as the memory note says.

  ### Files

  New:
  - `apps/web/src/{actions/gift.actions.ts, lib/server/gifts.ts, components/gifts/{gift-checkout,reveal-code,cancel-gift}.tsx, app/(consumer)/gifts/{page,new/page,sent/page,received/page,received/[giftId]/page}.tsx}`, `apps/web/test/unit/gift-actions.test.ts`, `apps/web/e2e/gifts.spec.ts`
  - `apps/business/src/{actions/gift.actions.ts, lib/server/gifts.ts, components/gifts/redeem-form.tsx, app/(dashboard)/b/[businessId]/gifts/page.tsx}`, `apps/business/e2e/gifts.spec.ts`
  - `apps/admin/src/{actions/gifts.actions.ts, lib/server/gifts.ts, components/money/gift-controls.tsx, app/(admin)/money/gifts/page.tsx}`, `apps/admin/e2e/gifts.spec.ts`
  - `apps/mobile/{app/gifts/received/[giftId].tsx, src/lib/api/gifts.ts, test/gifts-api.test.ts}`

  Changed:
  - Web: `masonry-feed.tsx`, `product.actions.ts`, `collection-entries.tsx`, both collection pages, `csp.ts`, `proxy.ts`, `env.ts`, `csp.test.ts`, messages, `package.json`, lockfile
  - Business: `nav.ts`, `nav.test.ts`, `server-boundary.test.ts`, messages, e2e fixtures
  - Admin: `nav.ts`, the card-actions page, `server-boundary.test.ts`, e2e fixtures
  - Mobile: `(tabs)/index.tsx`, `products/[productId].tsx`
  - `packages/config` `env.schema.ts` and test; contracts `gifts.ts` and test; api `gift-views.service.ts`, `gift.dto.ts`
  - Docs: PRD §12, feature map §6/§18, ADR-084 §8, both task files

  ### Verification (executed)

  ```
  $ pnpm lint                        Tasks: 10 successful, 10 total
  $ pnpm typecheck                   Tasks: 13 successful, 13 total
  $ pnpm test                        Tasks: 13 successful, 13 total
                                     api 388 / 7160 (1 skipped) · contracts 79 / 1621 · web 39 / 396
                                     admin 18 / 259 · business 8 / 192 · ui 15 / 286 · game 6 / 45
                                     config 3 / 68 · mobile 18 suites · ui-native 12 suites
  $ pnpm format:check                All matched files use Prettier code style!
  $ playwright (api-core + 8 local stores; DATABASE_URL/REDIS_URL exported)
      web      e2e/gifts.spec.ts                chromium 2 passed · webkit 2 passed
      business e2e/gifts.spec.ts                chromium 2 passed · webkit 2 passed
      admin    e2e/gifts.spec.ts                chromium 2 passed · webkit 2 passed
      business e2e/a11y + csp (built nodes incl. Gifts)   15 passed
      admin    e2e/a11y + csp (built nodes incl. Money ▸ Gifts)   12 passed
      web      e2e/feed + csp                   26 passed
  $ apps/api test/contract (UPDATE_OPENAPI_SNAPSHOT=1)   digest unchanged (a response field only)
  $ apps/api vitest test/modules/commerce   19 files / 411 passed
  ```

  Not run here:
  - Stripe Elements confirming a card (no test keys; q476).
  - Detox on a device for the two changed phone screens and the new one. The phone's change is a browser hand-off plus a read and a POST, covered by `gifts-api.test.ts` and the typecheck.
