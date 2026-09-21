# `ai` module

**PRD areas:** `AI-1` · **Implemented by:** P27 · TASK-027 · **Source of truth:** PDD §4 `ai`, §11 embeddings · Feature map §33

Provider abstraction, prompt registry, guardrails, kill switch, usage and cost.

## What this module is for

Four later prompts call a model and none of them may know how: semantic search (P83) wants `embed`,
event and gift generation (P84) wants `run`, the media and safety detectors (P85) want vision, and
the AI receptionist (P99) wants speech. PDD §11 already says embeddings are "generated through the
`ai` module provider abstraction", so the seam has to exist before any of them do.

**P83b was the first caller, and it found the gap the port had left open.** `embed` and `transcribe`
have no `ai_prompts` row to read a `feature_key` off, so the caller names one — and for `SRCH-2`
the honest answer is `null`. Feature map §29 sells no tier of semantic, natural-language or voice
search, so a key would refuse **every** account at `can()`'s `plan` step rather than gate anything
(P83a's rule), and the indexer embeds with no account at all, so there are no plans to resolve
against in the first place. `AiGateKey` is where that argument is written out. `null` skips `can()`
and nothing else: the kill switch still refuses, an unconfigured provider still refuses, and a
_mistyped_ key is still `not_entitled` rather than a silent ungating. What stands in for the
capability on a call a person triggers is the route's session requirement and its throttle bucket —
assertions a reviewer checks on the controller, rather than a row in a matrix nobody wrote.

**P84a was the first _product_ caller, and it found two things no test without a route could.**
`run()` had no caller-side bound, so every caller raced a `setTimeout` of its own — which answers the
caller and leaves the vendor call running and being billed for. `AiRunOptions.timeoutMs` goes to the
adapter (`transcribe`'s rule: lower the ceiling, never raise it) and is what PRD §12 q112 was actually
missing; there is still **no queue**, because all three of P84a's callers are a person waiting on a
form. And a route gated `@Requires('<key>')` running a prompt whose `feature_key` is that same key was
charging the allowance **twice** and releasing one, since `EntitlementInterceptor` knows only the
guard's receipt — so `AiRunOptions.consume: false` lets such a caller say the route holds it. It is not
an ungating: `can()` still runs and still refuses at all six steps.

**P84b was the first caller that runs for _nobody_, and it made `ai_prompts.feature_key`
nullable.** A business digest and a lead summary are written by `api-worker` with no account in the
request; `can()` resolves plans against an account, so a key named on such a row would not restrict
the feature — it would refuse **every** call at the `plan` step (q543). `run()` now routes the row's
key through the same `assertGateKey` that `embed()` and `transcribe()` use, and `null` skips gate 3
and **nothing else**: the kill switch, the registry, `active` and the row's own `daily_limit` all
still run. For an unattended caller that `daily_limit` is counted against one shared bucket per
prompt, which makes it the real cost ceiling (q592). A non-null key must still be catalogued.

**P84c was the first caller that needed pixels, and it owns the `vision()` shape.** PDD §4 named
vision from the start and P27 left it half-built: all three adapters accept `images` on `chat` and
`AiService` never sent any, so the capability was configurable and reachable by nobody. `vision()`
is **`run()` with pixels** rather than a third gateless method beside `embed` and `transcribe` —
those two have no prompt row, and a vision call is a prompt with a template, guardrails, a
`feature_key` and a `daily_limit`. So the two share one private `complete()`, and three things
differ. The **capability is a parameter**, not read off the row: a row's capability picks the
provider, so resolving whatever it said would let a mistyped config key send a deployment's
photographs to the vendor it chose for chat; a row of the wrong capability is `unknown_prompt`.
`ai.max_images_per_call` **refuses rather than truncating** (`too_long`), because the prompt text is
what names the images (`I1`…`In`) and a shortened array asks a model about photographs it never
received — zero switches vision off per capability. And **nothing about an image is scrubbed**:
`scrubPii` reads text, a face is not something a regex removes, so what a model may be shown is
wholly the caller's decision. Its bytes come from `MEDIA_PIXELS` (`modules/content`), which hands
over a downscaled variant and never `original_key` — the original still carries its EXIF.
P85's detectors should need nothing more.

P84b also answered q112 for a queued call, without adding a queued `run()`: its callers are
**BullMQ jobs that call the synchronous `run()` themselves**, so "where does the result go" is "into
a column" and "who is told" is "nobody". That is why their `options.timeoutMs` is _longer_ than
P84a's (30 s and 20 s) — the bound stops one job occupying a worker slot rather than answering a
person.

**This module still ships no product feature of its own.** `ai_prompts` ships empty, and
`ai.providers`, `ai.models` and `ai.model_pricing` have no catalogued default — so on a fresh
deployment every call refuses at `unknown_prompt` or `no_provider` before a vendor is reached.

## The one export

```ts
constructor(@Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null) {}

const answer = await this.ai.run(promptKey, { prompt }, { userId, country }, { timeoutMs, consume: false });
```

`@Optional()`, because a worker or the indexer may not have `AiModule` — an absent engine is a
refusal, not a composition root that will not start (`composition-roots.test.ts` proves it).

`AI_ENGINE` and nothing else — the shape `FEE_ENGINE`, `LEDGER` and `RESTRICTIONS` take. A caller
supplies a prompt key, its variables and who is asking; it never learns which vendor answered, and it
cannot reach `ai_prompts`, a vendor SDK or `ai_usage_daily`. The module is `@Global()`, so inject the
token and import nothing.

Every refusal is an `AiRefusedError` with a closed `reason`, because "an operator turned AI off",
"this account is out of quota" and "there is no such prompt" have three different remedies and a
single `false` would make all three read as "AI is broken".

## Four gates, in order, and each is a different kind of no

| Gate                     | Refuses with                            | Where the rule lives                                 |
| ------------------------ | --------------------------------------- | ---------------------------------------------------- |
| `ai.enabled`             | `disabled`                              | a `config` row — the incident switch                 |
| the prompt registry      | `unknown_prompt`                        | `ai_prompts`, one active version per key             |
| `can()`                  | `not_entitled` (+ `can()`'s own reason) | the entitlement matrix, via `ai_prompts.feature_key` |
| `ai_prompts.daily_limit` | `prompt_limit`                          | the prompt row, read from `ai_usage_daily`           |

Then the guardrails: PII scrubbing, deny lists, and the input ceiling — `too_long` and `guardrail`.

**`ai.enabled` defaults to `true`,** which is safe only because everything else is empty. A kill
switch whose default is "killed" is one nobody tests until the day they need it. It **fails closed**:
an unreadable config store answers "off", because that is precisely the situation it exists for.

**`ai_prompts.plan_required` is stored, shown and never read.** The P27 prompt's column list names
it; CLAUDE.md forbids branching on plan names. Both are true at once only if the column is an
advisory label for the console, and the enforceable gate is `feature_key` → `can()`.

## The prompt registry

`ai_prompts(key, version, template, model, params, plan_required, daily_limit, token_limit)` plus
`feature_key`, `capability`, `guardrails_json`, `active`, `description`, `updated_by`.

**A version is never rewritten.** An edit is a new version and the old one stays readable — the
`fee_schedule` argument: a summary produced last March was produced by a specific template against a
specific model. `ai_prompts_key_version_unique` makes a rewrite impossible and
`ai_prompts_one_active_per_key` (partial, `WHERE active`) makes two live versions impossible.

A template is `{{var}}` substitution and **not Handlebars**, unlike the notification templates. Those
render email, where conditionals earn their keep; a prompt is a string handed to a model, and every
construct beyond substitution is a way for template logic to change what is asked without that being
visible in the stored template. A missing variable **throws** — a hole in a prompt produces a
plausible answer to the wrong question.

## Guardrails

Per prompt, never global: scrubbing is right for a summariser and wrong for an assistant asked "what
is my email". `scrubPii` is a pure function in `@jeiger/contracts` and returns **counts** of what it
removed, never what it found. Output is deliberately **not** scrubbed — a model's answer is JEIGER's
to show its own user, and redacting an address out of a summary of that user's own data would be the
feature quietly failing.

The input ceiling is `min(ai_prompts.token_limit, ai.max_input_tokens)`: a prompt may lower the
configured bound and never raise it. Tokens are estimated from a conservative character ratio rather
than a tokeniser dependency — it over-estimates, so the ceiling bites early, and the provider's own
reported usage is what the cost accounting uses.

## Usage, cost and the log

Two sinks, because they answer two questions:

| Sink                         | Question                                           | Carries an account? |
| ---------------------------- | -------------------------------------------------- | ------------------- |
| Cassandra `analytics_events` | what is the platform doing, at population level    | **No**              |
| Postgres `ai_usage_daily`    | what has _this account_ used, and what did it cost | Yes                 |

**The report slices four ways, and only one of them is bounded (P84c).** `AI_USAGE_DIMENSIONS` had
named `day`, `prompt`, `model` and `user` since P27 and `UsageReportService` shipped three;
`SLICE_KEYS` is now the one place a dimension becomes a key, so a fifth is a compile error rather
than a column nobody built. `byUser` is capped at the costliest `USAGE_TOP_ACCOUNTS` with the
remainder **summed** into `(other accounts)` — a column that does not add up to the total on the
same screen is a dashboard nobody can reconcile against an invoice — and calls with no account go
under `(platform)`, which on a deployment running the unattended prompts is most of the bill.

P21 fixed the rule that `analytics_events` carries no `user_id` until P89 owns an erasure contributor
for it, so it cannot answer the per-account question — and the daily aggregate, which can, gets a
`DataRightsRegistry` contributor that **detaches rather than deletes** (the counters are the
platform's own accounting of what it spent).

**Cost is micro-units of currency, priced per million tokens, and it is not a `transactions` row.**
Token prices are fractions of a cent, so minor units are too coarse; and a provider's bill is a
platform operating cost rather than a movement between a payer and a payee. An unpriced model costs
zero and the call is still counted.

**The log holds metadata and never the text.** Prompt key and version, model, provider, token counts,
cost, latency, outcome, and the _count_ of PII redactions. "Which prompt is expensive, failing or
slow" is answerable; "what did this person ask" is not. Confirmed with the user; ADR-034.

## Providers

`ai-provider.port.ts` is one narrow interface; `openai.adapter.ts`, `anthropic.adapter.ts` and
`google.adapter.ts` implement as much of it as their vendor and this build cover.
`ProviderRegistry.resolve()` refuses with four distinguishable reasons — `not_selected`,
`unsupported`, `no_adapter`, `no_key` — because they have four different remedies.

**There is no fallback between providers.** Quietly answering a Google call with OpenAI would send a
prompt, and whatever user content it carries, to a vendor the deployment did not choose. That is a
data-processing decision, not a resilience feature.

An adapter whose credential is not deployed stays registered and reports itself unconfigured, so the
console can say "no key" rather than "no such thing" — the `oauth.providers` rule.

## Config keys

`ai.enabled`, `ai.providers`, `ai.models`, `ai.model_pricing`, `ai.max_input_tokens`,
`ai.max_output_tokens`, `ai.max_images_per_call`, `ai.timeout_ms`, `ai.default_daily_limit`,
`ai.usage_retention_days`. Three have **no default** — which provider, which model, what it costs
are purchasing decisions, not platform ones.

Credentials are environment values (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GOOGLE_AI_API_KEY`) and
never `config` rows.

## Boundary rules (CLAUDE.md, Backend)

- Never read `ai_prompts` or `ai_usage_daily` from another module. Ask `AI_ENGINE`.
- Every admin route carries `@AdminOnly()` **and** `@RequiresPermission('permission.ai.manage')`, and
  every mutation writes `admin_audit` in the same transaction as the change.
- There is no kill-switch toggle here: `ai.enabled` is set through `/admin/config`, which is already
  audited. One switch, one write path, one record of who pulled it.

## What is still deliberately left out

Streaming (no caller yet), moderation detectors (P85) and text-to-speech (P99). RAG arrived with
P83a, the vector store with P83b and **vision with P84c** — `run()` with pixels, whose shape P85
inherits rather than redesigns.

A **queued** `run()` is still absent, and P84b is why it may never be needed. P84a's three callers
are synchronous, so a queue would have had to answer "where does the result go and who is told" for
a case whose answer is "back to the form". P84b's two callers are genuinely asynchronous and solved
it without touching this module: they are **BullMQ jobs that call `run()` themselves**, which gives
them retries, a dead-letter queue and a queue of their own for free. The bar for adding a queued
variant here is therefore a caller that needs a result it cannot wait for _and_ has nowhere to put
it — which P85's detectors and P99's receptionist should weigh against simply being jobs.
`run()` still blocks for up to `ai.timeout_ms`, and every caller still passes `options.timeoutMs`.

**`transcribe` arrived in P83b** (`SRCH-2`'s voice search) and is the same shape as `embed`: no
prompt row, so no template, no guardrail configuration and no `feature_key` to read. Its one extra
rule is that **the audio is never written anywhere** — it is a request body on its way to a vendor
and back as a string, and neither the log line nor `ai_usage_daily` carries a byte of it. Its
`options.timeoutMs` may lower `ai.timeout_ms` and never raise it, the rule
`min(ai_prompts.token_limit, ai.max_input_tokens)` states for input size.
