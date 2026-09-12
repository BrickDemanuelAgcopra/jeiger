# ADR-034 — The AI provider abstraction, the prompt registry, the kill switch and cost

**Status:** Accepted · **Date:** 2026-09-10 · **Prompt:** P27 · TASK-027
**Requirements:** `AI-1` · **Design:** PDD §4 `ai`, §11 embeddings, §21 config keys · Feature map §33

## Context

`AI-1` was the last P1 requirement with no code behind it. `modules/ai` was a
README-only scaffold from P04, and four later prompts are blocked on it:
semantic search (P83) wants `embed`, event and gift generation (P84) wants
`run`, the media and safety detectors (P85) want vision, and the AI
receptionist (P99) wants speech. PDD §11 already states that embeddings are
"generated through the `ai` module provider abstraction", so the seam had to
exist before any of them.

Everything downstream was already in place and unused: `ai.models` and
`ai.prompt_pack_version` were catalogued config keys with no reader; `aiEnv`
(`AI_PROVIDER`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `AI_DEFAULT_MODEL`) was
in `apiEnvSchema`; `permission.ai.manage` gated no route; the flags
`ai_assistant` and `ai_photo_feedback` gated `ai.assistant` and
`photo.insights`; and `AnalyticsEventsService`'s own header named
`ai.completion` as a future producer.

Feature map §33 gives the console — "Models/prompts/guardrails · Kill switch ·
Usage/cost/errors/logs" — and names no number, no vendor and no retention
period. PDD §4 gives the module's remit in one line. **This prompt ships no
product feature**, so every decision below had to be made without a caller to
test it against; each says what it is answerable to.

## Decision

### 1. One port, `AI_ENGINE`, and four gates behind it

A consumer asks "run this prompt for this person" and gets an answer or a typed
refusal. It never learns which vendor answered, and it cannot reach
`ai_prompts`, a vendor SDK or `ai_usage_daily` — the shape `FEE_ENGINE`,
`LEDGER` and `RESTRICTIONS` already take, for the same reason: four modules in
four later prompts will call this and none of them should be able to bypass a
gate by reaching past it.

The gates run in this order and each is a different kind of no:

| Gate                           | Refuses with     | What it protects                                        |
| ------------------------------ | ---------------- | ------------------------------------------------------- |
| `ai.enabled`                   | `disabled`       | the platform, during an incident                        |
| the prompt registry            | `unknown_prompt` | against calling a model with a template nobody approved |
| `can()` (all six PDD §6 steps) | `not_entitled`   | the plan, the flag, the region, the role, the quota     |
| `ai_prompts.daily_limit`       | `prompt_limit`   | one expensive prompt eating a whole allowance           |

`AiRefusedError` carries a closed `reason`, and `not_entitled` also carries
`can()`'s **own** deny reason rather than a second vocabulary for the same
thing: a client renders an upgrade prompt for `plan` and "not in your country"
for `geo`, and collapsing both into "AI is unavailable" would make those
indistinguishable.

The kill switch is checked **first**, before `can()`. A deployment with AI
switched off should not be consuming an allowance to discover it.

### 2. `ai.enabled` defaults to `true`, and that is safe because nothing else does

A kill switch whose default is "killed" is one nobody exercises until the day
they need it, and a switch nobody has exercised is a switch nobody trusts.

It is safe here because a fresh deployment refuses every call anyway:
`ai_prompts` ships **empty** (a prompt is copy, and copy is an administrator
decision — the `notification_templates` position), and `ai.providers`,
`ai.models` and `ai.model_pricing` have **no catalogued default**. So the
observable behaviour on a fresh database is `unknown_prompt` or `no_provider`,
and the switch is on and testable from the first day.

It **fails closed**. `ai.enabled` has a default, so the only way reading it can
throw is an unreachable config store — which is exactly the situation the
switch exists for, and exactly when answering "on" would be worst. This is the
opposite of `FEE_ENGINE`, which fails toward resolving a fee, and for the
opposite reason: a fee that fails to resolve costs a commission, while an
unreadable kill switch during an incident is the switch not working.

### 3. `ai_prompts.plan_required` is stored, shown, and never read

The P27 prompt's column list names it. CLAUDE.md says "never branch on plan
names or regions in code". Both are true at once only if the column is an
**advisory label**: the console shows "this prompt is for Premium", and the
enforceable gate is a `feature_key` column feeding `can()`, where "which plan
grants what" is data in the entitlement matrix.

`AiService` never reads `plan_required`. The column's own schema comment and the
DTO say so in as many words, because a column that looks like a gate and is not
is the kind of thing a later prompt would start enforcing by accident.

### 4. A version is never rewritten

`ai_prompts_key_version_unique` makes a rewrite impossible; the partial
`ai_prompts_one_active_per_key` (`WHERE active`) makes two live versions
impossible. An edit is a new version and the old one stays readable.

The `fee_schedule` argument, applied to text: a summary produced last March was
produced by a _specific_ template against a _specific_ model, and editing that
row in place erases the only record of what produced it. Creating and
activating are separate, separately audited calls, so a typo is not a
production change.

Version numbers are assigned under a **transaction-scoped advisory lock** on the
key rather than `SELECT … FOR UPDATE`: PostgreSQL refuses `FOR UPDATE` on an
aggregate, and a row lock would be the wrong shape anyway — the _first_ version
of a key has no rows to lock, which is precisely the case two administrators
creating the same new prompt would hit. (The integration test caught this; the
unit tests could not.)

### 5. A template is `{{var}}` substitution, not Handlebars

The notification engine renders Handlebars then MJML, and is right to: it
produces email, where conditionals and loops earn their keep and the output is
HTML a human reads.

A prompt is a string handed to a model. Every construct beyond substitution is a
way for template logic to change what the model is asked without that being
visible in the stored template — and the stored template is the thing an
incident review reads. A missing variable **throws** rather than rendering
empty: a hole in a prompt produces a plausible answer to the wrong question,
which is worse than an error because nobody finds out.

Values are substituted verbatim. There is no escaping, because there is no
syntax to escape _into_: a model reads prose. What stands against a value
carrying an instruction is the guardrails' `denyInput` and, from P85, a real
injection detector — not an escaper that would give false assurance.

### 6. PII scrubbing is per prompt, returns counts, and never touches the output

Scrubbing is right for a summariser and wrong for an assistant asked "what is my
email address", so it cannot be global. It is a pure function in
`@jeiger/contracts` (`scrubPii`), independently switchable per detector, and it
returns **counts** of what it redacted rather than what it found — a scrubber
whose logs carry the things it removed has moved the problem rather than solved
it.

Output is **not** scrubbed. A model's answer is JEIGER's to show its own user,
and redacting an address out of a summary of that user's own data would be the
feature quietly failing. Output filtering is the narrow `denyOutput` case.

Tokens are estimated from a conservative character ratio rather than a tokeniser
dependency. It over-estimates, so the ceiling bites early — which costs a long
prompt and never a surprise bill — and the provider's own reported usage is what
the cost accounting actually uses.

### 7. Cost is micro-units of currency per million tokens, and it is not a `transactions` row

Token prices are fractions of a cent, so minor units cannot represent a single
call. Prices are stored the way vendors publish them — per **million** tokens —
so an administrator copying a price list does not have to convert and get it
wrong. The arithmetic multiplies first and divides last, floored: an estimate
that drifted _upward_ over millions of calls would have JEIGER reporting a cost
it did not incur.

It is **not** a ledger row. `transactions` records a movement between a payer
and a payee; an AI provider's invoice is a platform operating cost, like a
server. Putting it in the ledger would make "revenue" and "cost of goods" the
same table and would give `MON-5`'s read models a row with no counterparty.
Whether `MON-5` should ever see this number is PRD §12 Q107.

An unpriced model costs zero and the call is **still counted**: a dashboard that
silently omitted unpriced models would understate usage without saying so.

### 8. Two sinks, because they answer two different questions

Cassandra `analytics_events` is the platform's one event stream (PDD §5.1) and
P21 fixed the rule that it carries no `user_id` until P89 owns an erasure
contributor for it. So it answers "what is the platform doing" and cannot answer
"what has this account used" — and a module that wrote an account id into it
anyway would be a module whose rows survive an erasure, silently.

Postgres `ai_usage_daily` answers the per-account question, which is why
`modules/ai` registers a `DataRightsRegistry` contributor for it and
`api-worker.module.ts` imports the module.

### 9. The log holds metadata and never the text

Feature map §33 asks for "logs" and says nothing about what one contains.
Storing the prompt and the response would turn an operations log into a
searchable archive of everything users typed into every feature that ever uses
this module — inheriting the confidentiality of all of them at once, forever,
for the benefit of a dashboard.

So a record carries the prompt key and version, the model, the provider, token
counts, cost, latency, the outcome, and the **count** of what the scrubber
removed. "Which prompt is expensive, failing or slow" is answerable; "what did
this person ask" is not, and no later query can recover it. **Confirmed with the
user**; recorded as PRD §12 Q108.

A failed call is recorded as a _call with an error_ rather than a refusal,
because a provider that read a long prompt and then errored was paid for reading
it. The error code is a short machine-readable string and never the vendor's
message, which can carry a fragment of the prompt.

### 10. Erasure detaches rather than deletes

`ai_usage_daily.user_id` is nullable and an erasure nulls it, **merging** the
counters onto that day's unattributed row. The platform still has to be able to
say what it spent last quarter; the per-account attribution is what the person
is entitled to have removed. The same position `transactions` and `invoices`
take (ADR-033 §5).

The merge is not a nicety. The upsert target is the expression index
`(day, COALESCE(user_id, '000…'), prompt_key, model)` — an expression, because
two NULLs are distinct in a unique index and an unattributed call would
otherwise insert a new row every time — so a plain `SET user_id = NULL` would
collide with any existing unattributed row for the same day, prompt and model.

### 11. Four distinguishable provider refusals, and no fallback between providers

`not_selected` (no `ai.providers` entry), `unsupported` (the vendor has no such
API), `no_adapter` (this build does not implement it) and `no_key` (the
credential is not deployed) have four different remedies — a config write, a
different choice, a deploy, an operator. One "AI unavailable" would be the
difference between a console that tells somebody what to do and one that tells
them to file a ticket.

**There is no fallback.** Quietly answering a Google call with OpenAI would send
a prompt, and whatever user content it carries, to a vendor the deployment did
not choose. That is a data-processing decision, not a resilience feature.

An adapter whose credential is absent stays registered and reports itself
unconfigured — the `oauth.providers` rule, so a half-configured environment
refuses with "no provider" rather than a 401 from a vendor.

### 12. `run()` blocks, and there is no queued variant yet

A frontier model answering a long prompt genuinely takes tens of seconds, and
`ai.timeout_ms` defaults to sixty. That makes `run()` unsuitable for a
synchronous HTTP handler without a shorter caller-side bound, and the port's
header says so.

A queued variant is deliberately absent rather than forgotten: P27 ships no
product feature, so there is no consumer to design one against, and a queue
built with no caller would fix the wrong answers about where the result goes and
who is told. P84 owns it. PRD §12 Q112.

## Consequences

- **Four later prompts have their seam.** P83 calls `embed`, P84 calls `run`,
  P85 and P99 extend the adapters. None of them touches a vendor SDK.
- **A fresh deployment does nothing**, loudly, in a way the console explains:
  `/admin/ai/status` shows the switch on and every capability unavailable with a
  reason.
- **Turning AI on is three config writes and a prompt.** Choose providers,
  choose models, price them, write and activate a prompt. Each is audited.
- **The cost figure is an estimate between invoices**, not the invoice. It
  floors, so it under-reports rather than over-reports, and an unpriced model
  contributes zero.
- **Mixed currencies are reported, not converted.** A window spanning two
  currencies says so; this module holds no FX rate and will not invent one.
- **Nothing here knows what a good prompt is.** The registry ships empty and
  there is no seed. That is the reversible direction, and the one that keeps a
  model from being called on JEIGER's behalf with text nobody approved.

## References

- PRD `AI-1`; PRD §12 Q107–Q112
- PDD §4 `ai`, §5.1 (store roles), §6 (`can()`), §11 (embeddings), §21 (config keys)
- Feature map §33 (AI console), §38 (the "AI" internal role)
- ADR-033 §5 (erasure pointers on immutable financial rows)
- ADR-024 (a moderation seam with no detectors — the same shape as this module's
  absent product features)
- `apps/api/src/modules/ai/README.md`
