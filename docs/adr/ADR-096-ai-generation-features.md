# ADR-096 — The first three AI product features: the event drafter, the event planner and gift suggestions

**Status:** Accepted · **Date:** 2026-09-20 · **Prompt:** P84a · TASK-084a
**Requirements:** `AI-1`, `EVT-3` (AI generation), `HOME-5` · **Design:** PDD §4 `ai`, §6 `can()`,
§8.3 apportionment, §21 config keys · Feature map §11, §26, §33 · ADR-034

## Context

P27 built the whole AI runtime and shipped **no caller**: the port, the prompt registry, the
guardrails, the kill switch, the cost accounting and the `/admin/ai/*` reads, with `ai_prompts`
empty and three of its config keys deliberately defaultless. ADR-034 named P84 as the owner of the
first product features, and P43 went further — it shipped `POST /events/ai-generate` with its gate,
its DTO, its whole web form, and a port whose only binding threw `{ pending: 'P84' }`.

TASK-084 carries seven features. This split takes the three that are the same shape — a person
asks, a model answers, the answer is shown to them and to nobody else — and leaves the derived-text
family (084b), the personal family and the trash-talk bot (084c) and every surface (084d).

Building the first callers is what found out whether the seam worked. Two things in it were wrong
in ways no P27 test could have caught, because both need a caller with a _route_.

## Decision

### 1. `run()` gained a caller-side bound, and that — not a queue — is what PRD §12 q112 was missing

`AiEnginePort.run()` blocked for up to `ai.timeout_ms` (sixty seconds) with no way for a caller to
say otherwise, which its own header admitted "makes it unsuitable for a synchronous HTTP handler".
Every existing caller had worked around it the same way: race the promise against a `setTimeout`,
with `run.catch(() => undefined)` so a late refusal is not an unhandled rejection. Six copies.

That workaround answers the _caller_ and leaves the **vendor call running and being billed for**.
`options.timeoutMs` goes to the adapter, so a slow provider is abandoned — the rule `transcribe`
already applied, byte for byte: a caller may lower `ai.timeout_ms` and never raise it, because an
operator who lowers it during an incident must not be overruled by a module's own number.

The new callers pass the bound **and** keep the outer race, because the race also bounds the four
gates above the provider — a config read and two database reads — which a vendor timeout does not
reach. Migrating the six existing callers is deliberately not in this diff; they are correct as
they stand and churning them would bury the change.

**There is still no queued variant.** q112 left the shape open and named P84 as its owner, and the
answer from three real callers is that none of them wants one: every one is a person waiting on a
draft, so "where does the result go and who is told" has the same answer each time — back to the
form they are looking at. A queue would be a second delivery mechanism for a case that has none.

### 2. `consume: false`, because a gated route and a gated prompt were charging twice

`AiService` calls `can(..., { consume: true })`. A route carrying `@Requires('event.ai_generate')`
has **already** been charged by `RequiresGuard`, and `EntitlementInterceptor` releases **that**
receipt — and only that one — when the handler throws.

So a prompt row whose `feature_key` is `event.ai_generate` (which is the only honest key for it,
since §29 sells exactly that) would have spent a second unit that nothing ever gives back. An
organizer's monthly allowance would fall by **two** per generation and by **one** per _failed_
generation. Nothing in P27 could see this, because P27 had no route.

`AiRunOptions.consume: false` says the route holds the receipt. It is **not** an ungating: `can()`
still runs and still refuses at flag, geo, mode, plan, role and quota. A caller that does not gate
its own route must leave it alone, and `gift.send` — a boolean, so the guard spends nothing — does.

The unit test for it asserts the recorded `consume` flag rather than the outcome, and that matters:
the first version asserted only that the call succeeded, and it passed against the double-spending
code. Deleting `options.consume ?? true` from `AiService.run` still fails it.

### 3. A quota-gated feature throws; a boolean-gated one answers `available: false`

`QaAiAnswer`'s posture — collapse switched-off, no-prompt, refused, too-slow, prose and
nothing-usable into one flag a client renders or does not — is right when a refusal costs the
reader nothing. It is wrong when the route's guard has already spent a unit of somebody's monthly
allowance, because only a **throw** gives it back.

So the two event routes throw `503 ai_unavailable` and the gift route answers `{ available: false,
items: [] }`. The asymmetry is not an inconsistency; it is the quota, and it is stated on both.
`ai_unavailable` is a new `EventRejection` rather than a reuse of `provider_failed` (502): AI being
switched off is not a provider failing.

### 4. A model picks by tag, and anything it names that was not offered is dropped

`V1`…`Vn`, `P1`…`Pn`, `organizer`/`G1`…`Gn`. `parseRagAnswer` established the shape at P83a and the
first reason still holds: an id is thirty-six characters a model has to reproduce exactly, and one
mistyped character is an unresolvable suggestion.

The stronger reason is the one this prompt is about. An **invented venue reads exactly like a real
one** — a plausible restaurant with no row behind it, found out by clicking. So the parse resolves
every pick against exactly what was supplied, drops what does not resolve, and refuses a plan in
which nothing did.

An unknown tag among known ones loses that entry rather than the list: a model that named two real
products and imagined a third did find two real products. The **split is the exception** and is
dropped whole — remove one party and the remaining percentages no longer add up to anybody's
hundred, so a partial split is not a smaller split.

### 5. The split is checked with the cost-share form's own checker, and never snapped

`parseEventPlan` validates a proposed split with `previewCustomShareErrors` — the same function the
form and the engine use — so "what the planner may suggest" and "what `PUT /events/:id/cost-share`
will accept" cannot drift. A contracts property test states that as an equivalence rather than as a
second copy of the rule.

It is never rounded to the nearest legal step. A 33/67 quietly becoming 30/70 is a different answer
offered under the model's name.

### 6. The planner suggests and never writes

Three sections the organizer applies themselves, through `PATCH /events/:id` and
`PUT /events/:id/cost-share`, each of which keeps its row lock, its `can()` check and its refusal.
A planner that wrote would be a second path into three modules' rules, and the first thing to go
wrong would be a venue bound with no `assertMayBookVenue` behind it.

Its candidates come from the ports that already answer those questions — `VENUE_INDEX` hydrated
through `VenueService` (so `bookable` is re-asked per listing, because the index is a copy) and
`PRODUCT_FEED.candidates`, the masonry's own pool (so it cannot suggest what the platform would not
show). A failing venue index costs the venue section, not the plan.

### 7. Nothing about a person goes into a prompt

The planner's parties are `organizer` and `G1`…`Gn` and a count. A participant's name is in the
contact vault or is somebody's account, and a prompt whose only question is how to divide a bill
between N people needs the N.

Gift suggestions go further, because the whole feature is about somebody who did not ask for it.
The model is shown **only what is publicly readable**: the product ids on the recipient's shareable
Wishlists and the interest keys `PROFILE_ATTRIBUTES` calls public. The wishlist read is a **new
method on content's port** (`publicWishlistProducts`) rather than a query in `modules/commerce`,
because whether this sender may see that list is a collections rule and a second copy of it is a
second place for it to go wrong. A private list is simply absent, so a suggestion cannot disclose
one — not even by being suspiciously well chosen.

With nothing public to ground on the answer is `available: false`, **not** a fallback drawn from
what the _sender_ likes. That fallback would read to the sender as something the platform knows
about the recipient.

### 8. No new feature key, two new flags

§29's matrix sells "AI events" (`event.ai_generate`) and "gifts" (`gift.send`). A new key for the
planner or for suggestions would refuse **every** account at `can()`'s `plan` step rather than gate
anything — the P82a/P83a rule, and q543 one prompt later. So the planner reuses
`event.ai_generate`, and suggestions reuse `gift.send`: you may only be suggested a gift you could
send.

§33's "New:" row gives both features one administrator control — "Prompt config, flags" — so each
gets a flag with an empty `gates` list, asked in the service with `FlagsService.isOn()` (P82b's
rule, the `ai_business_qa` arrangement). Both ship **off**, which is what lets the prompts be
written, previewed and priced before anybody is offered the feature.

### 9. Every prompt key ships named and unregistered

`event.ai_draft_prompt_key` → `event.draft`, `event.ai_plan_prompt_key` → `event.plan`,
`gift.suggest_prompt_key` → `gift.suggest`. `ai_prompts` is empty on a fresh deployment, so gate 2
refuses at `unknown_prompt` — **before** `can()`, so nothing is spent — and an administrator
reading the key knows what to call the prompt they write. The `qa.rag_prompt_key` posture rather
than `business.portfolio_ai_prompt_key`'s `null`, because here the route already exists and is
already offered.

`event.ai_plan_candidates` and `gift.suggest_candidates` are the cost levers: what a call costs is
mostly what was shown to the model. Setting either of the planner's to zero drops that section from
the prompt rather than turning the planner off — which is how a deployment offers a venue
suggestion without sending its product catalogue to a vendor.

### 10. The limits a deployment saves are sent to the model, and enforced

`event.title_max_length` and `event.description_max_length` go into the drafter's prompt as
variables _and_ bound its answer. An administrator may set the title limit to 40; a model told
nothing writes 90, the form is filled with it, and the save is a 400 for something the organizer
never typed — P83d's "a config limit far below the wire ceiling" rule, in the other direction.

Nothing is truncated. A description cut at the limit ends mid-sentence under the model's name, and
the throw hands the generation back.

## Consequences

- **A fresh deployment offers none of this**, loudly and correctly: two flags off, three prompts
  unregistered, and `ai.providers` still without a default.
- **Turning one on is a flag, a prompt and a preview** — all audited, none of them a deploy.
- **`AiRunOptions` is now the shape every later caller copies.** 084b and 084c inherit both fields
  and the rule about which routes may pass `consume: false`.
- **Two open questions were closed and three raised.** q112's queue is answered (no); who writes
  the first prompts and what their `daily_limit` should be is not, and neither is whether a
  suggestion should ever read a recipient's public reviews.
- **The web form for `POST /events/ai-generate` is live for the first time**, and its stale 501
  branch is now a 503 branch. Driving it in a browser is TASK-084d's; this split ships no surface
  and says so.

## References

- PRD `AI-1`, `EVT-3`, `HOME-5`; PRD §12 q112 (answered), q543
- PDD §4 `ai`, §6, §8.3, §21
- Feature map §11 ("AI generation", "AI config"), §26, §29, §33
- ADR-034 (the provider abstraction, the four gates, the log that holds no text)
- ADR-091 §2 (`parseRagAnswer`: an answer citing nothing is not an answer)
- `apps/api/src/modules/ai/ai.port.ts`, `packages/contracts/src/event-ai.ts`, `gift-ai.ts`
