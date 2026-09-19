# ADR-083 — The Phase 3 quality gate, `v0.3.0` and the Date Events pilot

**Status** Accepted · 2026-09-19 · P75 · TASK-075
**References** PDD §17 · PDD §18 · PDD §19 step 3 · PRD §7.1 · PRD `ANA-1`, `VER-1`, `DATE-1..7`,
`RPS-1..8` · ADR-065 (the Phase 2 gate) · ADR-067 (the room is a view) · ADR-078 (verification) ·
PRD §12 q438, q441, q442, q450–q461

## Context

Phase 3 — the RPS engine, room server and both arenas, dating from swipes to Share Date,
verification and the consoles (P58–P74) — had been built across seventeen prompts and never
walked as one flow. Each suite had reached its subject by switching a neighbouring rule off:
the match rule for the event specs, the edge headers for every spec, the 3D arena for none (the
phone suites had never run at all). PDD §19 step 3 then asks for the thing none of those
configurations is: Date Events and RPS **on**, for **verified** users, in **pilot cities**, with
coins still off.

## Decisions

### 1. Walk the key flow once in the configuration it ships in

`apps/web/e2e/date-journey.spec.ts` runs PRD §7.1 with every default on — `date_event.require_match`
on, `photo_verification_required` on in the pilot country, the two flags targeted at pilot cities
exactly as the staging script writes them — and both browsers sending the edge's country and
city. That one run found five product defects no suite had seen, because each lived in a seam two
suites switched off from opposite sides:

| Defect                                                                                   | Seam                                                                                   |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| An unverified dater in a region that requires verification could keep swiping            | P70's mode hook covers feature keys; the deck and likes carry none                     |
| Every web write, and every web `can()` gate, was judged from no country                  | the BFF forwarded edge headers on reads, not from Server Actions or the `can()` client |
| An RPS-confirmed Date Event published no `event.confirmed`, so its venue was never asked | the negotiation paths announce confirmation; the game's binding did not                |
| A Share Date link sent its recipient to sign in                                          | `/share` was not a public path                                                         |
| …and then threw on render                                                                | `dateStyle` + `timeZoneName` is invalid ECMA-402                                       |

The journey starts from the match, not the product card: with the match rule on, the card's path
cannot name a match (q450). That is recorded rather than built.

### 2. "Verified users in pilot cities" is composition, not a new mechanism

The two step-3 flags are **enabled** with targeting `{countries: [CA], cities: [Toronto, Ottawa,
Hamilton]}` (AND across dimensions); "verified" is `photo_verification_required` in the country,
which P70 already made a `can()` step-3 precondition of every Date Mode capability. The cities
are the staging fixture's (q451); "verified" is read as the photo badge (q452). The evidence is
`can()` for two seeded daters inside and outside the pilot (`pilot-date-events.sh`), and the
seed never manufactures a verification — the script grants the badge through the audited admin
route. Every staging release resets the step-1 flags, so the script is a post-release step (q457).

### 3. A mode precondition is asked by every surface the mode governs

`DATING_PROFILES.viewerFactsOf(userId, now, place)` reports Date Mode off where
`DateModeVerificationRule` blocks, which is the one read the deck, a like, Discover, Liked You and
Spotlight share. The refusal is the pipeline's `mode`, so both clients say "turn Date Mode on"
rather than "verify" (q453).

### 4. A decision a second process makes announces what the first path announces

`RPS_BINDING.announceConfirmed` publishes `event.confirmed` and counts the funnel's `confirmed`
step, called by `GameService` after commit when a binding applied. The rule generalises: a state
change with two deciders must emit the same domain event from both, or every listener on it
silently misses one branch.

### 5. Every hop forwards the edge's headers

Thirteen Server Action files and `lib/server/can.ts` now pass `forwardedFromHeaders()`, swept by
`edge-forwarding.test.ts`. Ten `lib/server` read modules still do not, and the cached ones must not
(q454).

### 6. The dating funnel is the Event funnel's shape

`jeiger.dating.funnel{step}` plus an `analytics_events` row per step, recorded by
`DatingFunnelRecorder` from `DatingEvents` and the verification service; `DATING_FUNNEL_STEPS` and
the mapping functions are contracts, swept. The dashboard `jeiger-dating-funnel` sits beside the
Event funnel's date rows and the RPS match endings. Only steps whose producer exists have a label
(no calls, no A/B).

### 7. The phone is gated on a device, and the device found the room refused it

All five Detox suites ran on the Android emulator for the first time (q442). The room server
refused every Android phone: React Native sends the socket's own `Origin`, which P59 assumed a
native client never does; `upgradeOriginAllowed` admits it. Colyseus also calls `onDrop` for a
session whose join was refused, which marked the real holder disconnected. The 3D arena still
cannot load on the emulator (q441), so the phone fixture asks `rps.render_mode = '2d'`; a relaunch
mid-match is refused its own seat for the reconnection window by P59's no-takeover rule (q458).

### 8. Coins stay behind a signature

`docs/legal/VIRTUAL-GOODS-SIGNOFF.md` is the checklist PDD §19 step 3's sign-off is made against,
every answer blank. `virtual_goods` stays `disabled`, and both pilot scripts fail a run that finds
it on.

### 9. Releasing found what walking could not

The first `v0.3.0` deploy was refused by the gate and rolled back: the rehearsal's Secrets could
not run the real game server, and the smoke suite still exempted it (q460). Walking the
verification flow on staging then found two CHECK constraints that long-lived databases never
widened, because migrations interpolate live catalogues and every test database is fresh (q461).
Both are fixed, and `check-catalogues.test.ts` turns the second class into a CI failure. The tag
was moved to include the migration, as v0.2.0's was moved for its fix.

## Consequences

- `v0.3.0` is the first release in which a Date Event can be created from the web in a pilot
  region at all, and in which its venue hears about it.
- The funnel history before this release undercounts date confirmations (q455).
- `q438` was the fixture: `freshAccount`'s display name collided within a second (P32 had fixed the
  admin copy).
- Two surfaces are known to show raw or misleading copy (q453's "turn Date Mode on", q459's
  participant status on the phone).
