- [x] TASK-193a · 2026-10-25 · HOME-3, HOME-5, COL-2, PAY-3 · PRD §12 q1302 (built, first slice), q1304 (new) · **Gift this on the masonry card of a shop that cannot be paid out is drawn disabled, with "This shop isn't set up for gifts yet", instead of failing at checkout with 409 `business_not_payable`.**

  ### What changed
  - **API.**
    - `PAYOUT_ACCOUNTS.payableOwners(ownerType, ids)` answers a whole page in one read: `ConnectStore.payableOwnerIds` (live, `payouts_enabled`), through `ConnectService.payableOwners`.
    - `MasonryService` injects the port `@Optional()` and adds `payableBusinessIds` (sorted) to the page. It is omitted, meaning _unknown_, when Gift this is hidden for the caller, the flag `gift_payable_shops` is off, there is no commerce in the composition root, or the read fails. A failed read is logged and still serves the page.
  - **Contracts.**
    - `MasonryPageSchema.payableBusinessIds`, optional.
    - `giftPayable(page, businessId)` and `unpayableBusinessIds(page)` (absent = everyone payable).
    - Flag `gift_payable_shops`, seeded `disabled` from the catalogue.
  - **UI.** `ProductCard`'s `giftUnavailable` draws Gift this `aria-disabled`, with the sentence inside the entry. It stays focusable, so the reason is reachable by keyboard and screen reader (Radix `disabled` would skip it), and a press fires nothing. `.jg-menu-item[aria-disabled='true']` uses muted text rather than opacity, for AA contrast, and grows to two lines.
  - **Web.** The home page passes `initialUnpayable`, and each loaded page updates the set. en "This shop isn’t set up for gifts yet", es "Esta tienda aún no está preparada para regalos".
  - **Docs.** PRD §12 q1302 status, q1304; feature map; Pending_Tasks.

  ### Why a flag (q1304)

  Every client parses the page `.strict()`. The web falls back to the v1 home page on an unknown key, and the phone shows a feed error. So the field ships parseable-but-unsent, and the flag turns sending on once every client in use parses it.

  ### Tests (run on the CI VPS, owner ruling 2026-10-25; locally only lint, typecheck, format:check)
  - contracts `feed.test.ts`: absent, partial and empty sets. `flag-keys.test.ts`: the catalogue's exact list.
  - api `masonry.service.test.ts`:
    - the set is asked once per page and parses with `MasonryPageSchema`;
    - it is absent with the flag off (no read), absent without commerce, and absent on a failed read (page served, one warning).
  - api `commerce.integration.test.ts`: `payableOwnerIds` keeps the payable owner, drops an unpaid or unknown one, an empty list, and a user with the same id.
  - ui `product-card.test.tsx`: disabled, focusable, named with its reason, inert; still hidden when `gift: 'hide'`.
  - web `e2e/gift-payability.spec.ts`: two shops, one seeded payable. The payable card's Gift this is ordinary; the other is `aria-disabled` with the sentence, focusable, and inert. Flags and the cell are restored.

  ### Evidence

  The PR's CI run (the operator records the run id).
