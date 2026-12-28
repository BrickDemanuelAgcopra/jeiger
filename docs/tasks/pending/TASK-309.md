- [ ] TASK-309 · BIZ-14 · **Business alerts that arrive and open the right screen** (owner’s go-ahead 2026-12-27; PRD §12 q1512, PDD §8.16). `packages/contracts` templates, `modules/notification/seed`, `modules/commerce/gifts`, `apps/web` `/b/*` redirect. Useful on the web dashboard before any native screen exists.
- **Acceptance:**
  - A customer’s message alerts the business members on the thread (push, email, inbox), without its text.
  - A paid gift alerts the members who may redeem it, once, without its code.
  - A guest’s new, moved or cancelled reservation and a joined waitlist party alert the members who run reservations.
  - Message, lead, booking, reservation, appointment, gift and review alerts open their own item; none of them is left in `DEEP_LINKS_READ_AS_UNSET`.
  - `jeiger.com/b/…` forwards to the same path on the dashboard and to nowhere else.
  - Lint and typecheck clean locally; tests on CI.
- **Step 1 (live in v0.7.128, 2026-12-28; CI 52192481465, deploy 52195254195; `jeiger.com/b/<uuid>/…` checked live: 307 to the same path on business.jeiger.com, a non-uuid is not forwarded):** the senders pass the ids; copy for `business.message` and the three new alerts; new-review recipients; the `/b/*` redirect; the phone opens a `/b/…` link in the browser. Migration `1789018600000`.
- **Step 2 (written 2026-12-28, migration `1789018700000`; goes out in the next release):** a migration calling `refreshSeededTemplateCopy` for `business.lead`, `quote_reply`, `quote_received`, `lead_update`, `appointment_requested`, `appointment_update`, `venue_request`, `theme_product_used`. Not in step 1: these alerts already arrive, and a rollback to a release that sends no `businessId` would refuse them.

Part: Part H
