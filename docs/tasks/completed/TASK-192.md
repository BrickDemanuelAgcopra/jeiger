- [x] TASK-192 · 2026-10-25 · HOME-5 · **Research: current gifting flows** (no code) · `docs/research/gift-this-patterns.md`

  - **Products:** Amazon (gift orders and eGift), Starbucks eGift, Apple Gift Card, Uber gift cards, Etsy (gift orders, teaser, gift card), the Shopify Shop app, and Pinterest's ⋯ menu.
  - **Compared on:** recipient choice, message limits, occasion design, scheduled delivery, the preview before paying, fees and wallets, reveal and redemption, expiry, unavailable and failure states, and cancellation.
  - **Proposal:** a flow for JEIGER — Who → Card & message → Review → Pay → Sent, then the recipient's reveal and the failure states. It is held to the decided rows (q1301, q1302, q474, q1238). Every undecided behaviour is marked for a PRD §12 row with its default when TASK-193 builds it; no numbers are reserved past this window's q1300–q1309.
  - **Sources:** 23, official only, all accessed 2026-10-25.
    - help.etsy.com answered 403, so [E3]–[E6] rest on search-index excerpts, as marked.
    - amazon.com help answered 503, so [A1]–[A3] were read on Amazon's own mirror host, as marked.
  - **Not found on any official page:** the Shop app's gifting; Pinterest's signed-out ⋯ menu; several message and scheduling limits; 3-D Secure in any gifting flow.
  - **Verification:** format:check on the two files; links as cited. No code, so no test suite.

- [x] TASK-192 · HOME-5 · **Research: current gifting flows (no code; `docs/research/gift-this-patterns.md`).** Read official help pages and current screenshots, citing URLs and dates, for Amazon (a gift sent with just an email or phone), Starbucks / Apple / Uber eGifts, Etsy, the Shopify Shop app, and Pinterest's overflow menu. Compare how each handles the recipient, the message, card design and scheduled delivery; the preview of what the recipient gets; price and fee disclosure; Apple Pay / Google Pay; the recipient's reveal and redemption; and the unavailable and failure states. Then propose JEIGER's design, briefly. Starts after the owner's TASK-191 live test.
