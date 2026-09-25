# ADR-111 — A camera callback is not an event; the card stays in the browser; and the link a friend gets is the one that works without the app

- **Status:** Accepted
- **Date:** 2026-09-24
- **Task:** P87f · TASK-087f
- **Refs:** PRD `EVT-10`, `PROF-6` · PDD §2 (mobile), §12 (deep links), §13 ·
  feature map §2 row 22, §11 rows 12 and 14, §26, §39 · ADR-041 (the mobile
  app) · ADR-054 (bearer credentials) · ADR-103 §6 (the attendance QR) ·
  ADR-105 §7 (where the card is taken) · ADR-106 (the organizer's Event Boost) ·
  ADR-108 (Instant Match) · ADR-109 (recommend a profile) · ADR-110 (the web
  surfaces) · PRD §12 questions 543, 656, 660, 670, 674, 677, 678, 680, 686–688

## Context

ADR-106, ADR-108 and ADR-109 built three features and ADR-110 gave two of them
a web surface. `apps/mobile` had **nothing** for any of them — no route, no
`lib/api` module, no component, no `testID` — and one of the three (`PROF-6`) is
described by feature map §2 as an _app-only_ deep link, which makes the phone
the surface it was written for rather than a second one.

One of the three also needs a capability this app has never used in anger: the
camera as a **scanner**. `expo-camera` is installed and `app/settings/verification.tsx`
takes a still with it; nothing has ever set `barcodeScannerSettings` or handled
`onBarcodeScanned`. P73's rule is that a native dependency is not done until it
has run on a device, and `expo export` proves a bundle rather than a runtime.

## Decision

### 1. A camera callback fires continuously, so the screen accepts exactly one frame

`onBarcodeScanned` is not an event in the sense a press is. It fires from the
native side many times a second for as long as a code is in frame, and the whole
behaviour of a scanner in a room follows from what the screen does with the
second call.

`app/events/[eventId]/scan.tsx` therefore arms itself once and disarms
**synchronously**, in a `useRef`, before it sends anything:

```ts
const armed = useRef(true);
const scanned = useCallback(
  ({ data }: { data: string }) => {
    if (!armed.current) return;
    if (!looksLikeDatingCode(data.trim())) return;
    armed.current = false;
    void present(data.trim());
  },
  [present],
);
```

A ref rather than state, because a state update scheduled by the first frame has
not landed by the second: one QR held up for a second would be a dozen `POST`s
against a bucket of 120 an hour, and the second of them would be `code_used`
against the match the first one just made. The shape check is
`looksLikeDatingCode` — the same regular expression the service applies before
it does any lookup — so a camera pointed at a Wi-Fi QR, a URL or a boarding pass
costs a string comparison and, deliberately, **says nothing**: a scanner that
complained about every poster in the room would be unusable.

A typed field sits beside the camera, and it is not a consolation prize. Every
screen that shows one of these codes prints the characters underneath it, because
a cracked lens, a dark room and a person who would rather read it out are all
ordinary. There is no `expo-clipboard` in this app, so it is a field rather than
a paste button. It is also the half a Detox run can drive, which is §5 below.

### 2. Two codes at one event, one drawing, and never one component

`RSVP-3`'s attendance token admits somebody at a door; `EVT-10`'s dating code
introduces two attendees. They are minted by different routes, spent by different
acts and carry different consequences, and confusing them would let one attendee
check another in.

The _drawing_ is not a decision, so it is shared: `src/components/CodeQr.tsx`
takes the value and a **required** `label`, and `AttendeeQr` is a four-line
wrapper that supplies the door's sentence. There is no default label, so a caller
has to say out loud which credential it is showing. The two screens
(`/events/:id/ticket` and `/events/:id/dating-code`) neither link to nor mention
each other.

Both mint on a **button**, never on focus: asking again replaces the stored hash,
so a screen that minted when you came back to it would invalidate the code in
somebody's hand. The dating code lives in the screen's state and nowhere else —
the keychain is for something the app must have again later, and a value the next
ask replaces is not that.

### 3. The card stays in the browser, and a boost is not a ticket

`POST /me/ads/promotions` answers a Stripe **client secret**, which a Stripe SDK
has to confirm, and this app carries none. P76 sent a gift to the browser (q474),
P77 sent the pay link there, P86c sent a ticket there (q656). The pending line
asked for the decision to be made again here rather than inherited, and it is:
the phone opens `/events/:id/boost` in the system browser.

What follows from that is a screen with **no purchase form on it at all**. Two
forms for one purchase, one of which cannot finish it, is worse than one — the
organizer would choose a headline, a package and a targeting audience and then be
asked for all three again. So the phone's Boost screen is the catalogue, the
boosts already bought, their statuses and **Stop this boost**, which needs no card.

A boost sharpens the store-policy half of q656 rather than repeating it. A ticket
to a real-world event is not digital content; an advertisement bought inside the
app plausibly is, and whether it may be sold in-app at all is a question neither
store's guidelines answer for us. Recorded as q688, not guessed at.

### 4. The share sheet gets the `url`, and `appUrl` has no caller anywhere

`POST /profiles/:userId/recommendations` answers both surfaces of one link:
`https://jeiger.app/r?t=…`, which universal-links into the app, and
`jeiger://r?t=…`, which does not exist for anybody who has not installed it.
ADR-110's `RecommendPanel` predicted that "the `appUrl` is what the phone hands its share sheet".

It is not, and the reason is what the sheet is for. The recipient is a friend in
somebody's messaging app, and a custom-scheme URL arrives there as an unclickable
string for every one of them who has not got JEIGER — which is most of the point
of recommending a profile to one. The https form opens the app for the people who
have it and a page inviting them to get it for the people who have not.

That leaves `appUrl` with **no consumer on any surface**: neither this field nor
`MasonryShareSchema.appUrl` is read by `apps/web`, `apps/business`, `apps/admin`
or `apps/mobile`. Recorded as q686 rather than removed, because removing a field
from a `.strict()` response is a wire change and the question is whether anything
should ever have read it.

### 5. What a device proves, and what it cannot — said out loud

An emulator's camera renders a synthetic scene. Detox cannot hold a QR up to it,
and nothing in this app may grow a back door for a test to inject one. So the
proof is split, and the split is written into both files rather than left as an
absence somebody later reads as coverage:

| Claim                                                                 | Where                                                 |
| --------------------------------------------------------------------- | ----------------------------------------------------- |
| Twelve frames of one code make exactly one `POST`                     | Jest (`test/p87f-screens.test.tsx`), mutation-checked |
| A Wi-Fi QR is ignored and the screen stays armed                      | Jest, mutation-checked                                |
| The camera permission is granted and `CameraView` **mounts**          | Detox, on the emulator                                |
| A typed code makes a real match against a live `api-core`             | Detox                                                 |
| The match is `origin = 'event_qr'` with **zero** `dating_swipes` rows | Detox, read from PostgreSQL                           |

The middle row is the one only a device can say. `expo export` proves that every
route file evaluates and bundles; it cannot tell you that `CameraView` mounts,
that the permission was granted, or that `barcodeScannerSettings` is a shape this
build of `expo-camera` accepts. A screen that throws there fails in a room while
every gate in the repository stays green — which is P73's rule and the reason
this prompt ran the emulator rather than trusting the bundle.

`NSCameraUsageDescription` is one string and now describes both uses. A
permission sentence that mentions only the selfie, on a build whose camera also
scans a stranger's code at an event, is a promise the app does not keep.

### 6. Where each feature can be reached from

A feature nobody can turn on is a feature nobody has (P86c). Each of the three
is entered from the screen that owns its subject:

- **Boost** — in the event screen's organizer block, beside Edit and Responses,
  because `assertOrganizerOwned` admits the organizer alone (q660).
- **Instant Match** — in the RSVP card, for anybody whose status is in
  `LISTED_RSVP_STATUSES`, which is exactly what
  `EventAttendanceRegistry.attendingAmong` answers on. Nothing else is predicted:
  the flag, Date Mode, the event's kind and the window are the API's, and a
  button that guessed at them would go stale the moment an administrator changed
  a config row this app cannot read.
- **Recommend** — on `/u/:userId`, drawn on your own profile too with different
  words (q677), and in Settings, so withdrawing a link is reachable when the
  feature itself is switched off (`DELETE` is deliberately never gated).

### 7. The rules that moved into `@jeiger/contracts`, and the one that did not

Two surfaces now draw both features, so the P56 bar applies: a rule moves when a
second copy could **decide differently**.

- `BOOST_REFUSALS_LEFT_TO_THE_API` and `BOOST_SURFACE_REFUSALS` (out of
  `apps/web/src/lib/boost-view.ts`). Which three codes must keep the API's own
  sentence is a fact about the API, not about an app: `too_many_boosts` carries
  a number no client can read, and the two payment codes are 503s whose message
  the filter strips (q680). The steps come from `DENY_REASONS` rather than a
  hand-written six.
- `recommendationStateOf` and `recommendationRevocable` (out of
  `apps/web/src/lib/recommendation-view.ts`). "What became of this link" and
  "may it still be withdrawn" each have one answer.

What stayed in each app is **copy**: the status labels a buyer reads, the
sentence for a 503 ("nothing was charged"), the wording that differs between
sharing your own profile and somebody else's. Those are written as total records
over the contracts' catalogues and swept by a unit test, so a status or a code
added later cannot reach a screen as a raw key.

## Consequences

- The phone can show, scan and stop things; it still cannot take a card. Three
  features now open the browser to pay, and q656/q688 are the same decision
  waiting for its own prompt.
- `CodeQr` has two callers and a required label. A third credential drawn as a QR
  is one more label, not one more component.
- `appUrl` is a field nothing reads. Until q686 is answered it stays on the wire.
- Typed routes are generated into a git-ignored file, so a route literal that does
  not exist typechecks in CI and fails only on a machine that has run the dev
  server (q687).

## Alternatives considered

**Add `@stripe/stripe-react-native` and take the card.** Rejected for the third
time and for the same reason: a native module with a config plugin and a rebuild
behind it, added inside a prompt that already spans three features, would be
added untested — and here it also carries a store-policy question nobody has
answered (§3).

**Let the scanner post every frame and let the server sort it out.** The server
does sort it out: the second presenter gets `code_used`. But the first one is the
person standing there, and the twelfth `POST` of their own code would answer them
with somebody else's refusal. The guard belongs where the frames are.

**One screen with a Show/Scan toggle.** Rejected: a scanner wants the whole
viewport and a code wants to be held up flat. Two screens with one entry point
(`dating-code` → `scan`) is the shape a person uses.

**Share the `appUrl`, as ADR-110 predicted.** Rejected in §4. A link that does
nothing for a friend without the app is not a recommendation.

**A `PlannedPanel`-style placeholder for the purchase form.** Rejected: the
browser handoff is the feature, not a gap, and saying so plainly ("Paying happens
in your browser, where your card details go straight to our payment provider") is
better than promising a form that is not coming.
