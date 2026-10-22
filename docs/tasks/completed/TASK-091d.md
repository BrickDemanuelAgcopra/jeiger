- [x] TASK-091d · 2026-09-26 · PRD INT-1, MON-3 · Feature map §36 rows 1–2, §39 ("API plan builder … metering,
      invoicing, usage dashboards, abuse controls"), §40 (Integrations; Monetization ▸ API Plans & Metering) · The
      admin consoles over P91a–c's `/admin/api/*` and `/admin/integrations/*`. _Split from TASK-091._

  **What was built.**
  - **Integrations section** (`permission.api.read`, forms on `permission.api.manage`; nav built as `TASK-091d`):
    one pure table (`lib/integration-consoles.ts`) maps Maps, Payments, Email/SMS/Push, AI Providers, POS/CRM, Zoom
    and Game Server to provider kinds, and one screen draws each (`ProviderConsolePage`): per-kind provider tables,
    a form per provider drawing **only the controls `IntegrationAdminService` accepts** (`providerControls`: priority
    only on a failover kind, AI models only for a capability the vendor offers and never `embed`, a credential only
    for a `vault` secret), a blank number sent as `null`, where the primary is chosen (named and linked, never a
    second editor — q783), and one error log per kind with its own cursor. POS/CRM says it has no vendor (q766).
    The section page is the home of every kind no child names, the unfiltered error log and `integrations.*`.
  - **APIs/Keys/OAuth**: applications (status, `billingStatus`, tier, version; GET filters, offset paging) and each
    application's page — suspend with a reason / reinstate, keys and OAuth clients with revoke, usage by month,
    rollups, the business's invoices and the application's findings linked to their Trust & Safety case.
  - **Webhooks**: every endpoint (owner filter), register a platform endpoint with the `whsec_` secret shown once
    from the action's own result (a remounting panel so a second registration starts clean), the endpoint page (edit,
    disable, rotate — secret shown once — delete with confirmation, deliveries by status with the API's cursor, one
    delivery's payload and attempts, "Send again" only where `canRedeliver`), the signature recipe, the
    `outbound_webhooks` flag read-only and `webhooks.*`.
  - **Monetization ▸ API Plans & Metering** (a built child of the unbuilt Monetization section, pinned in
    `builtOrphans`): the plan builder (create a draft, edit every term, status buttons from `API_PLAN_TRANSITIONS` —
    **moved to contracts** so the service and the console read one table), invoices by status and findings read-only,
    and `public_api.*` with `business.api_fields` homed beside it (q783). A ticked scope with no field ticked still
    sells its resource (id only), because an absent resource is "not sold".
  - **Contracts**: `ApiApplicationPageSchema`, `ApiInvoicePageSchema`, `ApiAbuseDetectionPageSchema`,
    `IntegrationProviderListSchema`, `IntegrationErrorPageSchema`, `WebhookDeliveryPageSchema`, `WebhookTopicViewSchema`
    (the shapes five routes with no caller answered), `API_PLAN_TRANSITIONS`.
  - **`useKeptForm`** (`components/use-kept-form.ts`): the P88e/P88f "a refusal keeps what was typed" hook, shared by
    every new form except the two that carry a secret (whose reset is the point).
  - Docs: PRD §12 q780–q783, feature map §36/§39.

  **Files.** `packages/contracts/src/{public-api,integrations,outbound-webhooks}.ts`,
  `packages/contracts/test/console-wire.test.ts`; `apps/api/src/modules/monetization/public-api/plans/api-plan.service.ts`;
  `apps/admin/src/{lib/{integration-consoles,api-plans,webhook-consoles,nav}.ts, lib/server/integrations.ts,
actions/{integrations,api-plans}.actions.ts, components/use-kept-form.ts, components/integrations/{provider-forms,
provider-screen,provider-console-page,webhook-forms}.tsx, components/api/{plan-forms,application-forms,billing-tables}.tsx,
app/(admin)/integrations/{page.tsx, apis-keys-oauth/{page,[applicationId]/page}.tsx, webhooks/{page,[endpointId]/page}.tsx,
maps,payments,email-sms-push,ai-providers,pos-crm,zoom,game-server}, app/(admin)/monetization/api-plans-metering/page.tsx}`;
  `apps/admin/test/unit/{integration-consoles,api-plans,webhook-consoles,nav,server-boundary}.test.ts`;
  `apps/admin/e2e/{integrations.spec.ts,support/fixtures.ts}`; `docs/JEIGER_PRD.md`, `docs/jeiger-feature-map.md`,
  `Pending_Tasks.md`.

  **Verification.**
  - **Acceptance — Playwright `e2e/integrations.spec.ts` 5/5 on Chromium and WebKit** against a live `api-core`, signed
    in as the **Developer/API** role: a tier created in the console selling `places:read` + `name`, put on sale; the
    business (promoted to the `business` audience, its own plan selling `api.access`, q543) mints an application and a
    key on its portal API; the key reads its place as exactly `{id, name}` with `business.api_fields` set wider
    (`name, website, phone`); the tier widened to `website` **in the console** → the same key reads `{id, name,
website}`, never `phone`. Revoking the key on the application's page → the next call 401. Brevo's failover priority
    saves and survives a reload; Twilio (SMS, no failover) has no priority control. **Every read the console makes,
    held to the schema it is parsed with against the real API** (12 routes). A Read-only Auditor sees the tier, the
    providers and webhooks, and no form.
  - **Mutation checks**: the console sending only the first ticked field → the acceptance test fails (`website`
    missing); `providerControls` offering a priority everywhere → 20 unit failures; status controls from every status
    → 4; a ticked scope with no field dropped from `fields` → 1. All restored (compared byte for byte).
  - **Sweeps**: `a11y` (axe + one-h1 over every built node, now including these 12 pages), `csp`, `readonly` and this
    spec on both browsers — **44 passed**; the two `x` are the declared expected palette-contrast failure (exit 0).
  - Found by the browser: the catalogue's `currency`/`name`/`slug`/`description` fields made the tier's own "Currency"
    input one of three matches — renamed "Tier slug/name/description" and "Price currency" (P83d's rule), no `.first()`.
  - `pnpm format:check` ✓ · `pnpm lint` ✓ · `pnpm typecheck` ✓ (admin, contracts, api) · admin `next build` ✓.
  - `pnpm turbo run test --concurrency=1 --continue`: api **8,717 passed, 1 skipped, 11 failed** — all 11 in the
    untracked `test/quality/claude-md.test.ts` (the user's in-progress CLAUDE.md restructure, as at P91a–c); contracts
    2,553, config 68, game 49, ui 302, ui-native 324, admin 522, business 303, web 662, mobile 343 — all passed.
  - Not run: `test:integration` (no API behaviour changed — one constant moved and imported). No CLAUDE.md edit (the
    root file is mid-restructure in the working tree); the pattern is in the session report.
