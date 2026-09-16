# ADR-064 — The mobile community surfaces: view logic promoted to contracts, a zone helper Hermes can run, and an invitation link that resolves in the app

- **Status:** Accepted
- **Date:** 2026-09-16
- **Task:** P56 · TASK-056
- **Refs:** PRD `GRP-1`..`GRP-4`, `EVT-1`..`EVT-7`, `EVT-9`, `CS-1`..`CS-7`, `RSVP-1` ·
  feature map §10, §11, §12, §14 · PDD §2, §8.1–§8.4, §12, §21 ·
  ADR-051 (event kinds), ADR-053 (scheme catalogue), ADR-054 (invitation tokens),
  ADR-055 (counter-proposal loop), ADR-059 (groups UI), ADR-060 (event UI),
  ADR-061 (invitation UI) · PRD §12 questions 325, 326, 327

## Context

Phase 2 shipped the engine (P42–P50) and both web surfaces (P51–P55). `apps/mobile` stopped at Phase 1,
and two of its files said so in their own headers: `app/events/new.tsx` showed a product-card draft and
told the reader the form "is set on jeiger.app", and `app/i/[eventId].tsx` named an invitation and opened
a browser. Both ended with the same sentence — _P56 replaces this body and keeps the route_.

The second of those is the one that matters. A `CS-4` invitation is a single-use link mailed to a phone.
Until this task it bounced its recipient out of the app, which means PDD §12's "the Play button and
invitation forms resolve to the correct surface" was unmet on the surface most invitations are opened on.

Three facts decided the shape of the work:

1. **The rules the two forms need are pure functions, and they lived in `apps/web`.** P52 and P53 put
   `zonedLocalToIso`, `schemeInputs`, `sendReadiness`, `readInvitationAnswer`, `timeLeft` and `joinStateOf`
   in `apps/web/src/lib/`. A phone needs every one of them.
2. **Hermes cannot run the timezone helper.** It is built on
   `Intl.DateTimeFormat.prototype.formatToParts`, which `facebook/hermes`'s own `doc/IntlAPIs.md` does not
   list and which has been added, removed and reverted across React Native releases on Apple platforms
   (reactwg/react-native-releases#623).
3. **Detox still cannot run on SDK 57.** `@config-plugins/detox@11.0.0` declares
   `peerDependencies: { expo: "^53" }` — checked again at this task, unchanged since P34.

## Decision

### 1. The view logic moves to `@jeiger/contracts`, and `zoneOffsetMs` is rewritten off `formatToParts`

Four new modules — `zoned-time.ts`, `event-form.ts`, `invitation-form.ts`, `group-membership.ts` — hold
the surface-agnostic functions. Contracts already carries cross-surface pure logic for exactly this reason
(`allocateMinor`, `notInStepsMessage`), and its own header limits it to "schemas, keys and pure helpers",
which these are. `apps/web`'s three modules become thin re-exports plus the parts that are genuinely
web's: the typed route helpers, and `answersFromEntries`, whose `FormDataEntryValue` is a DOM type.

The alternative — a mobile copy, the arrangement `packages/ui-native/src/lib/money.ts` uses — was
rejected here because the thing that would be duplicated is **`readInvitationAnswer`**: two readers of a
counter-proposal is two sets of rules about what an empty field means, on the one form where a wrong
reading sends somebody else's money to the wrong split. An eight-line money formatter can afford a
sibling; this cannot.

`zoneOffsetMs` now asks for **one numeric field per `format()` call** — six formatters per zone, built
once and cached, with every non-digit stripped from each answer. That removes both things that make
parsing a formatted date fragile (the order of the fields, and the separators between them), needs only
the primitive Hermes documents as supported on both platforms, and produces the same number the old
implementation did. `packages/contracts/test/zoned-time.test.ts` asserts that directly: it computes the
offset **both ways** on a runtime that has both, hour by hour across nine zones for a year, including
Kathmandu's 45-minute offset and Chatham's. A runtime that ignores `hourCycle: 'h23'` and falls back to
h24 renders midnight as `24` against the same calendar day, which the modulo folds correctly rather than
guessing. Recorded as **PRD §12 q326**.

### 2. The invitation link is the identity, so the session is left out of it — and the redirect is asked, not inferred

`GET /i/:eventId?t=` and `POST /i/:eventId/respond` go out **without a bearer token**, from a phone that
almost certainly has one. Somebody who was forwarded a link is not the account signed in on the device,
and the API has to judge the link alone. `linkInvitation` is the only call in the app that deliberately
bypasses the authenticated client, and a test asserts the absence of the header rather than trusting the
comment.

A signed-in **recipient** is redirected to `/events/:eventId/invitation` first, leaving the mailed link
unspent — which matters when an answer fails and they come back to the email. "Is this session the
recipient?" is asked of the API rather than inferred: `InvitationView` deliberately carries no user id
(it is served to somebody who may have no account), so the only honest test is whether
`GET /events/:eventId/invitation`, which answers _for the session_, names the same participant row.

Reading never spends the token; the answer does. The success state renders inline and carries no token
onward. Forged (404), spent (409) and expired (410) stay three different sentences, because a recipient
who already replied must not be told the invitation never existed.

Writing the test for the 410 surfaced a defect that is not this task's to fix: `CODE_BY_STATUS` in
`AllExceptionsFilter` has no `GONE` entry, so an expired invitation is labelled `code: 'internal_error'`
even though its message and `details.expiresAt` come through intact — and both clients therefore branch on
the **status**, against the filter's own header rule. `ERROR_CODES` has no member to map it to, so the fix
is a wire-contract decision. Recorded as **PRD §12 q325**.

### 3. The native picker is used to choose six numbers, and the zone is handled in JavaScript

`@react-native-community/datetimepicker@9.1.0` (the SDK 57 matrix version, which
`scripts/check-sdk-pins.mjs` enforces) has a `timeZoneName` prop, and `DateTimeField` does not use it:
it would make the wall clock a person sees depend on a native implementation that differs between iOS,
Android and Android versions.

Instead the picker is seeded with a `Date` built by the **local** constructor from the event's wall clock,
and its answer is read back with the **local** getters. The phone's own zone cancels out, `zonedLocalToIso`
supplies the instant, and the same arithmetic runs here as runs in the web form. Android's two dialogs are
chained date-then-time so a day chosen without a start is not a half-finished answer; iOS's view renders
under the row. The chaining is a module-level recursive function rather than a self-referencing
`useCallback`, which the React compiler refuses.

### 4. Each form section saves itself, and every option and limit is the server's

`/events/:eventId/edit` follows P52's shape: details, venue, Themes, participants, cost share and the send
are six writes, not one submit. The schemes offered are `GET /events/:id/cost-share/schemes` — already
filtered by `can()` and by the administrator's catalogue **for this event** — the percentage steps are
`CostShareView.pctSteps`, and the caps are `GET /events/form-rules`. None of the three has a default in
the app, so a scheme an operator turns off stops being offered on the phone the same day it stops being
offered on the web.

Groups and My events are rows on the **You** tab rather than a sixth tab: the bar is full at five and
PDD §2 names no sixth. Recorded as **PRD §12 q327**. The group screen puts About, Events, Members and
Discussions behind one segmented control rather than four routes — on a phone these are four views of one
thing somebody is deciding whether to join, and three more screens to push and pop is three more places
the join state can be stale.

The group directory is `GET /search?types=group` and there is no second listing endpoint, for the reason
`apps/web`'s `/groups` page gives: `group_index` already knows which groups belong in a directory.

### 5. The Detox spec ships written and unexecuted, and says so

`e2e/invitation.test.ts` drives the acceptance journey — open the link the OS hands the app, counter-propose,
approve from the responses console. Setup is API-assisted (`e2e/support/fixtures.ts`): the organizer,
event, invitee and send all go through `apps/api`, so every `can()` decision and every lock on the way is
the real one, and only the last line stands in for the mailbox — `mintInvitationToken` stores a SHA-256
and no route will ever hand a token back.

It has **not been run**. Detox's Android side needs an instrumentation runner registered in the generated
`android/` project, which needs a config plugin to survive `expo prebuild`, and the published plugin is
three majors behind SDK 57. Adopting it behind a peer override would run a plugin written against a
three-major-old prebuild template, which is a worse failure than an honest gap — the argument
`.detoxrc.cjs` made at P34 and which this task re-checked rather than assumed. `TASK-057`, the Phase-2
quality gate, owns running it.

## Consequences

- One `readInvitationAnswer`, one `sendReadiness` and one timezone implementation across web and mobile.
  `apps/web`'s unit suites now test the surface its pages import; the rules themselves are tested in
  contracts, where they live.
- The mobile app has no default for a scheme, a step or a cap. Every one is a round trip, and a screen with
  no network shows the server's silence rather than a guess.
- A `formatToParts` regression on any platform cannot affect JEIGER, because nothing calls it. The cost is
  six `Intl.DateTimeFormat` constructions per zone instead of one, cached per zone.
- The acceptance journey is asserted in a file nobody has run. That is the same debt P34 took on, now one
  prompt larger, and it is the Phase-2 quality gate's to clear.
