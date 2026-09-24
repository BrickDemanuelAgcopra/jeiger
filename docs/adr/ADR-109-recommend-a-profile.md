# ADR-109 — Reading a recommendation never spends it; accepting does, and accepting is the only thing that says whose profile it is

- **Status:** Accepted
- **Date:** 2026-09-24
- **Task:** P87d · TASK-087d
- **Refs:** PRD `PROF-6` ("Recommend profile to a friend via secure deep link"),
  `PROF-1`, `PROF-5`, `AUTH-6`, `ANA-1` ·
  PDD §4 `profile`, §5.1, §12 (deep links), §17, §21 ·
  feature map §2 row 22 ("Recommend profile to a friend (app-only deep link) —
  Share — — — Sharing flag, deep-link security, referral analytics"), §29, §40
  (Profiles) ·
  ADR-054 (the bearer-credential recipe) · ADR-077 §4 (Share Date) ·
  ADR-108 (the dating code) · PRD §12 questions 51, 543, 673–679 ·
  `apps/api/src/modules/profile/recommend/`,
  `packages/contracts/src/profile-recommendation.ts`,
  `apps/api/src/migrations/1789007600000-CreateProfileRecommendations.ts`

## Context

`PROF-6` is one line and feature map §2 row 22 is one row:

```
| Recommend profile to a friend (app-only deep link) | Share | — | Sharing flag, deep-link security, referral analytics | B |
```

PDD names no table, no route and no rule. §29's entitlement matrix sells no
tier of it, §40 gives the Profiles section four children and none of them is
this, and nothing in the repository records a referral of any kind. So — the
fourth prompt running — most of the work was deciding what **not** to invent.

Three facts about the platform shaped every decision below.

**A profile is signed-in only, deliberately.** `GET /profiles/:userId` is not
`@Public()` and `ProfilesController`'s header says why: the profile carries
dating answers, and shipping it open is the direction that cannot be taken back
(PRD §12 q51). Anything `PROF-6` does to a _stranger holding a link_ has to
respect that or it undoes it by the back door.

**Every bearer credential here is ADR-054's**, and four siblings already
restate the recipe: `invitation_tokens`, `date_shares`, `gift_codes`,
`event_dating_codes`. 256 bits from the CSPRNG as base64url, only the SHA-256
stored, `t` in `SENSITIVE_KEYS`, a shape check before any lookup.

**The closest sibling is P69's Share Date, and it is not the same thing.** A
date share is a _live view_ that is never spent; this is a single-use
introduction. That difference is what §1 and §2 below are about.

## Decision

### 1. Reading never spends it; the answer does

The two acts are split the way an invitation's are (P46), and the split is the
whole design:

| act    | route                          | spends  | discloses                    |
| ------ | ------------------------------ | ------- | ---------------------------- |
| read   | `GET /recommendations?t=`      | no      | two display names, an expiry |
| accept | `POST /recommendations/accept` | **yes** | the account id               |

**Reading cannot spend**, because a link is read by things that are not a
decision: a messaging app's preview fetcher, a double tap, a backgrounded
browser, a retry after a dropped response. A design where any of those burns
the link is a design where the feature fails at random and the sender is the
one who finds out.

**The answer must spend**, because that is what "single-use" means and what
makes the link non-forwardable past its first recipient — §2's "deep-link
security".

Accepting again **from the same account** answers the same profile with
`accepted: false` rather than 409, so a retry is not a lost introduction
(ADR-108 §1's rule for the dating code). From anybody else it is 409.

### 2. The read answers two names, and the account id waits for the accept

This is the decision that keeps `PROF-6` inside PRD §12 q51. A landing page
that showed a photograph and a bio to whoever holds the link would publish a
profile to somebody who is not signed in — which is precisely what that
question decided against.

So the read answers `recommendedBy`, `subjectDisplayName`, `expiresAt` and
`acceptedByYou`, and **the route is authenticated**. That is where this parts
company with every other bearer link on the platform: an invitation, a gift
code and a survey are answered by somebody who may have no account, because
what they name is an event, a product or a booking. A recommendation names a
**person**, and the platform has already decided who may look at one.

It is also what makes the link honestly "app-only" (§2's own words): the web
page at `/r` has nothing to draw but an invitation to sign in and open the app.
Building that page is TASK-087e's.

### 3. A link is not for the people it is about

The sender and the subject are both refused at the accept, with `409
recommendation_own_link`, before the claim — and a CHECK
(`profile_recommendations_not_party_check`) is the backstop that means no row
can exist saying otherwise.

Alice tapping her own link to see what it looks like must not burn it, which is
the practical half; a subject following a link to their own profile is not a
referral, which is the honest-figures half. A 409 rather than a 404 because
this one is not a disclosure — they already know the link and they are already
in it — and because a screen telling Alice her own link "does not work" would
have her mint a second one.

### 4. Minting does **not** rotate, and a cap and an expiry bound it instead

Every other bearer credential here replaces the last one on each mint
(ADR-054's rotation, restated by ADR-103 §6 and ADR-108 §1). This one does not,
and the reason is the feature's own name: a date share is one public page and a
dating code is one thing being shown on one screen, so "show it again" means
replacing. A recommendation is a message to a **particular friend**, and
minting a second one for a second friend must not kill the first — which would
leave the first recipient holding a link that says "the person who sent this
turned it off", about something that never happened.

What bounds it instead is `profile.recommendation_rules`:

- **`expiryHours`** (168). A link expires, and `expires_at` is a column fixed
  when the row is written — so lengthening the rule does not resurrect links
  people have stopped expecting to work.
- **`maxLive`** (25). How many unaccepted, unexpired links one account may hold,
  counted under that sender's advisory lock, because a cap read and then raced
  past is not a cap.

Neither number is documented anywhere (PRD §12 q673). Both are **restrictions**,
so the key ships with a working default — the `dating.instant_match_rules`
posture, and the opposite of `moderation.thresholds`', which decides _against_
somebody. It is `global` rather than `region`: a link's lifetime is not a fact
about a market. What a market decides is whether `PROF-6` runs there at all,
and that is the flag's country targeting.

### 5. The sharing flag is the **subject's**, and it is an `allow`

`profiles.privacy_json` gains a sixth setting, `allowProfileSharing`, and it is
the only `allow` among four `hide`s. The name is the decision: the others
withdraw something already happening to content the person wrote, while this
one governs an act a **third party** performs on their behalf — so the question
it answers is "may they", not "is mine shown". A screen asking "hide my profile
from recommendations?" would be asking something else.

It ships `true`, which makes it the second exception to the block's own rule
that every privacy flag ships in the direction that shows less — and the
argument is `dmControl: 'anyone'`'s, restated. A recommendation link discloses
nothing a signed-in account could not already read, so shipping it off would
withhold no disclosure and would deliver a feature that works for nobody until
every user changes a setting. What keeps `PROF-6` closed on a fresh install is
the flag.

**Only a decision refuses.** An account that has never edited anything has no
`profiles` row at all, and that is not "no" — it is nobody having said
anything, which the shipped default answers (`LeaderboardProfilesService`'s
argument about `hideFromLeaderboard`). A missing row must not make a person
unrecommendable.

### 6. Referral analytics is a recorder in `modules/profile`, and the figures are recomputed

`REFERRAL_STEPS` is `recommended | opened | accepted | revoked` — one step per
act, and every one of them is an act somebody took. `opened` is the **first**
read only; counting every read would make the open rate a measure of how often
people refresh. There is no `expired` step, because nothing happens at an
expiry.

`ReferralRecorder` is the `DatingFunnelRecorder` shape — one call, two writes,
never throws, no account id — and it lives in `modules/profile` rather than in
`modules/analytics`. The placement rule the two existing recorders were written
under is that a recorder moves to `analytics` once **two** modules produce its
steps (`event` + `costshare`, `dating` + `trust`). Every referral step is
produced by `ProfileRecommendationService` and nothing else. The obvious second
producer is `modules/identity` — a registration attributed to a link — which
`PROF-6` does not ask for and nothing records today (PRD §12 q675); if it is
ever built, this file moves and its callers do not change.

The **figures a console prints are recomputed from the rows**, not read off
those counters (P64's rule for `statsFromOutcomes`): a counter that drifts from
the table it claims to describe is worse than none. `acceptanceRate` is `null`
rather than zero when nothing was recommended, because nought per cent and
"nobody has tried yet" are different facts and a console printing the first for
the second is the most misleading number such a screen can show (P85e).

### 7. No feature key; the flag is asked in the service

§29's entitlement matrix sells no tier of recommending a profile, so there is
no feature key — one that no plan grants would refuse every account at `can()`'s
`plan` step rather than gate anything (PRD §12 q543, eighth sighting). The
capability is the `profile_recommendations` flag with an empty `gates` list,
asked with `FlagsService.isOn()` in the service (P82b: a flag with an empty
`gates` list has nobody to ask it), and every route is waived `universal` in the
`@Requires` sweep.

It is asked at the two acts that **begin** something — minting and accepting —
and at neither the read nor the revoke. Switching the feature off must stop new
introductions, not strand a link somebody is already holding and not strip a
sender of the ability to withdraw one they already made (P69's rule for the
Share Date revoke).

### 8. The console explains, and adds no §40 node

§2's Super Admin column asks for three things and `GET /admin/profile/recommendations`
answers all three in one view: the flag, the rules and the figures. Nothing is
edited there — the flag is `/admin/flags`' and the rules are `/admin/config`'s,
and both are resolved through the services the feature itself runs on, so the
panel cannot drift from what it describes (P54/P64/P85e).

It reads `permission.catalog.read`, which is what §40's Profiles node already
asks for: a nav node must name what its routes actually ask, and inventing a
child §40 does not give would break the only thing keeping that catalogue
honest (P85e). The panel therefore goes on the Profiles landing page, which
already exists.

## Consequences

- **A link somebody forwards twice reaches one person.** The first to accept
  gets the profile; the second gets 409 and a sentence. That is the feature's
  security property and it is a database condition
  (`UPDATE … WHERE accepted_at IS NULL AND revoked_at IS NULL` under the row's
  own `FOR UPDATE`), not a service's memory.
- **A signed-out visitor learns nothing at all** — not a name, not a photograph,
  not that the id exists. They are asked to sign in.
- **`AUTH-6` deletes a link in all three roles**, and deletes rather than
  detaches: `accepted_at` and `accepted_by` are paired by a CHECK, so nulling
  the second nulls the first with it and a spent link would become unspent, with
  a copy of the message working again. That is P87c's lesson on
  `event_dating_codes`, applied before it could bite twice. The export carries
  only the links the account **sent**: one somebody else minted about them is a
  third party's act they were never told about.
- **Rotation is now inconsistent across bearer credentials**, on purpose, and
  §4 is where a later reader finds out why. A future credential should ask which
  of the two shapes it is rather than copying whichever sibling it saw first.
- **The `opened` figure undercounts.** It is first reads only, and a link read
  by two different people counts one. That is the honest reading of "did this
  reach somebody"; a per-viewer count would need a row per viewer, which is a
  table of who looked at whose profile and is not a thing this platform should
  keep (PRD §12 q676).
- **Nothing tells the subject.** Bob is not notified that Alice recommended
  him, and no document asks for it. The flag is his control; a notification
  would be a requirement nobody wrote.
- **A fresh account has no display name to answer with.** Registration writes
  `users.display_name` and no `profiles` row, and `PROFILE_NAMES` reads
  `profiles.display_name` — so the read's _whole_ payload is `null` until both
  people have edited their profile once. That is P42's port behaving exactly as
  documented, and this is the first caller whose entire answer is those names;
  the surface says "somebody", which is also the honest sentence for a person
  who has set no name (PRD §12 q678).
- **The sharing flag has two halves and both are required.** It shipped in the
  zod schema and not in `ProfilePrivacyDto`, so `forbidNonWhitelisted` answered
  `PATCH /me/profile` 400 and the switch could not be set at all — with every
  gate green, because the rule was right and nothing modelled the pipe. A sweep
  now runs the pipe's own options over the real DTO for every key in
  `DEFAULT_PROFILE_PRIVACY` (PRD §12 q679). Both of these were found by walking
  the feature against a live `api-core`, which is now the seventh consecutive
  prompt where that found something no gate could.
