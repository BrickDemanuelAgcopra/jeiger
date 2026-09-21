# ADR-097 — Text a model writes when nobody asked: the business digest and the lead summary

**Status:** Accepted · **Date:** 2026-09-20 · **Task:** TASK-084b · **Requirements:** `AI-1`, `BIZ-6`, `INB-1`
· **Supersedes:** nothing · **Related:** ADR-034 (the AI module), ADR-091 (business Q&A and RAG),
ADR-096 (the generation family)

## 1. Context

Feature map §33 lists "business summaries, review highlights & insights, Popular Offerings/dishes"
among the AI features; §9 puts an "AI snippet" and "popular offerings" on every result card; §5 row 8
names "AI review highlights in results"; and §24 puts an "AI lead summary" in the unified business
inbox. `SearchResultCardSchema.snippet` has carried a note since P21 saying the generated summary
"will **replace** the contents of this field rather than add a second one", and
`conversations.ai_summary` has existed since P24 with a column comment naming P84 as the prompt that
would fill it. Nothing filled either.

P84a shipped the first three AI product features. All three are **a person waiting on a form**: an
organizer asks for a draft, asks for a plan, or opens a gift shelf, and the answer has to come back
inside a request. That shape decided everything about them — the short caller-side bound, the
`consume: false` flag, the `available: false` collapse — and it is also why PRD §12 q112 ("should
`run()` have a queued variant?") was answered "not yet": a queue would have had to say where the
result goes and who is told, for a case whose answer is "back to the form".

The five features in this record are the opposite shape. Every one of them is text that is **already
there** when somebody opens a page. Nobody is waiting.

## 2. Decision — a job writes it, a column holds it, a read renders it

Both features are computed in `api-worker`, stored, and read back:

|              | business digest                           | lead summary                       |
| ------------ | ----------------------------------------- | ---------------------------------- |
| Written by   | `business-digest` queue                   | `services` queue                   |
| Triggered by | `review.created`, plus a nightly sweep    | the lead's thread opening          |
| Stored in    | `business_ai_digests`                     | `conversations.ai_summary`         |
| Read by      | the listing page, `/search`, `/discovery` | the business inbox                 |
| Prompt key   | `business.ai_digest_prompt_key`           | `services.lead_summary_prompt_key` |
| Flag         | `ai_business_digest`                      | `ai_lead_summaries`                |

This is the **answer to q112 for a queued call**, and it is what P84a said the first genuinely
asynchronous caller should supply: where does the result go — into a column; who is told — nobody.
It also makes `ai.timeout_ms`'s sixty-second default appropriate for the first time. The callers
still pass `options.timeoutMs` (30 s and 20 s), but for a different reason from P84a's: the bound
stops one listing occupying a worker slot, not one request holding an API replica open.

### Rejected: compute on read

A summary of a business's reviews is the same for every reader, so computing one per page view would
be a per-page-view vendor bill that nobody decided — the rule P81a wrote for the waitlist estimate
("never on a public read"). It is also the reason the summary is **not** an indexed field: a
`dynamic: 'strict'` mapping change plus a rebuild (ADR-092) would buy a card that needs no second
read, at the price of a summary stale between the job that wrote it and the indexer that next touches
the listing. Instead a page of cards is decorated in **one batched read** through `BUSINESS_DIGESTS`
— the P55 rule, where the owner answers through a narrow port and the caller decorates its own page.

## 3. One call, three readings

The summary, the review highlights and the Popular Offerings are **one prompt and one row**. Three
calls would cost three times as much for grounding that overlaps almost completely — and, the reason
that actually decided it, three independent calls can **disagree**. A summary saying a place is known
for its tacos beside a Popular Offerings list of pizzas is a page that reads as broken, and no amount
of prompt care makes two separate calls agree with each other.

The three parts nonetheless fail **independently**: a model that wrote a good summary and cited no
review for any highlight produced a good summary. What cannot happen is all three empty, which is
both `parseBusinessDigest` returning `null` and a database CHECK.

## 4. Nothing it names is invented

ADR-096's rule, and this is where it earns the most: these texts sit on a public business page and on
every result card, with nobody in between. An invented dish reads exactly like a real one and is found
out by ordering it.

- an **offering** is a tag (`P1`…) picked from this listing's own active products, and the **name is
  copied from `products.name`**, never the model's wording of it — a model that renames "Margherita"
  to "classic margherita pizza" would put a name on a card that no menu, no search and no order
  confirmation agrees with;
- a **highlight** must cite a **review** tag (`R1`…) and is stored with that review's id, so a reader
  can be shown what it came from. A highlight citing `L1` — the listing's own copy — is dropped: that
  is the business's marketing, which the page already renders above the digest;
- the **summary** must cite at least one supplied tag. A summary of a business the model was shown
  nothing about is a summary of its training data, wearing this business's name.

Anything naming a tag that was not offered is dropped, and a digest with nothing left is not stored.
Nothing is ever truncated: a paragraph cut mid-sentence goes out under the model's name.

**The lead summary is the exception, and says so.** It is free prose because there is nothing to pick
from. What makes it safe is that it sits **beside its source** — the project it summarises is on the
same screen, one click away — so it is a reading aid rather than a claim. It is still asked for as
JSON rather than accepted as prose (so "Sure! Here is a summary:" is a refusal), bounded, and never
shown to the consumer who wrote the project: §24 puts it in the _business_ inbox, and a machine's
reading of somebody's words shown back to them is a different product.

## 5. A machine's text is withdrawn when the machine is switched off

Both flags are asked **twice**: by the job that writes, and by the read that renders.

P83a's rule — that turning a category off stops _new_ content rather than hiding what people already
wrote — is about people's words and is right for them. A paragraph a model wrote is exactly what an
operator who turns AI off means to stop seeing, and a kill switch that leaves generated prose on every
business page is not a kill switch. `ai.enabled` sits above both flags and does the same.

The rows are **not deleted** by the switch. Turning it back on brings the text back, and a switch that
destroyed a column would make an operator's incident control irreversible. One consequence is worth
stating rather than discovering: the inbox's `?q=` search runs over
`title || ' ' || coalesce(ai_summary,'')`, so with the flag off a thread can still _match_ on a
summary nobody can see. It is the business's own thread in the business's own inbox, and the flag is
about not showing a machine's prose rather than about hiding a record — but a match with no visible
reason is an oddity, and it belongs in the record.

A digest _is_ deleted in one case, and it is a different one: when moderation or an erasure drops a
listing below `business.ai_digest_refresh.minReviews`. The text outlives its sources and there is
nothing left to check it against — `review.min_reviews_for_display` hides the _rating_ in that
situation for the same reason. `businessDigestAction` answers `withdraw` for it.

## 6. The seam: `ai_prompts.feature_key` is now nullable

These are the first prompts that run for **nobody**. `AiService.run` asks `can()` with the row's
`feature_key`, and `can()` resolves plans against an account — so a key named on such a row would not
restrict the feature, it would refuse every rebuild at the `plan` step. That is q543's rule for the
fifth time, and `AiGateKey`'s own header had already written the argument one prompt earlier for
`embed()`: _"a feature key is how a plan gates a call, and §29's matrix sells no tier of [this].
Naming a key would not restrict anything; it would refuse every account."_

So `run()` now routes its row's key through the same `assertGateKey` that `embed()` and `transcribe()`
use. `null` skips `can()` and **nothing else**: gate 1 (`ai.enabled`), gate 2 (the registry, and
`active`) and gate 4 (`ai_prompts.daily_limit`) all still run, plus the caller's own flag. For an
unattended caller `daily_limit` is counted against **one shared bucket** per prompt, which is exactly
the right shape for a job and is the real cost ceiling (PRD §12 q592).

A non-null key must still be a catalogued one — a typo silently resolving to "no gate" is the failure
that check exists to reject.

## 7. What bounds the spend

Four things, none of them a feature key:

1. the flag, shipped **off**, so a fresh deployment writes nothing;
2. `business.ai_digest_refresh.minIntervalHours` — a week by default. Without it a popular listing
   would pay for a model call every time somebody wrote a sentence about it;
3. `business.ai_digest_sweep_max` — a ceiling on a **vendor bill**, not on a database read;
4. `ai_prompts.daily_limit`, as above.

The listener **enqueues and decides nothing**. Whether a listing has enough reviews, whether its
digest is old enough and whether the count has moved far enough are `businessDigestAction`'s, asked
inside the job — a listener that decided would be a second copy of the rule running in the process
where the model call cannot happen.

## 8. The sweep is not optional

`review.created` fires only on a person's **first** review of an entity (`ReviewEvents` says so and
is right to: its other consumers are a notification and a rating). So an edit, a deletion and a
moderator's removal enqueue nothing at all. Without the nightly pass a digest would be rebuilt by new
reviewers and never by the disappearance of old ones — a paragraph summarising twelve reviews sitting
above two of them.

It calls exactly the method the listener calls, takes the **oldest digests first** so a deployment
whose ceiling is below the backlog works through it rather than rebuilding the same few every night,
and reads **its own table only**: the review counts come back from `REVIEW_AGGREGATE_LOOKUP` a page at
a time, the way `BusinessSearchContributor` already asks for them.

## 9. Two new ports, each named for what its consumer asks

**`REVIEW_EXCERPTS`** (content → business) answers published review text with **no author in any
form** — not a user id, not a name, not the rating. A second port rather than three methods on
`REVIEW_AGGREGATE_LOOKUP`, whose header says in as many words: _"no review text, no author, no way to
write."_ The `BUSINESS_QA` / `SERVICE_PROVIDERS` arrangement. It **throws** on an unreadable store
rather than answering an empty list, because a digest built from a hollow read would summarise nothing
with the confidence of a summary of everything (P65's rule).

**`BUSINESS_THREADS.setAiSummary`** (services → social) is a write port of the `EVENT_NEGOTIATION`
shape: `modules/services` composes the sentence and knows nothing about conversations, `modules/social`
stores the column and knows nothing about leads, and neither can do the other's half. The flag is
asked by the **caller** and not re-asked by the owner — a second answer arriving a moment later would
make "did it write?" depend on which of two reads won.

**`BUSINESS_DIGESTS`** (business → search) answers a page of digests and applies its own gates, so a
caller cannot render a summary the kill switch was supposed to have taken down. It never throws: a
card without its snippet is a card, while a search that 500s because a decoration could not be read is
not.

## 10. Consequences

- Two new queues (`business-digest`, `services`), both earning one for a reason no other queue has:
  **every job waits on a vendor**, so on a shared queue one slow model call would sit in front of work
  somebody is waiting for.
- One new table, one column made nullable on another module's table (its own migration file, P67's
  rule), one new field on `BusinessResponse` and one on `SearchResultCard`'s business block.
- `conversationFields` takes `aiSummary` as an **argument** rather than reading the column, so the
  consumer's own view of a lead thread passes `null`.
- Everything ships **inert**: two flags off, two prompts named and unregistered, no provider
  configured. Turning one on is a flag, a prompt and a preview — none of them a deploy.
- Left open: PRD §12 q589 (should a _keyword_ search prefer the matched fragment?), q590 (should a
  project edited after delivery be re-summarised?), q591 (is a restaurant's menu expected to be in
  `products` at all?) and q592 (the two `daily_limit`s, and whether the console should warn about a
  person-triggered prompt written with no feature key).
- No surface was driven in a browser. The digest reaches `BusinessResponse` and every result card, and
  the summary reaches the inbox response, but rendering all four is TASK-084d's.

## 11. References

PRD `AI-1`, `BIZ-6`, `INB-1`; PRD §12 q112, q526, q543, q589–q592 · PDD §4 (`ai`, `business`,
`services`, `social`), §11, §21 · Feature map §5, §9, §24, §33 · ADR-034 §2, §9 · ADR-091 · ADR-092
§3 · ADR-096
