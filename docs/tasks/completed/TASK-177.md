- [x] TASK-177 · 2026-10-25 · EVT-18 · PRD §12 q1269, q1286 (new) · **Design with Canva** — on the Meetup form: connect Canva (OAuth code + PKCE S256, a single-use session-bound `state`), open the event's 1080×1080 design, bring the export back through the upload pipeline as the event's cover (`cover_media_id`), disconnect; the client secret in `api-core` alone; flag `canva` off everywhere (production stays off until Canva approves the app).

## Entry point

TASK-172's poster picker is not on `main`, so the entry point is a flagged **Design with Canva** panel under the Meetup form's cover photo (`/events/:id/edit`, Details; creating a Meetup opens that page). It is one self-contained client component, `apps/web/src/components/events/canva-cover.tsx` (`CanvaCover`: its own form, CSRF token and event id), so TASK-172's picker can take it as it is. The import sets the existing `cover_media_id` through the event's own `PATCH /events/:id`, exactly as an uploaded cover is set; the content module never writes the event.

## Scopes — least privilege (checked against Canva's Connect API reference, re-read 2026-10-25)

| Scope                           | Endpoint it serves                               | Why                                                                            |
| ------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------------------ |
| `design:content:write`          | `POST /v1/designs`                               | create the event's 1080×1080 custom design                                     |
| `design:meta:read`              | `GET /v1/designs/{designId}`                     | a fresh edit URL (they last 30 days) when the host opens the same design again |
| `design:content:read`           | `POST /v1/exports`, `GET /v1/exports/{exportId}` | export the design as a 1080×1080 PNG (page 1) and wait for the job             |
| ~~`asset:read`~~ (registered)   | —                                                | **unused**: nothing reads the Canva library                                    |
| ~~`asset:write`~~ (registered)  | —                                                | **unused**: nothing uploads to the Canva library                               |
| ~~`profile:read`~~ (registered) | —                                                | **unused**: no Canva name or avatar is read                                    |

The token (`POST /v1/oauth/token`) and revoke (`POST /v1/oauth/revoke`) endpoints need no scope. The authorization request asks for the three kept scopes only (`CANVA_SCOPES`, asserted by unit, integration and Playwright). **The owner can untick `asset:read`, `asset:write` and `profile:read` in Canva's developer portal before review.**

## What Canva's docs say, and what the code does (read 2026-10-25)

- Token: `POST https://api.canva.com/rest/v1/oauth/token`, form-encoded, client authenticated with HTTP Basic (`client_id:client_secret`); `authorization_code` with `code`, `code_verifier`, `redirect_uri`; `refresh_token` with `refresh_token`. Answer: `access_token`, `refresh_token`, `expires_in` (≈ 4 h, read, never assumed), `scope`.
- **Refresh rotation:** "Each refresh token can be used only once. The response includes a new access token, its expiry, and a new refresh token." So a refresh runs under the connection's row lock (`SELECT … FOR UPDATE`), re-reads whether another request already refreshed, and stores the new pair in the same transaction; an answer without a new refresh token is refused. `400`/`401`/`403` → `reconnect`; `429`/`5xx`/network → "try again", nothing changed.
- Revoke: revoking the refresh token ends its lineage and the consent — done on disconnect and on erasure, best effort.
- PKCE: verifier 43–128 characters of `[A-Za-z0-9-._~]` (here 86), challenge `base64url(sha256(verifier))`, `S256`; `state` high-entropy and unique per request (here 256 bits), never carrying the verifier.
- Export: `POST /v1/exports` `{ design_id, format: { type: 'png', width: 1080, height: 1080, pages: [1] } }`, `GET /v1/exports/{id}` → `job.status` `in_progress|success|failed`, `job.urls` on `export-download.canva.com`, valid 24 h. Fetched by `api-core`: `https` only, a host in `canva.export_hosts`, redirects refused, at most `canva.export_max_bytes` counted as it arrives, streamed to a temporary file, then `MediaService.ingest` — magic bytes, `limitInputPixels`, EXIF strip, re-encode, moderation.

## Docs

- `docs/JEIGER_PRD.md` EVT-18 (the interim entry point), §12 **q1286** (numbered after window 2's q1271–q1285 so the two do not collide).
- `docs/JEIGER_PDD.md` §8.13 (`canva_connections`, `canva_designs`, the routes, the gates) and §21 (seven `canva.*` rows). Feature map "Invitation Style" row. `docs/tasks/pending/TASK-177.md` deleted (this file already held the ID; #159's layout). `infra/helm/jeiger/docs/SECRETS.md` (the `--canva-secret` mode).

## Code

- **Contracts** `canva.ts`; flag `canva` (off) **gating `canva.design` in `can()`** (32 of 69 keys gated, under the half `leaves most feature keys unflagged` holds); key `canva.design`; config `canva.client_id` (`''`), `canva.redirect_uris` (`[]`, the allow-list), `canva.authorize_url`, `canva.api_base_url`, `canva.export_hosts`, `canva.export_max_bytes` (10 MiB), `canva.export_wait_seconds` (20).
- **Config package** `canvaEnv.CANVA_CLIENT_SECRET` (`secret().optional()`) in `apiEnvSchema` only; sealed into `jeiger-api-core` alone. `.env.example` carries a made-up local value (CI's e2e jobs copy it; the fake Canva accepts any secret).
- **API** (content module, `canva/`): migration `1789012570000` — it sorts below #151's `1789012600000`, which is harmless: the tables are independent and TypeORM runs every unapplied migration, whatever it sorts after. It creates two tables (a `${list(X)}` CHECK, `bytea` token envelopes); `CanvaHttp` (Basic client auth, the documented bodies, `pkcePair`, no response body in any error, `allowedUrl` — production: Canva's hosts and the listed export hosts over `https`; loopback only outside production —, the capped streamed download); `CanvaService` (state bound to account **and session**, single use even for two concurrent callbacks — only the caller whose `DEL` removed it goes on; the refresh under the row lock; design open/reopen; import → `ingest`; revoke on disconnect and erasure); `CanvaController` (`@Requires('canva.design')` on status, connect, callback, design, import; disconnect waived `self-service`; auth throttle on connect/callback); `CanvaDataRightsContributor`; `CREDENTIAL_VAULT` fields `canva_connections.access_token`/`.refresh_token`; log redaction gains `refresh_token`, `code_verifier`, `codeVerifier`.
- **Web**: `GET /api/canva/callback` forwards `code` + `state` with the session to `POST /me/canva/callback` and does nothing else (relative 303, `no-referrer`, `no-store`; no secret); `actions/canva.actions.ts`; `CanvaCover`, drawn only where `gateAll(['canva.design'])` allows, the event is a Meetup and Canva is available. Messages en/es.
- **Infra**: `seal-app-secrets.sh <env> --canva-secret` — `read -s` twice, the value piped to `kubectl … --from-file=CANVA_CLIENT_SECRET=/dev/stdin` (never an argument, never echoed, never on disk), merged into `jeiger-api-core` with `kubeseal --merge-into` on a copy, every other key's ciphertext checked unchanged. **Before it asks** (the prod operator's #158 review), the committed `jeiger-api-core` manifest is held to the live SealedSecret key by key — `held_to_cluster`, the `--stripe` mode's check (#156) hoisted into one function both modes call, with its `sealed_entries` reader; any key that differs, or a live object it cannot read, refuses and seals nothing. `canva` in both phase flag lists (held).

## Staging Sealed Secret — DRAFT for the owner

The block is `infra/k8s/data/evidence/task-177-staging-canva-secret.blocks.txt` on `ops/task-177-staging-canva-secret` (v2 after the operator's review: the staging deploy of the release containing this PR, the ancestry check, V1 and R1, and the owner's config, flag and entitlement writes); it runs only after this PR merges and after the prod operator's ack of its sha256. Production stays off until Canva approves the app.

## Verification

Locally (owner's rule, 2026-10-25): `pnpm lint`, `pnpm typecheck`, `pnpm format:check` only. Every suite ran on the CI VPS runners; the PR's run is the evidence:

- CI run: cited in PR #158 and in the prod operator's verdict — not here, so no docs-only commit follows the run (operator, 2026-10-25).

Tests added or changed: unit `canva-http.test.ts` (token bodies, Basic auth, rotation required, no body in errors, `allowedUrl`, the download cap, the scope table, PKCE), `redaction.test.ts` (+1, a Canva token answer and the verifier through real pino), `seal-app-secrets.test.ts` (+7: only `CANVA_CLIENT_SECRET` into `jeiger-api-core`; `read -s` twice, piped, never in argv or a file; `held_to_cluster jeiger-api-core` before the first prompt, one shared helper; and `held_to_cluster` itself run in bash against a stubbed `kube` — every key equal passes, one key different refuses, a key missing live refuses, an unreadable SealedSecret refuses; `--stripe`'s case now asserts it calls the same helper before its prompts), web `canva-actions.test.ts` (import then the cover `PATCH`; no cover on a refused import; the callback); contracts flag/feature counts; integration `canva.integration.test.ts` against PostgreSQL, the real `PiiCipher` and a loopback fake Canva (PKCE, Basic, ciphertext only; state per account and session, single use under a race; one refresh for three concurrent requests; refused refresh → `reconnect`; a 503 refresh changes nothing; one design per person and event; editors only; import from an allowed host under the cap; unavailable when the redirect URI is not listed; erasure revokes then deletes); Playwright `meetup-canva.spec.ts` with the flag on against a fake Canva (connect → consent → callback → design → bring back as the cover, `events.cover_media_id` naming re-encoded media → disconnect, revoked; axe on the panel).

## Follow-ups

- The phone has no Canva entry (the web only).
- TASK-172 moves `CanvaCover` into the poster picker.
- Staging: the DRAFT block (v2) — the owner writes `canva.client_id`, `canva.redirect_uris = ["https://staging.jeiger.com/api/canva/callback"]`, the `canva` flag and the default consumer plan's `canva.design` cell in staging's admin console. Production: after Canva's review.
