# Meetup Events on jeiger.com — runbook (TASK-124)

PRD `HOME-4`, `EVT-3`, `CS-1`…`CS-7` · PRD §7.2 · feature map §6 (Create Event ▸ Meetup Event).

The masonry home is live (TASK-117a). Its card menu offers **Create Event ▸ Meetup Event**, but on prod
every signed-in visitor is refused, because a fresh database grants no capability to any plan
(ADR-021, PRD §12 q33). Meetup has **no feature flag** (`EVENT_TYPE_RULES`: `flagKey: null`). So
turning it on is **two plan cells**, written by the owner in the admin console. No code, flag or deploy
is involved.

## What was proven (2026-10-20, a prod-like local database)

A database built the way prod's is: migrations, `db:seed`, the launch catalogue, `masonry_home_v2` on,
and nothing else. Walked through the API and then the web UI, as a freshly registered consumer:

| Step                                                                     | With no cells                      | Cell that opens it    |
| ------------------------------------------------------------------------ | ---------------------------------- | --------------------- |
| Feed `actions['create-meetup-event']`                                    | `{allowed: false, reason: "plan"}` | `event.create.meetup` |
| `POST /events/drafts`, `POST /events`                                    | refused `plan`                     | `event.create.meetup` |
| `POST /events/:id/publish` (Send invitations publishes first)            | refused `plan`                     | `events.per_month`    |
| Cost share (Organizer covers all / Equal / Custom %), participants, send | —                                  | none further          |
| Invitation email (template ships enabled with copy)                      | delivered to the local Mailpit     | —                     |
| Guest counter-proposes 40% → organizer approves → `Confirmed`            | —                                  | none further          |

- `venue.book` was **not** asked: the launch merchants are not venue-capable, so a draft from their
  products has no venue. A real venue business would need it.
- `attendees.max` was not asked either: Meetup Events take no RSVPs.
- The web UI walk (card ⋯ → Meetup Event → title → details → participant → Equal split → Send) ended
  `Sent`. `e2e/meetup-journey.spec.ts`, `invitations.spec.ts` and `events.spec.ts`: 16 passed on Chromium
  and WebKit against that stack.

## The writes (owner, admin console, signed in with TOTP)

**Done 2026-10-20 ~16:45Z**, before `v0.7.2` was tagged (the owner's decision; the operator tagged
`v0.7.2` on `7f40b48a` at once, which carries the EVT-3 time-zone fix, #113).

Both cells are on **one** screen: `https://admin.jeiger.com` → **Subscriptions ▸ Entitlements** → the
default consumer plan (**Free**) → **Save matrix**. Save matrix replaces the plan's whole matrix, so
the save carries every cell shown, not only the two changed ones. **Subscriptions ▸ Quotas is
read-only**: it lists the quota cells, it does not edit them.

| Cell                  | Value                            | Why                                      |
| --------------------- | -------------------------------- | ---------------------------------------- |
| `event.create.meetup` | `true`                           | draft, create, cost share, send, approve |
| `events.per_month`    | `{"limit":3,"period":"monthly"}` | spent once per publish (owner: 3)        |

The period is one of `daily`, `weekly`, `monthly` (`QUOTA_PERIODS`). The console's placeholder said
`"month"` until TASK-124b, and a value copied from it was refused.

Both writes are audited (`admin_audit`). The API does not see a write at once: cached matrices lapse
within `entitlement.cache_ttl_seconds` (≤ 60 s).

## Check (owner, a browser, signed in as an ordinary consumer account, not the admin)

1. `https://jeiger.com/`: a card's ⋯ shows **Create Event ▸ Meetup Event**.
2. Create one, add **one participant at an address you read**, choose a split and press
   **Send invitations**. The page shows **Sent**.
3. The email arrives. **This is prod's first real email** (SES us-east-2; the SMTP secret was sealed
   2026-10-17, but no prod send has been observed yet). If it does not arrive, read
   `notification_log` for the recipient before anything else.
4. Open the link signed out. Approve, or counter-propose: the event page shows **Confirmed** after the
   organizer approves.

## Groups on the same save (TASK-129, PRD §12 q1233)

The owner chose **Option C**: consumers on Free may create **one** group now, the organizer tiers sell
more once payments are live, and **every new group still waits for approval**
(`group.approval_required` stays `true`). `POST /groups` is `@Requires('groups.max')`; TASK-129 added
`consumer` to that key's catalogue audience, which is what puts the row on Free's Entitlements screen.
The resolver never asked the audience, so **nothing changes on prod until the cell is written**.

**Order.** The row appears in the console only once the release carrying TASK-129 is deployed
(`web-admin` draws the rows from `@jeiger/contracts`). Then **one** Save matrix on Free with **all
three** cells; a save that leaves out the two Meetup cells switches Meetup off:

| Cell                  | Value                            | Why                                     |
| --------------------- | -------------------------------- | --------------------------------------- |
| `event.create.meetup` | `true`                           | unchanged, carried by the save          |
| `events.per_month`    | `{"limit":3,"period":"monthly"}` | unchanged, carried by the save          |
| `groups.max`          | `{"limit":1}`                    | one group per account at a time (owner) |

**Proven on the prod-like database (2026-10-20):** that exact save through
`PUT /admin/plans/:id/entitlements` (the console's route), audited as `plan.entitlements.set` with the
three cells; a fresh account (`user_type = consumer`) then had `groups.max` allowed (limit 1, remaining
1), `event.create.meetup` allowed and `events.per_month` 3 of 3; `POST /groups` → 201 `pending`; a
second → 400 "This plan allows 1 group at a time." (`too_many`); signed out the group read 404 until a
Super Admin approved it (`POST /admin/groups/:id/decision`), then 200; a second consumer joined
(`active`). The dashboard's `/groups/new` screen itself was **not** walked there.

**Check (owner, after the save; ≤ 60 s for caches):**

1. Signed in as an ordinary consumer, `https://business.jeiger.com/groups/new`: create a group. It
   opens the group's console, which says it is pending.
2. `https://admin.jeiger.com` → **Groups ▸ Pending Approval**: approve it.
3. Signed out, the group's page reads; a second account can join.

**Rollback:** remove the `groups.max` cell in the same screen (again saving the two Meetup cells).
Groups already created stay; nobody can create another.

## Rollback

Delete the `event.create.meetup` cell, or set it off. The menu entry then answers `plan` again, and
nothing already created changes. Events already sent keep their invitations and their links.

## Known, not blockers

- **The invitation names "The organizer"**, not the person, until they edit their profile once:
  registration writes no `profiles` row, and `PROFILE_NAMES` reads only that table (PRD §12 q678, still
  open; the fix is in `modules/identity`/`profile` and changes profile visibility, q684). Decide before
  inviting real people.
- A signed-out visitor sees no Create Event entry (TASK-117n, by design: `HOME-3`).
- One UI send took over 30 s to return to the event page on the first local run; three later runs
  took 277–311 ms. Not reproduced; watch the first prod sends.
