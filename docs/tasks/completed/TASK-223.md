- [x] TASK-223 · 2026-10-31 · RSVP-3 · RSVP-6 · RSVP-8 · PRD §12 q1343 · **Check in a Meetup's guests on the day.** `RSVP-3`'s attendee QR, scanner and door list read only `rsvps`, so a Meetup's `event_guests` (TASK-173) could RSVP but never be checked in. Scope: a Going/Approved guest's own attendee QR on `/events/:id` (signed in, or the guest pass / invitation token), the hosts' scanner and a manual Check in / undo on the guest list, inside `RSVP-3`'s window, one check-in per guest (the +1s counted with them), idempotent; migration `1789012800000` (additive); en + es. Acceptance: unit (the attending rule), `meetup-checkin.integration.test.ts` on PostgreSQL, Playwright `meetup-checkin.spec.ts`; evidence = the CI run id.

Part: Part H

## Verification (2026-10-31)

- Local: `pnpm lint`, `pnpm typecheck`, `pnpm format:check` exit 0 on the combined main.
- CI **41237469448** on `a3f49c00`: every job green, including the API unit and integration parts, web/packages and native unit tests, and all six Playwright shards on WebKit.
- Released as **v0.7.14**: deploy 41245016746, smoke 29 passed / 0 failed against v0.7.14 in prod.
- Prod flags: `infra/k8s/data/evidence/meetup-flags-prod-2026-10-31.blocks.txt` (V0 taken 2026-10-31T22:05Z on v0.7.14; F1/F2 are the owner's).
- Playwright `meetup-checkin.spec.ts` passed on WebKit in CI 41227694614 and 41237469448 (after the specs moved to the shared card-menu helper, d7e4169a).
