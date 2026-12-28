- [x] TASK-309 · 2026-12-28 · BIZ-14 · files: `dashboard-links.ts`, `notification-templates.ts` (contracts); `permission-holders.ts`, `business-staff-copy.ts`, `gift-announcer.ts`, `restaurant.announcer.ts`, `services.announcer.ts`, `message.service.ts`, `review.service.ts`, the content subject registry, migrations `1789018600000` and `1789018700000` (api); `dashboard-redirect.ts`, `proxy.ts`, `inbox-list.tsx` (web); `app/b/[...path].tsx` (mobile) (851277a4, 383786d6, 30acdcfb) · verification: CI runs 52192481465 (383786d6) and 52196580204 (30acdcfb) green; released v0.7.128 (deploy 52195254195) and v0.7.129 (deploy 52200192965). `jeiger.com/b/<uuid>/…` checked live: 307 to the same path on business.jeiger.com; a non-uuid is not forwarded. Reservation, waitlist, gift, review and appointment alerts open their list, because the dashboard has no page for a single one. Not checked: a real alert arriving in production; the phone's `/b/…` screen, which needs the next app build.

Opened as: TASK-309 · BIZ-14 · **Business alerts that arrive and open the right screen** (owner’s go-ahead 2026-12-27; PRD §12 q1512, PDD §8.16). `packages/contracts` templates, `modules/notification/seed`, `modules/commerce/gifts`, `apps/web` `/b/*` redirect. Useful on the web dashboard before any native screen exists.

- **Acceptance:**
  - A customer’s message alerts the business members on the thread (push, email, inbox), without its text.
  - A paid gift alerts the members who may redeem it, once, without its code.
  - A guest’s new, moved or cancelled reservation and a joined waitlist party alert the members who run reservations.
  - Message, lead, booking, reservation, appointment, gift and review alerts open their own item; none of them is left in `DEEP_LINKS_READ_AS_UNSET`.
  - `jeiger.com/b/…` forwards to the same path on the dashboard and to nowhere else.
  - Lint and typecheck clean locally; tests on CI.
- **Step 1 (live in v0.7.128, 2026-12-28; CI 52192481465, deploy 52195254195; `jeiger.com/b/<uuid>/…` checked live: 307 to the same path on business.jeiger.com, a non-uuid is not forwarded):** the senders pass the ids; copy for `business.message` and the three new alerts; new-review recipients; the `/b/*` redirect; the phone opens a `/b/…` link in the browser. Migration `1789018600000`.
- **Step 2 (live in v0.7.129, 2026-12-28; migration `1789018700000`):** a migration calling `refreshSeededTemplateCopy` for `business.lead`, `quote_reply`, `quote_received`, `lead_update`, `appointment_requested`, `appointment_update`, `venue_request`, `theme_product_used`. Not in step 1: these alerts already arrive, and a rollback to a release that sends no `businessId` would refuse them.

Part: Part H
