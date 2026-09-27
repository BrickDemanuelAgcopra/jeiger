# ADR-129 — The Phase 4 admin consoles: rules and cases rather than relationships, one home per config row, decisions only where a route and the transition table both allow them

- **Status:** Accepted
- **Date:** 2026-09-27
- **Task:** P95 · TASK-095
- **Refs:** PRD `CS-9`, `SOC-1`, `SOC-2`, `SOC-4`, `SRCH-1`..`SRCH-6`, `SVC-1`, `RST-1`, `ADS-1`, `ADS-2`,
  `MON-2`, `PAY-3`, `RSVP-4` · feature map §5, §19, §21, §22, §26, §28, §39, §40 · ADR-063 (community consoles),
  ADR-082 (Dating consoles), ADR-087 (advertising) · PRD §12 q446, q496, q531, q571–q578, q858–q863

## Context

After P94 the §40 navigation still had six unbuilt sections (Social, Discovery, Services Marketplace,
Restaurants, Advertising, Money) and two unbuilt children elsewhere (Content ▸ Comments, Monetization ▸ Ad Auction
& CPC). Their APIs were in place: P79's `/admin/ads`, P80's `/admin/services/*`, P81's `/admin/restaurant/*`,
P83's `/admin/search/*`, and P28/P77/P78's `/admin/finance/*`. Several of these routes had no caller at all. Social
and Comments had **no admin read of any kind**. P74 had put the chat-safety rows on Dating ▸ Matching Rules and
asked (q446) whether they should move once a chat console existed.

## Decision

### 1. Social is rules and cases, never relationships

No route lists conversations, friendships, follows or blocks. That is a decision, not a gap. The one reader of a
conversation is the Support Console's: `permission.user.impersonate`, a mandatory reason, and `admin_audit`
written before anything is shown. That read's own header calls platform-wide browsing a surveillance tool. So each
Social screen is §19's Super Admin column as config rows and flags, plus the **trust cases** about that kind of
subject (`/admin/cases?entityType=message|user`). A case is how a moderator actually meets a message. Content ▸
Comments has the same shape: P50 gave comments no admin read, so the screen lists `comment` and `discussion` cases
beside the `event.comment*`/`event.chat*` rows. The Social node asks `permission.config.read`, which is what its
screens read. P31's `permission.content.moderate` was a placeholder that no Social route asks.

### 2. q446: the chat rows move to Social ▸ Messages

Review Before You Send and the chat extras govern every chat, not only a match's, so `DATING_CONSOLES['match-chat']`
is gone. Messages owns those rows, Matching Rules links there, and `ai-consoles.ts`' `ELSEWHERE` names Messages. The
three `media.*` voice-note rows were **not** moved. Profiles ▸ Media edits the whole `media.` family through a
prefix, so those rows had been in two homes since P74 (q862). The new one-home sweep scans every shipped page's
`prefixes={[…]}` and found them; Messages now links to Profiles ▸ Media for them.

### 3. One home per config row, edited through the config editor

Each P95 screen names its rows in a pure table: `social-consoles.ts`, `discovery-consoles.ts`,
`services-consoles.ts`, `restaurant-consoles.ts` and `ad-consoles.ts`. `phase4-consoles.test.ts` checks the
tables in four ways:

- every key is catalogued;
- no row appears twice;
- no row belongs to an earlier console's table;
- no row falls under a prefix some page already owns.

Discovery's rows go through the config editor rather than P83b's `PUT /admin/search/settings`. That route writes
only the global scope, and four of the rows are region-scoped (q858).

### 4. Decisions only where a route and the transition table agree

Advertising ▸ Campaigns is the one new place an operator decides anything. `adminCampaignDecisions` draws each
decision from `AD_CAMPAIGN_TRANSITIONS` together with the route's own guard:

- approve and reject only from `in_review`;
- suspend wherever `→ suspended` is an admin move;
- reinstate only from `suspended`.

Every status is swept in the unit test. The table also lets an admin cancel, but no route takes that, so no Cancel
button is drawn (q861). The Services questionnaire is the only other write, and it is the Super Admin's §21 "form
builder" (q531).

Everything else is **read-only**, and a test asserts that those pages import no Server Action. A project, a lead, a
reservation, a waitlist party, a kiosk and a ledger row each belong to their owner, who moves them under their own
lock.

### 5. Phase-5 children name their tasks, and a test holds them to it

- Calls → TASK-104
- Guest Manager and Tables/Floor Plans → TASK-097
- Menus/Ordering → TASK-098
- Enterprise Ads, Audiences and Attribution → TASK-101 (q860)
- Dues and donations: a `PlannedPanel` naming TASK-103 inside Money ▸ Tickets/Dues/Donations

`nav.test.ts` now asserts that every unbuilt node names a task that is still open under `Pending_Tasks.md`'s Part F.

### 6. The first callers found drift

Four routes had no contracts schema, and each gained one:

- `AdminSearchSettingsSchema`
- `AdAdvertiserPageSchema` and `AdCampaignDetailSchema`
- `RecurringRevenueListSchema`

`restaurant.ts` now parses the whole rules view exactly. Store-price parity (q496) lives on Money ▸ Revenue.

## Consequences

- An operator who holds a section's read permission but not `permission.config.edit` sees the rules and cannot
  change them. Today that is every role except the Super Admin, including the Advertising and Restaurant roles
  whose features these are (q863).
- The Playwright link check opens all 250-odd §40 nodes, so a renamed label or a lost route fails the suite, not a
  user.

## References

`apps/admin/src/lib/{social,discovery,services,restaurant,ad}-consoles.ts`, `apps/admin/src/lib/nav.ts`,
`apps/admin/test/unit/{phase4-consoles,nav}.test.ts`, `apps/admin/e2e/phase4-consoles.spec.ts`,
`packages/contracts/src/{search-admin,ads,commerce}.ts`.
