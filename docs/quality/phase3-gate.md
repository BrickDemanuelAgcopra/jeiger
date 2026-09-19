# The Phase 3 quality gate

**P75 · TASK-075 · PDD §18 · PDD §19 step 3 · PRD §7.1**
Recorded 2026-09-19. ADR-083 is the reasoning; this is what was run and what it said.

Phase 3 — the RPS engine and room server, both arenas, dating from the swipe to Share Date,
verification and its consoles — was built across seventeen prompts (P58–P74). This is the first
time it has been walked as one flow, on both surfaces, in the configuration the pilot ships in.

---

## What it found

Seven product defects found by walking the flow, three more found by releasing, each fixed and
pinned by a test; and a run of fixture and spec defects in suites that had never been executed.
None of them is the kind a coverage number catches.

### Product

| #   | Defect                                                                                                                                                                                                                                         | Found by                      | Fix                                                                          |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------- |
| 1   | An unverified dater, already in Date Mode when the region made verification mandatory, could keep using the deck, likes, Discover, Liked You and Spotlight                                                                                     | web journey, pilot headers on | `viewerFactsOf(userId, now, place)` — q453                                   |
| 2   | Every web Server Action and the web `can()` client called the API without the edge's country and city: a pilot-region Meetup or pilot-city Date Event could never be created from the web, and every region-gated control read "not available" | web journey                   | 107 calls forward `forwardedFromHeaders()`; `edge-forwarding.test.ts` — q454 |
| 3   | An RPS-confirmed Date Event published no `event.confirmed`: its venue was never asked for the booking (PRD §7.1 step 6) and the Event funnel never counted it                                                                                  | web journey                   | `RPS_BINDING.announceConfirmed` after commit — q455                          |
| 4   | A Share Date link sent its recipient — who need not have an account — to sign in                                                                                                                                                               | web journey                   | `/share` public — q456                                                       |
| 5   | …and the page threw on every render (`dateStyle` + `timeZoneName`)                                                                                                                                                                             | web journey                   | `formatZonedMoment` — q456                                                   |
| 6   | The room server refused every Android phone with a 403: React Native sends the socket's own `Origin`                                                                                                                                           | Detox `play`                  | `upgradeOriginAllowed`                                                       |
| 7   | A session refused a held seat was still dropped through `onDrop`, marking the real holder disconnected and throwing `not joined`                                                                                                               | Detox `play` (a relaunch)     | guard in `onDrop`, mutation-checked                                          |

### Fixtures and specs that had never run

- **q438 answered.** `events.spec.ts`'s "exactly two people" was the fixture: `freshAccount` named
  accounts by the first six base-36 digits of a millisecond clock, so an organizer and invitee
  registered within 1.3 s shared a display name and the invitee was linked to the organizer. 12/12
  over three repeats after the fix.
- The Detox fixture enabled the Date flags without dropping their Redis cache; the invitation suite
  never gave its organizer Date Mode; the journey suite signed in as an account no seed creates.
- Android-only spec defects: two native picker dialogs, a send button below the fold, a badge Fabric
  flattens, a same-route deep link that does not re-read, a long-press on the list instead of a card.
- `pnpm format:check` had been failing since P74 (`apps/admin/next-env.d.ts`).

---

## PRD §7.1 end to end

| Surface        | Suite                                                                                                                                                                                                                                                                                | Result                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Web            | `apps/web/e2e/date-journey.spec.ts` — verified daters in Toronto (edge headers), the match rule on, match → Suggest a Date → product Theme → venue → RPS Challenge → inbox → accept → best-of-three → **Confirmed** at loser 100% → **venue booking** → Share Date opened signed out | **Chromium 1/1, WebKit 1/1 (1.3 m)**                                               |
| Web regression | every `apps/web` spec, Chromium                                                                                                                                                                                                                                                      | 105 passed, 1 failed (`events.spec` — q438, the fixture) → **12/12** after the fix |
| Phone          | `apps/mobile/e2e/play.test.ts` — push → Play → commit, the seal in the keychain, and a match **played to Confirmed** against an API-driven opponent                                                                                                                                  | **4/4** (Android emulator)                                                         |
| Phone          | `journey` · `invitation` · `meetup-journey` · `dating`                                                                                                                                                                                                                               | **4/4 · 4/4 · 1/1 · 3/3** — the first run of the first three ever (q442)           |

Step 7 (settlement) has no code (TASK-077). The journey starts from the match rather than the
product card because the card cannot name a match with the match rule on (q450). One combined
five-suite Detox run degraded the emulator (two time-outs, no assertion failures); each suite was
then run alone, green, after an emulator restart — recorded rather than smoothed over.

---

## Load

`docs/quality/phase3-load.md`: 1,000 concurrent rooms 1,000/1,000 matches, 0 errors, reveal-to-room
p95 619 ms (P59: 732 ms); cycle-open burst 500 windows, 0 failed, p95 573 ms (P60: 659 ms), drain
17.5 s, 2,500/2,500 timers.

---

## The rest of the gate

| Gate               | Command                                        | Result                                                                                                                      |
| ------------------ | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| dependencies       | `pnpm -r outdated`                             | only the held pins (Expo/RN SDK 57, React 19.3, jsdom 30.1.0, rrule-temporal 2.2.6)                                         |
| lint, typecheck    | `turbo run lint typecheck`                     | 23/23                                                                                                                       |
| unit (non-API)     | `turbo run test --filter=!@jeiger/api`         | 12/12 packages                                                                                                              |
| unit + integration | `pnpm --filter api test:cov`                   | 434 files, 7,866 passed; **88.19 / 81.10 / 86.10 / 89.62** — after 79.04% branches on the first run (`phase3-coverage.txt`) |
| formatting         | `pnpm format:check`                            | clean — **failing since P74** until fixed here                                                                              |
| advisories         | `pnpm audit --audit-level=high`                | exit 0 (3 moderate)                                                                                                         |
| shell              | shellcheck `--severity=warning`, 51 scripts    | exit 0                                                                                                                      |
| chart              | `infra/helm/jeiger/verify.sh`                  | snapshot matches                                                                                                            |
| release            | `deploy.sh --environment staging --tag v0.3.0` | attempt 1 **refused** (colyseus crash loop) and rolled back; revision 11 smoke 24/24; revision 12 **smoke 25/25**           |
| PDD §19 step 3     | `pilot-date-events.sh --environment staging`   | **22 passed, 0 failed**                                                                                                     |
| dating funnel      | every panel against live Prometheus            | 15 queries valid, 5 with series; verification steps non-zero (`docs/ops/evidence/dating-funnel-verified.txt`)               |

The release and the pilot are transcribed in `infra/release/evidence/p75-staging-release.txt`.

### Three more defects, found by releasing

- **The rehearsal could not run the real game server.** v0.3.0 is the first release whose
  `colyseus` image is P59's room server; its Secret lacked `GAME_SERVICE_TOKEN`, it crash-looped,
  and the gate rolled back. `fleet-secrets.sh` had no value for the key, and its parser stopped a
  `secretKeys` list at a comment line — re-running it rewrote `jeiger-api-core` with 2 keys of 14
  until fixed. `smoke.sh` still exempted `colyseus` as P06's placeholder; it now asks
  `/health/ready` (q460).
- **Two CHECK constraints never widened on a long-lived database.** Migrations interpolate live
  catalogues, so fresh test databases match while staging kept its first list: a selfie upload
  answered 500 (`media_owner_type_check` lacked `verification`, and `conversation` since P24).
  An audit of all 112 catalogue-built CHECKs found two; a migration widens them and
  `check-catalogues.test.ts` fails the next catalogue change without one (q461).
- **The pilot script's first probe run read every decision "absent"** — `/me/can` takes repeated
  `keys=` parameters. Fixed before the evidence run.

---

## What this gate did not do

- **Settlement** (PRD §7.1 step 7) has no code; TASK-077.
- **iOS Detox** needs macOS. Android ran on the emulator; the 3D arena still cannot load there
  (q441), so the phone journey is exercised in 2D.
- **The web journey starts from the match**, not the product card (q450).
- **Ten `lib/server` read modules** still forward no edge headers, and `apps/business` /
  `apps/admin` actions were not swept (q454).
- **A phone relaunched mid-match** is refused its own seat for the reconnection window (q458).
- **No GitHub Actions run**; the tag is local, as v0.2.0's was.
