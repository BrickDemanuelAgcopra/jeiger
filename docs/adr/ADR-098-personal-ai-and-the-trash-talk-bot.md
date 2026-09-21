# ADR-098 — A model looking at you, and a model talking over a game: the personal family, the trash-talk bot, and the vision seam

**Status:** Accepted · **Date:** 2026-09-20 · **Task:** TASK-084c · **Requirements:** `AI-1`, `PROF-4`, `RPS-8`
· **Related:** ADR-034 (the AI module), ADR-015 (feature flags), ADR-067 (the RPS room),
ADR-096 (the generation family), ADR-097 (the derived-text family)

## 1. Context

TASK-084 carried seven features. P84a took the three that are a person waiting on a form; P84b took
the five that are text already on a page when somebody opens it; this record takes what is left —
profile guidance, photo feedback and Best Photo (`PROF-4`), the optional RPS trash-talk bot, and the
usage/cost read models feature map §33's last row names — plus the one seam all three needed and
nobody had built.

Two of these three had been catalogued and unread for a long time. `photo.insights` has been a
feature key since P08 and `ai_photo_feedback` a flag since P08, and **neither had a reader anywhere**;
`AI_USAGE_DIMENSIONS` has listed four slices since P27 and `UsageReportService` shipped three.
Building the callers is what found out what the catalogue actually meant.

## 2. `vision()`, and why it is `run()` rather than a third gateless method

PDD §4 named vision for this module from the start, and P27 left it half-built in a way that is worth
naming precisely: **all three adapters accept `images` on `chat`, and `AiService` never sent any**, so
the capability was configurable, resolvable, priceable — and reachable by nobody. The task line says
whichever of P84c and P85 lands first owns the shape, so this one does.

It is **not** a third method beside `embed` and `transcribe`. Those two are gateless because they have
no prompt row: there is no template to render, no guardrail to configure and no `feature_key` to read.
A vision call has all three — "which of these is the best profile photo, and why" is a prompt — so
`run()` and `vision()` are two names for one private `complete()`, with the same four gates in the
same order, the same guardrails over the rendered text and the same `ai_usage_daily` row.

Three things differ, and each is a decision.

**The capability is a parameter, not a property of the row.** A prompt row's `capability` is what
chooses the provider (`ai.providers[capability]`), so resolving whatever the row happened to say would
let a mistyped config key send a deployment's photographs to the vendor it selected for _chat_ — a
data-processing decision made by a typo. A row of the wrong capability is `unknown_prompt`, which is
literally true ("no vision prompt is registered under that key") and names the remedy. `run()` now
requires `chat` for the same reason; no existing prompt is affected, because a `vision` row reached
through `run()` would have resolved the vision provider and sent it no image.

**`ai.max_images_per_call` refuses rather than truncating.** Images are nearly the whole cost of a
vision call, so the engine needs a ceiling an operator can lower during a spend incident and a module
cannot raise — `timeoutMs`'s rule. Over it the call is refused `too_long`, and **not** sent short: the
prompt text is what names the images ("the images below are, in order, `I1`…`In`"), so a quietly
shortened array would ask a model about photographs it never received, and every tag past the cut
would resolve to a candidate that did not travel. That is the one failure ADR-096 §4's whole tag
scheme exists to make impossible. Zero switches vision off per capability, which the kill switch is
too blunt to do.

**Nothing about an image is scrubbed.** `scrubPii` reads text; a face, a street sign or a screenshot
of somebody's inbox is not something a regex removes. So what a model may be shown is settled entirely
by the caller, and both of this port's callers send a person their _own_ pictures.

### `MEDIA_PIXELS`: bytes, not a URL, and a variant, not the original

A fourth narrow port on `modules/content`, beside `MEDIA_LOOKUP`, `MEDIA_CARDS` and `MEDIA_EVIDENCE`.
`media.entity.ts` has said since P17 that the original bytes are kept partly because "P85's detectors
will want the pixels"; this is the first caller.

None of the three existing ports fits. `MEDIA_LOOKUP` deliberately hands over "no rows, no storage
keys, no moderation state". `MEDIA_CARDS` is `approved`-only, which is the wrong filter — a photograph
waiting for moderation is the one its owner most wants advice about. `MEDIA_EVIDENCE` is closest and
is right for a _person_: a reviewer opens a signed link in a browser JEIGER controls.

**A URL handed to a vendor is a different thing entirely.** It would make the vendor fetch the object,
turning a short-TTL bearer link for a private photograph into something a third party holds, retries,
logs and may cache, in a system JEIGER cannot inspect — and `media.public_owner_types` refuses
`profile` precisely so these objects are never reachable without one of our signatures. The adapters
have taken `Buffer`s since P27 and their own header says why: "Bytes, never a URL JEIGER did not make."

It hands over a **derived variant**, never `original_key`, and the first of the three reasons is not
the cost one:

1. **The original still carries its EXIF.** The `MED-*` pipeline strips it on re-encode, so the
   original of a profile photograph may hold the GPS fix of somebody's home.
2. A variant is already a format every adapter can send; an original may be a HEIC an adapter drops.
3. A vision call is billed per pixel, and a 4 000-pixel upload costs several times what a 1 024-pixel
   one does to answer the same question.

The port filters to the owner the caller named, so an id belonging to somebody else yields nothing —
`mediaIdsFor`'s rule, load-bearing here rather than tidy, because the caller is about to send whatever
comes back to a vendor. `rejected` is absent for the opposite reason to `MEDIA_CARDS`': it is not "not
yet public", it is content moderation removed, and re-reading it to a third party would undo the
removal.

## 3. The personal family: the subject is the person asking

`gift-ai.ts` had to be careful because the recipient never asked for a suggestion. Here the person
whose bio and photographs go to a vendor is the person who pressed the button, which is what makes
sending any of it defensible at all.

That is not a licence to send everything they wrote. `SENSITIVE_PROFILE_FIELD_KEYS` — ethnicity,
orientation, religion, political views — are answers a profile hides by default because of what
disclosing them costs, and "advise me on my profile" is not consent to send them somewhere else. So
the guidance prompt is shown, for every catalogue field, its **key, its label and whether it is
answered** — and no answer's value. The one free-text value that travels is the bio, which is the
thing being advised on and is already public on the profile. No display name, no birthdate, no
location, no account id. The tests assert it on `provider.lastPrompt` rather than on the template,
because what decides it is the variables the service builds.

**Both pick from a list.** ADR-096 §4 for the third family. Guidance names an **area** — the completion
engine's own element keys (`bio`, `photo`, `field.interests`), which are short stable words a model
reproduces exactly, the planner's `organizer` party generalised. Photo feedback names an **image** by
the tag `imageTag` gave it. A tag that was not offered is dropped; an answer with nothing left is not
an answer. The **label** a surface renders is the platform's own name for the area, never the model's
wording — P84b's `products.name` rule, because a tip headed "Your Bio Blurb" over a field the profile
form calls "Bio" is a screen that reads as two products.

**Best Photo answers which photo and stops.** ADR-096 §6. There is no "primary photo" column on
`media` or on `profiles` for it to set, and adding one so that a suggestion could apply itself would
make a machine's opinion part of the profile's state; the owner reorders their own gallery through the
route that already has the rules. `best` and `notes` fail independently, the way a business digest's
three parts do — a model that ranked the photographs usefully and wrote no notes still ranked them —
and a `best` with no `why` is dropped, because "this one" is not feedback and `PROF-4` sells the
feedback.

### One flag, one capability, one folder — and the cohorts were already built

Feature map §2 gives all three one row and §29's matrix sells them as one cell. So they are one
folder, one flag (`ai_photo_feedback`) and one capability (`photo.insights`), and the flag's
description was widened to say so.

`ai_photo_feedback` is the **only** AI flag with a real `gates` list, which is why this family has no
`FlagsService.isOn()` anywhere: `@Requires('photo.insights')` runs it at PDD §6 step 1. Every other AI
flag gates nothing and is read in a service (P82b's rule), and the difference is not a style choice —
§29 sells "photo insights" and sells no tier of a planner, a digest or a joke, so this one has a key
to gate and the others would only have had a key that refused everybody at `plan` (q543).

`PROF-4`'s **cohorts** needed no code at all. `beta` plus `targeting.cohort` is the flag system's own
invite-list (ADR-015, worked example `bee_pilot`), so "cohorts/experiments" is a flag state an
administrator sets. That is the catalogue paying off five prompts later.

`photo.insights` is a **boolean**, so `RequiresGuard` spends nothing and there is no receipt a throw
would have to hand back: every failure is `available: false`, the `gift.send` arrangement and the
opposite of `event.ai_generate`'s. The engine call therefore leaves `consume` alone, and the prompt
rows should name `photo.insights` — unlike P84b's two, which name none, because these are triggered by
a person with an account.

These are also **the first `@Requires()` routes `modules/profile` has ever had**, and the module
README's "why no route here carries one" section now says why these two do: editing your own profile
is not a plan capability, and being advised about it is.

They are `POST`, though they write nothing. A vision call is billed per image, and a `GET` is what a
browser prefetches, a crawler follows and a refresh repeats — three ways to pay a vendor twice for a
question nobody asked twice.

## 4. The trash-talk bot: published, not relayed

PRD §12 q340 is the rule this feature had to be designed _around_, not around. `RpsRoomEmoteSchema`
carries an emote **id** precisely so the room is not a free-text channel between two people who may be
strangers matched for a date, outside every moderation step `modules/social` applies. The emote
schema's comment is the first thing a reviewer will cite, so the difference is stated in
`rps-ai.ts`:

> An emote is **relayed** — one player composes it, the room hands it to the other, and JEIGER is the
> pipe. A banter line is **published** — nobody composes it, both seats see the same words at the same
> moment, and JEIGER is the author, the standing `outcomeTextFor`'s hand-written "You lost the match on
> a forfeit" already has.

So it broadcasts rather than relaying, it carries no seat, no client may send one, and it hangs off
the **cycle** rather than beside the emote handler.

**The model is shown a scoreboard.** P81a's rule for the waitlist estimate, and here it is a privacy
rule as well as a cost one: the cycle number, the two hands, how the cycle ended, which **seat** won
and the running score. No account id, no display name, no event title, no city. A model that was never
told a name cannot put one in a line two people are about to read.

**One line, and nothing is truncated.** `rps.trash_talk_max_length` is sent to the model and enforced
on the answer; over it, or carrying a newline, or empty, or prose instead of JSON, the answer is
refused. Half a joke broadcast to two people is worse than the silence that is this feature's ordinary
state.

### It is P84b's shape, and it could not be anything else

Nobody is waiting on it: a cycle resolves, the next window opens in the same transaction, and a line
about the hand just played is welcome a second later and worthless at the cost of holding two players'
arena. So it is a **BullMQ job that calls the synchronous `run()`**, writes a column and is read back —
q112's answer for a queued caller, third time.

It also could not be anything else. `GameService`'s header is explicit that **nothing needing a
connection runs while the game row's lock is held** (P60's burst run: a hundred cycle opens against a
twenty-connection pool waited sixty seconds each), and a model call is the largest connection there
is. The enqueue is registered with `afterCommit`, so a rolled-back decision generates nothing.

`game-banter` is its own queue and emphatically not `game-forfeit`. That queue decides matches; a job
that waits `rps.trash_talk_timeout_ms` on a vendor must never sit in front of the forfeit that confirms
somebody's event — `business-digest`'s argument, sharpened by what the other queue does.

### The column, and the one field of a resolved cycle that can arrive late

`rps_cycles.banter` + `banter_at`, with two CHECKs: they are written together (so "the bot has not
answered yet" and "the bot declined" are distinguishable) and a line may exist only on a **resolved**
cycle (the prompt is grounded in how it ended). It is written by one conditional
`UPDATE … WHERE banter IS NULL AND resolved_at IS NOT NULL`, so a redelivered job, a retry and two
workers reduce to "exactly one matched" — and a line two players are already reading can never become
a different line.

A column rather than generation inside the room, because the room is a view: a line generated there
would be generated again by every room instance, every restart and every reconnection — one vendor
call per _viewing_ rather than one per cycle, and two players shown two different jokes about the same
hand.

**The score is recomputed, never read off the counter.** `rps_games.score` is the score _now_; a
job can run after a retry, behind a backed-up worker, or on a redelivery, by which time the next
cycle has moved it on — and a line describing the scoreboard of a different hand is worse than no
line. So `scoreAsOf` folds the winners of the cycles up to this one. P64's rule in miniature, and
the self-review is what found it.

**`RpsRoomResolvedCycle.banter` defaults to `null` rather than being required on the wire.** The
schema is two things at once: the API's response, where `z.infer` keeps the field required so
`toRoomView` cannot forget it, and the payload of the room's `cycle_resolved` **message**, which a
client parses. On a `.strict()` schema a missing field fails the **whole** parse, so during a
rolling deploy a new client joined to an old room would stop showing the resolution sheet entirely
— for the length of the deploy, over a line of decoration. `apps/web`'s arena test is what caught
it, which is the argument for having one.

`applyView`'s "cycles are appended, never rewritten" therefore gains **one one-way exception**. The
job writes after the decision committed, so the read that first showed a cycle may not have had the
line; a later read fills it in, and only onto a cycle that has none. Switching the feature off
mid-match stops the _next_ line rather than retracting one already on screen.

**The flag is asked twice** — by the job that writes and by `GameService.roomView`, which is the read
that renders. ADR-097 §5's rule: a paragraph a model wrote is exactly what an operator turning AI off
means to stop seeing, and a kill switch that left jokes on every arena would not be one. The rows
survive, so turning it back on brings them back. Both gates fail closed.

## 5. The usage read models: `byUser`, and the only bounded slice

`AI_USAGE_DIMENSIONS` had named four slices since P27 and `UsageReportService` hard-coded three.
`SLICE_KEYS` is now the one place a dimension becomes a key, `satisfies Record<AiUsageDimension, …>`,
so a fifth dimension is a compile error rather than a column nobody built.

`byUser` is different from the other three in a way that needed a decision. A window has as many days,
prompts and models as a deployment has — tens, and every one belongs on a screen. It has as many
**accounts** as used AI, which on a working platform is unbounded. So it is the top `USAGE_TOP_ACCOUNTS`
by cost and everything below is **summed** into one `(other accounts)` bucket rather than dropped: a
column of costs that does not add up to the total on the same screen is a dashboard nobody can
reconcile against an invoice (`aggregateCounts`' `suppressed` bucket, same reason).

Calls with **no account** are their own `(platform)` bucket rather than absent. On a deployment running
P84b's and P84c's unattended prompts that is most of the bill, and a per-account view that silently
omitted it would make the platform's own spend invisible.

Aggregation stays in TypeScript. The existing header's argument still holds — `ai_usage_daily` is
already an aggregate, so a month is thousands of rows — and `byUser` does not change it, because the
cardinality problem it introduces is solved by the cap rather than by a `GROUP BY`.

## Consequences

- **A fresh deployment offers none of this**, loudly and correctly: two flags off (`ai_photo_feedback`
  has been off since P08), three prompts named and unregistered, and `ai.providers` still without a
  default. Turning one on is a flag, a prompt and a preview — all audited, none of them a deploy.
- **`vision()` is the shape P85's detectors inherit**, including the refuse-don't-truncate rule and
  `MEDIA_PIXELS`. P85 should not need a second port.
- **`photo.insights` and `ai_photo_feedback` have readers for the first time**, which means
  `ai_photo_feedback`'s state is now a product decision rather than a dormant row.
- **`modules/profile` has gated routes**, and its README says which two and why.
- **Three defects came out of the gates rather than out of review**, and each is the kind only a run
  finds: three RPS integration suites hand-list their migrations and drifted the moment another
  module added a column to `rps_cycles` (P57's finding, verbatim); `apps/web`'s arena test caught the
  `.strict()` rolling-deploy hazard above; and the self-review caught `roomView` asking a flag on
  every poll of every room for a feature that is off.
- **No surface was driven in a browser.** Both profile routes and the banter line reach their
  responses and the room's synced state; rendering any of them is TASK-084d's, and this record says so
  rather than implying otherwise.
- **Four questions raised** (PRD §12 q593–q596): who writes the three prompts and what their
  `daily_limit` should be; whether Best Photo should ever be applicable rather than advisory; whether a
  banter line belongs anywhere but the socket; and whether `byUser`'s per-account costs belong in a
  console at all.

## References

- PRD `AI-1`, `PROF-4`, `RPS-8`; PRD §12 q112, q340, q543, q586, q592
- PDD §4 `ai`, §6, §9.2, §21; feature map §2, §29, §33, §37
- ADR-015 §2–§3 (states, targeting, cohorts), ADR-034 (the four gates, the log that holds no text)
- ADR-067 §2 (the room is a view), ADR-096 §1/§4/§6, ADR-097 §5/§6
- `apps/api/src/modules/ai/ai.port.ts`, `.../content/media/media-pixels.port.ts`,
  `packages/contracts/src/profile-ai.ts`, `packages/contracts/src/rps-ai.ts`
