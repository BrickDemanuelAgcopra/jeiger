# ADR-117 — Platform email and push campaigns: consent as a family, place as a filter

- **Status:** Accepted
- **Date:** 2026-09-26
- **Task:** P90d · TASK-090d
- **Refs:** PRD `CMS-1`, `NOT-1` · feature map §35 row 6, §32, §40 (Notifications ▸ Campaigns) · ADR-112
  (broadcasts) · ADR-116 (the CMS; announcements are the in-app half) · PRD §12 questions 247, 700, 731,
  740–742

## Context

§35 row 6 asks for "email/push/app announcements, seasonal campaigns". P90a built the in-app half. The rest
was blocked on q731: no marketing notification family, no consent to send one, and no owner for a population
like "every account in a city". The notification engine also emails only an address its caller supplies, so
an account reached by id gets push and inbox and never email (q247).

The product owner decided on 2026-09-26:

1. **Marketing is a family, explicit opt-in everywhere** — never sent to an account until it opts in, in
   every region.
2. **A campaign addresses every consenting account in a country or a city** (home location), and the console
   shows counts, never people.
3. **Email reaches accounts for the marketing family only.** Every other family keeps q247's behaviour.

## Decision

### 1. Consent is a family and one pure rule

`NOTIFICATION_CATEGORIES` gains `marketing`, and `NOTIFICATION_OPT_IN_CATEGORIES = ['marketing']` names the
families that need consent. `notificationPreferenceAllows(preference, channel, template)` is the only place
the rule is decided: transactional ignores toggles; an opt-in family needs `marketingOptIn` **and** the
channel; every other family needs the channel. `PreferencesService.allows` — the dispatcher's preference
step — calls it, so consent is re-asked per recipient per channel at send time. The rule is swept over every
family × channel × toggle × consent × transactional against a written-out reference.

`marketingOptIn` already existed per family (P09), defaulted off, and was **never read by any send path**.
It now decides for `marketing` and still decides nothing for the six other families (q742). An unsubscribe
link withdraws marketing consent as well as the channel (`optOutOfChannel`, unchanged since P09), proved live.

The two category CHECKs P09 wrote as literals are re-created from the catalogue in the watched
`col IN (${list(X)})` form, so the next family fails CI until a migration widens them.

### 2. The fan-out pages consent and filters by place

The consenting set is this module's table and starts empty, so the fan-out pages **it**
(`notification_preferences`, `category = 'marketing' AND marketing_opt_in AND` a chosen channel on, keyset on
`user_id`). Each page is narrowed by profile's `PLACE_RESIDENTS.among(placeId, userIds)`, which walks each
account's home location **up** the `locations` tree. The work is bounded by the page times the tree's depth,
not by the size of a country. The port can only narrow a list it is handed; it cannot enumerate a place.
Previews and the send-time count are the same scan, answered as a number.

A place is resolved once, at send, through `LocationService`. It is either a country by ISO code, or a
location of kind `city`. It is stored on the row with its name and country, so a later rename moves nothing.

### 3. Email by a closed identity port, in the processes that hold the keys

`ACCOUNT_CONTACTS.verifiedContactsOf(userIds)` (identity) answers an address only when it is **verified**
and the account **active**, plus the account's locale. It has one caller: `MarketingCampaignService`. The
address travels on the trigger's recipient — the path every address-bearing trigger already takes — and the
dispatcher hashes it for suppression. `notification-worker` holds no PII key material, so campaigns resolve
addresses in `api-worker` (the fan-out) and are **not** in `notification-worker`'s root.

### 4. One place, one window; one page, one count

A send takes an advisory lock on the place and checks `marketing.campaign_limit` (per place, default one
per 24 h, q740) before it inserts and writes `admin_audit` in the same transaction. Page 0 is enqueued after
commit. Five concurrent sends to one place yield one campaign, and without the lock all five went through
(mutation-checked).

Each page records its count once in `marketing_campaign_pages`, through a CTE. It triggers on every live
attempt, keyed on the page, so a worker that died after recording still sends and a redelivery sends once.
**No table names a recipient**: the delivery log is the only record of who, and erasure detaches the
operator (`sent_by → NULL`) and keeps the platform's campaign.

### 5. Who may send, and the switch

- Reads ask `permission.notification.read`.
- The send asks a new mutating `permission.campaign.send`, held by no role explicitly (the Super Admin
  derives it, q741) and `@RequiresIdempotencyKey()`.
- `marketing_campaigns` is a flag with an empty `gates` list, asked in the service for the **place's**
  country, and ships **off**.

No SMS: the catalogue lists none for `marketing.campaign`.

## Consequences

- A fresh deployment sends nothing: the flag is off, and even on, nobody has consented.
- The copy has **no deep link** (q742): no surface has a campaign page, and q541 showed what a link to
  nothing costs. The inbox carries the whole body.
- The composer, the opt-in wording on web and phone, and a consumer campaign page are TASK-090e.
- q247 stays open for every other family; this ADR is the first place an account's own address leaves
  identity, and it is deliberately one caller wide.

## Addendum — P90e · TASK-090e: the composer and the consent

**Admin.** Notifications ▸ Campaigns keeps its in-app announcements and replaces the planned panel with the
email and push half: the latest campaigns with their counts, every campaign at
`/notifications/campaigns/email-push`, one campaign's counts at `…/email-push/:id`, and the composer at
`…/email-push/new`.

- **Permissions.** Reads draw on `permission.notification.read`; the composer and its link only on
  `permission.campaign.send`. The Read-only Auditor reads and is told which permission sends.
- **Bounds.** The composer is bounded by `GET …/rules` — the lengths, the channels, the window, and the switch
  (worded "for the platform as a whole", because the send asks it for the place's country; q745).
- **Places.** A country select and a city search draw from the public `GET /geo/locations`, so a reader
  without `permission.location.read` can still compose.
- **Count.** Choosing a place asks `GET …/audience` through a read-only action, so the words typed survive.
- **Preview.** The message is shown as each chosen channel carries it, with the count re-read at that moment.
  Send is offered only from the preview, and never at a count of 0.
- **Idempotency-Key.** Minted at the press and kept while the words, channels and place are unchanged, so a
  retry after a timeout is one campaign.
- **Refusals.** Each is read by `marketingCampaignRefusalOf` over status and `details.reason` in contracts:
  `flag`, `empty_audience`, the place window (`marketingCampaignThrottleOf`, its own schema because
  `scope: 'place'` is no broadcast's), `invalid` bound to the control that holds the field, `forbidden`. Each
  has its own sentence saying that nothing was sent. The form keeps what was typed, dispatching from
  `onSubmit` in a transition (P88e).
- **No link.** A campaign carries no call-to-action (q742 decided).

**Consumer.** `apps/web` and `apps/mobile` notification settings now word consent as a family:

- **The consent switch.** An opt-in family (`isOptInCategory`) draws one switch, "Send me news and offers
  from JEIGER", with what it means.
- **The other six families.** They draw no switch that decides nothing, and send their stored
  `marketingOptIn` back unchanged (q743).
- **Channels.** Every family draws only the channels its templates use (`notificationFamilyChannels`: no SMS
  under the marketing consent; q744).

**Proved.** Playwright ran against a live `api-core`, `api-worker` and `notification-worker`:

- **Switch off.** With `marketing_campaigns` off the send is refused and the title is kept.
- **Switch on.** The one consenting account in the city gets the inbox item, and the account beside it that
  never opted in gets nothing.
- **Window.** A second send to the city is refused with the wait.
- **Auditor.** The Read-only Auditor reads and cannot compose.
- **Mutation check.** With `notification-worker` stopped, the inbox assertion fails.

Detox: a fresh phone account has no marketing row, sees the consent switch and no SMS switch under it, and
turning it on and off stores `marketing_opt_in` true then false.
