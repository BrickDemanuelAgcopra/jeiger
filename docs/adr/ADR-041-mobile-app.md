# ADR-041 — The mobile app, and the push transport it exists to complete

**Status:** Accepted · P34 · TASK-034 · 2026-09-12
**Requirements:** `HOME-1`…`HOME-4`, `HOME-7`, `BIZ-5`, `BIZ-6`, `SRCH-1`, `PROF-1`…`PROF-3`, `PROF-5`, `COL-1`, `REV-1`, `SOC-1`, `INB-1`, `NOT-1`, `AUTH-1`, `AUTH-2`, `AUTH-4`…`AUTH-6`, `AUTH-8`, `PLAN-2`, `TAX-1`…`TAX-4`, `GEO-2`
**Feature map:** §2, §6, §10, §11, §13, §14, §19, §20, §24, §28, §30, §31
**Supersedes:** nothing. **Builds on:** ADR-012 (the native design system), ADR-036/037 (the consumer surfaces, whose screens this mirrors), ADR-024 (the notification pipeline)

---

## Context

`apps/mobile` had been the TASK-001 placeholder since the repository was
created. Two things were waiting on it.

**PRD §8 promises iOS and Android at Phase-1 parity with web.** Every consumer
surface existed (`apps/web`, P28–P30) and none of it existed on a phone, though
`packages/ui-native` already held the whole React Native design system (P04c).

**`NOT-1`'s push channel had no transport.** 41 catalogued templates name
`push`, and `providers/push.adapter.ts` reported itself unconfigured — its own
header saying why: _"device tokens are registered by `apps/mobile`, which does
not exist yet, so every push would have zero recipients."_ Until a device
registered a token, every push job dead-lettered.

The decisions below are the ones that were not obvious, each with what was
rejected and why.

---

## 1. A push token is a delivery address, not a session device

`device_tokens` is a new table in **`modules/notification`**, which already owns
every other per-user delivery row (`notification_preferences`,
`suppression_list`, `inbox_items`).

The obvious alternative was `identity`'s existing `user_devices`, and it is
wrong on both counts. That table is the PDD §15 _session_ binding — a
`device_hash`, a hashed IP, a refresh-token family — and it lives in the module
whose tables no other module may read. A push token has a different lifecycle
from a session: it survives a sign-out, it changes when the OS decides to, and
it must be usable after the session that registered it is gone. Putting it there
would have made the notification worker read `identity`'s tables, which the
module rule forbids for exactly this reason.

**The token is stored in the clear**, with a `token_hash` unique index. The
precedent is `businesses.email`: _"not an account identifier — which is why it is
not a `PiiCipher` column."_ FCM and APNs are _addressed by_ the token, so an
encrypted column would have to be decrypted on every send; `PiiCipher` is not
exported from `identity` anyway; and the hash is what keeps the raw value out of
an index.

## 2. `token_hash` is unique across the table, not per user

A handset changes hands. If the index were `(user_id, token_hash)`, the previous
owner's row would survive and every notification for _their_ account would be
delivered to the new owner's phone — a privacy breach with no symptom on either
device.

So registration is an upsert on `token_hash` alone, which re-points the row at
the new owner. The cost is that a shared device can only receive for one account
at a time, which is the correct trade: silently wrong delivery is worse than
absent delivery.

## 3. `targetsFor` fails open to an empty list

`DeviceTokenService.targetsFor` swallows a database failure and returns `[]`,
and `disable` swallows failures too.

Throwing would be the defensible-looking choice and is worse. The dispatcher
calls this for every push recipient of all 41 templates; one Redis or Postgres
blip would dead-letter the entire push queue, and BullMQ's retry would replay
the whole burst. Returning nothing produces exactly one `notification_log` row
per recipient saying `no_address` — which is the same thing a device-less
recipient produces, and is the row that makes _"why did this user not get it?"_
answerable.

## 4. The native device token, not the Expo push token

`src/lib/push/register.ts` calls `getDevicePushTokenAsync()`, not
`getExpoPushTokenAsync()`.

Expo's push service is the easier path and would put a third party between
JEIGER and every notification it sends, including the transactional Account
family. The FCM and APNs adapters talk to Google and Apple directly —
`jose` RS256 for FCM's JWT-bearer grant, `node:http2` with an ES256 provider
token for APNs (undici's `fetch` cannot speak HTTP/2, which is why APNs is the
one place in the codebase using `node:http2` by hand). **No new backend
dependency** was added for either.

## 5. `RegisteredDeviceSchema` has no `token` field

The device list a user sees, and the `AUTH-6` export, carry
`tokenFingerprint` — twelve characters of the hash — and never the token.

A settings screen listing "iPhone 15, last seen Tuesday" needs to distinguish
two devices, which a fingerprint does. Returning the token would put a live
push credential in a response body, a client log and an exported ZIP the user
emails to themselves. `toRegisteredDevice()` is the only projection, so there is
one place to audit.

## 6. Versions are pinned to the Expo SDK, against CLAUDE.md's own rule

CLAUDE.md says _"install only the latest stable"_. For the packages an Expo SDK
bundles, that rule produces a broken app, and `apps/mobile/scripts/check-sdk-pins.mjs`
enforces the exception by comparing both `apps/mobile` and `packages/ui-native`
against `expo/bundledNativeModules.json`.

This was not a theoretical concern. `react-native@0.87.1` was the registry's
latest; SDK 57 bundles `0.86.3`:

- `@expo/metro-config` requires `react-native/rn-get-polyfills`, which 0.86
  ships and 0.87 removed. `expo export` died **after bundling 3,535 modules**.
- 0.87 replaced React Native's `AbortSignal` polyfill (`abort-controller@3.0.0`,
  instance side only, no statics) with a real implementation and added
  `static timeout` / `static any` to its **types**. The API client's request
  deadline was written as `AbortSignal.timeout(ms)` + `AbortSignal.any([...])` —
  standard, correct, type-checked — and
  `TypeError: AbortSignal.timeout is not a function` on the runtime that ships,
  thrown before `fetch` was ever called, on **every request**. An app that
  cannot sign in, on a signed release, with nothing in the suite to say so.

The second one is the reason this is an ADR entry rather than a comment: a
version mismatch here is not "slightly behind". It is a set of type declarations
describing a different runtime, so the type checker stops being evidence.
`src/lib/api/http.ts` hand-rolls the deadline from `AbortController` +
`setTimeout` (and must not read `signal.reason`, which the polyfill also lacks);
`test/http-deadline.test.ts` reproduces the exact `TypeError`.

Jest 30 and TypeScript 7 are the two _deliberate_ deviations the other way —
`expo install --check` wants 29 and 6 — because they are the monorepo's
toolchain and do not ship in the app. `jest-expo@57.0.5` declares no peer on
`jest` at all, so nothing conflicts.

## 7. Four lint rules that oxlint cannot express

`scripts/check-native-rules.mjs`, for the same reason
`packages/ui-native/scripts/check-tokens.mjs` exists: React Native has no
compile step over styles or storage, so `backgroundColor: '#E7733A'` is as valid
to the runtime as a token.

`.oxlintrc.json` covers the _import_ of AsyncStorage. The script covers what an
import rule structurally cannot: exactly **one** file may import
`expo-secure-store` (a second module reading the keychain directly is how a
token reaches a log line, and no import rule can see that); no storage API
reached by name; `process.env` in exactly one module; no literal colour, font or
spacing. A fifth rule, the SDK pin check above, lives in its own script because
it reads manifests rather than source.

## 8. The Expo Router file tree _is_ the deep-link space

`app/biz/[slug]/index.tsx` is `jeiger://biz/nori-ramen` and
`https://jeiger.app/biz/nori-ramen`; there is no second routing table to keep in
step.

`src/lib/deep-links.ts` validates against `DeepLinkTemplateSchema` from
`@jeiger/contracts` — the same allow-list `apps/web` uses — and returns `null`
for anything else. Two refusals matter: an `https` link is accepted **only from
our own origin**, without which a push carrying somebody else's URL would be
routed as though it were ours; and `..` is refused separately, because an
allow-list cannot express traversal. A push payload's destination goes through
the same function, not a looser one.

## 9. Pinning refuses to be misconfigured rather than warning

`plugins/with-tls-pinning.js` throws on fewer than two pins, and on a duplicate.

A warning would be the polite choice and would be ignored. One pin is an app
that bricks itself on the next certificate rotation — every handshake fails, and
the fix is a store release that takes days to reach users. A duplicate satisfies
a count and is not a backup. The plugin is also a **no-op for development**,
because a dev build talks to `http://localhost` over a Metro tunnel with no
certificate to pin, and pinning there is how pinning gets switched off wholesale
and never switched back on. It writes no `expiration`: Android stops enforcing an
expired pin-set, which is its own escape hatch against bricking and also a
security control that silently lapses.

---

## Consequences

**Good.** Push works for all 41 templates without a single caller changing —
`DispatchProcessor` looks up devices for any recipient that has a `userId` and
no explicitly supplied targets. The app's gating is the same `can()` decision
`apps/web` makes, so no screen knows a plan or a region name. The SDK pin check
turns the class of bug that cost this task two debugging cycles into a lint
failure.

**Accepted costs.** A shared handset receives for one account at a time (§2).
The pins lag the registry by an SDK cycle (§6) — the trade is an app that
bundles. Four composite profile field types (`PROF-3`) render read-only and are
deferred to P72/P73, which own their editors.

**Unverified, and recorded under PRD §12 rather than claimed.** The EAS build is
unrun (no Expo account, no local Android SDK or Xcode); `expo export` for both
platforms and `expo config --type introspect` are what _is_ executed, and they
are what fails first when a config or a dependency is wrong. The Detox suite is
unrun for the same reason, compounded by `@config-plugins/detox` peering on
`expo@^53`; `TASK-035` owns it. FCM and APNs are not exercised against the real
services — no credentials are provisioned — so `isConfigured()` keeps the channel
honestly dark. The map has no tile layer, which needs an operator's choice of
provider and key.
