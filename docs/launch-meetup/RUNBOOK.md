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

`https://admin.jeiger.com` → **Subscriptions**, on the default consumer plan (**Free**):

| Screen                       | Cell                  | Value                                                              | Why                                                                                     |
| ---------------------------- | --------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Subscriptions ▸ Entitlements | `event.create.meetup` | granted (`true`)                                                   | draft, create, cost share, send, approve                                                |
| Subscriptions ▸ Quotas       | `events.per_month`    | a limit of **N per month** (`{ "limit": N, "period": "monthly" }`) | spent once per publish; **N is the owner's number**, and an empty limit means unlimited |

Both writes are audited (`admin_audit`). The entitlement cache follows the write.

## Check (owner, a browser, signed in as an ordinary consumer account, not the admin)

1. `https://jeiger.com/`: a card's ⋯ shows **Create Event ▸ Meetup Event**.
2. Create one, add **one participant at an address you read**, choose a split and press
   **Send invitations**. The page shows **Sent**.
3. The email arrives. **This is prod's first real email** (SES us-east-2; the SMTP secret was sealed
   2026-10-17, but no prod send has been observed yet). If it does not arrive, read
   `notification_log` for the recipient before anything else.
4. Open the link signed out. Approve, or counter-propose: the event page shows **Confirmed** after the
   organizer approves.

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
