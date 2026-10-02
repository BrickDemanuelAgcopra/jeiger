# ADR-143 — Enterprise ads: an organization as advertiser, contracts and enterprise placements

- **Status:** Accepted
- **Date:** 2026-10-01
- **Task:** P101c · TASK-101c
- **Refs:** PRD `ADS-3`, `ADS-1` · feature map §26 row 4 ("Enterprise: Enhanced Profiles, Showcase,
  Spotlight, … display/video/CTV/audio"), §27 row 1 ("brand & location ads"), §39 ("Enterprise contract
  manager, custom pricing, invoicing terms") · PDD §4 (`ads`), §5.2, §13 "Ad auction" · ADR-087 (the
  auction), ADR-106 (a second owner), ADR-141/142 (organizations) · PRD §12 q972–q981

## Context

P79 built one advertiser (a business, postpaid, invoiced daily) and P87a a second (an organizer,
prepaid). TASK-101a/b built enterprise organizations: a brand account over several listings. §26 row 4
names enterprise placements, and §39 an enterprise contract manager with custom pricing and invoicing
terms. No document says what any of the placements are on JEIGER, how a contract is priced or how its
invoices fall due.

The TASK-101c line also named audiences, retargeting and a creative engine. It was split before any
code: those are TASK-101g (q981).

## Decision

### 1. A contract is offered by an administrator and accepted by the payer

`ad_contracts` (one organization) + `ad_contract_lines` (what it sells). An administrator offers and
edits it while it is `offered`, and ends it (`permission.ad.manage`, audited). Only the organization's
billing member accepts it — `permission.billing.manage` at the organization, `@Requires('enterprise.ads')`,
a saved card. That act is the consent to be charged off-session, so an administrator can never make a
contract active (q980). The organization has one open contract at a time (q976). The term is whole
months (q975). Ending a contract completes the campaigns that ran and cancels the ones that never did,
through `AD_CAMPAIGN_TRANSITIONS` (which now lets `system` cancel a draft or a campaign under review).
What it already owes is still invoiced. The daily billing job ends a contract whose term is over.

`billing_status` sits beside `status` (the P91b shape): an unpaid invoice and an ended contract are
lifted separately.

### 2. The products, and the third owner

`ENTERPRISE_AD_PRODUCT_RULES` is the catalogue (q972, q974):

| Product                    | Serves      | Placement                               | May promote                                | Pricing                |
| -------------------------- | ----------- | --------------------------------------- | ------------------------------------------ | ---------------------- |
| Enhanced Profile           | suppression | `product_feed` (the listing's own page) | — (a line, no campaign)                    | flat monthly           |
| Showcase                   | a unit      | `search`                                | the organization (a brand) or one location | CPM, CPC, flat monthly |
| Spotlight                  | a unit      | `home_masonry`                          | a location's product                       | CPM, CPC, flat monthly |
| display, video, CTV, audio | nothing     | —                                       | —                                          | — (cannot be sold)     |

`ad_campaigns` gains `organization_id` beside `business_id` and `organizer_user_id`. At most one is set,
and one is set unless the row is cancelled — the P87a CHECK, widened. The new kind is `enterprise`, with
`contract_line_id` and `enterprise_product`. It bids nothing and has no package: the line prices it.
`ad_campaigns_enterprise_check` says that an organization buys only `enterprise` (q979) and that only a
Showcase promotes a brand. `AD_SUBJECT_TYPES` gains `organization`. `campaignOwnerOf` is still the one
reader of the owner columns.

### 3. Serving

`EnterpriseServingService` is resolved once per candidate-cache build. A contract's lines serve only
while all of these hold:

- the contract is active, in force in its own zone and paid up;
- its organization is active;
- `can('enterprise.ads')` passes on the founder's plan (q971's arrangement).

A campaign is a candidate when:

- its line serves and sells its product;
- what it promotes is a covered active location — or, for a brand, while one is.

`AdServer` takes contract units first (q977), behind the `enterprise_ads` flag. A brand is drawn as one
covered location in the place asked about (`brandLocationFor`, order-free lineage subset, q973). A CPM
line's impression is reserved against the line's own Redis counters (`line:<id>`, the one daily cap
every campaign under it shares — q978) before it is served. A CPC line pays at a valid click from the
same counters (`ImpressionRecord.budgetId`). A flat line costs nothing per event. Spend lands in
`ad_daily_stats` under the campaign, as P79's does.

On a covered listing's own page (`pageSubjectId`, `product_feed`), an Enhanced Profile leaves only the
organization's own units. A self-click is a grant at the organization or at the location drawn. A lead
is attributed to that location.

### 4. Invoicing terms

`ad_invoices` gains `organization_id` (exactly one owner), `contract_id`, `due_at` and `fees_minor`.
After P79's run, the daily billing job does three things for every contract ever accepted, under its
lock:

- it bills metered spend on days before `contractBillableBefore` (today for `daily`, the first of the
  month for `monthly`);
- it bills each flat line's completed months (`ad_contract_fees`, primary key `(line, month)`);
- it raises one invoice, due `netDays` (0–90) after the period's last day in the contract's zone
  (`invoiceDueAt`).

Each due, uncharged invoice is charged through `AdInvoiceService` — the same `charge`/`settled` as a
business's. Its standing is the contract's: a decline makes the contract `past_due`, and every one of
its units stops. Paying the last failed invoice, on-session from the organization's dashboard, lifts it.

## Consequences

- The previous release reads an organization's campaign as having no owner and never serves it. It
  bills only `kind = 'auction'` rows of a business. A rollback therefore stops enterprise serving and
  leaves contract spend unbilled until the roll forward; it never bills somebody else.
- Nothing serves on a fresh install: the `enterprise_ads` flag is off, no plan grants `enterprise.ads`
  until an operator sets the matrix, and no contract exists until an administrator offers one.
- The dashboard screens are TASK-101i's (split from 101e, q1000; built: `/o/:id/ads`, q1009) and the consoles TASK-101j's (split from 101f, q1003; built: `/advertising/enterprise-ads`, q1010). Audiences, retargeting and
  co-branded or dynamic creatives are TASK-101g's, and offline attribution TASK-101d's.
