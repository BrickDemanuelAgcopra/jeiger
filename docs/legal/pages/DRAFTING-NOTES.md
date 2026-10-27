# JEIGER legal pages: drafting notes (2026-10-26)

The owner decided the business terms and accepts the legal risk (2026-10-26). These notes record those decisions, the research behind the drafts, how to publish, and **the product changes the documents now commit JEIGER to**. A document that promises something the product doesn't do is a liability, so those changes matter as much as the text.

## Files

| File | Publishes as | URL once published |
|---|---|---|
| `PRIVACY-POLICY.md` / `privacy.cms.json` | CMS legal document, kind `privacy` | https://jeiger.com/legal/privacy |
| `TERMS-OF-SERVICE.md` / `terms.cms.json` | CMS legal document, kind `terms` | https://jeiger.com/legal/terms |
| `LAW-ENFORCEMENT-GUIDELINES.md` / `law-enforcement.page.cms.json` | CMS page, kind `help`, slug `law-enforcement` | https://jeiger.com/p/law-enforcement |

- `to_cms.py` rebuilds all three JSON bodies from the Markdown and checks the CMS limits. Run it with `python -I to_cms.py`.
- Bold markers are stripped, because the web renders block text as plain text.
- The legal page already shows "effective <publish date>", so the text carries no date of its own.
- Publish in Admin ▸ Content (legal documents and pages). Spanish (`es`) translations are still needed.
- Both legal documents set `requiresAcceptance: true`.

## Owner decisions applied

| Topic | Decision | Where it shows up |
|---|---|---|
| Company | Jeiger LLC, a Wyoming LLC (Articles filed 2026-01-27, ID 2026-001877393). Principal office and mailing address: 30 N Gould St #60637, Sheridan, WY 82801. Registered agent: Northwest Registered Agent Service Inc, 30 N Gould St Ste N, Sheridan, WY 82801 | All three documents |
| Contact | legal@jeiger.com for everything | All three |
| Law | Wyoming. Courts in Sheridan County, WY or the US District Court for the District of Wyoming. NAM consumer arbitration. Quebec carve-out | Terms |
| Age | 18+, and old enough to contract where you live (age of majority is 19 in Alabama and Nebraska and 21 in Mississippi) | Terms, Privacy |
| Europe | Not offered in the EEA, UK or Switzerland. **Assumed: the United States and Canada are served.** Say so if Canada isn't in the first release, and its sections will come out | Terms, Privacy |
| AI | OpenAI API, cheapest model. Verified on OpenAI's "Your data" docs (2026-10-26): no training on API data since 2023-03-01; abuse logs kept up to 30 days | Privacy |
| RPS | "Just for fun." The result is a suggestion, not binding; the picked person may go ahead, renegotiate or walk away; nobody is charged because of a result unless they confirm | Terms |
| Coins | No coins, wallet or stored balance in the first release | Terms ("Coins and stored balances") |
| Guest records | Deleted 90 days after the event (industry research: no event platform publishes a period; 90 days covers chargeback and complaint windows) | Privacy |
| Ban records | Keyed hashes of email, phone and device, plus date, reason category and severity. No name, photo, message or face data. Kept for the ban's duration, at most 10 years (Bumble keeps 6–15 years; Match Group keeps "as long as necessary") | Privacy |
| Case records | 1 year if closed with no action; 2 years after a suspension or ban, then reduced to the ban record (Tinder/Hinge-style windows) | Privacy |
| Police requests | Stored Communications Act ladder: subpoena → subscriber info; 2703(d) order → non-content records; warrant → content. Emergency, preservation (90+90 days), user notice by default, NCMEC, MLAT/CLOUD Act, civil process served on the registered agent (modelled on Uber, Snap, Discord, Airbnb and Match Group) | LE guidelines, Privacy |

## Product changes these documents require (before publishing, or right after)

1. **RPS must not charge the loser automatically.** Today the Date Event goes from "RPS resolved" straight to Confirmed, and settlement then charges each share (PDD §8 state machine, ADR-085). The Terms now say nobody is charged because of a result unless they confirm. Needed: after a result, the person picked to pay confirms, or proposes a different split, or cancels, before the event confirms or any charge is taken. The outage fallback (50/50) needs the same confirm step. **This is the most important change; until it ships, keep RPS off in production** (it is unreachable today anyway: Date Mode waits for SMS keys).
2. **Guest records deleted 90 days after the event**, and at once when a host deletes an event before it happens. Check what the existing guest-erasure job does and set its period to 90 days.
3. **A minimal ban record:** keyed hashes (HMAC, not a plain hash) of email, phone and device; date, reason category and severity; at most 10 years; checked at sign-up.
4. **Moderation case retention:** 1 year after closing with no action, 2 years after a ban, then reduced to the ban record.
5. **OpenAI calls must be stateless** (`store: false`), and the prompt and answer must not be logged. The privacy policy promises both. Set `ai.providers` to OpenAI and the chosen model.
6. **The legal@jeiger.com mailbox must exist and be monitored.** SES only sends mail, so this needs a receiving mailbox. The law-enforcement page promises daily review of emergency mail.
7. **Host invitation consent:** the Terms make hosts confirm they have permission to contact the people they invite. Add a confirmation checkbox to the invite and import step.
8. **No sensitive questions in RSVP forms:** the Terms forbid them. The question builder should warn about this.
9. **Data licensing stays opt-in** (it already is), and `virtual_goods` stays disabled (it already is).
10. **Footer links** to /legal/terms, /legal/privacy and /p/law-enforcement (the footer shows only "© year JEIGER" today).

## Research sources (official pages, read 2026-10-26)

- **Yelp:** Privacy Policy and ToS (updated 2025-10-01, effective 2026-01-01), Content Guidelines, Event Terms.
- **Bumble:** Terms (2026-06-17), Privacy Policy, Community Guidelines.
- **Partiful:** Privacy (2026-08-19), Terms (2026-09-25), Community Guidelines, Ticket Seller Terms.
- **Meetup:** Privacy Policy and ToS (2026-10-01), Payment Policies, Subscription Refund Policy, Organizer Standards, Groups & Events Policies.
- **Retention:** Partiful, Luma, Eventbrite, Evite, Meta, Bumble, Hinge (2025-11-24), Tinder intl (2026-04-04), Grindr (2026-07-06), Uber US (2026-10-22), Lyft, Airbnb, Discord, Yelp.
- **Law enforcement:** Uber US (2026-08-29), Discord (2025-05-02), Airbnb, Snap guide (2025-08-10), Match Group. Bumble, Grindr, Meetup, Yelp and Nextdoor only as search excerpts.
- No text was copied. Some pages could not be loaded (Yelp's US state notice, Meetup's and Nextdoor's law-enforcement pages); those points rest on excerpts only.

## Facts to re-check right before publishing

- whether SMS (Telnyx), push, Veriff, OpenAI and calls are live;
- that hosting is still Contabo in Japan;
- that the cookie names match `apps/web/src/lib/cookies.ts`;
- the retention periods: 90-day analytics, 7-day logs, 3-day traces;
- the 72-hour export link and the 28-day restore window.

All of these are as recorded in the repo on 2026-10-26.
