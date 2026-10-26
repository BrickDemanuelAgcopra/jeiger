- [x] TASK-193b · 2026-10-25 · HOME-5, HOME-8, PAY-3 · PRD §12 q1302 (second slice), q1304 (its rule) · **The product page's Gift this, disabled with its reason for a shop that cannot be paid out.**

  ### What changed
  - **API:** `GET /gifts/payable-businesses?businessId=…` (authenticated, repeated parameter, at most `GIFT_PAYABLE_QUERY_MAX` = 60).
    - It is a read, so no `@Requires()`; `POST /gifts` still refuses an unpayable shop with 409.
    - `GiftPayabilityService` (flag + `ConnectService.payableOwners`) answers `null`, meaning unknown and with no Connect read, while `gift_payable_shops` is off. On, it answers the payable subset, sorted, each asked once.
    - It is its own service so the checkout's constructor is untouched.
  - **Contracts:** `GiftPayableBusinessesSchema` (`payableBusinessIds: string[] | null`), strict.
  - **Web:**
    - `giftPayable(businessId)` is `true` for payable **and** for unknown: signed out, `null`, a refusal, or any failure.
    - The product page passes `giftUnavailable` only on a known `false`.
    - `ProductActions` then draws Gift this `aria-disabled`, focusable, with the sentence as its accessible description; a press does nothing.
  - **OpenAPI:** `test/contract/openapi-surface.json` gains the route. It was written by hand in the digest's own format (parse, add, re-sort by `localeCompare`, stringify), because suites run on CI only. If `matches the committed surface digest` disagrees, CI shows the exact digest to take.
  - **Docs:** PRD §12 q1302, the feature map, the slice note in `docs/tasks/pending/TASK-193.md` (#159's layout).

  ### Tests (CI VPS)
  - api `gift-payability.test.ts`: null with the flag off and no read; the sorted, deduplicated subset; an empty list.
  - api `gift-views-and-controllers.test.ts`: the route passes the request's flag context and `null` through.
  - web `product-actions.test.tsx`: drawn as before with no reason; `aria-disabled`, described, and inert with one.
  - web `e2e/gift-payability.spec.ts` (slice 1's, operator nit on #162): each press of the disabled entry now waits 2 s for a `/gifts/` navigation and expects none; `toHaveURL(/\/$/u)` alone passed the moment it ran.

  ### Evidence

  The PR's CI run.
