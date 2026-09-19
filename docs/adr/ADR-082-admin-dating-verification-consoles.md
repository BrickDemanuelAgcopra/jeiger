# ADR-082 — The Dating consoles and the verification queue

**Status** Accepted · 2026-09-18 · P74 · TASK-074
**References** PRD DATE-1…DATE-7 · VER-1 · GEO-3 · SOC-2 · PAY-2 · Feature map §15, §19, §30, §40 · PRD §12
q376, q381, q390, q391, q393, q394, q408, q446–q449 · ADR-038 (admin console) · ADR-073…ADR-079 (the
dating and verification modules)

## Context

P66–P71 built every API §40's Dating section and Trust & Safety ▸ Verification need — four explained
views under `/admin/dating/*`, the Share Date list and revoke, the `/admin/verification` queue and
decisions, and the Travel Mode catalogue — and each left a named console gap for TASK-074. The acceptance
is a Playwright smoke and "rule change affects match expiry in test".

## Decisions

### 1. Explained here, edited where it already is

Every figure these screens show is a `config` row, a flag state or an entitlement cell, and each already
has one editor: the config editor (`SettingsScreen`, `permission.config.edit`), System ▸ Feature Flags and
Subscriptions ▸ Entitlements. A Dating page therefore shows (a) its `/admin/dating/*` view — the rules as
the feature resolves them, with the sentences a bare value cannot carry ("no row: every like is refused"),
(b) **the same keys through the one config editor** (`SettingsScreen` gained an exact `keys` option, since
a prefix is too wide or too narrow for one feature), (c) its flags read-only with their targeting, and (d)
its grants by name. What each page shows is one typed table, `apps/admin/src/lib/dating-consoles.ts`,
typed against the catalogues with `satisfies` and swept by a unit test that also gives each config row one
home. No second editor exists for a scope field, a validator or an audit call to be forgotten in.

### 2. The nav asks what the routes ask

The Dating node borrowed `permission.config.read` from P31; it now asks `permission.dating.read`, the key
every `/admin/dating/*` route asks, and Verification asks `permission.verification.read`. Both are
non-mutating, so the Read-only Auditor holds them by derivation. Travel Mode's catalogue keeps the geo
database's own `permission.location.read`/`.edit`: it is a list of places.

### 3. Under-age escalations are a query, not a status

`GET /admin/verification/attempts?underage=true` lists attempts whose age signal fired, in **every**
status unless `status` narrows it (`queueStatuses`). A reviewer's rejection does not close the Trust &
Safety case the signal opened, and a tab that dropped the attempt at the decision would hide the case's
evidence. The console's tabs are one preset table (`lib/verification-queues.ts`) covering every status, so
no attempt is unreachable.

### 4. The compare view shows only what the API signed

The selfie and profile photos are the API's short-lived signed URLs, drawn with `<img>` as the P32 media
queue draws moderation content; the Report-Only CSP does not list that origin yet (q447). An ID attempt
carries no images — the document stays at the provider. The rejection select shows each code beside the
sentence the person will read, because the reviewer's reason goes to `admin_audit`, never to the person.

### 5. A decision that removes its form redirects

A decided attempt is no longer `review`, so its form is not rendered again and a returned message would be
unmounted with it (the P52 rule). The action redirects to the attempt with `?decided=<status>`, checked
against the closed list (q449).

### 6. What §40 gives no node goes on a page that exists

The chat-safety panel and chat extras P71 left sit on Matching Rules (q446); `snooze_statuses` is edited
on Travel/Snooze/Incognito through the existing `CatalogScreen`; Bee/Experiments names TASK-105 (q448).
Subscriptions ▸ Consumables was P68's and is linked, not rebuilt.

## Consequences

- The acceptance is a Playwright case that edits `match.default_expiry_hours` **in the console**, makes a
  match through the real API and asserts `expires_at − created_at` is the new value — the page's own claim
  that a change applies to the next match.
- A key added to a feature later must be added to `DATING_CONSOLES` to appear; the sweep fails a misspelt
  or doubly-homed key but cannot know a key was forgotten — the explained views and the table are read
  together in review.
- The verification CSP question (q447) must be settled before the admin policy enforces.
