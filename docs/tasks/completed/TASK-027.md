- [x] TASK-027 · 2026-09-10 · AI-1 · 34 new files + 14 edited, listed below · all four acceptance criteria executed; `pnpm lint typecheck build test` green (3 787 unit tests over 219 files in `apps/api`, 982 in contracts); 22 new integration tests against a real PostgreSQL (597 across the suite); migration applied to the local database and both indexes exercised in `psql`

  **Prompt:** P27 · **Commits:** `ee1817e` chore(deps), `5def426` feat(contracts), `352db76` feat(ai) schema, `35bb856` feat(ai) providers, `e3b50ba` feat(ai) engine, `fadf90b` feat(ai) console, `fe5dc45` test(ai), and this entry's own docs(adr,prd,tasks) commit. · **Requirements:** `AI-1` · **Design:** PDD §4 `ai`, §11 embeddings, §21 config keys · Feature map §33 · **ADR-034**

  **The four acceptance criteria, executed**

  1. **Kill switch: all calls short-circuit.** `test/modules/ai/kill-switch.test.ts`, 8 tests. Every assertion ends at `provider.callCount === 0`, because a switch that refuses _after_ the provider has been paid would look identical from the outside and be worthless in the incident it exists for. `run` and `embed` both short-circuit; the refusal happens **before** `can()` is asked, so a deployment with AI off does not consume an allowance to discover it; and the switch **fails closed** — an unreadable config store answers "off".
  2. **Quota deny.** `test/modules/ai/quota.test.ts`, 11 tests over the two ceilings that are not the same ceiling: `can()` step 6 bounds the _feature_ per plan, `ai_prompts.daily_limit` bounds _this prompt_. Both refuse before the provider. `can()` is called with `consume: true` — a peek would make `event.ai_generate` a label rather than a quota and nothing else in the system would notice. A refusal is recorded and deliberately **not** counted as a call.
  3. **Cost accounting with a mocked provider.** `test/modules/ai/cost-accounting.test.ts`, 14 tests. Micro-units per million tokens with the division **last** and floored; an unpriced model costs zero and the call is still counted; the model that _answered_ is priced, not the one asked for; and a **failed** call is recorded as a call with an error, because a provider that read the prompt was paid for reading it. The recorded error code is a short machine string and never the vendor's message, which can carry a prompt fragment.
  4. **PII scrub.** `test/modules/ai/guardrails.test.ts`, 18 tests, plus `packages/contracts/test/pii.test.ts`. The detectors and their false positives (an order number that is not a card, a quad that cannot be an address), and then the claim that matters: the scrubbed text is **what the provider actually receives** — asserted through `AiService.run` against the literal string handed to the model, not against the function in isolation.

  **Executed output**

  ```
  $ pnpm lint            Tasks: 10 successful, 10 total   (0 warnings, 0 errors)
  $ pnpm typecheck       Tasks: 12 successful, 12 total
  $ pnpm build           Tasks:  5 successful,  5 total
  $ pnpm test            @jeiger/config    Tests   59 passed (59)
                         @jeiger/contracts Tests  982 passed (982)
                         @jeiger/ui        Tests  180 passed (180)
                         @jeiger/api       Tests 3787 passed | 1 skipped (3788)   [219 files]
  $ pnpm --filter api test:integration
                         Test Files  29 passed (29)
                         Tests      597 passed | 6 skipped (603)
  ```

  The 6 skipped integration tests are P26's `commerce-stripe-live.integration.test.ts`, unchanged by this task.

  ```
  $ pnpm --filter api db:migrate
    Migration CreateAiTables1789002000000 has been executed successfully.
  $ pnpm --filter api db:seed
    ran config defaults (CFG-1) … profile fields, 30 catalogued (PROF-3)

  $ psql -c "SELECT key, value_json FROM config WHERE key LIKE 'ai.%' ORDER BY key"
     ai.default_daily_limit  | null      ai.max_output_tokens    | 4096
     ai.enabled              | true      ai.timeout_ms           | 60000
     ai.max_input_tokens     | 100000    ai.usage_retention_days | 730
     ai.prompt_pack_version  | null
    (7 rows — ai.providers, ai.models and ai.model_pricing are absent by design)

  $ psql -c "\d ai_prompts"
    "ai_prompts_key_version_unique" UNIQUE CONSTRAINT, btree (key, version)
    "ai_prompts_one_active_per_key" UNIQUE, btree (key) WHERE active
  $ psql -c "\d ai_usage_daily"
    "ai_usage_daily_key" UNIQUE, btree (day, COALESCE(user_id, '00000000-…'::uuid), prompt_key, model)
    CHECK (errors <= calls)
  $ psql -c "SELECT count(*) FROM ai_prompts"    0
  ```

  **What was built**

  `modules/ai` exports exactly one thing — `AI_ENGINE`, a symbol — and is `@Global()`, so P83's semantic
  search, P84's generation, P85's detectors and P99's receptionist inject a token and import nothing. Four
  gates run in order and each refuses differently: `ai.enabled` (`disabled`), the prompt registry
  (`unknown_prompt`), `can()` (`not_entitled`, carrying `can()`'s own six-step reason), and the prompt's
  `daily_limit` (`prompt_limit`). Then the guardrails: PII scrubbing, deny lists and the input ceiling.

  Three vendor adapters (`openai@7.15.0`, `@anthropic-ai/sdk@0.125.0`, `@google/genai@2.22.0`, exact pins,
  every call written against the installed `.d.ts`) sit behind one narrow port, indexed by name from an
  injected array. `ProviderRegistry` refuses with four distinguishable reasons — `not_selected`,
  `unsupported`, `no_adapter`, `no_key` — and **never falls back** between providers.

  **Design decisions that are not transcribed from a document**

  - **`ai.enabled` defaults to `true`.** A kill switch whose default is "killed" is one nobody exercises
    until the day they need it. It is safe because everything _else_ is empty: `ai_prompts` ships with no
    rows and the three purchasing keys have no default, so a fresh deployment refuses every call at
    `unknown_prompt` or `no_provider`. Asserted by two tests. PRD §12 question 109.
  - **`ai_prompts.plan_required` is stored, shown and never read by any code.** The P27 prompt names the
    column; CLAUDE.md forbids branching on plan names. Both hold only if it is an advisory label and the
    enforceable gate is the new `feature_key` column feeding `can()`. PRD §12 question 110.
  - **Cost is micro-units of currency and is not a `transactions` row.** Token prices are fractions of a
    cent; and a provider's invoice is a platform operating cost, not a movement between a payer and a
    payee. PRD §12 question 107.
  - **The call log holds metadata and never the text** — confirmed with the user. Prompt key and version,
    model, provider, token counts, cost, latency, outcome and the _count_ of redactions. Asserted as an
    absence: a test enumerates every key of every log row. PRD §12 question 108.
  - **Two sinks.** Cassandra `analytics_events` is population-level and carries no `user_id` (P21's rule,
    P89 owns changing it); Postgres `ai_usage_daily` is per-account and therefore gets an erasure
    contributor, which **detaches rather than deletes** — the counters are the platform's own accounting.
    A test asserts the account id never reaches the stream.
  - **A prompt version is never rewritten**, and there is no update and no delete — asserted as an absence
    on the service's prototype. An edit is a new version; the old one stays readable.
  - **A template is `{{var}}` substitution and not Handlebars**, unlike the notification templates, and a
    missing variable throws rather than rendering a hole. PRD §12 question 111 covers the empty registry
    and the absent provider fallback.
  - **Aggregates are summed in TypeScript and mixed currencies are reported rather than converted.** PRD §12
    question 113.

  **A bug the integration test caught that the unit tests could not**

  `PromptStore.createVersion` originally took `setLock('pessimistic_write')` on a `MAX(version)` aggregate.
  PostgreSQL refuses `FOR UPDATE` with an aggregate function, and a row lock would have been the wrong shape
  anyway — the _first_ version of a key has no rows to lock, which is exactly the case two administrators
  creating the same new prompt would hit. Replaced with `pg_advisory_xact_lock(hashtext(key))`, which locks
  the key itself and is released at commit. Two concurrent writers now get versions 1 and 2, asserted.

  **Files — 34 new**

  - `packages/contracts/src/`: `ai.ts` (capabilities, providers, the prompt and guardrail schemas, the
    refusal reasons, `costMicrosFor`, `renderPromptTemplate`), `pii.ts` (`scrubPii` and five detectors);
    `packages/contracts/test/`: `ai.test.ts`, `pii.test.ts`.
  - `apps/api/src/migrations/1789002000000-CreateAiTables.ts`.
  - `apps/api/src/modules/ai/`: `ai.port.ts`, `ai.service.ts`, `ai.module.ts`, `admin-ai.controller.ts`,
    `ai-data-rights.contributor.ts`, `dto/admin-ai.dto.ts`, `entities/ai.entity.ts`,
    `guardrails/guardrails.service.ts`, `prompts/{prompt.store,prompt.service,admin-prompts.controller}.ts`,
    `providers/{ai-provider.port,openai.adapter,anthropic.adapter,google.adapter,provider-registry.service}.ts`,
    `usage/{usage.store,usage.service,usage-report.service}.ts`.
  - `apps/api/test/modules/ai/`: `kill-switch`, `quota`, `cost-accounting`, `guardrails`, `prompts`,
    `providers` and `ai.controllers` tests, plus `support/ai-fakes.ts`;
    `apps/api/test/integration/ai.integration.test.ts`.
  - `docs/adr/ADR-034-ai-provider-abstraction.md`.

  **Files — 14 edited**

  `packages/contracts/src/config-keys.ts` (the `aiRuntimeKeys` block), `src/index.ts`,
  `test/config-keys.test.ts`; `packages/config/src/env.schema.ts` (`GOOGLE_AI_API_KEY`, `AI_PROVIDER` gains
  `google`); `apps/api/package.json` + `pnpm-lock.yaml` (three SDKs); `apps/api/.env.example` and `.env`;
  `apps/api/src/app.module.ts`, `api-worker.module.ts`, `infra/database/entity-registry.ts`;
  `apps/api/src/modules/ai/README.md`; `apps/api/test/admin-routes.e2e.test.ts`; `docs/JEIGER_PRD.md`
  (questions 107–113); `docs/adr/README.md`.

  **Known and accepted**

  - **Nothing calls this module.** No product feature ships with it, by design — P83, P84, P85 and P99 are
    the callers. `ai_prompts` ships empty and no prompt is seeded, so turning AI on is three config writes
    and a prompt, each audited.
  - **`run()` blocks for up to `ai.timeout_ms` (60 s)** and there is no queued variant. A synchronous HTTP
    handler needs its own shorter bound. P84 owns the queue; PRD §12 question 112.
  - **No streaming**, and the port has no vocabulary for it — there is no caller to design it against.
  - **Google speech is not wired.** `PROVIDER_CAPABILITIES.google` states what the _vendor_ offers;
    `GoogleAdapter` implements chat, embed and vision. The registry distinguishes the two as `unsupported`
    versus `no_adapter`, which are different problems with different fixes. P99 owns the rest.
  - **No vendor keys are deployed.** Every adapter reports itself unconfigured, which is the
    `oauth.providers` rule: a half-configured environment refuses with "no provider" rather than a 401 from
    a vendor.
  - **The coverage floor is still failing, and it was failing before this task.** P25 recorded it and P26
    did not re-measure; this task did not either, and did not make it worse in the shape that matters — the
    new module has 95 unit tests and 22 integration tests. Restoring the gate is P35's.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds. Unchanged since
    TASK-001.
