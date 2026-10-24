- [x] TASK-091c · 2026-09-26 · PRD INT-1 · Feature map §36 row 1 ("keys, rate limits, provider priority, webhooks
      (retries, logs), error logs"), §40 (Integrations) · PDD §4, §5.1, §14, §21 · ADR-120 · The integration provider
      registry and outbound webhooks.

  **What was built.**
  - **Provider catalogue** (`@jeiger/contracts` `integrations.ts`): `INTEGRATION_PROVIDERS`, 27 named vendors keyed
    `<kind>.<name>` across §36's families; the unnamed ones (POS, CRM, reservations, analytics/BI, RTC, CDN) are
    kinds with no provider (q766). Each says where its secret lives: `environment` (names only, never values),
    `vault` (Zapier, Mailchimp — sealed through `CREDENTIAL_VAULT`, q775) or `none`. `integrationFailoverOrder` is
    pure and property-tested against a reference.
  - **Registry** (`modules/config/integrations`, `@Global()` through `ConfigModule`): `integration_providers`
    (enabled, failover priority, per-minute ceiling, AI failover models, sealed credential; **no rows seeded**, so
    nothing changes until an administrator writes one) and `integration_errors` (codes, never vendor messages,
    pruned as written). `acquire` fails open (q776); `recordError` never throws; rows cached 15 s per process.
  - **The four registries read it**: email and the geocoder fail over only to providers given a priority; AI also
    needs a model per capability on the secondary, never fails `embed` over, never fails over a guardrail, and keeps
    one timeout budget for the chain (a disabled primary resolves `disabled`, the AI console's fifth reason); CAPTCHA
    reads the switch, ceiling and log and never fails over — a disabled or rate-limited provider fails closed (q767).
  - **Console API** `/admin/integrations/{providers,errors}` (`permission.api.read`/`.manage`, audited without the
    credential): refuses a priority where no failover is read, models off AI, a model for `embed` or an unsupported
    capability, and a credential for an environment-held secret.
  - **Outbound webhooks** (`modules/notification/webhooks`): endpoints per business
    (`/businesses/:id/developer/webhooks`, `permission.developer.manage`) or platform (`/admin/integrations/webhooks`,
    audited); eight business-scoped topics projected to listed fields, never a user id (q770, q772); one delivery per
    (endpoint, event) by UNIQUE key; attempts on a new `webhooks` queue in `api-worker`, claimed by the instant the
    job carries, retried on `webhooks.retry_schedule_seconds` (~20 h), logged append-only (trigger), swept every
    5 min; resend by hand; `whsec_` secret shown once, sealed, rotated at once (q771); signed with the CMS push's
    HMAC, now shared as `signed-payload.ts` behind `@jeiger/contracts/{cms,webhook}-crypto`.
  - **SSRF**: `https`, no credentials/fragment, 443 or ≥ 1024, every resolved address outside RFC 6890's
    special-purpose ranges, checked at save and at every attempt, the socket pinned to the checked address, no
    redirects; `WEBHOOKS_ALLOW_PRIVATE_TARGETS` for development, ignored in production (q779).
  - **Switch**: flag `outbound_webhooks` (empty `gates`, off), asked only at register and fan-out (q769, q774).
  - **Also**: `credential` added to log redaction; `AUTH-6` contributors for both modules (detach the editor/creator,
    keep the rows); `test/support/integration-gate.ts` fake used by 21 existing suites whose constructors grew one
    argument.

  **Files.** `packages/contracts/src/{integrations,outbound-webhooks,signed-payload,webhook-crypto,cms-crypto,
config-keys,flag-keys,index}.ts`, `package.json` (subpath), tests `{integrations,outbound-webhooks,flag-keys}.test.ts`;
  `packages/config/src/env.schema.ts`, `apps/api/.env.example`; migration `1789008400000-IntegrationsAndWebhooks`;
  `apps/api/src/modules/config/integrations/*` (store, registry, module, admin service/controller/DTOs/module,
  data-rights), `config.module.ts`; `apps/api/src/modules/notification/webhooks/*` (store, transport, endpoint and
  delivery services, listener, errors, DTOs, two controllers, three modules, data-rights, constants);
  `modules/notification/{notification.module.ts,providers/email-provider.registry.ts}`,
  `modules/geo/geocoding/geocoding.service.ts`, `modules/ai/{ai.service.ts,providers/provider-registry.service.ts,
dto/admin-ai.dto.ts}`, `modules/identity/{captcha/captcha.service.ts,crypto/{credential-vault.port,pii-cipher}.ts}`;
  `app.module.ts`, `api-worker.module.ts`, `infra/queue/queue.constants.ts`, `logging/redaction.ts`; module READMEs
  (config, notification); `infra/helm/jeiger/{values.yaml,snapshots/*}`; `apps/admin/src/lib/ai-consoles.ts`; tests
  `test/modules/config/integrations.test.ts`, `test/modules/notification/webhooks.test.ts`,
  `test/integration/webhooks.integration.test.ts`, `test/support/integration-gate.ts`, 21 constructor call sites,
  `test/modules/ai/support/ai-fakes.ts`, `test/{admin-routes.e2e,redaction}.test.ts`,
  `test/contract/openapi-surface.json`, `test/quality/check-catalogues.snapshot.json`; docs ADR-120 + index, PRD §12
  q766–q779, PDD §4/§5.1/§14/§21, feature map §36, `Pending_Tasks.md` (091c done; 091d and 093 told about the
  routes).

  **Verification.**
  - `pnpm format:check` ✓ · `pnpm lint` ✓ · `pnpm typecheck` ✓ (13/13).
  - `pnpm turbo run test --concurrency=1 --continue`: api **8,717 passed, 1 skipped, 11 failed** — all 11 in the
    untracked `test/quality/claude-md.test.ts` (the user's in-progress CLAUDE.md restructure, as at P91a/b);
    contracts 2,545, config 68, game 49, ui 302, ui-native 324, admin 433, business 303, web 662, mobile 343 — all
    passed.
  - Acceptance — **failover (primary throws → secondary answers)**: `test/modules/config/integrations.test.ts` for
    email (SendGrid throws → Brevo with priority delivers; no priority → `AllProvidersFailedError`), geocoder (Google
    throws → Mapbox answers; alone the throw propagates; `none` never fails over) and AI (OpenAI 529 → Anthropic
    answers with its own configured model; no model → no failover; `embed` never fails over), plus CAPTCHA refusing
    `unavailable`. **Webhook retry + signature verification**: `webhooks.integration.test.ts` (Testcontainers, every
    migration, a real HTTP receiver): 500 then 200, both requests verified with the create's secret over the raw
    bytes, forged secret and tampered body refused, a late first job `stale`, attempt log `[500 http_500, 200]`,
    UPDATE on it refused by the trigger. Integration 54/54 with the touched `notification-pipeline` and `geo` suites.
  - Mutation checks: failover order ignoring priorities → 5 api + 2 contracts failures; signing a different body →
    2; `isForbiddenAddress` always false → 4; the claim ignoring its instant → the integration retry test fails. All
    restored.
  - Sweeps: `admin-routes` (two controllers listed), `requires-sweep`, `route-shadowing`, `public-routes`,
    `composition-roots`, `optional-injections`, `env`, `worker-env`, `redaction`, `throttle-buckets`,
    `check-catalogues` (five catalogues snapshotted), OpenAPI digest regenerated; Helm `verify.sh --update`.
  - **Live walk** (`db:migrate` applied the migration, `db:seed`; `dist/main.js` + `dist/worker.js` with the dev
    override; a receiver on `127.0.0.1:4010` answering 500 then 200): register with the flag off → 403 `flag`;
    flag on → 201 with `whsec_…` once (never in the list; the ciphertext does not contain it); a listing edit →
    first attempt 33 ms later, signature verified, 500; the retry **exactly 60 s later**, same delivery id, verified,
    200; the delivery detail shows both attempts; resend → a third verified 200; a platform endpoint from the console
    received the same event (audited `webhook.create`); a stranger business → 403; console: 27 providers, Brevo
    priority saved and audited, CAPTCHA priority → 422 `failover_unsupported`, SendGrid credential → 422
    `secret_is_environment`, Zapier credential sealed (`hasCredential`, audit without the value), unknown key → 400.
    Walk rows, the flag and the roles were removed; the local Blue Bottle listing's description now reads
    "Single-origin coffee." (its earlier value was not recorded). No failover was exercised live — no second email
    or AI vendor key exists locally; the unit suite covers it. `pnpm outdated`: only Expo-SDK mobile patches and the
    held `rrule-temporal`/`socket.io` — not upgraded (an Expo bump needs a device run).
