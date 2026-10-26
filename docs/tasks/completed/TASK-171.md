- [x] TASK-171 · 2026-10-24 · EVT-14 · PRD §12 q1268, q1271 (new) · **Co-hosts of a Meetup Event** (owner directive, 2026-10-24, through the prod operator).

## Docs (first)

- `docs/JEIGER_PRD.md` §12 **q1271** (new, working default): the creator hands "creator" to a co-host only **before Send** — the cost-share module reads `events.organizer_user_id` live (the estimate leaves the organizer out of the shares, the RPS binding names them), so moving it mid-negotiation would rewrite terms people already answered; and a co-host is not shown as a host (q1268's open point).
- `docs/JEIGER_PDD.md` §8.13: the `event_cohosts` row as built, the routes table, the creator-only rules, audit actions, notices, `canView` for somebody asked, erasure, and the picker dependency.
- `docs/jeiger-feature-map.md` §11 co-hosts row; `docs/tasks/pending/TASK-171.md` deleted (this file already held the ID; #159's layout).

## Code

**Schema** — migration `1789012500000-CreateEventCohosts` (additive): `event_cohosts (event_id → events ON DELETE CASCADE, user_id, status, invited_by NULL, invited_at, answered_at)`, primary key `(event_id, user_id)`; CHECKs: status from `EVENT_COHOST_STATUSES`, `(status = 'pending') = (answered_at IS NULL)`, `user_id <> invited_by`; partial index on live rows.

**API** (`modules/event/cohosts/`): `EventCohostStore`, `CohostService`, `CohostAnnouncer`, `CohostCancelListener`, `CohostsController` + `MeCohostInvitationsController`.

| route                                                             | who                   | gate                                                                |
| ----------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------- |
| `GET /events/:id/cohosts`                                         | an editor             | read; `open: false` while off                                       |
| `POST /events/:id/cohosts`                                        | the creator           | `@Requires('event.cohosts')`, Idempotency-Key, invitation throttle  |
| `POST …/cohosts/me/accept`, `…/me/decline`, `DELETE …/cohosts/me` | the invitee / co-host | no `@Requires()`, waived `universal` (the in-app invitation's rule) |
| `DELETE …/cohosts/:userId`, `POST …/cohosts/:userId/creator`      | the creator           | `@Requires('event.cohosts')` (+ key on the hand-over)               |
| `GET /me/cohost-invitations`                                      | signed in             | read                                                                |

- `EventAccess.canEdit` admits an **accepted** co-host of a Meetup while `meetup_cohosts` is on; `canView` also admits a **pending** one (they see what they are deciding about); `isCreator`/`editsOnlyAsCohost` keep the co-host list, the hand-over and deleting a draft the creator's (`EventService.delete` refuses a co-host-only editor, `not_permitted`).
- Invite: the creator only; somebody the picker would offer (`InviteeSuggestionsService.knows`: the picker's sources and caps, blocks both ways, an unreadable block list answers no); not already pending/accepted; pending + accepted ≤ `event.max_cohosts` (config, 10). Every change runs under the event row lock with its audit row inside the transaction (`event.cohost.invite|accept|decline|remove|leave`, `event.creator.handover`); notices after commit, best-effort, keyed.
- Hand-over: to an accepted co-host while `state = Draft`; the organizer moves, the new creator's row goes, the old creator becomes an accepted co-host.
- A co-host's cancel tells the creator (`event.cancelled` listener; only when `cancelled_by` is an accepted co-host).
- Notices: `events.cohost_invited` (email, push, inbox), `events.cohost_answered` (push, inbox), `events.cancelled_by_cohost` (email, push, inbox) — catalogue entries + copy (`cohost-copy.ts`), deep links `/events/{{eventId}}`.
- Erasure/export (`EventDraftDataRightsContributor`): own rows deleted, `invited_by` nulled where the account asked somebody; export lists `cohostings`.

**Contracts**: `event-cohosts.ts` (statuses, strict schemas, `self` per row), flag `meetup_cohosts` (off; gates `event.cohosts`), feature key `event.cohosts`, config `event.max_cohosts`. **Infra**: `infra/release/phase{4,5}-flags.sh` list `meetup_cohosts` (held for the prod-enable DRAFT).

**Web**: `actions/cohost.actions.ts` (five forms, CSRF + origin, page-minted Idempotency-Key); `components/events/cohosts-form.tsx` (status badges; the creator asks from the picker, withdraws, removes, makes creator before Send; a co-host sees "Stop co-hosting"); `cohost-invitation-prompt.tsx` on `/events/:id`; the picker's search moved into `use-invitee-search.ts`, shared with the participants form so both offer the same people; en/es messages.

## Verification

- **Acceptance is the PR's CI run** (tests run on the CI machines, not the owner's PC — owner, 2026-10-25); its run id is in the PR and the operator's verdict, not in this file. Locally after rebuilding on main `84626a51` and merging main `a25b937c`: `pnpm lint`, `pnpm typecheck`, `pnpm format:check` only.
- Rebuilding on main: the PRD §12 rows keep main's q1300–q1303 first, then q1271. Main's new `event-invitee-eligibility.integration.test.ts` builds `EventAccess` with four arguments; it now passes the co-host store and flags this task added, both answering no, as every other caller's test does.

### Earlier local runs (2026-10-24, before the CI-only rule; on the old TASK-170 base)

- API unit: 722 files, 12,938 passed — the four reds were the expected pins (`phase-flags` ×2, `check-catalogues` ×2), now updated and green (309 + 298). Event/group/notification/contract suites 102 files / 1,842. OpenAPI digest: exactly the 8 new routes. `requires-sweep` and `route-shadowing` green.
- API integration `event-cohosts.integration.test.ts` **16/16** on PostgreSQL: the editor matrix (load-editable, update, list × creator / pending / accepted / guest / stranger), the creator-only matrix (invite, remove, hand over, delete), a co-host's cancel, the flag as the switch, `canView` for somebody asked, re-invite after decline, refusals (duplicate, self, stranger), the CHECKs, the cascade, **two racing invitations for the last place → one wins**, the hand-over before and after Send, erasure. **Mutation-checked:** no co-host line in `canEdit` → 5 red; a co-host may delete → 1 red; the invitation without the row lock → 1 red (twice).
- Contracts 3,706 (+4 co-host schema tests); web 107 files / 1,691 (+ `cohost-actions` 6, `cohosts-form` 4; the participants picker's 4 still green after the hook move). Typecheck + oxlint clean (api, web).
- Playwright `apps/web/e2e/meetup-cohosts.spec.ts` **Chromium + WebKit 2/2** (two browser contexts) against this branch's api-core and a standalone build: card → Create Meetup → ask the friend from the picker (search clears, they are no longer offered) → axe clean on the section → the friend sees the **draft**, accepts, edits the description → none of the creator's controls, "Stop co-hosting" shown → the creator sees the edit, hands over → the old creator is a co-host, the friend manages. **Mutation-checked:** `canView` without the pending co-host → red at the invitation prompt.
- Screenshots: `docs/evidence/task-171/` 1 creator asked · 2 invitation prompt · 3 co-host's view · 4 creator before the hand-over · 5 the new creator.

## Follow-ups

- Mobile: the phone has no co-host screens yet; named for TASK-174's mobile work, with the picker.
- `meetup_cohosts` needs `event_invitee_picker` on (the web asks through the picker's route); the prod-enable DRAFT turns them on together and writes the `event.cohosts` cell.
