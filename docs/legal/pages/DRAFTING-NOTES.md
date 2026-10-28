# JEIGER legal pages: drafting notes

The owner set the business terms and accepts the legal risk (2026-10-26). On 2026-10-28 the owner decided two more things (PRD §12 q1330–q1336):

1. Every product claim must be **true on the day it is published**. The text is tightened as each feature ships, never ahead of it.
2. All three AI providers are named.

These notes cover the files, the owner's decisions, the 2026-10-28 rewrite (each change with the code it rests on), what must be true before publishing, and the product changes the pages point to.

## Files

| File                                                              | Publishes as                                                   | URL once published                   |
| ----------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------ |
| `PRIVACY-POLICY.md` / `privacy.cms.json`                          | CMS legal document, kind `privacy`, `requiresAcceptance: true` | https://jeiger.com/legal/privacy     |
| `TERMS-OF-SERVICE.md` / `terms.cms.json`                          | CMS legal document, kind `terms`, `requiresAcceptance: true`   | https://jeiger.com/legal/terms       |
| `LAW-ENFORCEMENT-GUIDELINES.md` / `law-enforcement.page.cms.json` | CMS page, kind `help`, slug `law-enforcement`                  | https://jeiger.com/p/law-enforcement |

- `to_cms.py` rebuilds all three JSON bodies from the Markdown and checks the CMS limits. Run it with `python -I to_cms.py`, then `prettier --write` on the three `.cms.json` files (the repo's format:check covers them).
- Bold markers are stripped, because the web renders block text as plain text.
- The legal page shows "effective <publish date>", so the text carries no date of its own.
- Publishing happens in Admin ▸ Content, **by the owner, only after the prod operator acks the six sha256s**.
- Spanish (`es`) versions follow after the English pages are published.

## Owner decisions applied

| Topic   | Decision                                                                                                                                                                     | Where          |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| Company | Jeiger LLC, a Wyoming LLC (Articles filed 2026-01-27, ID 2026-001877393), 30 N Gould St #60637, Sheridan, WY 82801. Registered agent: Northwest Registered Agent Service Inc | All three      |
| Contact | legal@jeiger.com for everything                                                                                                                                              | All three      |
| Law     | Wyoming law. Sheridan County, WY courts or the D. Wyo. NAM consumer arbitration with a 30-day opt-out. Quebec carve-out                                                      | Terms          |
| Age     | Eligibility: 18+ and old enough to contract. The pages do not claim that we check or verify age                                                                              | Terms, Privacy |
| Europe  | Not offered in the EEA, UK or Switzerland, stated as an eligibility term. United States and Canada assumed                                                                   | Terms, Privacy |
| AI      | Anthropic, OpenAI and Google (Gemini), on their paid API terms                                                                                                               | Privacy        |
| RPS     | Not available yet. When 3a ships, the "just for fun, non-binding" terms come back                                                                                            | Terms          |
| Coins   | No coins, wallet or stored balance in the first release. True only once 3i gates the wallet route (see "Before publishing")                                                  | Terms          |

## Rewrite of 2026-10-28: every claim true today

Each item below is the prod operator's numbered point. Citations are against origin/main d2f0e5c2 unless marked as a live prod read.

1. **RPS.**
   - Terms: the RPS paragraph now says only that the game is not available yet and that the Terms will describe it before it is. RPS is dropped from the cost-share schemes, from "the game" in the payments heading, and from the list of things not to manipulate.
   - Privacy: the game-records and leaderboard lines and the "game that decides who pays" mentions are removed.
   - Why: today an RPS result leads to Confirmed and then a settlement charge (PDD §8; `packages/contracts/src/cost-share.ts:88` `RPS_CHALLENGE`).
   - Prod: `GET https://api.jeiger.com/api/v1/flags/evaluate` (2026-10-28) answers `"rps_challenge":false`, `"rps_trash_talk":false`.
2. **Coins and wallet.** Terms unchanged ("JEIGER does not offer coins…").
   - It is true only after 3i: `POST /me/wallet/purchases` (`apps/api/src/modules/commerce/wallet/me-wallet.controller.ts:102`) charges through Stripe and has no `@Requires` (its header, `:11–12`).
   - **Choice: 3i gates the route first.** The pages are published only once 3i is merged and deployed to prod with its key off.
   - Prod: `virtual_goods` already evaluates false.
3. **AI (Privacy).**
   - Names Anthropic, OpenAI and Google (Gemini). The adapters are registered at `apps/api/src/modules/ai/ai.module.ts:91–96`.
   - "We do not keep the prompts… or the answers" is replaced by "we keep the result where the feature shows it", because results are stored:
     - `business_ai_digests`: `apps/api/src/migrations/1789006610000-CreateBusinessAiDigests.ts:35`
     - `guest_survey_summaries`: `1789007000000-CreateGuestSurveys.ts:128`
     - `conversations.ai_summary`: `1789001700000-CreateSocialTables.ts:280`
     - receptionist `transcript`: `1789009200000-CreateReceptionist.ts:112`
   - AI moderation is now disclosed:
     - Review Before Send sends the message text (`apps/api/src/modules/social/messaging/review/message-review.service.ts:17`).
     - The text detectors send the checked text (`apps/api/src/modules/trust/detections/text-detector.service.ts:144`).
     - Image moderation sends a reduced copy (`apps/api/src/modules/content/media/moderation/media-detector.pass.ts:245`).
     - Photo feedback sends the person's photos (`apps/api/src/modules/profile/insights/profile-insights.service.ts:315`).
   - Not claimed: any provider's retention period in days.
4. **18+.** Both documents state eligibility only. The Privacy line saying the verification provider tells us "whether it shows you are under 18" is removed, so nothing claims an age check.
5. **EEA/UK/CH.** "Not offered" stays as a Terms eligibility term. "We also work out your country from your connection" is removed from Privacy (no country block until TASK-169d GeoIP).
6. **Retention.**
   - Guest records: "kept until the host deletes the event or removes the guest, or the guest asks" replaces "deleted 90 days after the event". `rsvp.attendance_retention_days` and `rsvp.answer_retention_days` have no default, so unset keeps everything (`packages/contracts/src/config-keys.ts:1016`, `:1081`).
   - The 10-year hashed ban record and the 1-year/2-year case retention are removed. The text now describes today's behaviour: cases, their evidence and their actions are kept after erasure; the reporter link is removed; restrictions are deleted (`apps/api/src/modules/trust/trust-data-rights.contributor.ts:8–36`).
   - "Prevent people who were banned from returning" is now "act on accounts that break them". Nothing today stops a banned person from signing up again.
7. **Stop invitations from one host.** Removed. Privacy, Terms and the guest section now offer the global unsubscribe in every invitation (`apps/api/src/modules/notification/unsubscribe-token.ts:2`) and say that a per-host stop does not exist yet.
8. **Erasure and backups.** Added: backups allow a restore to any point in the last 30 days (`infra/k8s/data/base/postgres/objectstore.yaml:50` `retentionPolicy: 30d`), so erased data stays in them for up to 30 days, on our servers in Japan. This is in Privacy (the short version and "How long we keep information") and on the law-enforcement page.
   - **Off-site copy: not described, because it does not exist on prod.** A live read on 2026-10-28 (`mc replicate ls v/pg-backups` in prod-data minio-0) returned "replication configuration not set". `infra/k8s/data/configure-offsite.sh prod` has not been run, so the only copy is the in-cluster MinIO.
9. **Staff access.** Disclosed in Privacy, "Sensitive information ▸ Messages": support staff holding `permission.user.impersonate` can open a conversation, with a reason, and each read is audited (`apps/api/src/modules/trust/support/admin-support.controller.ts:25–34`, `:131`).
10. **Hosts (Terms).** The ban on asking sensitive questions is replaced by "ask only for what the event needs, and use any sensitive answer only to run it". The ban on exporting is replaced by "downloads and messages only for that event or group, never for unrelated purposes", because:
    - sensitive questions exist (`rsvp.form_sensitive_fields`, `apps/api/src/modules/rsvp/forms/registration-form-policy.service.ts:14`);
    - answers export to CSV (`apps/api/src/modules/rsvp/rsvp.controller.ts:293`; sensitive columns are off unless `rsvp.answers_export.includeSensitive`, `apps/api/src/modules/rsvp/forms/answers-export.service.ts:21`).
11. **Cookies and IP addresses.**
    - Added `jgb_kiosk` (business dashboard, 365 days: `apps/business/src/lib/cookies.ts:83`, `:88`).
    - Added Stripe.js's own fraud cookies on card pages (`apps/web/src/components/events/ticket-checkout.tsx:60`, `apps/web/src/components/gifts/gift-checkout.tsx:40`, `apps/business/src/components/billing/card-form.tsx:46`).
    - Added: server logs keep the request IP for 7 days (`infra/observability/values/loki.values.yaml:121` `retention_period: 168h`). This is in Privacy and on the law-enforcement page.
12. **Texts.**
    - SMS and voice codes go through Telnyx, "where available".
    - STOP and HELP are handled by the provider (Advanced Opt-Out on the messaging profile, `infra/helm/jeiger/docs/SECRETS.md:242`; the operator reports it ON).
13. **Subprocessors.** Kept the existing list and added:
    - Anthropic, Google (Gemini);
    - Cloudflare delivering public images from `img.brisrania.com` (`docs/ops/PLAN-public-media-cdn.md:5`);
    - Contabo in Japan for backups (point 8);
    - SendGrid and Brevo as email fallbacks (`apps/api/src/migrations/1789012000000-EmailProviderOrderSmtpFirst.ts:23`);
    - GIPHY (`apps/api/src/modules/social/README.md:73`);
    - the geocoder (Mapbox, Google or Nominatim, as configured: `apps/api/src/modules/geo/geocoding/geocoding.service.ts:237–247`);
    - Have I Been Pwned, k-anonymous prefix (`apps/api/src/modules/identity/crypto/breached-passwords.ts:5`).
14. **Law-enforcement page.** It makes no "daily review" promise, and the drafts never put one there. The page still names legal@jeiger.com as the only channel, which is why 3e is a publish precondition below.

## Before publishing (all must be true on the day)

- [ ] The prod operator has acked the six sha256s of this commit.
- [ ] **3i is merged and deployed to prod** with its key off, so `POST /me/wallet/purchases` refuses. Until then the "Coins and stored balances" section is untrue.
- [ ] **3e: legal@jeiger.com receives mail.** All three pages name it as the only contact, and the law-enforcement page makes it the only channel for emergency requests.
- [ ] Google's Gemini key belongs to a project with billing enabled. On the free tier Google may use what we send to improve its models, which would make the "paid API services" line untrue.
- [ ] `rps_challenge` still evaluates false on prod.
- [ ] Re-check against the deployed release: which of SMS (Telnyx), push, Veriff, the AI features and calls are live; hosting still Contabo in Japan; cookie names; analytics 90 days, logs 7 days, traces 3 days; the 72-hour export link; the 28-day restore window.

## Product changes the pages point to (prod operator's lanes, window 4, in this order)

Each one is a small PR with its PRD IDs cited; the CI run is the evidence. When one ships, a matching legal-page text update goes to the operator for an ack.

- **3i** `@Requires` on `POST /me/wallet/purchases`, gated by the existing `virtual_goods` / consumables key, default off. First, right after this rewrite.
- **3a** RPS confirm step. This changes RPS-5 ("loser pays"), so the feature map, PRD RPS-5 and PDD §9 change first, citing the owner's q. After a result, and after the 50/50 fallback, the picked person confirms, renegotiates or cancels, before Confirmed and before any settlement charge. `rps_challenge` stays off on prod until it ships and the operator approves. Then the Terms get the "just for fun, non-binding" text back.
- **3b** Non-account guest records deleted 90 days after the event (a sweep, plus `rsvp.attendance_retention_days` / `answer_retention_days` = 90). Part H. Then point 6's guest wording becomes "90 days".
- **3c** Ban record: keyed HMACs of email, phone and device, plus date, reason and severity; at most 10 years; checked at sign-up; kept through erasure. Plus a 1-year/2-year case-retention sweep. Trust; additive, backward-compatible migrations. Then point 6's ban and case wording.
- **3d** AI: `store: false` set explicitly on OpenAI calls; prompts and answers never logged (verify the pino redaction); `ai.providers` set explicitly.
- **3f** Host-invite permission checkbox, and a warning on sensitive RSVP questions. Part H.
- **3g** Footer links to /legal/terms, /legal/privacy and /p/law-enforcement in all three apps. It can ride with the docs PR.
- **3h** Spanish versions, after the English pages are published.
- **3e** legal@jeiger.com inbound: the owner's job (SES only sends). The options go to the owner separately.
- Not in a lane yet: the off-site backup copy (point 8). `configure-offsite.sh prod` has never run, so prod's PostgreSQL backups live only on the cluster. Raised with the operator.

## Research sources (official pages, read 2026-10-26)

- **Yelp:** Privacy Policy and ToS (updated 2025-10-01, effective 2026-01-01), Content Guidelines, Event Terms.
- **Bumble:** Terms (2026-06-17), Privacy Policy, Community Guidelines.
- **Partiful:** Privacy (2026-08-19), Terms (2026-09-25), Community Guidelines, Ticket Seller Terms.
- **Meetup:** Privacy Policy and ToS (2026-10-01), Payment Policies, Subscription Refund Policy, Organizer Standards, Groups & Events Policies.
- **Retention:** Partiful, Luma, Eventbrite, Evite, Meta, Bumble, Hinge (2025-11-24), Tinder intl (2026-04-04), Grindr (2026-07-06), Uber US (2026-10-22), Lyft, Airbnb, Discord, Yelp.
- **Law enforcement:** Uber US (2026-08-29), Discord (2025-05-02), Airbnb, Snap guide (2025-08-10), Match Group. Bumble, Grindr, Meetup, Yelp and Nextdoor only as search excerpts.
- No text was copied. Some pages could not be loaded (Yelp's US state notice, Meetup's and Nextdoor's law-enforcement pages); those points rest on excerpts only.
