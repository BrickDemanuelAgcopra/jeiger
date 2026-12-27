- [ ] TASK-309 · BIZ-14 · **Business alerts that arrive and open the right screen** (proposed 2026-12-27, waits for the owner’s go-ahead; PRD §12 q1512, PDD §8.16). `packages/contracts` templates, `modules/notification/seed`, `modules/commerce/gifts`, `apps/web` `/b/*` redirect. Useful on the web dashboard before any native screen exists.
- **Acceptance:**
  - A customer’s message alerts the business members on the thread (push, email, inbox), without its text.
  - A paid gift alerts the members who may redeem it, once, without its code.
  - A guest’s new, moved or cancelled reservation and a joined waitlist party alert the members who run reservations.
  - Message, lead, booking, reservation, appointment, gift and review alerts open their own item; none of them is left in `DEEP_LINKS_READ_AS_UNSET`.
  - `jeiger.com/b/…` forwards to the same path on the dashboard and to nowhere else.
  - Lint and typecheck clean locally; tests on CI.

Part: Part H
