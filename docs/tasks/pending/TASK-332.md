- [ ] TASK-332 · INB-2 · **Phase 4: inbox automation.** Saved replies, an instant first reply, an away message and follow-up sequences that stop on a reply, a booking or an opt-out; inbox, email and push, and SMS only through a registered sender inside quiet hours. After TASK-331. PRD §12 q1520.
- **Acceptance:**
  - A follow-up is not sent after the customer replies or opts out.
  - No SMS leaves outside quiet hours or without a registered sender.
  - Lint and typecheck clean locally; tests on CI; checked in a browser on the deployed site.

Part: Part K

**State (2026-12-29):** built and pushed, not closed.

- Built: saved replies, instant reply, away message, follow-up sequence; the API routes, the listener, the
  sweep, the dashboard page at `/b/<id>/inbox/automation` and the saved-reply picker in the thread composer.
- Closed until `inbox.automation_rules` is set by the owner (no default).
- Not built: SMS (no registered sender, q1340). The email and push copy and the stop on a booking were built
  later the same day (see "Built (2026-12-29)" below).
- Not yet checked: a signed-in browser walk on the deployed site.

**Decided while building:**

- An automatic line is a system message that starts with "Automatic reply:", "Automatic away message:" or
  "Automatic follow-up:", so a customer can tell nobody typed it.
- A follow-up is judged again at the moment it is due, and is marked sent before the line is written. A
  failed write loses one line; it never sends two.
- The routes are `/inbox-automation` and `/saved-replies`, not under `/inbox/`, where
  `GET /inbox/:conversationId` would answer them.

**Released (2026-12-29):** v0.7.140 (commit 60d6ac0d; full CI run 52462309921 green; deploy run 52465495227, smoke 29 of 29). On production `GET /businesses/<id>/inbox-automation` and `/saved-replies` answer 401 signed out, and an unknown route 404.

- Built (2026-12-29): the two leftovers. Not released, and not run: tests are CI's.
  - **An email and a push copy of an automatic line.** A person's reply in a business thread sends the
    customer nothing outside the app (`business.message` goes to the team only), so there was no event to
    reuse: a new template `business.automatic_reply` (email and push, no `inbox` channel, not transactional)
    is triggered after each automatic line is written, to the thread's customer, unless they muted the
    thread. The business family's toggles and suppression decide the rest. The idempotency key is the claim
    that wrote the line, so a redelivered message or a second sweep enqueues nothing more. The variables are
    `businessId`, `conversationId` and `line`; never the words.
  - **Nothing is sent yet.** The template is seeded with no copy and switched off
    (`InboxAutomaticReplyTemplate1789020260000`); an administrator writes it in Notifications ▸ Templates. No
    config field was added: q1520 already promises "inbox, email and push", and the template's own switch per
    channel is the "channels allowed" control.
  - **A follow-up stops when the customer books.** The inbox hears `reservation.updated` (confirmed),
    `service_appointment.updated` (requested or confirmed) and `venue.booking.updated` (requested or accepted)
    on the event bus, remembers the instant on the thread (`inbox_thread_activity.customer_booked_at`,
    migration `InboxAutomationBookings1789020250000`), stops the waiting follow-ups with the new reason
    `customer_booked`, and `followUpVerdict` reads the instant again when a line is due. A sequence the
    business starts after the booking runs as usual.
  - **Decided:** a reservation that is only `held` is not a booking (it expires by itself); an appointment or a
    venue booking the customer asked for is, before the business answers. A venue booking event names no
    customer, so the customer is whoever acted, unless they work at the business. A failed booking event is
    redelivered (the handler is safe to repeat); a failed message event still is not.
  - **Not built:** SMS (q1340). A reservation by a guest with no account, a waitlist party and a quote hire
    stop nothing. The notice carries no business name (the inbox module has no port for one). No copy in any
    language was written.
  - Files: `packages/contracts/src/{inbox-automation,notification-templates}.ts`,
    `apps/api/src/modules/social/inbox/automation/inbox-automation.{service,store,listener}.ts`,
    `apps/api/src/modules/social/messaging/conversation.store.ts`, the two migrations, the check-catalogue
    snapshot, and the unit, contracts and integration tests of the feature.
- Released (2026-12-29): v0.7.145 (commit 68649696; full CI run 52587779173 green, 50 jobs; deploy run 52591986563, smoke 29 of 29). On production the routes this release added answer 401 without a session where an unknown route answers 404. Not yet checked: signed in, in a browser or on a phone.
