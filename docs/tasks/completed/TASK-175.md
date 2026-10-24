- [x] TASK-175 · 2026-10-24 · EVT-16 · EVT-9 · SOC-4 · MED-1 · PRD §12 q1283 (new), q1284 (new) · **Comments and shared photos on a Meetup page, guest upload switchable by the host, moderation before anything shows** (owner directive, 2026-10-24).

## Docs (first)

- `docs/JEIGER_PRD.md` §12 **q1283** (who adds photos to a Meetup's album: the hosts always; a signed-in guest who answered Going/Maybe/PendingApproval/Approved, or an accepted participant, while the hosts' "Guests may add photos" is on; every upload through MED-1, drawn once approved; account-less guests read but do not post) and **q1284** (a Meetup comment is scanned before it is stored and refused on a prohibited term; links and contact details allowed; reports and removal still after).
- `docs/JEIGER_PDD.md` §8.13: the two seams (the media gate, the comment screen), migration `1789012550000`, the flag.
- `docs/jeiger-feature-map.md` §14 row marked built; `Pending_Tasks.md` (TASK-175 removed).

## Code

- **Found first:** a signed-in person who answered Going to a Meetup (an `event_guests` row) could not add photos — the album's attendee rule read only `rsvps`. Comments published with no screening at all.
- **Flag** `meetup_guest_media` (off). **Migration** `1789012550000` (additive): `event_rsvp_settings.guest_uploads_enabled` (on).
- **Event module:** `MeetupMediaGateRegistry` (the address gate's shape; fails closed). `EventMediaOwnerContributor.canContribute` asks it: `abstain` keeps the attendee rule; otherwise the organizer/editors and hosts always may, a guest when the gate says `allow`. `EventComments.create` runs `POLICY_SCAN` on a Meetup's comment (flag on) and refuses a `prohibited_term` (`invalid`, field `body`) before anything is stored.
- **Rsvp module:** `MeetupMediaGateContributor` (flags, the switch, the guest's status, accepted participants); the option `guestUploads` through contracts, entity, store, DTO and the settings view.
- **Web:** the "Guests may add photos" option; the settings action sends it; an upload says "Added." when approved, else that it appears once checked. Messages en/es.

## Verification

- **Acceptance is the PR's CI run** (tests run on the CI machines, not the owner's PC — owner, 2026-10-25); its run id is in the PR and the operator's verdict, not in this file. Locally after rebuilding on TASK-174 `40e4a6b6` (TASK-173 `2c0be9da`, TASK-172 `84230c93`, TASK-171 `605a2ca7`, main `84626a51`): `pnpm lint`, `pnpm typecheck`, `pnpm format:check` only. The rebuilt diff's added and removed lines are byte-identical to the old stack's, apart from the earlier tasks' own rebuilds.

### Earlier local runs (2026-10-24, before the CI-only rule; on the old TASK-170 base)

- API unit: `meetup-media-gate.test.ts` 5; `event-comments.test.ts` +3 (refused and not stored; links allowed; other events and flag off never scanned); `event-content-p50.test.ts` +4 (allow overrides the attendee rule, hosts and organizer always, abstain/no gate fall back, a throwing gate denies). Typecheck + lint clean.
- Integration: `meetup-guests.integration.test.ts` 9/9 (+ the switch persists and the gate decides over real rows) — **mutation-checked** (a gate ignoring the switch → red); `meetup-invitations.integration.test.ts` 7/7 with the new column.
- Full suites: API unit 729 files / 13,021; contracts 178 / 3,733; web 111 / 1,735; mobile 746; lint + typecheck clean (api, web, mobile); `meetup_guest_media` in both phase lists.
- Playwright `meetup-photos-comments.spec.ts` **Chromium + WebKit 1/1**: no upload before answering; Going → the upload control, the photo goes through the pipeline and the album counts it; a comment shows; one with a prohibited term (set for the run, restored) is refused, kept in the box and never shown; the host switches guest photos off → the friend's control is gone, the host keeps theirs. axe clean on the RSVP card. **Mutation-checked:** the gate ignored → red at "Add a photo".
- Screenshots: `docs/evidence/task-175/` 1 the guest's photo counted · 2 a refused comment · 3 the switch off. (The image itself is broken in the screenshot, as the theme product's is: the local CDN does not serve media — not this change.)

## Follow-ups

- A guest without an account (a guest pass) reads but neither comments nor uploads: media and comments are keyed to an account (q1283).
- The album's count (`countFor`) includes pending items, and the event cover and the Invitation Style poster share the `event` gallery — pre-existing, seen while surveying.
- The phone has no comments or photos UI (EVT-9 on mobile).
