- [x] TASK-299 · 2026-12-25 · NOT-1 · files: `apps/api/package.json`, `pnpm-lock.yaml`, `admin-notification-templates.controller.ts`, `controllers.test.ts`, `providers.test.ts` (67a4d2f2) · verification: CI run 51879725392 green on 67a4d2f2, 50/50 jobs, 16,287 tests passed, Mailpit pipeline included; read-only prod query 2026-12-25: 112 email templates, 0 with their own sender; released v0.7.120 (deploy run 51883912216, smoke 29 passed / 0 failed). Not checked: a real email sent through SES on v0.7.120.

Opened as: TASK-299 · NOT-1 · **Nodemailer 11** (owner, 2026-12-25). Upgrade `nodemailer` in `apps/api` from 10.6.11 to 11.3.0. Its one breaking change: an address is read only when all of it is one, and a message with an invalid sender or no valid recipient fails with `EENVELOPE` instead of being repaired.

- **Acceptance:**
  - Every address `@IsEmail()` or `z.email()` accepts is still delivered to the same mailbox, proven against the real parser.
  - A malformed recipient or sender fails the send and reaches no other mailbox.
  - An administrator cannot save an email template whose `sender` is not an address (it would fail every email of that template). An SMS sender id is unaffected.
  - The one-click unsubscribe headers are unchanged.
  - `notification-pipeline.integration.test.ts` delivers through Mailpit on CI.
  - Before release: no stored `notification_templates` row of channel `email` has a `sender` that is not an address.
