# JEIGER — Product Design Document (PDD)

| Field | Value |
|---|---|
| Product | JEIGER — unified local discovery, events, dating and product-feed platform |
| Document | PDD v1.0 — system architecture and technical design |
| Date | 2026-09-05 |
| Companion | JEIGER Product Requirements Document (PRD) — defines *what*; this document defines *how* |
| Status | Draft for engineering review |

---

## 1. Purpose and Scope

This document describes the technical design that satisfies the JEIGER PRD: surfaces, service decomposition, data model, the entitlement resolution pipeline, key state machines (event / cost-share / RPS), real-time game architecture, notification pipeline, payments, security, infrastructure and observability. Requirement IDs from the PRD (e.g., `CS-5`, `RPS-3`) are referenced where a design decision exists to satisfy them.

## 2. Technology Stack

| Layer | Choice | Rationale |
|---|---|---|
| Web client | Next.js (App Router), Tailwind CSS, shadcn/ui, React Three Fiber | SSR/ISR for SEO-critical listing and event pages; R3F for the 3D RPS scene |
| Mobile clients | React Native (iOS + Android), shared TypeScript domain package | Feature parity with web; deep links for invitations and Play buttons |
| API layer | NestJS (modular monolith → extractable services), REST + WebSocket, GraphQL optional for dashboards | Strong module boundaries, DI, guards for entitlement checks |
| Primary store | PostgreSQL (+ PostGIS) | Transactional entities, geo queries, fee schedules, entitlements |
| Wide-column store | Apache Cassandra | High-write, time-series data: feed impressions, likes, messages, notifications log, game logs, audit trail |
| Cache / coordination | Redis | Sessions, quotas, rate limits, daily like counters, feed randomization seeds, pub/sub, BullMQ queues |
| Search | Elasticsearch / OpenSearch (+ vector index) | Full-text, geo, synonyms, typo tolerance, semantic search |
| Real-time game | Colyseus (Node) | Authoritative rooms for RPS, reconnect, per-event matchmaking |
| Media | S3-compatible object storage + CDN | Uploads, transcoding, thumbnails |
| Packaging | Docker, Kubernetes on Contabo VPS | Horizontal scaling, rolling deploys |
| Observability | Grafana, Prometheus, Loki, Tempo (OpenTelemetry) | Metrics, logs, traces in one pane |
| Payments | Stripe + Stripe Connect (web), Apple / Google billing (mobile) | Subscriptions, consumables, split payments, payouts |
| Messaging providers | Telnyx (SMS/voice; Twilio until TASK-111, ADR-175), Amazon SES over SMTP (email; SendGrid/Brevo as unconfigured fallbacks — TASK-112, PRD §12 q1222), FCM/APNs (push) | Invitation and RPS notifications |

## 3. High-Level Architecture

```
┌──────────────────────────┐  ┌──────────────────────────┐  ┌──────────────────────────┐
│  Consumer Web (Next.js)  │  │ Consumer Mobile (RN)     │  │ Business / Organizer     │
│  + Super Admin (Next.js) │  │ iOS · Android            │  │ Dashboard (Next.js)      │
└────────────┬─────────────┘  └────────────┬─────────────┘  └────────────┬─────────────┘
             │ HTTPS / WSS                  │                              │
             └──────────────────────────────┼──────────────────────────────┘
                                            ▼
                               ┌────────────────────────┐
                               │  API Gateway / Ingress │  (auth, rate limit, routing)
                               └───────────┬────────────┘
        ┌────────────┬────────────┬────────┼────────┬────────────┬────────────┐
        ▼            ▼            ▼        ▼        ▼            ▼            ▼
   Identity &   Catalog &     Events &   Dating   Social &    Commerce &   Trust &
   Profiles     Discovery     CostShare  Engine   Messaging   Entitlement  Safety
   (NestJS)     (NestJS)      (NestJS)   (NestJS) (NestJS)    (NestJS)     (NestJS)
        │            │            │        │        │            │            │
        └────────────┴─────┬──────┴────────┴────┬───┴────────────┴────────────┘
                           ▼                    ▼
                  ┌─────────────────┐   ┌─────────────────┐   ┌──────────────────┐
                  │ Event Bus       │   │ Notification    │   │ Colyseus Game    │
                  │ (Redis Streams) │──▶│ Engine (BullMQ) │   │ Server (RPS)     │
                  └─────────────────┘   └─────────────────┘   └──────────────────┘
                           │
   ┌───────────┬───────────┼────────────┬─────────────┬────────────┐
   ▼           ▼           ▼            ▼             ▼            ▼
PostgreSQL  Cassandra    Redis     OpenSearch    Object Store   External APIs
(+PostGIS)                                       + CDN          (Stripe, Telnyx, Maps, LLM, Veriff…)
```

**Style:** a NestJS modular monolith deployed as several Kubernetes deployments sharing one codebase, with module boundaries strict enough to split into services later. Modules communicate via domain events on Redis Streams; cross-module reads go through service interfaces, never direct table access.

## 4. Service / Module Decomposition

| Module | Responsibilities | PRD areas |
|---|---|---|
| **identity** | Registration, OAuth, OTP, sessions, 2FA, passkeys, deletion/recovery, GDPR export, impersonation — TASK-133: `GET /me/country-hints` (the account's `country` and the country of its own phone, two alpha-2 codes and never the number; the web phone box's default, PRD §12 q1236) | AUTH-* |
| **profile** | Unified profile, dating extension, field catalog, media library, privacy, completion %, badges; `SENSITIVE_FIELD_REGIONS` (P100d: where the four sensitive fields may be collected) | PROF-* |
| **taxonomy** | Categories, topics, attributes, eligibility rules, catalogs (prompts, interests, Opening Moves) | TAX-* |
| **geo** | Geo hierarchy, PostGIS polygons, geocoding proxy, radius, timezone/currency, Travel Mode | GEO-* |
| **business** | Listings, claims, verification, hours engine, products, venue capability, submissions queue (TASK-266, PRD §12 q1482: an `add` creates its listing at intake, `pending` and owned by the submitter with `business.owner`, so its dashboard opens at once; approval publishes that row, a rejection or withdrawal sets it `rejected`; the public `GET /businesses/:idOrSlug` and `/hours` also answer an account holding `permission.business.edit` on a listing that is not live; intake never names a non-public listing in a duplicate refusal) — P101a: enterprise organizations (`organizations/`: a brand account over several listings, locations with store codes, location groups, §38's ladder granted at either reaching the locations through `RbacScopeParentRegistry`, and the import engine — a CSV dry run, then an apply through the listing services; `/admin/organizations` suspends and reinstates; ADR-141) — P101b: lead routing (`organizations/routing/`: an organization's ordered rules and required fallback over its locations' quote requests, receptionist messages and new threads, deciding who handles each — once, never at a location that left; ADR-142) and `ORGANIZATION_LOCATIONS`, the port feeds, surveys and the analytics roll-up read | BIZ-*, ADS-3 |
| **feed** | Masonry ranking, featured weighting, randomization, card actions (like/wishlist/rate/gift/create-event) | HOME-* |
| **search** | Indexing pipeline, query parsing, filters, ranking weights, suggestions, semantic search, discovery shelves | SRCH-* |
| **group** | Groups, membership, roles/RBAC, discussions, approval workflow, reputation — P100a: Pro Networks (`networks/`: `networks` + `network_groups`, the network's admins reaching its approved groups through `RbacScopeParentRegistry`; ADR-135) — P100b: the `network` broadcast source, a network's sponsors (`/networks/:id/sponsors`) and the `NETWORK_EVENTS` port (ADR-136) — P100c: a network's members, groups, joins and departures in its analytics source, and the `NETWORK_ANALYTICS` port (which network each group was in on a day) the event and RSVP sources tag their rows with (ADR-137) — P100h: the `NETWORK_API_OWNERS` port (a network's state, name and founder) the public API asks for a network-owned application (ADR-138) — P100f: `GET /groups/:groupId/network` (the network a group is in now, for its Primary Organizer's "leave" control; the dashboard's `/n/:networkId` console is drawn from `GET /me/networks`) — P100i: no new route; the console's broadcasts, sponsors, analytics and developer sections call P100b/c/h's, each under the key its route asks at the network — P100g: `GET /admin/networks/:id/groups` and `…/admins` (`permission.enterprise.read`), the §40 Pro Networks page's reads of a network's every invitation and its Network Admins (ids, never addresses; PRD §12 q952) | GRP-*, NET-1 |
| **event** | Unified event engine, types, recurrence, venue/theme binding, participants, calendar — P100b: network events (`network/`: `NetworkEventRules`, one answer for create, publish, edit, view, a group's list and the index; ADR-136) | EVT-*, NET-1 |
| **costshare** | Schemes, apportionment, invitation forms, proposal/counter-proposal loop, event state machine | CS-* |
| **game** | RPS lifecycle, Colyseus integration, cycle timers, forfeits, result → cost-share binding, virtual goods — P102a/b: the economy (`economy/`: catalogue, inventory, equips, the append-only `coin_ledger` and the compliance guard, behind `virtual_goods`, held off for the legal sign-off; §9.4, ADR-146/147) | RPS-* |
| **rsvp** | RSVPs, waitlists, tickets, QR check-in, dues, fundraising; the registration form builder (P100d: field rules, the answers export, answer retention; P100j: `GET …/rsvp-settings/form-rules`, the rules as they apply to one organizer, for the builder screen); P103a: membership dues — `group_dues_plans`, `member_dues`, `member_dues_charges` (one per billed period) and an append-only transition log; renewals off-session through commerce's `DUES_BILLING` port, retries on `dues.retry_schedule_hours`, the organizer paid per period (ADR-150); P103b: fundraising — `event_fundraising_campaigns` (one per `fundraising` event: goal, currency, deadline, one payout), `event_donations` (one Stripe payment each, `UNIQUE (transaction_id)`), `event_pledges` (card-less promises) and an append-only transition log; gifts through commerce's on-session `DONATION_BILLING` port on the `donation_fee` stream, the totals one contracts function (`fundraisingTotals`) the SQL is held to (ADR-151); P103c: `GET /groups/:groupId/dues` answers `price` — one period for the caller, the `dues_fee` resolved as `subscribe` charges it — and both clients draw their controls from `memberDuesActions` / `fundraisingDonorActions` in contracts (ADR-152); P103d: `GET /groups/:groupId/dues/manage/rules` — what the plan write accepts for this organizer (intervals, longest trial, amount bounds, `payoutsReady`), resolved by the calls `putPlan` makes — and the rsvp analytics source's `dues.paid`/`collected`/`failed`/`lapsed` and `donations.paid`/`raised` facts, a gift's group asked of `EVENT_RSVPS` (ADR-153) | RSVP-*, NET-1 |
| **tournament** | Tournaments for premium organizers (TASK-244, ADR-182, §8.14): rulesets registry (admin-versioned, snapshotted at publish), tournaments, divisions, entries and members, stages, matches, the append-only result log, recomputed standings, staff roles; the pure engine (draws, seeding/byes, advancement, score validation, tiebreak builder) lives in `packages/contracts/src/tournament-*.ts`; money through commerce ports, courts through restaurant ports, never their tables | TRN-* |
| **dating** | Swipe feed, candidate ranking, matching rules, Liked You, Notes/SuperSwipe/Spotlight, Snooze/Incognito, Instant Match at an event — P105b: the Bee pilot (`bee/`: the questionnaire, the assistant's no-swipe proposals for the invite-only `bee_pilot` cohort; ADR-161) | DATE-*, EVT-10 |
| **content** | Reviews, ratings, media moderation pipeline, collections/wishlists, Q&A, posts, portfolio — TASK-132: product comments (`product-comments/`: `product_comments` + `product_comment_likes`, threads, likes, reports filed with trust as `comment`, removal by the product's owner through `ContentSubjectRegistry`, behind the `product_comments` flag; `HOME-9`) | REV-*, MED-*, COL-*, QA-* |
| **social** | Friends, followers, blocks, DMs, group chats, calls signaling (TASK-104a, ADR-155/ADR-156: `calls` + `call_quality_reports`, one-to-one calls on the deployment's own Jitsi Meet — start and accept answer an HS256 Prosody room token for `jeiger-<call id>`, P2P off — call control `call:incoming`/`call:updated` on `/ws/chat`, the `calls` queue's ring timeout and cap, `call.updated`; TASK-104b, ADR-157: the web listens through the SSE relay's `scope=calls` from a consumer-layout `CallProvider` and embeds the room with the deployment's IFrame API; TASK-104c, ADR-158: the social analytics source writes `calls.placed`/`.answered`/`.ended`/`.minutes`, platform-only; TASK-104d, ADR-159: the phone listens on its own `/ws/chat` socket from a root-layout `CallProvider` and opens the room in a `react-native-webview` page hosting the deployment's IFrame API; the call reducer is `@jeiger/contracts`' `call-view.ts`, shared by both clients), Review-Before-Send, the Talk forum | SOC-* |
| **services** | Request-a-Quote, leads, appointments, business inbox routing | SVC-*, INB-* |
| **restaurant** | Reservations, waitlist, Guest Manager, kiosk, menus, venue bookings — P99b: Host mode (`host/`: the seven skills a call to the AI receptionist runs here, registered with `ReceptionistSkillRegistry`; §8.12) — P97a–d: the Guest Manager floor and the full kiosk (`guest-manager/`, `kiosk/`; §8.8–8.9, ADR-130/131); P98a: menus, Menu Vision and the ordering registry (`menus/`, `ordering/`; §8.10, ADR-132) | RST-*, AIP-1 |
| **commerce** | Stripe/app billing, wallet/ledger, consumables, gifts, settlements, payouts, refunds, fee engine — TASK-107i: `brand-rev-share/` accrues a white-label brand operator's share of JEIGER's fee on every brand charge whose money arrived (one entry per `transactions` row, found by anti-join, never a cursor), reverses it with each refund or lost chargeback, and pays it hourly over Connect to the operator's business (`BRAND_OPERATORS` from `monetization/brands`), exposing the reads and the console's retry as `BRAND_REV_SHARE`; ADR-171 — P102b: coin packs (`coins/`, ADR-147); P103a/b: `dues/` and `donations/` (`DUES_BILLING`, ADR-150/151); TASK-106b/j, 107d: `partner-billing/`, `data-licence-billing/`, `sdk-billing/` (ADR-163, 168, 173) | PAY-*, MON-4 |
| **entitlement** | Plan builder, entitlement matrix, quotas, weekly reset, `can()` resolver | PLAN-* |
| **monetization** | fee_schedule, ad auction, commissions, partner programs, API metering, dynamic pricing — P91a: the public API (`public-api/`: `api_plans` tiers, applications, keys and OAuth client-credentials, `ApiKeyGuard`, per-tier Redis rate limit, Redis metering → `api_usage_daily` → hourly `api_usage_monthly` priced through `fee_schedule` `api_overage`; ADR-118. P91b: `api_invoices` per closed application-month charged through commerce's `API_BILLING` to the business's billing member, a separate `billing_status` that makes the gateway answer 402, burst/scrape detectors over `api_usage_signals_daily` filing through `TRUST_DETECTIONS`, usage alerts; ADR-119. P100h: an application's owner is a business **or a Pro Network** — `network_id` beside `business_id` on applications, billing accounts, invoices and detections (exactly one set); a network's `api.access` is its founder's organizer plan, its routes `/networks/:networkId/developer/*` under `permission.network.manage`, its keys never `leads:read`, its findings recorded but not filed; ADR-138. P106a: the Certified Partner Program (`partners/`: programs per category, applications and append-only audits, a referred job per won Request-a-Quote lead in the program's category path, the `referral_commission` row — the program as `partner_id` — fixed on the job and capped at its value, append-only charge/claw-back entries, disputes; `CERTIFIED_BUSINESSES` for the `certified` badge; ADR-162. P106b: partner billing — one statement per certification, month and currency (the month's `certified_membership` in advance, last month's commission entries net of claw-backs, a negative total carried as credit), charged hourly through commerce's `PARTNER_BILLING` to the business's billing member; a decline makes the certification `past_due`, which withholds the badge and new referrals until paid by hand; ADR-163. P106c: the partner registry and affiliate attribution (`affiliates/`: partners of three kinds — affiliate, brand, integration — that `fee_schedule.partner_id` names, contracts carrying the cookie window, tracking-code links to products and venues, public clicks claimed by the signed-in buyer, last-click attribution of a gift through commerce's `GIFT_FACTS` with self-referral, too-fast and velocity refusals, the `affiliate_commission` row — the partner as `partner_id` — fixed on the conversion and capped at the price, append-only accrual/reversal entries; ADR-164. P106i: affiliate payouts — hourly, per partner and currency, the unclaimed entries' net (accruals past `affiliates.payout_hold_days`, every reversal at once) paid over Connect when it reaches the currency's `affiliates.payout_minimums`, each entry claimed by one line, the ledger `payout` row and the Stripe transfer both keyed `affiliate-payout:<id>`; an `integration` partner names the ordering provider it is (`ORDERING_PARTNERS`); ADR-167. P107a: white-label brands (`brands/`: a brand is a storefront over the shared core run by a `brand`-kind partner (`BRAND_PARTNERS`), its slug its `brand:<slug>` config scope; domains verified by a DNS TXT challenge; `BrandContextMiddleware` resolves each request's brand from a verified host or `x-jeiger-brand` behind `white_label` and runs it in the ambient scope of `common/brand-scope.ts`, which `ConfigStore` and `FlagsService` read; the operator's theme and feature set as `brand:<slug>` rows; ADR-011). P107b: accounts and money per brand (an account's home brand fixed at sign-up and its sessions bound to it, a brand's prices as `fee_schedule` rows keyed on its operator partner, `transactions.brand_id` and the `brand` revenue split, the operator's revenue read through commerce's `BRAND_REVENUE`; ADR-170). TASK-107i: the operator's rev-share — a `brand_rev_share` `fee_schedule` row keyed on the operator, applied to JEIGER's fee; `BRAND_OPERATORS` (who a brand's share is paid to) for commerce's hourly run; `/businesses/:id/brands/:brandId/rev-share`, `/admin/brands/:brandId/rev-share` and `/admin/brand-payouts[/:id][/retry]` over commerce's `BRAND_REV_SHARE`; ADR-171. TASK-107c: SDK licensing (`sdk/`: licences JEIGER issues to a business `integration` partner (`SDK_LICENSEES`) — engines, a shared per-minute limit, a term of UTC days; their `jsk_` keys in `sdk_keys`, apart from the public API's applications; `POST /public/engines/{rps/matches, matching/rankings, reviews/aggregates}` behind `SdkKeyGuard`, each a pure contracts function of the body; served calls metered per licence, engine and day in Redis, flushed to `sdk_usage_daily` and rolled up per month on the `sdk` queue; `/admin/sdk/licences`, `/businesses/:id/sdk/licences`; ADR-172). TASK-107d: SDK billing — one `sdk_invoices` bill per licence, ended UTC month and kind: the `licence` invoice priced by the `sdk_licence` row keyed on the licensee partner on the month's metered calls once the month's usage is final, and the `rev_share` statement priced by `sdk_rev_share` on the gross the licensee declares (capped at it); charged hourly (`sdk-billing` on the `sdk` queue) through commerce's `SDK_BILLING` to the licence's payer; a decline makes the licence `past_due` and the gateway answers 402 until it is paid by hand; `/businesses/:id/sdk/licences/:licenceId/{invoices[/:id[/pay]], payer, rev-share}`, `/admin/sdk/invoices[/:id]`; ADR-173 — TASK-106a/c/d: `partners/` (the Certified Partner Program, ADR-162), `affiliates/` (ADR-164; payouts TASK-106i, ADR-167), `data-licensing/` (ADR-165); TASK-107a/c: `brands/` (ADR-011, 170) and `sdk/` (ADR-172) | MON-*, INT-1, NET-1 |
| **ads** | Campaigns, placements, boosts, targeting, pacing, attribution — P101c: enterprise ads (`enterprise/`: an organization as the third advertiser, under a contract an administrator offers and its billing member accepts; Enhanced Profile, Showcase and Spotlight served and charged as the contract line says, every campaign under a line sharing its daily cap; display/video/CTV/audio catalogued and unsellable; invoices by completed day or month under net terms; ADR-143) — P101d: offline attribution (`attribution/`: a valid click on an organization's unit remembered under the unit's id; the Conversion API `POST /ads/conversions`, HMAC-signed by a sealed per-organization key; Store Visits from a reservation or waitlist check-in by the clicker at the drawn location; a unit converts once; call-tracking numbers bought through `TelephonyRegistry`, forwarded to the listing's phone and counted once per call; ADR-144) — P101g: audiences, retargeting and the creative engine (`audiences/`, `creatives/`: an organization's saved rules over its own customers, a closed vocabulary answered by the modules that own each fact through `AudienceRuleRegistry` and asked about one viewer at a serve, never enumerated; retargeting in Redis only, salted per organization and expiring with its window; standard, co-branded (a partner listing approves before review) and dynamic (filled per drawn location) variants, each reviewed, rotated with the campaign's own creative; ADR-145) — TASK-106e/k: `syndication/` and `email/` (third-party networks and sponsored units in platform emails; ADR-166/169) | ADS-* |
| **trust** | Reports, cases, enforcement, ML detectors, verification workflows, appeals, audit | VER-*, TS-* |
| **notification** | Template pipeline, channel adapters, preferences, throttling, retries — P91c: outbound webhooks (`webhooks/`: endpoints per business or platform, one delivery per endpoint and domain event, signed attempts from `api-worker` on the `webhooks` queue with a retry schedule and an append-only attempt log; ADR-120) — P100e: saved segments (`broadcasts/segments/`: `broadcast_segments`, a closed rule vocabulary resolved through `SegmentRuleRegistry` by the modules that own the rows; a campaign is a broadcast to one; ADR-140) — P100g: `GET /admin/broadcast-segments` (`permission.enterprise.read`, read-only, keyset over `(created_at, id)`), §40 ▸ Segments' list of every subject's segments (PRD §12 q953) — P101b: an organization's data feeds, `organization`-owned endpoints at `/organizations/:organizationId/developer/webhooks`, hearing every topic about an active location (ADR-142 §2) | NOT-*, INT-1, NET-1, ADS-3 |
| **ai** | Provider abstraction, prompts, RAG, vision, speech, guardrails, usage/cost — P99a: the AI Receptionist / Host (`receptionist/`: its own Nest module reaching the engine through `AI_ENGINE` only — settings and a dedicated number per business, the call-flow machine, `TelephonyRegistry` with a Telnyx TeXML adapter (Twilio's until TASK-111, ADR-175), the voice webhooks, `ReceptionistSkillRegistry` for what other modules let a call do, a `receptionist` queue for summaries and retention; §8.11, ADR-133) | AI-*, AIP-1 |
| **cms** | Homepage/masonry rules, landing pages, legal, navigation, localization | CMS-* |
| **flags** | Feature flags, targeting, % rollout, experiments/cohorts — P105a: experiments (`experiments/`: `EXPERIMENT_SURFACES`, deterministic assignment, exposure logging, the results read model; ADR-160) | FLAG-* |
| **config** | Central settings, config tables, RBAC (business/organizer/internal), admin audit log — P91c: the integration provider registry (`integrations/`: `integration_providers` enable/priority/rate limit/sealed credential, `integration_errors`, the failover order the email, geocoder, AI and CAPTCHA registries read; ADR-120) | CFG-*, INT-1 |
| **analytics** | Event ingestion, aggregation jobs, dashboards for all audiences — P89: `POST /analytics/events`, the hourly/nightly rollups into `analytics_facts`, `AnalyticsSourceRegistry` (each owning module answers for its own daily figures), DAU/WAU/MAU as HyperLogLogs, and the business, organizer and §40 read models (ADR-115) — P100c: the `network` subject and dashboard, `GET /networks/:networkId/analytics` (+ `/export`) (ADR-137) — P101b: the `organization` subject, derived from the listings' facts before each bucket is written (`AnalyticsParentSubjects`), and `GET /organizations/:organizationId/analytics` (+ `/export`) (ADR-142 §3) | ANA-*, ADS-3 |

## 5. Data Model

### 5.1 Storage assignment
| Store | Entities |
|---|---|
| PostgreSQL | users, profiles, profile_fields, businesses, products, venues, groups, memberships, events, event_participants, cost_share_proposals, proposal_rounds, rps_games, rsvps, tickets, matches, reviews, collections, gifts, plans, entitlements, fee_schedule, transactions, cases, flags, config, admin_audit, analytics_facts + analytics_rollup_runs (P89: the rollups; no row names a person); P91a: api_plans, api_applications, api_keys, api_oauth_clients, api_usage_daily, api_usage_monthly, api_billing_accounts, api_invoices, api_usage_signals_daily, api_abuse_detections, api_usage_alerts; P91c: integration_providers, integration_errors, webhook_endpoints, webhook_deliveries, webhook_delivery_attempts |
| Cassandra | swipe_actions, feed_impressions, product_action_log (likes/wishlists/rates by time), messages (P71: + `payload`, a chat extra's JSON), conversation_timeline, notification_log, rps_game_log (commit/reveal), user_audit_trail, analytics_events |
| Redis | sessions, otp_codes, like_quota:{userId}, rate_limit:*, masonry_seed:{region}:{date}, entitlement_cache:{userId}, rps_cycle_timer:{gameId}, queues; P91a: `api:rate:{app}:{minute}`, `api:meter:{day}:{app}` + `api:meter:dirty`, `api:oauth:{tokenHash}`, `api:access:{businessId}`; P91c: `integrations:rate:{provider}:{minute}` |
| OpenSearch | business_index, product_index, group_index, event_index, people_index (dating candidates), with geo_point and dense_vector fields |

### 5.2 Core relational schema (abridged)

```sql
users(id, email, phone, status, country, created_at, deleted_at, restore_until,
  home_brand_id NULL)                            -- P107b (ADR-170): the brand it signed up on, NULL = the core;
                                                  -- fixed at sign-up by `users_home_brand_frozen`
profiles(user_id PK, display_name, bio, home_location_id, language, dating_enabled, completion_pct,
  privacy_json)
  -- P87d: `privacy_json.allowProfileSharing` (default true) is `PROF-6`'s sharing flag — the **subject's**
  --       decision about whether anybody may hand out a link to their profile, an `allow` among four `hide`s
  --       because it governs an act a third party performs
profile_recommendations(id, subject_user_id, sender_user_id, token_hash UNIQUE, expires_at, opened_at NULL,
  accepted_at NULL, accepted_by NULL, revoked_at NULL, created_at, updated_at)
  -- P87d (`PROF-6`): one single-use link recommending one profile. ADR-054's credential — SHA-256 only —
  --       but **not** ADR-054's rotation: a recommendation is a message to a particular friend, so a second
  --       mint is a second link (PRD §12 q674) and the cap and the expiry bound it instead. Reading stamps
  --       `opened_at` and spends nothing; accepting is the answer and is what discloses `subject_user_id`.
  --       (accepted_at IS NULL) = (accepted_by IS NULL); accepted_at and revoked_at are exclusive;
  --       accepted_by is neither party. No FK into `users`; erasure removes all three roles
dating_preferences(user_id PK, age_min, age_max, distance_km, verified_only, languages[], similar_interests,
  show_others_when_exhausted, advanced_json)   -- P65: the §15 filters; gender is the profile's own answer
dating_swipes(actor_id, target_id, action like|pass, created_at, undone_at NULL, PK(actor_id, target_id))
  -- P66: §10's `likes` pair table generalised to both swipes; a backtrack is `undone_at`, never a delete;
  --      history (incl. backtracks) is Cassandra `swipe_actions` + `swipes_by_target`
matches(id, user_a < user_b UNIQUE, status active|expired|unmatched, conversation_id UNIQUE NULL, first_mover NULL,
  first_move_bypass, first_message_at NULL, expires_at, paused_at NULL, extend_count, rematch_count,
  unmatched_by NULL, unmatched_at, expired_at, origin mutual_like|event_qr|bee, origin_event_id NULL)
  -- P67: one row per pair, a rematch reactivates it; the timer is `expires_at` (the `dating-match` job is a
  --      mirror), `paused_at` while a party's Date Mode is off, `first_message_at` once somebody wrote;
  --      (status <> 'unmatched') = (unmatched_by IS NULL); the chat is `conversations(kind match, subject match)`
  -- P87c: how the pair came to exist, fixed at creation; (origin = 'event_qr') = (origin_event_id IS NOT NULL).
  --      A scan writes **no** `dating_swipes` row, so this column is the only record of what it was
event_dating_codes(id, event_id, user_id, token_hash UNIQUE, issued_at, used_at NULL, used_by NULL, match_id NULL)
  -- P87c (`EVT-10`): the Instant Match code one attendee is showing. ADR-054's credential — SHA-256 only, looked
  --      up scoped to its event — UNIQUE (event_id, user_id) so a mint replaces the last, and single-use:
  --      (used_at IS NULL) = (used_by IS NULL) = (match_id IS NULL), used_by <> user_id. A **different**
  --      credential from `rsvps.qr_token_hash` at the same event; no FK into `events` or `users`
bee_questions(key PK, kind single|multi|scale, prompt_json, options_json, required, position,
  state draft|live|retired, published_at NULL, retired_at NULL)
  -- P105b (`DATE-7`, ADR-161): Bee's questionnaire, curated at `/admin/dating/bee/questions`; no free text
  --      (q1082). (state = 'draft') = (published_at IS NULL), (state = 'retired') = (retired_at IS NOT NULL)
bee_answers(user_id, question_key → bee_questions, value_json, answered_at, PK(user_id, question_key))
bee_proposals(id, user_a < user_b UNIQUE, proposed_for ∈ {user_a, user_b}, day, decision_a, decision_b
  pending|accepted|declined, status open|matched|declined, ranked_by model|answers, reason NULL (1–280),
  match_id NULL, expires_at)
  -- P105b: a pair Bee proposed to each other — once, ever (q1086). `matched` ⇔ both accepted ⇔ match_id;
  --      `declined` ⇔ either declined; `expired` is derived (open past `expires_at`). Both accepting makes a
  --      `matches` row with origin `bee` inside the transaction that marks the proposal. No FK into `users`
bee_proposal_runs(user_id, day, drawn_at, PK(user_id, day))   -- P105b: one draw per person per UTC day
dating_like_signals(actor_id, target_id, kind superswipe|note, note_text NULL, anchor_kind photo|prompt NULL,
  anchor_id NULL, created_at, PK(actor_id, target_id))
  -- P68: what a like carried; written with the pair's `dating_swipes` like; (kind = 'note') = (note_text IS NOT NULL)
dating_spotlights(id, user_id, starts_at, ends_at > starts_at)   -- P68: one window per credit, queued, never overlapping
dating_discover_sets(user_id, day, items jsonb, refreshes_at, country NULL, PK(user_id, day))
  -- P68: the day's Recommended set, drawn once per Discover day (`discover.refresh_time` local)
date_shares(id, event_id, created_by, token_hash UNIQUE, revoked_at NULL, revoked_by NULL, revoked_by_admin,
  revoke_reason NULL, view_count, last_viewed_at NULL)
  -- P69: a Share Date link; SHA-256 of the token only; one live row per (event_id, created_by); the expiry is
  --      computed from the live event (`share_date.expiry_hours_after_end`), never stored; no FK into `events`
date_share_contacts(id, share_id → date_shares CASCADE, name, email_encrypted|phone_encrypted (exactly one), *_index)
  -- P69: trusted contacts, sealed through `CONTACT_VAULT` (own AADs), unique per share
person_verifications(id, user_id, kind photo|id, status, provider, selfie_media_id NULL, provider_session_id NULL,
  compare_score NULL, underage_suspected, signals[], document_type NULL, document_country NULL, rejection_code NULL,
  note NULL, decided_by NULL, decided_at NULL, revoked_at NULL, revoked_by NULL, case_id NULL)
  -- P70 (`trust`): one open attempt per (user_id, kind); UNIQUE (provider, provider_session_id); a photo attempt
  --      has a selfie and no session, an ID attempt the reverse; decided ⇔ decided_at; revoked ⇔ revoked_at;
  --      no document number and no date of birth are ever stored (§15)
location_spoof_findings(id, user_id, finding_day, signals[], score, speed_kmh NULL, ip_distance_km NULL, case_id NULL)
  -- P70 (`trust`): UNIQUE (user_id, finding_day), inserted before the T&S case is filed; no coordinates
travel_cities(location_id PK → locations CASCADE, enabled, created_by)   -- P70 (`geo`): the Travel Mode catalogue
profile_travel(user_id PK, location_id, started_at)   -- P70 (`profile`): a dater's destination; no FK across modules
match_verification_requests(match_id → matches CASCADE, requester_id, target_id, PK(match_id, requester_id))
  -- P70 (`dating`): "ask match to verify", once per match and asker
dating_visibility(user_id PK, snoozed_at NULL, snooze_until NULL, snooze_status_key NULL, incognito)
  -- P71 (`dating`, ADR-079): Snooze (snooze_until NULL = indefinite, after snoozed_at; a status only on a
  --      snooze) and Incognito; read by the engine at read time and by the indexer's `'snooze'` contributor
media.kind image|video|audio   -- P71: a voice note is an `audio` item (one AAC variant, no dimensions)
media.sensitive, media.perceptual_hash
  -- P85a (`content`, ADR-099): the Private Detector's blur, decided once when the item is moderated and
  --      stored (re-deriving it from the live thresholds would blur and unblur everything already
  --      uploaded whenever a number moved); and a 16-hex dHash of a 9x8 greyscale thumbnail, images only,
  --      compared by EQUALITY against a DIFFERENT owner's items for the `stolen_photo` signal. A sensitive
  --      item is never promoted to the public bucket, so the blur is not a convention a CDN URL defeats.
profile_field_values(user_id, field_id, value_json, visibility)
profile_fields(id, key, type, required, filterable, premium, region_rules_json, rec_signal)

businesses(id, owner_user_id, name, slug, category_id, location_id, geom, claimed, verified,
           price_level, hours_json, venue_capable, venue_capacity, venue_pricing_json, status)
products(id, business_id, name, description, price, currency, category_id, tags[], images[],
         stock_status, featured, status, product_type_id, unit_measure_*, unit_base_*, variant_axes,
         duration_minutes, duration_max_minutes, price_type, price_max_minor)   -- §8.15

events(id, type, group_id NULL, organizer_user_id, title, description, starts_at, duration_min,
       timezone, venue_business_id, location_id, online_url, state, cost_scheme_id,
       estimated_cost, currency, invite_expires_at, max_rounds, created_from_product_id)
event_themes(event_id, product_id, position)
event_participants(id, event_id, user_id NULL, name, email, phone, share_pct, status,
                   invite_token_hash, responded_at)
cost_share_schemes(id, event_type, code, label, config_json, enabled_regions[], plan_required)
proposal_rounds(id, event_id, participant_id, round_no, kind, proposed_pct, proposed_starts_at,
                proposed_venue_id, status, decided_by, decided_at)

rps_games(id, event_id, challenger_id, challengee_id, best_of, cycle_minutes, state,
          current_cycle, score_json, winner_id, forfeited_by, room_id, created_at)
rps_cycles(game_id, cycle_no, opens_at, closes_at, p1_commit, p2_commit, p1_reveal, p2_reveal, result)

plans(id, audience, name, price_json, interval, geo_pricing_json, trial_days, status)
                                       -- TASK-092b (ADR-122): interval weekly|monthly|quarterly|
                                       --   semiannual|annual|lifetime (PLAN_DURATIONS)
entitlements(plan_id, feature_key, value_json)         -- e.g. ('date_events', true), ('events_per_month', 10)
user_subscriptions(user_id, plan_id, status, renews_at, store, external_id)
plan_prices(id, plan_id, country NULL, platform web|apple|google NULL, currency, amount, intro_amount NULL,
  intro_periods NULL, price_test_id NULL, variant NULL, effective_from, effective_until NULL)
                                       -- TASK-092c (ADR-123): the price book; frozen but for its end
price_tests(id, key UNIQUE, plan_id, status draft|running|ended, variants_json, one running per plan)
billing_subscriptions(…, perpetual, purchase_transaction_id UNIQUE NULL → transactions,
  price_row_id, price_test_id, price_variant)   -- TASK-092c: the terms a sale was made on
                                       -- TASK-092b: a lifetime purchase; billing_subscriptions_
                                       --   perpetual_check refuses every renewal column on it
  + quantity (>= 0), free_grant first_time_organizer NULL  -- TASK-092f (ADR-125): the units billed; a free
                                       --   row has no provider behind it, one grant per account
plans(…, quantity_rule_json NULL, first_time_free)     -- TASK-092f: per_group pricing, free Starter
subscription_attributions(subscription_id PK, surface, ad_prompt_id, ad_placement, ad_served_at)  -- TASK-092g
support_requests(id, user_id, subject, body, tier, status, due_at, closed_at, closed_by)       -- TASK-092g
consumable_skus(…, boost_json NULL) · dating_spotlights(…, multiplier NULL)                 -- TASK-092g: boost SKUs
ad_invoices(…, split_json NULL)      -- TASK-092h: CPC/CPM and per-market split, frozen when raised (reporting only)
quotas(user_id, feature_key, used, resets_at)
store_accounts(user_id PK, app_account_token uuid UNIQUE)   -- P78 (ADR-086): signed back into every store purchase

fee_schedule(id, stream, region, plan_id NULL, partner_id NULL, effective_date,
             fee_type, value, currency, min, max, active)
transactions(id, type, payer_id, payee_id, event_id NULL, gift_id NULL, amount, fee_amount,
             currency, provider, provider_ref, status, created_at,
             stream, surface, region, plan_id, partner_id, fee_schedule_id)  -- P92a (ADR-121): the
             attribution, written once; required per type by `requiredAttributionOf`
             -- P107b (ADR-170): + brand_id NULL (NULL = the core), written once, never required
certified_programs(id, category_id UNIQUE, name, description, badge_label, criteria_json,
  estimates_json, state draft|open|closed)        -- P106a (ADR-162): criteria frozen once open
certifications(id, program_id, business_id, state applied|under_review|certified|suspended|
  rejected|revoked|withdrawn, reason, applied_by, applied_at, certified_at, decided_at)
                                                   -- one live row per (program, business)
certification_audits(id, certification_id, results_json, note, passed, audited_at)  -- append-only
referral_jobs(id, program_id, certification_id, business_id, lead_id UNIQUE, state
  awaiting_value|reported|disputed, region, value_minor, currency, fee_terms_json, reported_by,
  reported_at, dispute_reason, disputed_at, resolution_note, won_at)
                                                   -- fee terms fixed at the first report (trigger)
referral_commission_entries(id, job_id, kind charge|clawback, cause reported|revised|dispute_upheld,
  amount_minor, currency, fee_schedule_id)          -- append-only; their net is what the job owes
certifications.billing_status current|past_due     -- P106b (ADR-163): past_due withholds badge + referrals
partner_billing_accounts(business_id PK, billing_user_id)          -- whose saved card pays
partner_statements(id, certification_id, program_id, business_id, month, currency, membership_minor,
  membership_fee_schedule_id, commission_minor, credit_brought_minor, amount_minor, credit_carried_minor,
  billing_user_id, status pending|paid|failed|nothing_due, attempts, transaction_id, last_error, paid_at,
  UNIQUE (certification_id, month, currency))   -- amount = max(total, 0), credit = min(total, 0) (CHECK)
partner_membership_months(certification_id, month, membership_minor, statement_id, PK(certification_id, month))
partners(id, kind affiliate|brand|integration, name, country, business_id, user_id, website, notes,
  state pending|active|suspended|terminated, state_reason)  -- P106c (ADR-164): what fee_schedule.partner_id
                                                   -- names; one live partner per business and per account
  + ordering_provider                              -- P106i: an integration partner's provider key, one live each
partner_contracts(id, partner_id, state draft|active|ended, starts_at, ends_at, cookie_window_days 1..90,
  attribution_model last_click, terms, activated_at, ended_at)  -- one active per partner
affiliate_links(id, partner_id, code UNIQUE, target_kind product|venue, target_id, business_id, label,
  disabled_at)                                     -- code: 10 chars, no look-alikes (CHECK)
affiliate_clicks(id, link_id, partner_id, surface, clicked_at, expires_at, invalid_reason
  velocity|self_referral, user_id, claimed_at)     -- the window is fixed at the click
affiliate_conversions(id, source gift, source_id, click_id, link_id, partner_id, buyer_user_id,
  target_kind, product_id, business_id, region, amount_minor, currency, clicked_at, occurred_at,
  state attributed|refused|reversed, refusal_reason, fee_terms_json, reversed_at,
  UNIQUE (source, source_id))                     -- terms fixed when written (trigger)
affiliate_commission_entries(id, conversion_id, partner_id, kind accrual|reversal, amount_minor,
  currency, fee_schedule_id, UNIQUE (conversion_id, kind))  -- append-only
affiliate_payouts(id, partner_id, currency, amount_minor > 0, status pending|paid|failed, attempts,
  last_error, transaction_id, transfer_ref, paid_at)  -- P106i (ADR-167): one Connect transfer
affiliate_payout_lines(id, payout_id, entry_id UNIQUE, partner_id, kind, amount_minor, currency)
                                                   -- append-only; the entry it claims (composite FK)
brands(id, slug UNIQUE, name, state draft|active|suspended|retired, state_reason, operator_partner_id,
  default_country)                                -- P107a (ADR-011): the slug is the `brand:<slug>` config
                                                   -- scope, frozen by trigger; a retired brand never changes
brand_domains(id, brand_id, hostname UNIQUE, state pending|verified, token, verified_at)
                                                   -- verified only by its DNS TXT challenge
brand_rev_share_entries(id, brand_id, kind accrual|reversal, transaction_id UNIQUE → transactions,
  charge_id → transactions, basis_minor, amount_minor >= 0, currency, fee_schedule_id, partner_id)
                                                   -- TASK-107i (ADR-171, commerce): one decision per
                                                   -- ledger row, unpriced included; append-only (row
                                                   -- triggers only — reached by TRUNCATE … CASCADE)
brand_payouts(id, brand_id, partner_id, currency, amount_minor > 0, status pending|paid|failed,
  attempts, last_error, transaction_id, transfer_ref, paid_at)  -- one Connect transfer to an operator
brand_payout_lines(id, payout_id, entry_id UNIQUE, brand_id, kind, amount_minor > 0, currency)
                                                   -- append-only; the entry it claims (composite FK)
sdk_licences(id, partner_id, name, engines[] ⊆ rps|matching|reviews, rate_limit_per_minute, starts_on,
  ends_on, state draft|active|suspended|ended, state_reason, billing_status current|past_due,
  payer_user_id, activated_at, ended_at)  -- TASK-107c (ADR-172): no FK onto partners; billing TASK-107d
sdk_keys(id, licence_id, name, key_hash UNIQUE, prefix, allowed_cidrs[], status active|revoked,
  last_used_at, revoked_at)                        -- `jsk_` secrets, SHA-256 at rest
sdk_usage_daily(licence_id, day, engine, calls, PK (licence_id, day, engine))  -- GREATEST on flush
sdk_usage_monthly(licence_id, month, engine, calls, status open|closed, computed_at, closed_at,
  PK (licence_id, month, engine))                  -- recomputed hourly; frozen once closed
sdk_invoices(id, licence_id, partner_id, business_id, month, kind licence|rev_share, base, currency,
  fee_schedule_id, amount_minor, payer_user_id, declared_by, status pending|paid|failed|nothing_due,
  attempts, transaction_id, last_error, paid_at, UNIQUE (licence_id, month, kind))
                                                   -- TASK-107d (ADR-173); a share ≤ its gross (CHECK)
datasets(id, key UNIQUE, title, description, source, dimensions[], measures[], k, status
  draft|published|retired)                         -- P106d: no identifier column (CHECK)
data_licensing_consents(user_id PK, granted, decided_at)       -- the person's own answer
data_licences(id, dataset_id, business_id, status requested|offered|active|declined|withdrawn|
  expired|terminated, purpose, delivery export|feed, cadence, starts_at, ends_at, price_minor,
  currency, terms, …)                              -- one open per business+dataset; agreed terms frozen
data_releases(id, licence_id, dataset_id, period, k, basis, columns_json, rows_json, row_count,
  suppressed_cells, checksum, UNIQUE (licence_id, period))  -- append-only
data_release_downloads(id, release_id, licence_id, user_id, format, downloaded_at)  -- append-only;
                                                   -- erasure may only null user_id
data_licence_invoices(id, licence_id, business_id, period, currency, price_minor, amount_minor,
  payer_user_id, status pending|paid|failed|nothing_due, attempts, transaction_id, last_error,
  paid_at)  -- TASK-106j; UNIQUE (licence_id, period); amount = price; data_licences gains
  billing_status current|past_due and payer_user_id
ad_networks(id, key UNIQUE, name, adapter, status draft|active|retired, activated_at, retired_at)  -- P106e
ad_syndication_optins(campaign_id PK, business_id, opted_in_by, opted_in_at, withdrawn_by, withdrawn_at)
ad_syndications(id, campaign_id, network_id, status pending|synced|withdrawn|failed, external_ref,
  synced_at, withdrawn_at, attempts, last_error, UNIQUE (campaign_id, network_id))
ad_syndication_daily(id, network_id, campaign_id, day, impressions, clicks, currency, gross_minor,
  fee_schedule_id, fee_terms_json, network_share_minor, net_minor,
  UNIQUE (network_id, campaign_id, day))           -- terms fixed at the first report (trigger)
email_ad_slots(id, template_key, position top|bottom, name, status draft|open|closed,
  UNIQUE (template_key, position))
email_ad_bookings(id, slot_id, campaign_id, business_id, starts_on, ends_on, max_sends, sends, clicks,
  currency, fee_schedule_id, fee_terms_json, price_per_thousand_minor, status in_review|approved|
  rejected|cancelled, …)                           -- terms frozen; sends ≤ max_sends, only grow
email_ad_sends(id = click token, booking_id, send_key, day, recipients, clicks,
  UNIQUE (send_key, booking_id))                   -- names a send group, never a person
email_ad_slot_daily(slot_id, day, considered, filled, suppressed_premium, capped, unfilled, PK)
ad_invoice_email_lines(invoice_id, send_id UNIQUE, booking_id, recipients, price_per_thousand_minor,
  millis)                                          -- TASK-106k; a send group billed once; append-only
ad_invoice_syndication_lines(id, invoice_id, daily_id, gross_minor, share_minor)
                                                   -- TASK-106k; a day billed by difference; append-only
  (ad_invoices gains email_millis, email_minor, syndicated_minor, syndicated_share_minor;
   amount = floor(spend_millis/1000) + email_minor + syndicated_minor for a business's invoice)
                                                   -- the month's membership, decided once
partner_statement_lines(statement_id, entry_id UNIQUE)            -- append-only; an entry is billed once
consumable_skus(id, code UNIQUE, kind superswipe|spotlight|note, quantity, expiry_days NULL, active,
  store_products)                                  -- P68: created off sale; kind and quantity never change
consumable_sku_prices(id, sku_id, country NULL, currency, amount, UNIQUE NULLS NOT DISTINCT (sku_id, country))
wallet_lots(id, user_id NULL, kind, source grant|purchase|adjustment, quantity, 0 <= remaining <= quantity,
  expires_at NULL, grant_key UNIQUE NULL, transaction_id UNIQUE NULL, sku_id NULL)
wallet_balances(user_id, kind, balance >= 0, PK(user_id, kind))       -- the snapshot
wallet_ledger(id, user_id NULL, kind, lot_id, reason grant|purchase|adjustment|spend|release|expire, delta,
  balance_after >= 0, reference, idempotency_key UNIQUE NULL)
  -- P68 (ADR-076): append-only by trigger (only detaching user_id for AUTH-6 passes); balance = Σ remaining =
  --      Σ delta is `walletViolations`, kept by one per-account advisory lock; supersedes §13's `coin_ledger`
  --      for consumables (coins remain P102's)
gifts(id, product_id, sender_id, recipient_user_id NULL, recipient_email, recipient_phone,
      status, redeem_code_hash, expires_at, transaction_id)
  -- P76 (ADR-084) as built: + business_id, product_name, business_name (the terms sold), recipient_kind
  --      user|email|phone|wishlist (+ collection_id, collection_item_id), recipient_email/phone as
  --      *_encrypted bytea + *_index through CONTACT_VAULT, currency, region, price_amount, gift_fee_amount,
  --      commission_amount (+ commission_fee_schedule_id), breakage_amount, status
  --      pending|active|redeemed|expired|refunded|cancelled|disputed|charged_back, payout_status
  --      none|pending|paid|failed, payout_transaction_id, refund_transaction_id, code_issued_at, activated_at,
  --      redeemed_at, redeemed_by, closed_at; redeem_code_hash UNIQUE (SHA-256 of the code, never the code)
gift_transitions(id, gift_id, from_status, to_status, actor_type, actor_id, reason, at)
  -- P76: append-only by trigger (only detaching actor_id for AUTH-6 passes)
settlements(id, event_id UNIQUE, event_type, organizer_user_id, venue_business_id, payee_user_id, region, currency,
            total_amount, deposit_amount, retained_amount, stream commission_costshare|commission_rps,
            decided_by_rps, charge_policy, confirmed_at, event_starts_at, event_ends_at, charge_due_at,
            payout_due_at, status, hold_reason, held_from, close_reason, payout_status,
            payout_transaction_id, paid_out_at, closed_at)
  -- P77 (ADR-085): status scheduled|collecting|collected|on_hold|paid_out|refunded|cancelled|not_required;
  --      hold_reason + held_from present exactly while on_hold; the terms fixed when it opens
settlement_charges(id, settlement_id, party organizer|participant, participant_id, payer_user_id,
                   share_pct, amount, fee_amount, fee_schedule_id, refunded_amount, status,
                   transaction_id, attempts, last_failure_code, next_retry_at, asked_at, pay_by,
                   reminders_sent, next_reminder_at, pay_token_hash UNIQUE, paid_at)
  -- P77: one per paying party (UNIQUE NULLS NOT DISTINCT (settlement_id, participant_id)); transaction_id
  --      cites the current PaymentIntent's ledger row; only the pay link token's SHA-256 is stored
settlement_transitions(id, settlement_id, charge_id, subject, from_status, to_status, actor_type, actor_id,
                       reason, at)
  -- P77: append-only by trigger (only detaching actor_id for AUTH-6 passes)
advertisers(business_id PK, billing_user_id, status active|past_due)
ad_campaigns(id, business_id NULL, organizer_user_id NULL, kind auction|event_boost|featured_masonry,
             status, name, objective, subject_type,
             subject_id, placements[], targeting jsonb, bid_model, bid_minor, daily_budget_minor,
             monthly_budget_minor, pacing, impressions_per_day, clicks_per_day, currency, timezone, region,
             starts_at, ends_at, package_id, price_minor, duration_days, payment_transaction_id, headline, body,
             image_media_id, cta, review_status, review_note, quality, status_note, created_by)
  -- P79 (ADR-087): the shape CHECK is the funding rule — an auction has a bid and a daily budget and no package;
  --      a promotion has a package, the price sold at and its duration, and no bid; one creative per campaign
  -- P87a (ADR-106): a campaign names **one buyer**, and the two are not symmetrical. `ad_campaigns_owner_check`
  --      is "at most one owner, and a row with none has been cancelled" — the exception is AUTH-6, which cannot
  --      delete the row (the transition log is append-only and references it) so it cancels then detaches.
  --      `ad_campaigns_organizer_check` holds a person to kind `event_boost` over subject_type `event`
  --      (`PERSONAL_PROMOTION_KINDS`): a featured masonry placement promotes a product, and a product belongs to
  --      a business. An organizer has no `advertisers` row, no invoice and no `past_due`: they buy one prepaid
  --      package on-session with their own card, priced for their **own** country and clocked by the event's zone.
ad_campaign_transitions(id, campaign_id, from_status, to_status, actor_type, actor_id, note, at)
  -- P79: append-only by trigger (only detaching actor_id for AUTH-6 passes)
ad_packages(id, code UNIQUE, kind, name, description, duration_days, active)
ad_package_prices(package_id, country NULL, currency, amount_minor)   -- ships empty
ad_daily_stats(campaign_id, day, placement, impressions, clicks, invalid_clicks, spend_millis, leads,
               conversions, invoice_id)   -- PK (campaign_id, day, placement); flushed from Redis
ad_invoices(id, business_id, billing_user_id, currency, period_start, period_end, amount_minor, spend_millis,
            status pending|paid|failed, transaction_id, attempts, last_error, paid_at)
  -- P101c: + organization_id (exactly one of business_id/organization_id), contract_id, due_at, fees_minor
ad_contracts(id, organization_id, status offered|active|ended, billing_status active|past_due, currency, timezone,
             invoice_period daily|monthly, net_days 0..90, starts_on (a 1st), ends_on (a last day) NULL, note,
             billing_user_id, accepted_by, accepted_at, ended_by, ended_at, end_note, created_by)
  -- P101c (ADR-143): one offered-or-active per organization (ad_contracts_open_key)
ad_contract_lines(id, contract_id, product enhanced_profile|showcase|spotlight, pricing cpm|cpc|flat_monthly,
                  price_minor, daily_cap_minor (metered only), location_ids uuid[])   -- UNIQUE (contract_id, product)
ad_contract_fees(contract_line_id, month, amount_minor, invoice_id)   -- PK (line, month): a flat month billed once
  -- ad_campaigns + organization_id, contract_line_id, enterprise_product; kind 'enterprise'; subject 'organization'

-- P80 · SVC-1 (ADR-088): Request a Quote. No foreign key leaves the module.
service_questionnaires(id, category_id UNIQUE, version, active, questions jsonb, updated_by)
service_settings(business_id PK, accepting_leads, nearby_jobs, appointment_mode off|booking_url|jeiger,
                 booking_url, slot_minutes, windows jsonb)   -- no row = takes nothing
service_projects(id, user_id, category_id, category_path uuid[], status draft|open|hired|closed|cancelled|expired,
                 title, description, answers jsonb, questions jsonb, questionnaire_version, timing, desired_date,
                 budget_min_minor, budget_max_minor, budget_currency, location_label, geom Point (rounded),
                 photo_media_ids, nearby_opt_in, region, hired_lead_id, opened_at, expires_at, closed_at)
service_leads(id, project_id, business_id, source direct|nearby, status new|viewed|quoted|declined|won|lost|cancelled,
              conversation_id, delivered_at, viewed_at, first_response_at, responded_via quote|message|decline,
              decline_reason, decided_by, decided_at)   -- UNIQUE (project_id, business_id)
service_quotes(id, lead_id UNIQUE, business_id, price_type fixed|range|hourly|on_site, amount_minor,
               max_amount_minor, currency, earliest_start, availability_note, message, revision, valid_until)
service_project_updates(id, project_id, body)
service_appointments(id, business_id, user_id, lead_id, starts_at, ends_at,
                     status requested|confirmed|declined|cancelled|completed, note, decided_by, decided_at)

-- P81 · `RST-1` (ADR-089): the Restaurant Suite's own rows, beside P44's `venue_bookings`.
reservation_settings(business_id PK, accepting, waitlist_open, interval_minutes, min_party, max_party,
                     durations jsonb, min_notice_minutes, max_days_ahead, policy jsonb, updated_by)
                     -- no row = takes nothing; the policy is the cancellation terms
reservation_shifts(id, business_id, name, windows jsonb, interval_minutes, max_party, active)
reservation_areas(id, business_id, name, covers, min_party, max_party, sort_order, active)  -- the inventory
reservation_links(id, business_id, code UNIQUE, label,
                  source website|google|apple_maps|instagram|facebook|tiktok|email|other, active, created_by)
reservations(id, business_id, user_id, code, status held|confirmed|arrived|seated|completed|cancelled|
             no_show|expired, source app|link|host|kiosk|partner, link_id, partner_key, partner_ref,
             starts_at, ends_at, party_size, area_id, requested_area_id, area_guaranteed,
             guest_name, guest_phone_encrypted, guest_phone_index, guest_email_encrypted,
             special_requests, host_note, hold_expires_at, card_method_id, card_held_at, policy jsonb,
             fee_due_minor, fee_currency, late_cancel, cancelled_by guest|business|system,
             confirmed_at, arrived_at, seated_at, closed_at)   -- UNIQUE (business_id, code)
waitlist_parties(id, business_id, user_id, source app|kiosk|host,
                 status waiting|notified|seated|no_show|cancelled|removed, party_size, guest_name,
                 guest_phone_encrypted, guest_phone_index, note, quoted_wait_minutes, quoted_source ai|heuristic,
                 status_token_hash UNIQUE, joined_at, front_notified_at, notified_at, seated_at, closed_at)
                 -- one live entry per account and per number (two partial unique indexes)
restaurant_kiosks(id, business_id, name, locale, token_hash UNIQUE, active, created_by, last_seen_at, revoked_at)

-- P85d · `REV-3` (ADR-102): the guest experience survey. Feature map §16 row 8.
guest_surveys(id, business_id, reservation_id UNIQUE REFERENCES reservations ON DELETE CASCADE,
              user_id, status sent|answered|expired, token_hash UNIQUE, template jsonb,
              sent_at, expires_at, answered_at, ratings jsonb, nps, answers jsonb, comment,
              sentiment positive|neutral|negative, sentiment_score, analysed_at)
              -- no contact column: the guest is reached through the reservation's own sealed
              --   phone/address. `template` is the survey **as asked**, frozen at send.

-- P98a · `RST-3` (ADR-132): menus, Menu Vision imports, ordering links, referrals and orders.
restaurant_menus(id, business_id, name, description, currency, position, status active|archived,
                 updated_by, created_at, updated_at)
restaurant_menu_sections(id, menu_id REFERENCES restaurant_menus, business_id, name, description,
                         position, status active|archived)
restaurant_menu_items(id, section_id, menu_id, business_id, name, description, price_minor bigint NULL,
                      dietary text[], popular, photo_ids uuid[], available, position, status active|archived)
restaurant_menu_imports(id, business_id, media_id, currency, status draft|applied|discarded, draft jsonb,
                        unmatched_dietary text[], applied_menu_id, created_by)
                        -- applied ⇔ applied_menu_id
restaurant_ordering_links(id, business_id, provider, mode delivery|takeout|catering, external_ref,
                          status active|archived, updated_by)  -- UNIQUE (business_id, provider, mode) WHERE active
restaurant_order_referrals(id, business_id, link_id, provider, mode, surface, created_at)  -- no person
restaurant_orders(id, business_id, provider, provider_order_id, referral_id, mode, surface, subtotal_minor,
                  currency, commission_minor, fee_schedule_id, transaction_id, status completed|cancelled,
                  completed_at, cancelled_at)  -- UNIQUE (provider, provider_order_id)
  + reconciliation unreconciled|settled|rejected, reconciled_at  -- P106i: decided once (trigger)
restaurant_ordering_statements(id, provider, partner_id, reference, period_start, period_end, recorded_by,
                  UNIQUE (provider, reference))  -- P106i (ADR-167): a provider's statement
restaurant_ordering_statement_lines(id, statement_id, position, provider_order_id, order_id, verdict
                  accepted|rejected, outcome, commission_minor, currency, note)  -- append-only; one
                  settled|rejected line per order (partial unique index)
              -- a row that is not `answered` carries no answers (CHECK)
guest_survey_summaries(business_id PK, window_days, responses, summary, prompt_key, prompt_version,
                       computed_at)   -- one written paragraph per venue, replaced whole; null by default

-- P82 · `PAGE-1` (ADR-090): what a business buys for its page, publishes on it and shows of its work,
--       plus a group's branding and its sponsors. No foreign key leaves the module.
businesses + logo_media_id, cta_json {action,label}, slideshow_media_ids uuid[]
                     -- §25's Upgrade package. Written only with can('branding') and *rendered* only while
                     --   it still holds; never cleared by a lapse, so buying the plan again brings the logo
                     --   back. cta_json is one of BIZ-5's BUSINESS_ACTIONS reworded and never a URL (q503).
groups     + logo_media_id, website_url          -- §25 row 4's two additions; P42 built the other four
business_posts(id, business_id, kind update|promotion|seasonal|new_product,
               status draft|scheduled|published|expired|removed,
               review_status pending|approved|rejected, review_note, reviewed_by, reviewed_at,
               title, body, media_ids uuid[], cta_json, product_id, publish_at, expires_at, published_at,
               promote_followers, promoted_count, removal_reason, removed_by, removed_at, created_by)
               -- P82: publication is `status`, moderation is `review_status` (the ad_campaigns split).
               --   A tombstone has no body -- an IMPLICATION, not an equivalence: a post with no body is
               --   not a tombstone, and "Closed Monday" with no paragraph is the shortest useful post
               --   (P82b, PRD q551). Draft/scheduled have no published_at and published/expired do;
               --   a window is measured against publish_at, the instant the author chose. The delayed
               --   publish and expiry jobs and the sweep share one `settle` under the row lock, and the
               --   claim is one conditional UPDATE, so a redelivery cannot announce twice.
portfolio_albums(id, business_id, status draft|published|removed, title, description,
                 cost_min_minor, cost_max_minor, cost_currency, timeline_days, cta_json, labels[], position,
                 removal_reason, removed_by, removed_at, created_by)
portfolio_items(id, album_id → portfolio_albums CASCADE, media_id, role photo|before|after, caption, position)
                 -- P82: §25 row 3. Cost is a range in integer minor units; timeline is days, not dates; a
                 --   `before` needs an `after`. UNIQUE (album_id, media_id).
sponsors(id, scope group|network|global, scope_id NULL, name, logo_media_id, url, description, position,
         status pending|approved|rejected|removed, decision_note, decided_by, decided_at, created_by)
         -- P82 (`group`): one table, three scopes, no FK on scope_id (the `verifications` argument).
         --   Ships pending and shows nobody until approved; an edit to the name, logo or link returns an
         --   approved row to the queue. `network` is written by a network's admins since P100b
         --   (`/networks/:networkId/sponsors`, `permission.network.manage`); the network page shows
         --   the approved ones while its founder holds `sponsors` (q917).

business_ai_digests(business_id PK → businesses CASCADE, summary, highlights jsonb, offerings jsonb,
                    prompt_key, prompt_version, model, source_review_count, generated_at)
         -- P84b (`AI-1`, `BIZ-6`): §33's "business summaries, review highlights & insights, Popular
         --   Offerings" as ONE model call and one row, written by `api-worker` and read back by the
         --   listing page and by every result card (decorated onto a page through `BUSINESS_DIGESTS`,
         --   one batched read, never indexed -- a digest and a search document are written on
         --   different clocks). Each highlight names the review it came from; each offering names one
         --   of this listing's own products and keeps `products.name`. A CHECK refuses a row with all
         --   three parts empty. Replaced whole by each rebuild, deleted when the listing falls below
         --   `business.ai_digest_refresh.minReviews`, and rendered only while `ai.enabled` and
         --   `ai_business_digest` are both on. No erasure contributor: no author, no account. ADR-097.
conversations + ai_summary                       -- P24's column, finally filled by P84b: `INB-1`'s AI
         --   lead summary, written by `modules/services` through `BUSINESS_THREADS.setAiSummary` after
         --   the lead's thread opens. Grounded on the project the business already sees (q526); shown
         --   in the business inbox alone, never back to the consumer who wrote it.
ai_prompts   + feature_key is now NULLABLE       -- P84b: the first prompts that run for *nobody*.
         --   `can()` resolves plans against an account and a nightly job has none, so a key would
         --   refuse every call at the `plan` step rather than gate anything (q543). NULL skips gate 3
         --   and nothing else -- `ai.enabled`, the registry, `active`, the caller's flag and
         --   `daily_limit` (one shared bucket for an unattended caller) all still run. ADR-097 §6.

cases(id, entity_type, entity_id, reporter_id, reason_id, priority, assignee_id, status,
      evidence_json, actions_json, appeal_status, created_at)
feature_flags(key, state, rollout_pct, targeting_json, updated_by)
experiments(key, surface, flag_key, name, description, state, variants_json, audience_json, traffic_pct,
            goal, winner, started_at, ended_at, created_by, updated_by, created_at, updated_at)
         -- P105a (ADR-160): one run on a catalogued surface (EXPERIMENT_SURFACES); draft → running ⇄
         --   paused → concluded; one running|paused per surface (partial unique index); arms frozen once
         --   started. Replaces P08's stub (opaque definition_json).
experiment_exposures(experiment_key, user_id, variant, first_exposed_at, last_exposed_at, converted_at)
         -- one row per person per experiment: the server's arm, first arm kept; converted_at set once, by
         --   the goal's domain event, only at or after first_exposed_at, only while live.
config(key, value_json, scope, updated_by, updated_at)
admin_audit(id, actor_id, action, entity_type, entity_id, before_json, after_json, at)
```

*P48 · `RSVP-1` wrote `rsvps` (named in §5.1, no columns here) as `rsvps(id, event_id, group_id, user_id,
status going|maybe|not_going|removed, guests, answers_json, responded_at, first_going_at, added_by,
removed_by)` — one row per person per event — beside `event_rsvp_settings(event_id, capacity, opens_at,
closes_at, max_guests, questions_json, updated_by)`. Capacity is a sum across rows held under a
transaction-scoped advisory lock on the event; its rules are the `rsvp.*` config keys and the
`attendees.max`, `attendee_list.full` and `registration.forms` feature keys. ADR-056; PRD §12 q258–267.*

*P86a · `RSVP-2`, `RSVP-3` added the two halves of feature map §14 ADR-056 deferred.
`event_waitlist_entries(id, event_id, group_id, user_id, status waiting|offered|claimed|expired|
cancelled|removed, guests, priority, position_override, joined_at, offered_at, claim_expires_at,
resolved_at, removed_by)` is a table of its own rather than an RSVP status, because somebody in a
queue has not RSVPed; one live entry per person is a partial unique index over the two active
statuses. An **offer holds the place it is for**: `RsvpStore.headcount` is now every Yes *plus* the
party of every offer whose `claim_expires_at` is still ahead, so a hold expires by being read and
the `waitlist-claim-expiry` job on the new `rsvp` queue is bookkeeping. One `WaitlistPromotion.run`
pass settles lapses and offers freed places, called inside the lock by every write that can move the
headcount and announced after commit. The order is the pure `eventWaitlistLine` (an organizer's
override, then the join instant moved earlier by `rsvp.waitlist_priority_bonus_minutes` for a
`waitlist.priority` holder, then the id), and that bonus ships at 0.
Check-in is `rsvps.attendance`/`attendance_at`/`attendance_method`/`attendance_by` plus
`qr_token_hash`/`qr_issued_at` — the attendee's code is ADR-054's bearer credential, replaced on
every ask — beside the append-only `event_check_ins(id, event_id, rsvp_id, user_id, action
checked_in|no_show|undone, method qr|manual|bulk, guests, recorded_by, recorded_at)`. `null`
attendance is "nobody has said" and nothing turns it into a no-show by itself. The rules are the
seven new `rsvp.*` config keys, the `event_waitlist` and `qr_checkin` flags (both `gates: []`, asked
in the service) and `waitlist.priority`. ADR-103; PRD §12 q636–q643.*

*P100d · `NET-1`'s registration form builder replaced P48's four question types without a migration:
`questions_json` holds the builder's fields (`text|textarea|number|email|phone|dropdown|radio|checkbox|
multi_select|date|consent`, `required`, `showWhen`, `sensitive`) and `answers_json` a string, a tick or a list
per answer. Rows P48 wrote are upgraded **on read** by the entity's column transformer and a field P48 could
have asked is **written** under P48's name, so the previous release reads every row while the
`registration_form_builder` flag (`gates: []`, seeded off) is off. The rules are `validateRegistrationForm` and
`checkRegistrationAnswers` (contracts) over `rsvp.form_field_types`, `rsvp.form_sensitive_fields`,
`rsvp.answers_export`, P48's limits and the profile catalogue's region rule (`SENSITIVE_FIELD_REGIONS`);
`GET /events/:eventId/attendees/answers/export` is the one export carrying answers; the `answer-retention`
job clears answers `rsvp.answer_retention_days` after the event ends (asked of `EVENT_RSVPS`). ADR-139; PRD
§12 q925–q929.*

*P87b · `EVT-10` ("Pro templates") added the blueprint the `template` kind had only ever named.
`event_templates(id, owner_user_id, name, produces_type, version, created_by, created_at,
updated_at)` with `event_template_versions(id, template_id, version, content jsonb, created_by,
created_at)` — `UNIQUE (template_id, version)`, never rewritten — and
`event_template_applications(id, template_id, version, event_id, applied_by, applied_at)`, one per
event. **A template is not an event**: it has no date, no participants and no status, so
`events_type_check` is re-created from the new `CREATABLE_EVENT_TYPES` (every `EVENT_TYPES` but
`template`, which stays in the catalogue because `event_type_rules` is where
`event.create.template` is paired with the `event_templates` flag), and `RSVP_EVENT_TYPES` is
derived from the same list — it had admitted `template` since P48. The body a template holds is
exactly what `POST /events/:id/copy` carries, minus the kind (a column) and the group (chosen at
the apply), and carries **no meeting link**. `version` is a sequence on the parent bumped under the
row lock, not a count of children; versions are a table rather than `notification_templates`'
counter because an organizer's edit writes no `admin_audit` row, so nothing else would keep the
bodies (`ai_prompts`' arrangement). Applying gates on `event.create.template` **and** asks the
produced kind's own key service-side, and produces a **draft** — `events.per_month` is still spent
on publish. The one rule is `event.max_templates`. ADR-107; PRD §12 q664–q667.*

*P49 · `EVT-8`, `EVT-9` gave `events` its remaining §5.2 column a use and added the rest: `online_url` is joined by
`online_password`, `online_instructions`, `online_provider`, `online_link_hidden` and the created meeting's
`online_meeting_id`/`online_meeting_owner_id`; a repeating event is `event_series(id, organizer_user_id, rrule,
timezone, first_starts_at, max_occurrences, status draft|active|ended|cancelled, materialised_through, cancelled_*)`
whose occurrences are `events` rows carrying `series_id`, `occurrence_starts_at` (unique per series) and
`series_detached`, materialised to `event.recurrence_horizon_days`. Saving is `saved_events(user_id, event_id)`; the
personal `.ics` feed is `calendar_feed_tokens(user_id, token_hash)`; Zoom and Google Calendar connections are
`event_integration_connections(user_id, provider, status, access_token_encrypted, refresh_token_encrypted,
access_expires_at, scopes)` sealed through identity's `CREDENTIAL_VAULT`, and what was pushed is
`calendar_sync_items(user_id, provider, event_id, external_event_id, content_hash)`. The rules are the new `event.*`,
`calendar.*` and `integrations.oauth` config keys. ADR-057; PRD §12 q268–282.*

*P50 · `EVT-9`, `SOC-4`, `GRP-4` added the community tables. The event module owns `event_comments(id, event_id,
parent_id, root_id, depth, author_id, body, status published|deleted|removed, like_count, reply_count, removed_by,
removal_reason)` with `event_comment_likes`, `event_comment_reports(comment_id, event_id, reporter_id, reason, note,
status, case_id, decided_by)` and `event_chats(event_id, conversation_id)`; the chat itself is a `conversations` row
of kind `event`. The group module owns `group_discussions(id, group_id, author_id, title, body, status, locked_at,
locked_by, like_count, reply_count, last_activity_at)`, `group_discussion_replies(discussion_id, parent_reply_id, …)`,
two like tables, `group_discussion_follows`, `group_discussion_reports(discussion_id, reply_id, …, case_id)`, and the
two read models `group_statistics(group_id, members_active, members_joined_30d, members_left_30d, discussions,
discussion_replies, events_upcoming, events_past, events_cancelled, attendance, rating, review_count, computed_at)`
and `organizer_reputation(user_id, score, components_json, events_held, events_cancelled, rating_count, groups_run,
active_members, super_organizer, featured, suppressed, suppressed_reason, suppressed_by)`. A tombstone has no text, a
removal carries its reason and a suppressed organizer holds no recognition (CHECKs). The rules are the new
`event.comment*`, `event.chat_*`, `group.discussion*`, `group.statistics_*`, `group.reputation_*` and criteria keys;
retention periods have no default. ADR-058; PRD §12 q283–298.*

*P88b · `SOC-4` added the Talk forum to the social module: `forum_threads(id, location_id, category_id, author_id, title, body, status published|deleted|removed, reply_count, last_activity_at, locked_at, locked_by, edited_at, removed_by, removal_reason)` and `forum_replies(id, thread_id → forum_threads ON DELETE CASCADE, author_id, body, status, edited_at, removed_by, removal_reason)`. `location_id` is a supported geo `city` and `category_id` an active taxonomy category, checked through `LocationService`/`CategoryService` when written — no foreign key crosses the module boundary and the forum has no vocabulary of its own. A tombstone has neither title nor body, a removal carries its reason, a lock names nobody without a time, and `reply_count` is recomputed under the thread's row lock. There is no report table: a `talk_post` is reported to Trust & Safety alone. ADR-113; PRD §12 q696–699.*

*P100a · `NET-1` (feature map §27 row 2) added the Pro Network to the `group` module.
`networks(id, slug UNIQUE, name, description, status pending|approved|rejected|suspended|closed,
website_url, links_json, logo_media_id, header_media_id, owner_user_id, created_by, decided_by,
decided_at, decision_note)` and `network_groups(id, network_id → networks, group_id, status
invited|active|declined|removed|left, invited_by, decided_by, invited_at, joined_at, ended_at)` — one
row per invitation, with two partial unique indexes: one `active` row per group (a group is in one
network, q906) and one live (`invited`/`active`) row per network and group. A network's admins are
`network.admin` grants at the network; **`RbacService.can` asks `RbacScopeParentRegistry` for a
group's parents** (the approved networks it is active in) when a caller's network grant carries the
permission, so every surface asking "may this person run this group" follows without an edit.
The network invites; the group's Primary Organizer (`permission.group.transfer`) accepts (q907).
`MEDIA_OWNER_TYPES` gains `network`; `permission.enterprise.read` joins the matrix; the flag
`pro_networks` gates `network.create`; `network.admins_max`. ADR-135; PRD §12 q906–q913.*

*P100b · `NET-1`, `EVT-1` added **network events** to `events`: `network_id` and `network_group_ids
uuid[]` (the groups it runs in, the first also `group_id`, its home group), both or neither
(`events_network_pair_check`), only on the `network` kind (`events_network_kind_check`), the home
listed first (`events_network_home_check`, which `COALESCE`s because a NULL comparison passes a
CHECK); a GIN index answers "this group's events" for every group listed. No foreign key outward. A
network event is visible by the private-group rule **per participating group**
(`networkEventAudience`: anybody when one is public, their people when all are private, nobody but
its editors while the network is not approved); the network's admins create, publish and edit it
(`permission.event.*` at the network). `organizer_broadcasts_subject_type_check` was re-created with
`network`. ADR-136; PRD §12 q914–q917.*

*P101a · `ADS-3` (feature map §27 row 1) added enterprise organizations to the `business` module.
`business_organizations(id, name, description, status active|suspended|closed, owner_user_id,
created_by, decided_by, decided_at, decision_note)`; `organization_locations(id, organization_id →
business_organizations, business_id, store_code, status active|removed|left, added_by, joined_at,
ended_at)` with two partial unique indexes — one active row per listing (q957) and one active
`lower(store_code)` per organization; `organization_location_groups(id, organization_id, name)` and
`organization_location_group_members(group_id → … ON DELETE CASCADE, business_id)`;
`organization_imports(id, organization_id, status validated|applied|discarded, rows_json,
problems_json, results_json, created_by, applied_by, applied_at)`, applied exactly when it carries
results and an instant. **`PARENT_ROLE_SCOPES` gains `business`**: §38's ladder granted at an
organization reaches its active locations, at a location group that group's, while the organization
is active (`OrganizationScopeParents`). Flag `enterprise_organizations` gates `enterprise.organizations`
and `enterprise.bulk`; `enterprise.import_max_rows`. ADR-141; PRD §12 q955–q963.*

*P101b · `ADS-3` added lead routing, data feeds and multi-location figures.
`organization_lead_routing(organization_id PK → business_organizations, rules jsonb, fallback jsonb,
cursors jsonb, updated_by, updated_at)` is one rule set per organization, replaced whole on save.
`organization_lead_routes(id, organization_id, source service_lead|receptionist_message|inbox_thread,
source_id, business_id, rule_index, rule_name, assignee_user_id, routed_at)` has
`UNIQUE (source, source_id)`, so a lead is routed once. `webhook_endpoints` gains `organization_id`
and the `organization` owner type, paired by CHECK: a data feed is P91c's signed webhook owned by an
organization. `analytics_facts.subject_type` gains `organization`. Flags `enterprise_lead_routing`
(gates `enterprise.routing`) and `enterprise_data_feeds` (gates `enterprise.feeds`);
`enterprise.routing_max_rules`. ADR-142; PRD §12 q964–q971.*

*P101c · `ADS-3`, `ADS-1` (feature map §26 row 4, §27 row 1 "brand & location ads", §39) added enterprise ads to the `ads` module (ADR-143). An administrator offers an organization a contract (`/admin/ads/contracts`, `permission.ad.manage`, audited); its billing member accepts it (`POST /organizations/:id/ads/contracts/:contractId/accept`, `permission.billing.manage` + `@Requires('enterprise.ads')`, flag `enterprise_ads` seeded off). Its lines price Enhanced Profile, Showcase and Spotlight; display, video, CTV and audio are catalogued and cannot be sold (q974). An organization's `enterprise` campaigns (`/organizations/:id/ads/campaigns`, `permission.marketing.manage`) are served ahead of promotions (q977), a brand drawn as a covered location in the place asked about (q973), charged per the line against its shared daily cap (q978), and invoiced by the daily billing job under the contract's terms (q975); a decline makes the contract `past_due`. PRD §12 q972–q981.*

*P101d · `ADS-3` (feature map §26 row 4 "Conversion API, Store Visits, call tracking") added offline attribution to the `ads` module (ADR-144): `ad_conversion_keys(id, organization_id, secret_encrypted (sealed, AAD `ad_conversion_keys.secret`), secret_hint, created_at, last_used_at, revoked_at)`; `ad_offline_conversions(id, campaign_id → ad_campaigns, organization_id, impression_id UNIQUE, source api|store_visit, placement, campaign_day, location_id, external_id (the API's only; UNIQUE per organization), occurred_at, recorded_at)` — no column names a person, a place or a device; `ad_tracking_numbers(id, organization_id, campaign_id → ad_campaigns, business_id, number E.164, provider, provider_ref, created_at, released_at)` — one live row per number and per (campaign, location); `ad_tracked_calls(id, tracking_number_id, campaign_id, organization_id, business_id, provider, call_ref, campaign_day, started_at, duration_seconds)` — UNIQUE (provider, call_ref), never the caller. Flag `ads_offline_attribution` (seeded off), config `ads.offline_attribution`. PRD §12 q982–q989.*

*P101g · `ADS-3` (feature map §26 row 4 "Audiences, retargeting, co-branded, dynamic content ads") added audiences and the creative engine to the `ads` module (ADR-145): `ad_audiences(id, organization_id, name — unique per organization case-insensitively, rules jsonb (1–5, `AdAudienceRulesSchema`), created_by, created_at, updated_at)` — no column holds a member; `ad_campaigns.audience_id → ad_audiences ON DELETE SET NULL` (`ad_campaigns_audience_check`: an `enterprise` campaign only); `ad_creative_variants(id, campaign_id → ad_campaigns, organization_id, kind standard|co_branded|dynamic, status draft|awaiting_partner|in_review|approved|rejected|declined|retired, headline, body, image_media_id, cta, partner_business_id (a co-branded one's only), partner_decided_by, partner_decided_at, review_note, reviewed_by, reviewed_at, created_by, created_at, updated_at)`. Retargeting lists live in Redis only. Flags `ads_audiences`, `ads_creative_engine` (seeded off), config `ads.audiences`. PRD §12 q990–q999.*

*TASK-170 · `EVT-11`–`EVT-20`, `RSVP-6`–`RSVP-9`, `NOT-3`, `NOT-4` (owner, 2026-10-24) adds no table; the tables TASK-171–177 will add (`event_cohosts`, `event_invitation_styles`, `invitation_style_templates`, `event_guests`, `event_guest_deliveries`, `greeting_cards`, `canva_connections`) are sketched in §8.13. PRD §12 q1260–q1270.*

### 5.3 Entity relationships (key ones)
- `Event 1..* EventTheme *..1 Product` — theme is a many-to-many via `event_themes`.
- `Event *..1 Business (venue)` — optional; required when a venue booking is requested.
- `Event 1..* EventParticipant 0..* ProposalRound` — every counter-proposal is a round.
- `Event 0..1 RPSGame` — only for Date Events with scheme `RPS_CHALLENGE`.
- `Gift *..1 Product`, `Gift 0..1 Transaction`.
- `User *..* Plan` via `user_subscriptions`; effective entitlements = union of active plans + add-ons.

## 6. Entitlement Resolution Pipeline

Every gated action runs through one resolver (`PLAN-2`, universal design rule):

```ts
async function can(ctx: Ctx, key: FeatureKey): Promise<Decision> {
  if (!flags.isOn(key, ctx))                   return deny('flag');        // feature flag + % rollout + targeting
  if (!geo.eligible(key, ctx.country, ctx.city)) return deny('geo');       // regional availability
  if (!mode.eligible(key, ctx))                return deny('mode');        // Date Mode on? category venue-capable?
  const ent = await entitlements.resolve(ctx.userId, key);                 // cached in Redis, invalidated on plan change
  if (!ent.granted)                            return deny('plan', ent.upgradePath);
  if (!rbac.allows(ctx.roles, key))            return deny('role');
  if (!(await quotas.consume(ctx.userId, key, ent.limit))) return deny('quota', ent.resetsAt);
  return allow(ent);
}
```

- Implemented as a NestJS guard (`@Requires('event.create.date')`) on controllers and as a client SDK call that returns the same `Decision` for UI gating (show upgrade prompt vs hide).
- Feature keys are namespaced: `event.create.meetup`, `event.create.date`, `rps.challenge`, `gift.send`, `dating.likes.unlimited`, `filters.advanced`, `venue.book`, `masonry.featured.buy`.
- Quotas live in Redis with a weekly/daily reset scheduler; the durable copy in `quotas` is reconciled nightly.
- **The dashboard's sections follow step 3 (TASK-242, PRD §12 q1349).** With `dashboard_category_sections` on, the business dashboard asks `GET /me/can?businessId=` for the five `TAX-4` keys and draws no section whose key is refused with `mode` (the listing's categories) or `flag` (the capability is off; q1349 revision): Reservations and Menus (`reservations`), AI Receptionist (`receptionist`), Portfolio (`portfolio`), Quotes (`raq`), Venue and Bookings (`venue.book`). A plan refusal keeps the section, and so does a failed read (every key answered as the SDK's `UNREACHABLE`, which is also `flag`). Presentation only; each route still runs the pipeline.
- **The plan holder (TASK-198b, ADR-176; PRD §12 q543, q868, q1306).** Steps 4 (plan) and 6 (quota) read the plans of the **plan holder**, not always the caller. On a request about a business, the business subject guard (`@WithBusinessCategoryContext()`, which already writes `categoryIds`) also writes `planHolder = { userId: businesses.owner_user_id }`; organizations do the same from `organizations.owner_user_id`. For a key whose audience includes `business`, steps 4 and 6 resolve `(owner, 'business')`, so the business default plan applies and the upgrade path is a business plan. An ownerless listing is refused at `plan`. Steps 1–3 and **step 5 (role) stay the caller's**. Who may act for a business is `RolesGuard`'s scoped check, which `RequiresGuard` runs before the pipeline whenever the holder applies, whatever the decorator order; `plan-holder-sweep.e2e.test.ts` holds every such route to a scoped permission. `GET /me/can?businessId=` answers a key from the business only for a caller holding that key's route permission there (`BUSINESS_KEY_PERMISSIONS`). This is the answer the services already give (`RestaurantCapabilities.allows` and its siblings ask the owner with audience `business`). `users.user_type` is never promoted. It ships behind the `business_plan_holder` flag, default off. No migration. **Groups and networks (TASK-217, ADR-177).** The holder carries an audience: `business` for a listing or an organization, `organizer` for a group (`@WithGroupContext()`, `groups.primary_organizer_id`) or a network (`@WithNetworkContext()`, `networks.owner_user_id`, q917). The holder answers only a key whose catalogue audience includes its own, and each audience has its own switch: `organizer_plan_holder`, default off, separate from `business_plan_holder`. `GET /me/can` also takes `groupId` or `networkId` (`GROUP_KEY_PERMISSIONS`, `NETWORK_KEY_PERMISSIONS`), at most one subject per request. Event-scoped gates stay the caller's (TASK-217b, not filed: it waits on the owner's pricing answers).
- **A brand's storefront (P107a, ADR-011).** Behind `white_label`, a request runs in its brand's ambient scope (`common/brand-scope.ts`), so step 1 answers for that brand — a flag targeted `brands` or listed in the brand's `brand.disabled_features` — and every `ConfigStore` read resolves `brand:<slug>` first. The brand is a storefront, never a credential; no step branches on a brand's name. **P107b (ADR-170):** a session is valid only on its account's home brand (`sessionBrandAllowed`, asked by `SessionService.open`/`rotate` and `JwtAuthGuard`), so a signed-in person's request is always their own storefront's and a header cannot change what they are offered or charged.

## 7. Masonry Feed Design (`HOME-*`)

**Ranking formula** (weights in `config`):
```
score = w_featured·featured + w_fresh·recency + w_geo·proximity + w_quality·image_quality + w_engagement·(likes+wishlists+events)
```
1. A per-region daily seed (`masonry_seed:{region}:{date}`) drives a deterministic shuffle so pagination is stable for a user within a day.
2. Featured products are interleaved at the admin-configured `masonry_featured_ratio` (e.g., 1 in 6), never adjacent from the same business.
3. Cursor pagination: `cursor = base64(seed, lastScore, lastProductId)`.
4. Card actions POST to `/products/:id/actions` with `{type: like|wishlist|rate|gift|create_event}`; writes go to Cassandra `product_action_log` and aggregate counters in Postgres via a debounced job. **Like, Wishlist and Rate are the viewer's state (TASK-181, PRD §12 q1292):** `PUT|DELETE /products/:id/like` (a Postgres `product_likes` row per person per product), `PUT|DELETE /products/:id/wishlist` (the default Wishlist, through `CONTENT_QUICK_ACTIONS`) and `PUT /products/:id/rating {rating}` (an upsert of the caller's review; the scale is `review.rating_scale_max`, checked server-side). Each is idempotent in its side effects: `product.likes_per_user_per_day` is spent, and a log row written, only by a change — the like's insert, charge and log share one transaction, and taking a like or a save back logs `unlike` / `unwishlist`, which the roll-up skips. `GET /products/viewer-state?ids=…` (at most `MAX_PAGE_SIZE` ids, one call per feed page) answers `{productId, liked, wished, myRating}` per id and the `ratingScaleMax`; `GET /products/:id` adds `likeCount` and `wishlistCount` (people: the like rows, the distinct owners of a Wishlist holding it), `ratingScaleMax`, and — signed in only — `liked`, `wished`, `myRating`. `product_stats` stays the `HOME-6` tap totals. The `POST …/actions` route keeps working for `v0.7.6` clients: its `like` and `wishlist` are the idempotent add.
5. `create_event` returns a pre-filled draft: `POST /events/drafts { fromProductId, type }` → server seeds `event_themes` and returns the draft ID; client navigates to the event form.
6. **The product page (`HOME-8`, TASK-132).** A card — the whole card, its title being a stretched link — and a product search result open `/products/:id` on the web (the phone's `products/[productId]` screen already existed). The page is a Server Component over public reads: `GET /products/:id`, `GET /businesses/:id` (the shop's name and slug), the media ladder, `GET /reviews/product/:id` + `/summary`, `GET /products/:id/comments`; its card actions are the masonry's own Server Actions (`recordProductAction`, `createEventDraft`, the gift checkout). It counts one `product.view` per visit. A sponsored unit's `?jeiger_unit=` stays on its link to the listing. **The event entries are one Create Event menu (TASK-180, PRD §12 q1290):** the card's meatball holds a Radix `DropdownMenu.Sub` and the page a `CreateEventMenu` button, each opening Create Meetup Event (`create-meetup-event`) and Set Up a Date (`create-date-event`) with its own `ProductCardAvailability` gate and Upgrade mark; absent when both children are `hide`. The phone's card sheet and product screen draw a Create Event row that expands to the same two. **The phone's page since TASK-304 (PRD §12 q1507)** is one `MasonryFeed` whose header is the product: `PhotoHero` (`lib/product-photos.ts` picks each photo's rung by device pixels), the action row, the dropdown and the related rows. `lib/use-related-products.ts` reads `GET /feed/masonry` for the product's category, then the whole feed, and `GET /products/search?businessId=` for the business's own; `CommentsSheet` reads the `HOME-9` routes. `lib/masonry.ts` owns the phone's column and gutter rule, `lib/appearance.ts` the remembered theme (`app.config.ts` is `automatic`, or the OS setting never reaches the app), and `ScreenHeader` draws `BackButton` itself.
7. **Product comments (`HOME-9`, TASK-132).** `GET|POST /products/:productId/comments` (the page carries `open`, `canComment` and `maxLength` beside the items), `GET /product-comments/:id/replies`, `PATCH|DELETE /product-comments/:id`, `PUT|DELETE …/like`, `POST …/report`, `POST …/remove`. The event comment's model: tombstones while replies hang off, counts recomputed in the write's transaction, blocks hidden both ways, the flag asked in the service.

## 8. Event and Cost-Share State Machines (`EVT-*`, `CS-*`)

### 8.1 Event state
```
Draft ──submit──▶ Sent ──first accept──▶ PartiallyAccepted ──all accepted / RPS resolved──▶ Confirmed
  │                 │                          │                                              │
  │                 ├─ all reject ────────────▶ Cancelled ◀── organizer cancel ───────────────┘
  │                 └─ invite_expiry_hours ───▶ Expired
  └─ delete ──▶ (removed)
```

### 8.2 Participant / proposal state
```
Invited ──approve──▶ Accepted
   │──reject───────▶ Rejected
   └──counter──────▶ CounterProposed ──organizer approve──▶ Accepted (event terms updated)
                                     └─organizer reject──▶ Invited (new round, round_no++)  until max_rounds → Rejected
```

### 8.3 Apportionment engine
```ts
function apportion(scheme, participants, estimatedCost) {
  switch (scheme.code) {
    case 'ORGANIZER_ALL': return participants.map(p => ({...p, share_pct: p.isOrganizer ? 100 : 0}));
    case 'EQUAL':         const n = participants.length; return participants.map(p => ({...p, share_pct: round(100/n, stepFor(n))}));
    case 'CUSTOM':        assert(sum(participants.map(p=>p.share_pct)) === 100 && all(pct % 10 === 0)); return participants;
    case 'FIFTY_FIFTY':   assert(participants.length === 2); return participants.map(p => ({...p, share_pct: 50}));
    case 'RPS_CHALLENGE': return participants.map(p => ({...p, share_pct: null})); // bound after game result
  }
}
```
Validation errors are returned as structured field errors so the form can highlight rows. **Save and send differ on the party count (TASK-143, PRD §12 q1237):** saving the terms calls `apportion({ …, requireParties: false })`, which lets `ORGANIZER_ALL` and `EQUAL` through with fewer than two parties (the organizer alone holds 100%); the live Draft table does the same and leaves the count to the Send checklist ("Add someone to invite."); Send calls it with `requireParties: true`, so a cost share is never *sent* to fewer than two people. `event_cost_shares.planned_headcount` (nullable, 2..`event.max_participants`) is a planning figure for the per-person estimate (`perPersonEstimate` in `@jeiger/contracts`: `equalSplit` + `allocateMinor`, the organizer's row taking the remainder) and is never billed. Estimated cost = `venue_pricing(event) + Σ product.price × qty + other_costs` (TASK-230, PRD §12 q1343): `qty` is `event_themes.quantity` (1–999, default 1) and `other_costs` is `event_cost_shares.other_cost_minor`, what the organizer expects beyond the venue and the products; `estimateTotalMinor` in `@jeiger/contracts` is the one formula the API, the web and the phone use, and the forms draw each scheme’s shares live with `previewSharePcts` + `allocateMinor`. An organizer override saved before TASK-230 still replaces the whole total until the next cost-share save clears it; the computed value is stored alongside for analytics.

### 8.4 Invitation form (`CS-5`)
- On submit, for each participant: generate `invite_token` (random 256-bit), store SHA-256 hash, sign a URL `https://jeiger.com/i/{eventId}?t={token}` with expiry = `event.invite_expiry_hours`.
- The public form route renders event summary, product pictures (Date Events), apportionment table and the three actions; for logged-in app users the same form appears in-app and the token is bypassed via session.
- Each response emits `event.participant.responded` → organizer notification; counter-proposals create a `proposal_rounds` row.
- When the counter-proposal changes venue, the system optionally issues a new venue availability request (open question in PRD; default off via config `event.counter.auto_reverify_venue`).

### 8.5 Venue booking
`event.confirmed` (or `event.sent` if config `venue.request_on_send=true`) → `venue_bookings` row → routed into the business inbox as a "Venue request" thread with Accept / Decline / Propose time actions. Acceptance blocks capacity for the slot; Restaurant Suite integration can later map this to tables/rooms.

### 8.5a Venue types and an event's venue set-up (`TAX-5`, `BIZ-8`, `EVT-21`; TASK-240, ADR-179)
`venue_types(id, key UNIQUE, kind sport|hospitality, name, description, unit_noun, status, position,
category_ids uuid[], facility_fields jsonb, event_fields jsonb)` is the administrator's registry
(`/admin/venue-types`, `permission.taxonomy.*`; public `GET /taxonomy/venue-types`). A type is open to a
business under one of its categories or beneath one (`venueTypeOpenTo`; no category = every venue).
`business_venue_types(business_id, venue_type_id, units 1–999, details)` is what a venue offers
(`GET|PUT /businesses/:id/venue-types`, `permission.business.edit` + `venue.book`, replaced whole under the
business's advisory lock, audited `business.venue_types.set`). `event_venue_setups(event_id PK, venue_type_id,
details)` is how one event uses it (`GET|PUT /events/:id/venue-setup`): the type must be one the venue offers,
or any active type for an address; answers are checked by `venueDetailsProblems` against the type's
`event_fields`; a set-up the venue no longer offers reads as none. `GET /businesses/venues?venueTypeId=`
filters after the query and each result carries `venueTypes`. `EVENT_BOOKINGS.factsFor` adds `venueSetup`,
printed on the venue request. TASK-251 (q1479, `EVT-23`): `event_occasions(event_id PK, occasion party|game,
details jsonb)` holds a Host a Party / Get a Friendly Game Going Meetup's details (`GET|PUT /events/:id/occasion`,
`EventOccasionWriteSchema`, organizer and co-hosts, draft or published Meetups only); the masonry card carries
`venueKind` from `event.occasion_category_kinds` over the business's categories and ancestors plus its offered
venue types (`VenueKindService`, shared with `GET /products/:id`). TASK-251b: `EventParticipantService.add` refuses
more invitees than `occasionInviteLimit` (most guests/players − 1) under the participant lock, and
`OccasionCallOffProcessor` (queue `event-occasion-call-off`, `event.occasion_call_off_cron`) cancels a game inside
its `autoCancelHours` window with too few Accepted players (`gameCallOffDue`) through
`EventService.cancelOnOrganizersRule`. Publishing a Meetup or Date Event (Send) refuses fewer than

TASK-258–TASK-263 (q1486, `EVT-24`): the four Create Event entries keep one event engine (`events` +
`event_participants`; Party and Game remain `meetup`), but each has its own create route and first screen
(`/events/new?kind=meetup|date|party|game`), and the edit/event pages read the kind to label themselves and
drop sections that do not apply. A party's enforced settings live in `event_rsvp_settings` and `event_guests`
(capacity, waitlist, plus-ones, approval, Maybe, RSVP close) through the Meetup guest pipeline (flag `meetup_rsvp`),
with `event_occasions.details` keeping only what is shown (dress code, bring list, theme). A game stays in
`event_occasions.details` — never a jsonb→table migration (TASK-100d: the release before parses those rows
strictly), so new fields (`competitive`, racket formats and scoring, a `bowling` family, casual golf games) ship
optional one release ahead of the forms that write them. Its court, lane or tee time is the event's own booking,
reached by `event_id` through `EVENT_BOOKINGS` (`venue_bookings_active_event_key` allows one active booking per
event). Results are `event_game_results(id, event_id, round, sides jsonb, score jsonb, entered_by, confirmed_by,
confirmed_at)`, append-only; only a confirmed result of a `competitive` game feeds `tournament_ratings`, through a
new record path in the tournament module (`tournament_rating_matches.game_result_id`, TASK-262b). Visibility is
`event_visibility(event_id PK, public|unlisted|private)`, a missing row reading public (TASK-258b).

### 8.5b Courts, holds, the facility payment, tiers, places and verified reviews (`RST-5`, `EVT-22`, `BIZ-9`, `BIZ-10`, `REV-4`; TASK-241a–g, ADR-180)
- **Units over spaces (241a/b).** `venue_spaces(id, business_id, name, cells 1–64)` and `venue_units(id, business_id,
  venue_type_id, space_id, label, cells smallint[], status active|retired)`; saving an offer with `units = N` and no
  layout creates N one-cell spaces. A booking holds units through `venue_booking_units(booking_id, unit_id)` and
  one `venue_cell_holds(space_id, cell, cell_key int8range, slot tstzrange, booking_id, expires_at)` row per cell,
  under `EXCLUDE USING gist (cell_key WITH &&, slot WITH &&)` — `cell_key` is the point range of
  `venue_spaces.cell_base * 64 + cell`, so no extension is needed; `23P01` is `unit_taken`. The
  calendar and the refusal share the contracts function `freeVenueUnits`. Lock order: venue advisory lock, then row.
- **Instant booking (241c).** `business_venue_types.instant_book`, `min_notice_hours`; statuses gain `held` and
  `expired` (held → accepted | expired | cancelled). `POST /events/:id/venue-hold` writes a `held` booking with
  `hold_expires_at = now + venue.hold_minutes` and expiring cell holds; a lapsed hold is deleted under the venue lock
  before any insert and reads as expired. Send (or payment, 241d) confirms it; the venue sees a confirmed booking.
- **Facility payment (241d).** `business_venue_types.unit_price_minor`, `cancel_cutoff_hours`;
  `venue_booking_payments` (one per booking) through `LEDGER` (`venue_booking`), `STRIPE_GATEWAY`, `FEE_ENGINE`
  (`commission_venue_booking`) and `PAYOUT_ACCOUNTS`, the TASK-086b arrangement. Send refuses `facility_payment_due`.
  `VENUE_BOOKING_FACTS.bookingFor` reports `prepaid`, and the settlement then pays the organizer (TASK-222 path).
- **Tiers and places (241e/f).** `venueTier()` (contracts) from `owner_user_id`, `verified_at`, `license_verified_at`;
  `business_venue_modes(business_id, mode bookable|location_only)` (its own table); a location-only or (tiers on)
  unclaimed listing is a place: `isEligibleVenue` says no, so the event keeps it as `venue_business_id` and no
  request, hold or payment is made. Search results carry `tier` and `bookable: false`.
- **Verified reviews (241g).** `review_verified_bookings(review_id, booking_id)`, decided on every write through
  `ReviewVerificationRegistry` (content), which the restaurant registers into (organizer via `EVENT_BOOKINGS`,
  attendee via `EventAttendanceRegistry`); `review.business_verified_only` refuses unverified business reviews.
`event.min_theme_products` Theme products. Writes are gated by the flag `venue_types`.

### 8.5c Golf courses and bowling centers (`RST-6`, `RST-7`; TASK-243a–i, ADR-181)
- **Types (243a).** `venue_types` rows `golf-course` (unit noun tee time) and `bowling-center` (lane) from
  `VENUE_TYPE_SEED_GOLF_BOWLING`, under categories `sports-recreation/golf-courses` and `/bowling-alleys`.
- **Lane rules (243b).** `business_venue_types.turnaround_minutes` (0–240, default 0), `max_per_unit` (null | 1–100),
  `adjacency` (`none` | `preferred` | `required`, default `none`). Cell holds are written for
  `venueHoldSlot(slot, turnaround)` = `[start, end + turnaround)`; units needed = `venueUnitsNeeded(asked, party,
  max_per_unit)`; `pickVenueUnits(…, { adjacency })` takes one contiguous run of cells in one space when asked.
  The hold (`VenueHoldService`), the acceptance (`VenueBookingService.assignUnits`) and the unit choices read
  the offer through `VenueOffersService.laneRules`.
- **Tee sheets (243c).** `venue_tee_sheets` per golf offer (minutes after local midnight for the first and last
  tee, interval, weekdays, players per tee time, smallest booking, pairing `open` | `exclusive_option` |
  `exclusive_only`, rounds with a price per player) and dated `venue_tee_blocks`; tee times are derived by
  `teeTimesOn` in the listing's zone (a spring-forward wall time is skipped, a block closes its span).
  `venue_tee_places` (booking_id, tee_time, places, exclusive, holes, expires_at) live and die with the booking:
  `VenueBookingStore` frees, keeps and expires them beside the cell holds, and a row counts while its booking
  stands and its hold has not lapsed. `teeBookingFit` is the one rule: a whole tee time needs it empty and only
  where the pairing offers it, a shared one needs no whole booking and enough places. The hold
  (`VenueHoldService`), the acceptance of a golf request at a tee time and the public
  `GET /businesses/:id/tee-times` read it through `VenueTeeService`, under the venue advisory lock for writes;
  the court payment is places × the round's price (`basis: player`). Owner screen: Venue ▸ Tee sheet
  (`/businesses/:id/tee-sheets/:venueTypeId`). Flag `venue_tee_sheets` (off: golf takes requests only).
- **Golf routes and the turn (243j).** `venue_tee_sheets.turn_min` (null, or 60–300): minutes from the first tee to
  the tenth. Set, every derived tee time has two starts, hole 1 (`front`) and hole 10 (`back`), each with
  `players_per_tee_time` places. `venue_tee_places` gains `start_nine` (`VENUE_TEE_NINES`, default `front`) and
  `turn_time`: an 18-hole round from hole 1 records the back-nine tee time it reaches, `teeTurnTime` = start +
  ⌈turn ÷ interval⌉ × interval, and holds the same places there. `teeHoldingsAt(rows, instant, nine)` counts the rounds
  starting on that nine plus, on the back nine, the rounds turning there; `teeRouteFit` applies `teeBookingFit` at the
  start and again at the turn (same places, same whole-or-shared answer) and refuses `route_not_offered` for a
  back-nine start on a course with no turn or for 18 holes from hole 10 (crossover, TASK-243k). The capacity read
  takes rows starting **or** turning in the window. A hold takes `nine: 'back'` (`POST /events/:id/venue-hold`); tee
  times answer `freeBack`, the sheet and hold options `turnMin`, and a held round `nine`/`turnTime`. An acceptance
  starts on hole 1. A course with no turn reads and writes exactly as 243c.
- **Crossover (243k).** `venue_tee_sheets.crossover` (default false; CHECK: only with `turn_min`): 18-hole rounds
  start on hole 10 too. Such a round is a `venue_tee_places` row with `start_nine = 'back'` and a `turn_time` on the
  front nine — no new column: a turn is always on the other nine (`teeOtherNine`), so `teeHoldingsAt` counts a row at
  its turn on the nine it did not start on, and `teeRouteFit` checks the turn there. Without the switch an 18-hole
  hole-10 start is `route_not_offered`. The sheet, tee times and hold options carry `crossover`.
- **Shotgun starts (243l).** `venue_booking_quotes.shotgun` (jsonb, `VenueQuoteShotgunSchema`: `holes` 9 | 18,
  `starts` of `{hole 1–18, groups 1–3}`, each hole once). Sending one needs the event's golf offer to have a sheet
  with a turn (`teeShotgunWindow`: start → start + turn × holes/9). Accepting writes a `venue_tee_blocks` row
  (`reason = 'shotgun'`, `booking_id`, partial unique index → once per booking) **before** the venue's own accept;
  a refused accept deletes it and reopens the quote. Every block closes the tee times inside it, so nothing else
  is sold there. A cancelled outing's block is not removed automatically; the course removes it on the tee sheet.
- **League billing (243m, q1351).** `venue_leagues` (one not cancelled per `series_id`; `weeks`,
  `charge_lead_hours`, `retry_hours` fixed at start) and `venue_league_weeks` (`UNIQUE (league_id, week_no)`, the
  week's `event_id`, `booking_id` once booked or `booking_refusal`, `charge_at`, `attempts`, `next_attempt_at`,
  `attempt_transaction_id`). A league is a weekly `COUNT` series (`venueLeagueWeeksOf`) at an instant, priced
  offer, started by its organizer with a saved card (`POST /events/:id/venue-league`). Each week is booked by the
  instant hold and confirmed at once; its facility payment opens due at `charge_at`
  (`VenueLeagueStore.chargeAtFor`) and the restaurant sweep charges it off-session
  (`VENUE_BOOKING_BILLING.chargeSaved`, key `venue-league-week:<week>:<attempts>`), then at each
  `retry_hours` offset from `charge_at`; spent, the week is unpaid and stands — the payment sweep's "withdraw
  unpaid" pass skips any booking that is a league week. Every claim on a week is one conditional `UPDATE` leasing
  `next_attempt_at`, so `api-core`'s start and `api-worker`'s sweep never book or charge one week twice. The sweep
  also writes weeks the series materialises later and ends a league whose weeks have all started with nothing
  left to try. Cancelling (`…/venue-league/cancel`) stops every attempt and withdraws the bookings of the weeks
  not yet started; the payment listener voids what was due and refunds a paid week only before the cut-off.
  Materialising a series copies the source's `event_venue_setups` row to each new occurrence (after commit,
  never fatal). Flag `venue_leagues`.
- **Session extensions (243o, q1430, q1431).** `venue_booking_extensions` (booking, `minutes` 1–240,
  `previous_end`, `new_end` = previous + minutes by CHECK, `by_party` organizer | venue, `payment` added | owed |
  none with `amount_minor`/`currency` exactly when not none). `VenueBookingExtensionService.extend`: venue lock →
  booking `FOR UPDATE` (accepted, of an event, not ended, no tee places) → `deleteLapsedHolds` →
  `extendCells` (`UPDATE venue_cell_holds SET slot = tstzrange(lower, upper + N min)`, 23P01 → `unit_taken`;
  zero rows → `no_units`) → extras `fitsLonger` over `[end, end + N)` → `slot_end` → the facility payment
  `extendIn` (row `FOR UPDATE`; `slot_end` follows until paid out; due with no transaction: amount, length and
  fee recomputed; paid or in flight: owed) → the extension row, then `venue.booking.updated`. Routes:
  `GET|POST /events/:id/venue-booking/extensions` (organizer), `GET|POST
  /businesses/:id/venue-bookings/:bookingId/extensions` (`permission.reservation.manage`). `reconcile` keeps a
  booking whose end is past its event's by no more than its extended minutes. Flag `venue_session_extensions`.
- **Dynamic pricing (243p, q1465–q1469).** `venue_offer_pricing` (PK business + type; `rates` jsonb of
  `VenueRateSchema` — ISO days, local `from`/`to`, `priceMinor` per unit-hour; `demand_tiers` jsonb or NULL),
  `venue_booking_prices` (PK booking, cascade; units, `duration_min`, `base_price_minor`, `amount_minor`,
  `multiplier_bp`, `occupancy_bp`, `demand`, `segments`, currency). One rule, `venueSlotPrice` (contracts:
  per-minute rate in the listing's zone, offset re-read each UTC quarter-hour, Σ × units × bp ÷ 600 000 rounded
  half up in BigInt). `VenuePricingService` (business; `termsFor` = flag + offer price + currency + zone + rates +
  tiers + config clamp `venue.demand_multiplier_floor_bp`/`_max_bp`) → `VenueBookingPriceService` (restaurant:
  `price` reads occupancy = active units − `freeVenueUnits` over the live cell holds, `copy` ON CONFLICT DO
  NOTHING). The hold copies inside its transaction after `pickVenueUnits`, before `holdUnits`; `decide` copies
  after `assignUnits`; the facility payment's `basePrice` reads the copy (or copies now with no demand) and the
  view says `basis: dynamic` + `price`; `GET …/venue-hold` carries `price` (quote, or the copy `locked`), the
  calendar entries their copy. Routes `GET|PUT /businesses/:id/venue-pricing/:venueTypeId`
  (`permission.business.edit`, flag asked in the service). Flag `venue_dynamic_pricing`.
- **The lane waitlist (243n, q1460–q1464).** `venue_waitlist_entries` (event, venue, venue type, slot,
  `units_requested`, `status` waiting | offered | claimed | lapsed | left | closed, `joined_at`,
  `offered_booking_id` → `venue_bookings` set null, `offered_at`, `offer_expires_at` exactly while offered,
  `ended_at` exactly once out of the line; one live entry per event by partial unique index).
  `VenueWaitlistService`: **join** (organizer; flag; the hold's own `options` refusal must be `unit_taken`;
  under the venue lock a lane free now is `available`), **leave** (an offer's hold `cancelled`, cells freed,
  then a pass), **claim** (venue lock → the offer's booking `FOR UPDATE`; still `held` and inside its window:
  `hold_expires_at` and its cells' `expires_at` move to max(deadline, now + `venue.hold_minutes`), entry
  `claimed`; then `venue.booking.updated` and the facility payment opens), and the **pass** (event facts and
  lane rules read before the lock → venue lock → `deleteLapsedHolds` → each offer settled from its booking by
  `venueWaitlistOfferOutcome` (lapsed: booking `expired`) → waiting entries no longer asking for their slot
  `closed` → `venueWaitlistOffers` over the live cell holds → per offer `insertHold` + `holdUnits` for
  `venue.waitlist_claim_minutes` + entry `offered`; after commit `venue.booking.updated`, the notice
  `events.venue_waitlist_offer` and the `venue-waitlist-offer-expiry` job). `VenueWaitlistListener` on
  `venue.booking.updated` enqueues `venue-waitlist-pass` (cancelled/declined/expired now, held at its
  deadline); the restaurant sweep passes every venue with a line. Routes: `GET|POST|DELETE
  /events/:id/venue-waitlist`, `POST /events/:id/venue-waitlist/claim`. Flag `venue_waitlist`.
- **Priced extras (243d).** `venue_extras` per offer (name, charge `per_item` | `per_person` with
  `persons_per_item`, price in the venue's pricing currency, `stock` or null for uncounted, active, position);
  `PUT /businesses/:id/venue-extras/:venueTypeId` replaces the list (Venue ▸ Extras). An instant hold's
  `extras: [{ extraId, quantity }]` writes `venue_booking_extras` (booking_id, extra_id, terms copied: name, charge,
  unit price, quantity, items = quantity or ⌈people ÷ persons_per_item⌉) under the venue advisory lock; a line is in
  use while its booking stands (`accepted`, or `held` before its deadline) over `[slot_start, slot_end)`, and one
  more fits when stock − `venueExtraPeakUse` over the slot ≥ items — else the hold refuses `extra_unavailable`.
  The facility payment adds the lines to what is owed (`lines` on the view); extras beside an unpriced court
  still open a payment in the venue's currency. Requests (`RST-4`) take no extras yet. Flag `venue_extras`.
- **Quotes (243e).** `venue_booking_quotes` per request (lines jsonb `{label, quantity, unitPriceMinor, startsAt,
  endsAt}`, currency = the venue's pricing currency, total, deposit, deposit/balance/final-headcount dates,
  cancellation jsonb `{daysBefore, refundPercent}`, expires_at, note, status `sent` → `accepted` | `declined` |
  `withdrawn`; one `sent`/`accepted` per booking by partial unique index). The venue quotes a `requested` booking
  (`POST /businesses/:id/venue-bookings/:bookingId/quote`, `permission.reservation.manage` + `venue.book`); a new quote
  withdraws the last. The organizer (`/events/:id/venue-quote`, `accept` / `decline`) accepting a standing, unexpired
  quote marks it accepted and runs the venue's own `decide('accept')` (capacity, courts, lanes as ever; refused → the
  quote is `sent` again); the facility payment then asks `venueQuoteDue` (the deposit, else the whole), due at the
  deposit date or `venue.payment_due_hours`, `basis: quote`. An organizer's cancellation of a paid quoted booking
  refunds `venueQuoteRefundPercent` of it (the step with the most days still that far out; no schedule: all). A golf
  party larger than `players_per_tee_time` is refused an instant hold (`outing`) and requested as one booking, which
  the acceptance never splits (`teePlanFor` takes no places for it). The balance is shown, not collected (one
  payment per booking). Flag `venue_quotes`.
- **Rain checks and lost time (243f).** `venue_rain_checks` (business, the booking issued for, holder = that event's
  organizer, kind `rain_check` | `lost_time`, reason `closure` | `weather` | `interrupted_round` | `lane_fault` |
  `other`, unit `value` (with currency) | `places` | `minutes` (lost time only), amount, restrictions, expires_at,
  issued_by; `UNIQUE (booking_id, kind)`) and `venue_rain_check_redemptions` (the booking it was spent on, amount,
  redeemed_by) — what is left is the amount less their sum. Staff (`permission.reservation.manage`) issue one by hand
  (`POST /businesses/:id/venue-bookings/:bookingId/rain-check`) or for a closure (`POST …/venue-rain-checks/closure`:
  every booking `accepted` or `held` before its deadline overlapping the window gets what it paid the venue, else its
  tee places or party; a re-run issues nothing twice), and redeem one (`POST …/venue-rain-checks/:id/redeem`) under the
  check's row lock: `venueRainCheckRefusal` admits only a later standing booking of the same organizer at the same
  venue, within what is left, before expiry. Never cash: no route pays one out, a refunded booking is issued none, and
  a check whose booking is refunded later reads `void`. Redeeming records the credit; the later booking's facility
  payment is not reduced (the venue settles it, as at the counter). The organizer reads theirs at the event's venue
  (`GET /events/:id/venue-rain-checks`). Erasure deletes the holder's checks. Flag `venue_rain_checks`.
- **External booking mode (243g, `BIZ-10`).** An offer (`business_venue_types`) gains `external_booking_url` (the
  venue's own booking page, vetted by `vetVenueBookingUrl`: `https:` to a host name, never an address, a local name,
  credentials before the host, a space or a control character, ≤ 500 characters) and `integration_unavailable`. With
  a page set, the hold answers `external` with the page (`GET /events/:id/venue-hold`'s `externalBookingUrl`) and
  refuses a hold whether or not instant booking is open, and the trigger sends no request — so nothing is held,
  requested or charged, and the event keeps the venue as its place (the organizer books on the venue's site). An offer
  with a page takes no instant booking (the write refuses the pair). The outage mark withdraws instant booking — the
  hold reads the offer as not instant, so the organizer's booking becomes a request — until the venue clears it, which
  brings instant booking back unchanged. Both fields only behind flag `venue_external_booking`: off, the write refuses
  them and the reads ignore them.
- **Sport review criteria (243h, `REV-4`).** `review_criteria_ratings(review_id → reviews ON DELETE CASCADE, criterion CHECK
  `REVIEW_CRITERIA`, rating 1–10; PK (review_id, criterion))`. Which criteria a writer may rate is
  `ReviewVerificationSource.criteriaFor` (restaurant): the writer's bookings at the venue inside
  `review.verified_window_days` — organized (`EVENT_BOOKINGS`) or attended (`EventAttendanceRegistry`) — played first
  (`accepted`, ended), else `cancelled`; the sport is the event set-up's venue type key, and `reviewCriteriaFor(key, played)`
  answers the golf or bowling set, or only `SERVICE_REVIEW_CRITERIA` (staff, booking accuracy) for a cancelled booking.
  `GET /reviews/:entityType/:entityId/criteria` answers `{ criteria, played }` (empty off a business or with the flag off);
  `POST /reviews/:entityType/:entityId` takes `criteria: [{ key, rating }]` — sent: replaced (an empty list clears); left out:
  kept — refused (`invalid`) by `reviewCriteriaRefusal` for a key not opened or repeated, or above `review.rating_scale_max`.
  Reviews carry `criteria` while the flag is on; the export carries them; erasure cascades. Organizer (event/group) reviews
  never take criteria. Flag `reviews_sport_criteria` (off: a write with criteria is refused, reads omit the field).

### 8.5d Availability calendar and the manual QR rail (`EVT-25`, `EVT-26`, `BIZ-11`; TASK-279–TASK-283)
- **Court details (279).** A data migration appends facility fields to the seeded court types where an
  administrator has not already added the key: `surface`, `court_rules` (note) and `max_players_per_court`.
  `business_venue_types.cancellation_policy` (`VENUE_CANCELLATION_POLICIES`: `cutoff` | `final_resale`,
  default `cutoff` for every existing row; the Venue page proposes `final_resale` for a new sport offer).
  `venueFacilityRefundable` takes the policy: `final_resale` refunds an organizer's withdrawal never, a
  venue-side decline always.
- **Availability (280).** `GET /businesses/:businessId/venue-availability?venueTypeId&from&days&durationMin&units`
  (`@Public()`, like the tee times; 404 for a type not offered, a `places` type or a listing with no zone).
  One pure contracts rule, `venueAvailabilityDays`, over the venue's schedule (its `BIZ-4` availability with
  blackout dates as closed days, else its opening hours), the type's active units, the live cell holds of the
  whole window read once (`VenueBookingStore.cellHolds`), the turnaround (`venueHoldSlot`), the units needed
  (`venueUnitsNeeded`), notice, the booking window and `now`: candidate starts every
  `venue.calendar_slot_minutes` from each opening window while start + duration fits; a start is free when
  `freeVenueUnits` leaves at least the units needed. A day is `closed` (no window), `unavailable` (every start
  past, inside the notice or beyond the window), `full`, `limited` (fewer than half its bookable starts free)
  or `open`. `days` ≤ `venue.calendar_max_days` (42); slots are returned with each day only when `days` ≤ 7.
- **Calendar (281).** The Game form's When section (`occasion-form.tsx`) reads the venue's offer of the
  game's venue type by key (`venueTypeKeyOfSport`, the route's `venueTypeKey`) through the BFF
  `/api/venues/:businessId/availability`, and draws six weeks of day states and a chosen day's units × start
  times; a free cell writes the date and time (in the form's zone) into the boxes, and the edit page's hold
  then takes the venue's first free units for that start (the chosen unit is not carried yet). Without the
  flag, an offer, a zone or stated hours, the plain date and time inputs remain.
- **Manual QR rail (282).** `venue_payment_profiles` (business_id PK, `qr_media_id`, `account_name`,
  `wallet` ∈ `VENUE_PAYMENT_WALLETS`, `instructions`, `active`). `venue_booking_payments` gains `rail`
  (`VENUE_PAYMENT_RAILS`: `card` | `manual_qr`, default `card`), `proof_reference` (unique, case-folded, among
  manual rows), `proof_amount_minor`, `proof_media_id`, `proof_submitted_at`, `confirm_by`,
  `proof_decided_at`, `proof_decided_by`, `proof_outcome` (`received` | `not_received`). `openFor` picks the
  rail: `manual_qr` when `venue_manual_payment` is on, the listing's country is in
  `venue.manual_payment_countries` and its profile is active — then the fee is 0 and the hold (booking and cell
  holds) is stretched to `venue.manual_payment_minutes`. `POST /events/:id/venue-payment/proof` (organizer,
  idempotency key) records the proof under the payment's row lock, stretches the hold and the due instant to
  `confirm_by` = min(now + `venue.manual_confirm_hours`, slot start), and triggers `business.venue_payment_proof`
  to the venue's team. `GET|POST /businesses/:id/venue-bookings/:bookingId/payment` (`{ outcome }`,
  `permission.reservation.manage`) reads and decides once: received → `paid` and `confirmHold`; not received
  → the booking is cancelled (`void`). The organizer is told (`events.venue_payment_decision`). The sweep's
  overdue pass voids an unanswered manual payment with its hold and tells the organizer it lapsed; the payout
  pass takes `rail = 'card'` only. A receipt and the venue's QR are media owner type `venue_payment`
  (`VenuePaymentMediaOwnerContributor`: a payment id → its payer attaches while due, the payer and the
  venue's team look; a business id → its editors attach, any signed-in person looks), never public; views
  carry short-lived signed URLs (`MEDIA_EVIDENCE.reviewUrls`). Deleting receipts
  `venue.manual_receipt_retention_days` after the slot is TASK-282b. Nothing on this rail touches the ledger,
  Stripe or a payout.
- **Gateway (283, blocked).** PayMongo Platforms child merchants, a dynamic QR Ph per payment whose expiry is
  the hold, `payment.paid` → `settle`. Starts when the owner holds a PayMongo account and PH counsel has read
  the split arrangement against BSP Circular 1049/1198.

**The venue's desk (TASK-284–TASK-289; PRD §12 q1498, owner 2026-12-12: "do all 9").** After The Halo Hub's and OpenCourt's grids, read 2026-12-12.

- **Blocks** (`venue_blocks`, `venue_block_cells`): hours a venue keeps on its units (blocked, coaching, open play, tournament). Cells are keyed as a booking's and folded into `VenueBookingStore.cellHolds`, so every path that offers or takes units sees them; written under the venue lock after `freeVenueUnits`; triggers on both cell tables raise 23P01 when a block and a booking would share a cell (the backstop for in-place extensions). Off with `venue_availability_calendar`. The calendar names a block's kind on the court it takes, never a booking's holder.
- **The calendar** carries each free unit's price for the slot (`venueSlotPrice` while `venue_dynamic_pricing` prices the offer, else the single price × hours — a quote, the hold copies what it charges), each unit's described details, and the venue's booking window (`maxAdvanceDays`), where the month view stops. Starts past midnight sit under the evening's date below a "Next day" row. Several courts at one start make one pick; the Game form sends them to the edit page (`?units=`), where the hold panel has them ticked.
- **Court details** (`venue_unit_details`, `PUT …/venue-units/:unitId/details`): sports, indoor, VIP or regular, surface. Labels only.
- **Court rules** (`court_rules`, one per line, at most 8): a hold of an offer stating any is refused (`rules`) until the organizer agrees; the rules as agreed are copied to `venue_booking_rule_consents`.
- **Promo codes** (`venue_promo_codes`, flag `venue_promo_codes`): a percentage or an amount off the courts, per offer or all, a window and a number of uses. Applied in the hold's transaction (the code row locked, uses counted as bookings still standing), its terms copied to `venue_booking_promos`; the discount comes off the courts' amount when the payment opens (`venuePromoDiscount`), never the extras. Tee times take no code.
- **References** (`venueBookingReference`: `JB-` + the id's first eight hex digits): shown to both sides; the venue looks one up (`GET …/venue-bookings/lookup`). Not a credential.
- **Desk screen** (`/biz/:slug/board?type=`): public, no sign-in, today's units from the running hour on, refreshed each minute, with a QR to the listing; it reads only the public calendar.

### 8.6 Request a Quote (`SVC-1`; P80, ADR-088)
- **Project:** `draft` (save) → `open` (send) → `hired` → `closed`; `cancelled` from any of the three live
  states; `open` → `expired` after `services.lead_rules.projectOpenDays`, settled by whichever read or write
  reaches it first. **Lead:** `new` → `viewed` → `quoted` (revisable) → `won`/`lost`/`declined`/`cancelled`.
  Both tables are pure functions in `@jeiger/contracts`; every move locks the project, then the lead.
- **Distribution:** the consumer names businesses; each is asked `can('raq')` on its owner's business plan with
  the listing's categories and country (flag → `TAX-4` category → plan) plus its own `accepting_leads`, before
  the lock; `planLeadDistribution` decides under it, up to `maxBusinessesPerProject`. **Nearby Jobs:** an
  opted-in open project is offered to businesses within `nearbyRadiusKm` of the (rounded) work point whose
  categories meet the project's frozen `category_path`, claimed up to `maxNearbyLeadsPerProject`.
- **Inbox:** each lead is a `service_lead` thread via `BUSINESS_THREADS`; quotes, hires, broadcasts and
  cancellations write system lines. **Metrics:** `first_response_at` set once by the first quote, decline or
  business message in the thread (`message.sent`); response rate and median time recomputed from the rows
  (`services.metrics_rules`); Guaranteed standing against `services.guarantee_rules` (no default).
- **Appointments:** a provider per `appointment_mode` (`booking_url`, `jeiger`); JEIGER's slots come from the
  hours engine in the listing's zone, and a request holds its slot under a per-business advisory lock.

### 8.7 Reservations, the waitlist and the kiosk (`RST-1`; P81, ADR-089)
- **Availability** is **peak occupancy**: a party fits when, over `[start, start + duration(party))`, the peak
  in its area plus the party stays within the area's covers, and the peak across the room stays within
  `min(Σ active covers, venue_capacity)` — accepted `venue_bookings` (PDD §8.5) hold the room, not an area.
  The slots a page offers are `reservationFit` over every start of a local date, so an offered time is an
  accepted time; starts are laid through the hours engine in the listing's zone.
- **One room, one lock.** Every reservation write takes the same `pg_advisory_xact_lock` on the business that
  a venue booking's acceptance takes, reads the holdings under it and asks the pure rule; the acceptance adds
  the reservations' peak to the places it sums. **Holds** last `reservation.hold_minutes` and count only while
  unexpired, so a lapsed one frees its covers with no job; a confirmation that finds it lapsed settles it,
  commits, and refuses outside the transaction.
- **Reservation:** `held → confirmed → arrived → seated → completed`, with `cancelled`, `no_show` and
  `expired`; the business's cancellation policy is copied onto the row at confirmation and its fees are
  recorded, never charged. A card hold names one of the guest's own saved methods through `CARD_HOLDS`.
  Reminders are one delayed job per `reservation.reminder_offsets_minutes` entry, each carrying the start it
  was scheduled for.
- **Waitlist:** `waiting → notified → seated | no_show`, `cancelled`/`removed`; first come, first served under
  the venue's waitlist lock, one live entry per account and per number, the head told once
  (`front_notified_at`), a notified party timed out after `waitlist.claim_window_minutes` by a job carrying its
  `notified_at`. The quoted wait is `waitlist.estimate_prompt_key` through `AI_ENGINE` (numbers only, bounded),
  else the heuristic. A party with no account holds a status link whose token is re-minted with every message.
- **Kiosk:** a device token (SHA-256 at rest) on `x-jeiger-kiosk-token`; `can('kiosk')` re-asked per request;
  check-in by a six-character code unique per business.

### 8.8 The Guest Manager's floor (`RST-2`; P97a, ADR-130)
- **Model:** `floor_plans` (a room, archived never deleted) → `restaurant_tables` (label, covers, shape and
  geometry on the plan, the reservation area its covers count in, a server section) → `table_seatings` (one
  party at one or more tables, with its course) and `table_assignments` (a table set aside for a reservation or
  an accepted venue booking). An assignment is **a link only**: the slot, the party and whether the booking
  still stands are read from the booking's owner, so a cancelled or declined booking frees its tables with no
  job; a reservation whose slot or party changes loses its links.
- **Table:** `available → seated → cleaning → available`, `available ⇄ blocked`, and `seated → available`
  for a table that needs no bussing. "Reserved" is not a status: it is an assignment with a time. Seating and
  clearing are acts on a **seating** (they may span tables); `block`, `unblock` and `mark_clean` are acts on a
  table, each only from its own status. The course is `guest_manager.course_statuses`, on the seating.
- **One transaction moves the floor and the party:** seating a reservation seats it, seating a waitlist party
  takes it out of the line, clearing a reservation completes it — through the owning service's in-transaction
  half, whose notices run after commit. The fit is decided before anything moves.
- **Covers (q535):** an open seating of a party with no reservation holds its party in its tables' area until
  it is expected to leave (the business's `durations`); the reservation engine and a venue booking's
  acceptance both count it.
- **Locks:** the venue lock, then the booking or seating row, then the tables in id order, then the waitlist
  lock. `confirm` takes the venue before the row too, so no two paths hold what the other waits for.
- **Gate:** `guest_manager` (business, behind `restaurant`) on setting the floor up and setting tables aside —
  on the route and, because the route asks the caller's plans (q868), of the owner in the service. Reading,
  seating, clearing, courses, blocking, releasing and archiving are never gated. Per location it cannot be
  (q867).

### 8.9 Around the floor, and the full kiosk (`RST-2`; P97b, ADR-131)
- **Guestbook:** a guest is somebody the book has seen (a reservation beyond a hold, a party in the line),
  keyed as P81's record keys them; their record is P81's `guestHistories`. `restaurant_guests` holds only
  what was added (tags, a note, an address with consent), created on first write. The wire carries
  `guestIdOf` — `sha256(business:key)`, 32 hex — never the blind index; `GUEST_ID_SQL` is the same digest in
  SQL. A **visit note** is on the seating (`table_seatings.visit_note`).
- **Texting:** a thread is `(subject_type, subject_id)` — a reservation, a waitlist party or a to-go
  order — on the number that row carries, within `guest_manager.texting.windowHours` of its close and
  `dailyCap` per business per day (advisory lock). The row is written, then queued (`business.guest_text`,
  SMS only); a text the engine refuses is deleted. Inbound: `POST /webhooks/sms/telnyx`
  (Telnyx's Ed25519 signature over `telnyx-timestamp|raw body` against `TELNYX_PUBLIC_KEY`, ±300 s; ADR-175)
  → `InboundSmsRegistry` → restaurant's handler, which
  threads a reply onto the latest text sent to its blind index within `replyWindowHours`, once per
  provider message id.
- **To-go:** `placed → ready → picked_up`, `cancelled` from either open status; no price (q872); "ready"
  texts `business.to_go_ready` once per order.
- **Settings:** `guest_manager_settings` — `auto_no_show_minutes` (≥ the grace, ≤ 240, null off) drives
  the restaurant sweep's auto-remove through `applyHostAction` (confirmed only, the owner's add-on asked per
  run); `pos_provider` is one of `PosRegistry.available()` (registered ∩ `guest_manager.pos_providers`),
  told of a seating opened and cleared after commit. `GET …/floor/settings/rules` (P97d, ungated) answers
  what the write enforces — the grace, `PosRegistry.available()`, `guest_manager.texting` — so the
  dashboard's form is bounded by the owner, never by a copy.
- **Reads:** the calendar (≤ 62 local days) and the daily report are pure contracts functions over the
  day's rows in the listing's zone; shift copy duplicates a P81 shift inactive; §34 gains
  `restaurant.link_reservations` (by link channel), `restaurant.seatings` (by kind), `seated_covers`,
  `to_go_orders` and `guest_texts` (by direction).
- **Kiosk:** `can('kiosk')` per request on every route; `locale` + up to five `languages` (a party's texts
  go in the one it chose: `waitlist_parties.locale` → the recipient's locale); requests from
  `kiosk.request_options` at joining and at check-in; `GET /kiosk/waitlist/:partyId` (a kiosk party's
  place, quote and "table ready", no name or number, no model call); the session's `floor` as counts
  (`kioskFloorOf`, horizon `kiosk.free_table_horizon_minutes`).
- **Gate:** `@Requires('guest_manager')` and the owner's plan on a profile, an address, a visit note, a
  text, a to-go order and the settings; reads, forgetting an address and moving an order along never.

### 8.10 Menus, Menu Vision and ordering (`RST-3`; P98a, ADR-132)
- **Menus:** `restaurant_menus → restaurant_menu_sections → restaurant_menu_items`, a restaurant's own,
  not `products` (q881). A price is `bigint` minor units of the **menu's** currency, fixed at creation,
  `NULL` for a dish printed without one; `dietary` holds keys of the active attributes of the taxonomy's
  `dietary` group (q885), checked through `AttributeService`; `photo_ids` are media the business owns
  (`MEDIA_LOOKUP`), and the public read resolves them through `MEDIA_CARDS` (approved only); `popular` is
  the restaurant's mark (q881). Archiving cascades; nothing is deleted. Limits: 20 menus, 60 sections and
  800 dishes a menu. `GET /restaurants/:id/menus` is public (a published listing, the `restaurant` flag).
- **Menu Vision:** `POST /businesses/:id/menu-imports` (`@Requires('menu_vision')`, the owner's plan asked
  in the service, q868) reads a gallery photograph through `MEDIA_PIXELS` (a derived variant,
  `menu.vision_image`) into `AI_ENGINE.vision(menu.vision_prompt_key, { currency, dietary })`, bounded by
  `menu.vision_timeout_ms`. The model answers each price **as printed**; `parsePrintedPrice` decides
  minor units (a range or a thousands separator is `null`), and a dietary word no key matches is kept in
  `unmatched_dietary`. The result is a `draft` import; `apply` writes the **reviewed** draft (the same
  `.strict()` schema) as a new menu in one transaction under the import's row lock, `discard` closes it.
  The prompt ships unregistered (q883): a fresh deployment sends no photograph anywhere.
- **Ordering:** `OrderingRegistry` (registered ∩ `ordering.providers`, the `PosRegistry` shape) with one
  adapter, `direct` (the restaurant's own https page, reports nothing, q883). A link is one active per
  `(business, provider, mode)`, mode `delivery|takeout|catering`. The Order tap
  `POST /restaurants/:id/ordering/referrals` (`@Public()`, `beacon`) writes a
  `restaurant_order_referrals` row — surface, never person (q887) — and answers the provider URL
  carrying the referral id.
- **Commission attribution:** `POST /webhooks/ordering/:provider` (`@Public()`, `signed-callback`, raw
  body) → the adapter's `verifyCallback` → per event: a `completed` order whose referral is this
  provider's and within `ordering.attribution_window_hours` of the tap (q884) is priced by
  `FEE_ENGINE.resolveFee({ stream: 'commission_ordering', region: <restaurant's country> })` and recorded
  through `LEDGER.record` as `type: 'order'`, `payerId` none, `payeeId` the restaurant, `amount` the
  subtotal, `feeAmount` the commission (≤ the subtotal; 0 when the schedule prices another currency),
  `surface` from the referral, `provider: 'internal'`, `providerRef: ordering:<provider>:<order id>`,
  `status: 'pending'` (q882) — then `restaurant_orders` `ON CONFLICT DO NOTHING`. Ledger first, so a
  redelivery repairs a crash between the two. A `cancelled` event cancels the pending row (or reverses a
  settled one in full, q888; a rejected — `failed` — one is left alone, P106i). No referral, another
  provider's, or out of the window: recorded nowhere. **P106i:** the provider's integration partner
  (`ORDERING_PARTNERS`) is passed as `partnerId`, so a partner-keyed `commission_ordering` row prices it.
- **Reconciliation (P106i, ADR-167, q882):** finance records the provider's statement at `POST
  /admin/ordering-statements` (`permission.finance.manage`; one per `(provider, reference)`, the
  provider's integration partner required). Under one transaction each line locks its claim `FOR
  UPDATE` and `orderingStatementOutcomeOf` decides: accepted at JEIGER's figure → `settled` (ledger
  `pending → succeeded`), disputed → `rejected` (`→ failed`), another figure → `mismatch` (left
  pending), else `unknown_order`, `cancelled` or `already_reconciled`. `restaurant_orders.reconciliation`
  is decided once (guard trigger; one deciding line per order, a partial unique index); lines are
  append-only. Collecting the money from the provider is off-platform (PRD §12 q1158–q1160).
- **Gate:** `permission.menu.manage` at the business on every dashboard route; no feature key but
  `menu_vision` on the import (q886); the `restaurant` flag asked in the service on every write;
  archiving, applying, discarding and unlinking never gated.
- **Dashboard (P98b):** `apps/business` ▸ Menus (`permission.menu.manage`; tabs Menus, Menu Vision,
  Ordering). A price box is read in the **menu's** currency (the action re-reads it from the API, never a
  hidden field) by `parsePrintedPrice` — empty is no price, unreadable a field error — whose whole part
  P98b widened from 7 to 9 digits so a zero-decimal currency's stored price always reads back (the
  `MAX_MENU_PRICE_MINOR` bound is unchanged). Drafts still waiting are listed by the narrow read
  **`GET /businesses/:id/menu-imports`** (`MenuImportListSchema`, newest first, at most
  `MENU_OPEN_DRAFTS_MAX` = 20, `draft` only; ungated beyond the permission). The review editor posts the
  draft as indexed fields read back into `MenuDraftSchema`; a Menu Vision 5xx (message stripped, q680) is
  worded by its status — nothing stored. The uploader is drawn only for `permission.business.edit` (q889).
- **Guest surfaces (P98c):** `apps/web` `/biz/:slug/menu` and `apps/mobile` `jeiger://biz/:slug/menu`, a
  tab/screen offered only when the public reads return a menu or an ordering option (both answer empty
  off a restaurant, and every failure there is "nothing to show", never an error of the listing). The
  **Order button is keyed on the ordering links**: `resolveBusinessActions` gains the listing fact
  `ordering` (at least one `GET …/ordering` option) and `order` requires it with **no account** — the
  `delivery` attribute stays a search filter (q887). Order lands on the menu's Order panel, one button
  per link; a tap calls `POST …/ordering/referrals` with **no session** (the web's `orderFrom` Server
  Action checks CSRF and same-origin and sends no bearer; the phone's `orderFrom` goes through
  `fetchJson`), parses the answer with `OrderReferralSchema` (`https:` only) and hands the URL to the
  browser (`window.location.assign`) or the OS (`Linking.openURL`). Dietary labels are
  `dietaryMarksOf`/`dietaryLabelsFor` (`@jeiger/contracts`, Hermes-safe): a retired mark is not drawn.
- **Admin (P98c):** Restaurants ▸ Menus/Ordering over `GET /admin/restaurant/rules`, which gains
  `menus` (`RestaurantMenuRulesView`: Menu Vision's three rows, `ordering.providers` as configured and
  `OrderingRegistry.catalogue()` — registered ∩ configured, the modes and whether each reports orders —
  the attribution window, the limits, `menu_vision`, `permission.menu.manage`, `commission_ordering`);
  it edits the five `menu.*`/`ordering.*` rows. AI ▸ Vision lists Menu Vision as its third caller.

### 8.11 The AI Receptionist / Host (`AIP-1`; P99a, ADR-133)
- **The machine:** a call is `receptionistOpening` / `receptionistForward` / `receptionistStep` in
  `@jeiger/contracts` — pure, over provider-neutral `CallAction`s (`say`, `gather` speech|dtmf, `dial`,
  `record`, `hangup`, `reject`) and a stored `ReceptionistCallState` (phase `forwarding → language →
  conversation ⇄ message|transferring → ended`, language, turns, silences, the last 20 turns). A turn's model
  answer is a strict `ReceptionistTurn` (`reply` + one of `answer|ask|qualify_lead|take_message|transfer|
  send_link|skill|goodbye`); the machine decides what it means — no transfer number → a message, an unknown
  link or skill → "can't do that by phone", no parsable answer → "please leave a message" — and wraps up at
  `receptionist.call_limits`. The fixed sentences are `receptionist.phrases` (tag → subtag → `en`).
- **Telephony:** `TelephonyRegistry` = registered ∩ `receptionist.telephony_providers`; `TelnyxVoiceAdapter`
  (TASK-111, ADR-175 — Twilio's adapter until then) provisions a number as one TeXML application of its own
  (`POST /texml_applications`: the number's voice and status webhooks under `TELNYX_VOICE_WEBHOOK_BASE_URL`,
  `TELNYX_OUTBOUND_VOICE_PROFILE_ID` so `<Dial>` can reach the PSTN) and a number order for a number
  `GET /available_phone_numbers` returned; renders TeXML (TwiML-compatible, every string XML-escaped, a
  `<Redirect>` after each `<Gather>` so silence is still a turn); verifies Telnyx's Ed25519 signature over
  `telnyx-timestamp|raw body` (±300 s); starts recording with `<Start><Recording>`; fetches a recording
  through the TeXML REST API by the `AccountSid`/`RecordingSid` its signed callback named, and deletes
  it. `POST /webhooks/voice/:provider/:event` (`incoming|turn|dial|status|recording`, `?call=<id>` on turns)
  is `@Public()`, `signed-callback`.
- **A call:** `incoming` → the live number (`receptionist_numbers`) → refused (spoken, `refused`) if the
  settings are off or the owner's `can('receptionist')` denies (flag `ai_receptionist` at step 1); rejected
  (`spam`) if the caller's blind index is blocked or over `receptionist.spam` per hour; in `after_hours` mode
  while `BUSINESS_OPEN_STATE` says open, the transfer number is dialled first (`forwarded`) and the AI takes
  over only if nobody answers; otherwise the greeting (+ `recordingDisclosure`, `record` first when on) and
  a keypad language menu when there is more than one language. `turn`: the model (`receptionist.turn_prompt_key`
  as the owner, bounded by `receptionist.turn_timeout_ms` and raced), then a skill if proposed
  (`ReceptionistSkillRegistry.run`), then the machine; a link is texted as `business.receptionist_link` to the
  caller's number; the row is written `WHERE version = <read>`. `status` ends the row once and tells the owner
  (`business.receptionist_message`) of a message or lead; the summary job is enqueued on the recording
  callback, or at the end for an unrecorded worked call.
- **Records:** `receptionist_calls` — caller number sealed + blind index, outcome, state, message, lead,
  links, skills, recording ref, transcript, summary; `receptionist_settings` (transfer number sealed);
  `receptionist_blocked_callers` (index only). Worker (`receptionist` queue): the summary job
  (`fetchRecording` → `AI_ENGINE.transcribe(…, 'receptionist', owner)` → `receptionist.summary_prompt_key`;
  refusals final, fetch failures retried) and the retention sweep (`receptionist.retention_cron`): recordings
  past `recordingDays` deleted at the provider then marked; words and number of finished calls past
  `transcriptDays` erased (`redacted_at`), the row kept as a count.
- **Gate:** `permission.reservation.manage` at the business on every dashboard route; `@Requires('receptionist')`
  and the owner's plan on saving settings that switch it on and on buying a number (`Idempotency-Key`);
  switching off, releasing, reading the log and blocking never gated. §34: `receptionist.calls` (by outcome)
  and `receptionist.call_minutes`.
- **Dashboard (P99c):** `apps/business` ▸ AI Receptionist (Settings, Calls, Analytics) over these routes plus
  `GET …/receptionist/catalogue` — the languages and voices (each voice by the locales it speaks, never the
  provider's ids) read from the same config rows `save` checks with, the platform's greeting and recording
  disclosure per offered language, and `numbersAvailable` (`TelephonyRegistry.preferred()`). The form never
  edits `enabled` (Save keeps the API's value, "Save and switch on" sets it, switching off is `disable`), edits
  only the main language's greeting (q902) and maps `details.field` onto its controls; a 403 is worded by its
  `can()` step (q903). The owner's notice still has no deep link (q834, q901).
- **Super Admin (P99d):** §40 AI ▸ Receptionist/Host (`permission.ai.manage`) explains the thirteen
  `receptionist.*` rows, the flag and the grant and edits the rows through the one config editor. Its one
  read is `GET /admin/ai/receptionist` (`AdminReceptionistController`, `@AdminOnly()`): per provider — listed in
  `receptionist.telephony_providers` then unlisted adapters (`TelephonyRegistry.catalogue()`) — implemented,
  `TelephonyAdapter.readiness()` (credentials present; public webhook base deployed) with the incoming URL,
  live numbers; `preferred` = `TelephonyRegistry.available()[0]`; businesses switched on. **Counts only, no
  business id** (q904); credentials are not verified (q905). The voice and phrase tables are the call's own
  resolutions (`receptionistVoiceIdFor`, `phraseBookTagOf` in contracts, which the call service now uses too).
  A phrase book's schema trims each sentence and `ConfigStore.get` parses a stored row, so a sentence may not
  rely on a leading or trailing space: Host mode's `inArea` gains its space in the skill (found at P99d), and
  the contracts suite holds every catalogued default to be a fixed point of its own schema.

### 8.12 Host mode — the restaurant's skills on a call (`AIP-1`, `RST-1`–`RST-3`; P99b, ADR-134)
- **Seven skills**, registered by `modules/restaurant/host/host-skills.ts` (`HostSkills.onModuleInit`) with
  §8.11's `ReceptionistSkillRegistry`: `host.book_reservation`, `host.modify_reservation`,
  `host.cancel_reservation`, `host.join_waitlist`, `host.current_wait`, `host.dietary`, `host.order_link`.
  Each input is a `.strict()` schema in `@jeiger/contracts/host.ts` (a model's proposal is untrusted); `date`
  is `YYYY-MM-DD`, `today`, `tomorrow` or an English weekday and `time` a 24- or 12-hour clock, read in the
  listing's zone (`hostInstant`) — the turn prompt carries `{{today}}` for it. What does not parse is
  "I didn't catch all the details"; an unrecognised failure is thrown, which the registry speaks as "I can't
  do that by phone".
- **Offered (`availableFor`) = the capability, asked of the owner:** the `restaurant` flag for the listing's
  country, plus the owner's `can('reservations')` for booking, changing, the waitlist and the wait; cancel,
  dietary and ordering ask the flag only (a guest's cancel is never gated; menus are no plan's, q886); the
  ordering skill also needs a link the listing's Order button offers. The book's **state is not
  availability**: a closed waitlist, a full room or a taken guaranteed area is a refusal the caller hears.
  A turn's seven `availableFor` share one read of the listing (in-flight dedupe, never kept past it).
- **Reservations** (`ReservationService`, P81's rules): `bookByPhone` is the hold and the confirmation in one
  transaction — the owner's `can('reservations')`, `assertAccepting`, a card-required party refused
  (`card_required`, before any lock), `lockGuestPhone` (the number at this restaurant, carrying
  `maxUpcomingPerUser`), the same number + start + party answered with the booking it has, `reservationFit`
  under the venue lock, source `phone`, the caller's number sealed on the row, the policy copied, then the
  confirmation texted, reminders, `reservation.updated`. `modifyByPhone` / `cancelByPhone` find the booking
  by its **code and** the caller's `guest_phone_index` (q896) and run `modify`'s and `cancelOwn`'s own
  in-transaction halves (`moveIn`, `cancelIn`). A slot refusal is spoken with `reservationFit`'s reason and,
  for `full` / `misaligned` / `area_unavailable`, the nearest starts `reservationSlots` offers that party on
  that date (in the guaranteed area when one was insisted on).
- **The line:** `WaitlistService.join` with source `phone`, the caller's number and the call's language as
  the party's `locale`, so its status link is texted as a kiosk party's is; quoted by the heuristic, never
  the estimate model (q900). **The wait:** the waitlist's `summary` (P81's heuristic).
- **Menus:** `MenuService.list` against `MenuService.dietaryMarks()` (`dietaryMarksOf` over the taxonomy):
  a mark or a dish matched by its words (`matchSpokenName`, `matchDietaryMark` — two fits are no answer), at
  most six available dishes named, a retired mark never read out, and the allergy caveat on every answer.
  **Ordering:** `OrderingService.phoneLink` — the first link `publicOptions` offers for the mode, a referral
  with surface `phone`, the provider's `https:` page texted as the skill's link (keyed by the mode); the
  ledger records such an order's surface as `system` (`ledgerSurfaceOfReferral`, q899).
- **Words:** `receptionist.host_phrases` (en, es; tag → subtag → `en`), dates and lists through `Intl` in the
  call's language. Rows: `reservations.source`, `waitlist_parties.source` and
  `restaurant_order_referrals.surface` gain `phone` (migration `HostModeSources`).

### 8.13 Meetup guests, co-hosts and the Invitation Style (`EVT-11`–`EVT-20`, `RSVP-6`–`RSVP-9`, `NOT-3`, `NOT-4`; TASK-170–179)

Owner directive (2026-10-24): "Create Meetup Event must work end to end, from the card's kebab to a creator filling in every detail, with working forms, a Partiful-style theme and co-hosts, plus the Partiful feature list." PRD §12 q1260–q1270 record the decisions and the working defaults. Every capability below ships behind a flag that is off (PDD §19); only TASK-170's two flags exist so far.

**Send is one call (`EVT-12`, TASK-170, q1263).** `POST /events/:eventId/participants/publish-and-send` (cost-share module, `PublishAndSendService`):

```
@Requires('events.per_month')         guard spends one unit (q224); EntitlementInterceptor releases it on a throw
can('event.create.<type>')            service-side, the send's own capability, refused in RequiresGuard's shape
EVENT_SEND_PUBLICATION.publishForSend      EventService.publishForSend: every publish check, status → published,
                                           audit row event.publish — but no event.published yet (held)
NegotiationService.send                    unchanged — terms, links, the Sent transition, dispatch
  └─ refused → EVENT_SEND_PUBLICATION.revertHeldPublish(eventId, publishedAt)
                 under the row lock, only while status = published, published_at = the instant written and
                 state = Draft: status → draft, published_at → NULL; audit row event.publish_revert;
                 then rethrow (→ EntitlementInterceptor releases the unit)
  └─ sent    → EVENT_SEND_PUBLICATION.announceHeldPublish   the held event.published + the series start
```

`POST …/participants/send` stays for an event that is already published (no quota on that path).

**The invitee picker (`EVT-11`, TASK-170, q1266).** `GET /events/:eventId/invitee-suggestions?q=` (at most `event.invitee_suggestions_max`, 20) — an editor of the event (`EventAccess.loadEditable`), flag `event_invitee_picker` asked in the service (a read carries no `@Requires`). The event module owns `InviteeSourceRegistry` (`register({ name, source, suggest(query) })`, the query carrying the caller, the event, the caller's organised event ids, the flags and the limit, warn-and-replace on a duplicate name, a throwing source left out and logged): `friends` (social: accepted friendships), `past_guests` (event: participants with an account on events the caller organised; rsvp: Going answers on them), `group_members` (group: active members of the groups the caller is an active member of, private groups only to their members). The service merges by account id, drops the caller, blocked accounts both ways (`SOCIAL_GRAPH.blockedIdsFor`) and people already on the list, ranks by the number of sources then by name, and answers `{ userId, displayName, sources[] }` — never a contact. The web's participant form sends the chosen `userId` with the display name; `POST …/participants` already accepts it, and the in-app invitation finds the participant by `user_id`.

**Link previews (`EVT-13`, TASK-170, q1267).** `apps/web` `/events/[eventId]`: `generateMetadata` adds `openGraph` (title, description, `url` = the canonical `/events/:id`, `type: website`) and `twitter: { card: 'summary_large_image' }` when `event_link_previews` is on **and** the event's public view (read with no session) answers; `og:image` is the web's `/api/events/:id/preview-image`, which proxies the API's `@Public()` `GET /events/:eventId/preview-image`: the cover from `MEDIA_CARDS` when it is approved, not sensitive and has a public URL, read as bytes through `MEDIA_PIXELS` (a derived variant, no network fetch) and drawn 1200×630 by `sharp` (`limitInputPixels` = `upload.max_image_pixels`) blurred to fill, with the whole cover on top; with none, the web draws the title over the palette colours with `ImageResponse`. Not the `opengraph-image` file convention, which would declare an image on every event page whatever the flag; and not `ImageResponse` for the cover, which draws WebP blank. `/i/*` declares no `openGraph`, `twitter` or `alternates`, and a unit test asserts that no metadata field of any bearer-link page can carry the token. **The render is cached (TASK-179, PRD §12 q1288):** Redis `cache`, key `event:preview:v1:<eventId>:<coverMediaId>`, 24 h (`PREVIEW_IMAGE_CACHE_SECONDS`), looked up only after every gate above passes; a new cover is a new key; concurrent misses share one in-process render; a Redis error draws without keeping.

**Planned schema (TASK-171–177; additive, reversible, migrations 1789012500000–1789012599999).**

- `event_cohosts(event_id, user_id, status pending|accepted|declined|removed, invited_by, invited_at, answered_at)` — primary key `(event_id, user_id)`, `CHECK ((status = 'pending') = (answered_at IS NULL))`; `EventAccess.canEdit` admits `accepted` on a Meetup while `meetup_cohosts` is on; `events.organizer_user_id` moves on a hand-over, audited (TASK-171, migration `1789012500000`).

**Co-hosts (`EVT-14`, TASK-171, q1268, q1271).** Event module, `cohosts/`:

```
GET    /events/:eventId/cohosts                     an editor: everyone pending or accepted, named
POST   /events/:eventId/cohosts {userId}            the creator · @Requires('event.cohosts') · Idempotency-Key
                                                     someone the picker offers (friends, past guests, group
                                                     members; never blocked), pending + accepted ≤ event.max_cohosts
POST   /events/:eventId/cohosts/me/accept|decline   the invitee · no @Requires (waived universal, as the in-app
                                                     invitation answer) · the flag asked in the service
DELETE /events/:eventId/cohosts/:userId             the creator removes anyone; a co-host removes themself (leave)
POST   /events/:eventId/cohosts/:userId/creator     the creator hands over to an accepted co-host · cost share a
                                                     Draft only (q1271) · under the event row lock · the old
                                                     creator becomes an accepted co-host
GET    /me/cohost-invitations                       the caller's pending invitations, for the in-app answer
```

Creator-only whatever `canEdit` says: inviting and removing co-hosts, the hand-over, and deleting a draft. A cancel by a co-host tells the creator. Audit actions `event.cohost.invite`, `.accept`, `.decline`, `.remove`, `.leave`, `event.creator.handover`. Notifications (after commit, best-effort, keyed): `events.cohost_invited` to the invitee, `events.cohost_answered` and `events.cancelled_by_cohost` to the creator. Somebody asked to co-host may **see** the draft they are deciding about (`EventAccess.canView`), not edit it. Erasure deletes the account's own `event_cohosts` rows and nulls `invited_by` where it asked somebody, so the people it asked keep co-hosting; export lists the account's rows. The web asks people through the invitee picker's route, so `meetup_cohosts` goes on with `event_invitee_picker`.
- `event_invitation_styles(event_id PK → events, template_id NULL → invitation_style_templates, poster_media_id NULL, palette NULL, custom_hue NULL, font, effect, updated_by, updated_at)` — exactly one of `palette`/`custom_hue` (a CHECK), `palette`, `font`, `effect` CHECKed against the contracts catalogues (`${list(X)}`), `custom_hue` 0–359; `invitation_style_templates(id, occasion, category_id NULL, moods text[], art, palette, font, effect, status active|hidden, position)` — six occasions seeded in the migration, an administrator's rows for categories (q1272) (TASK-172, migration `1789012510000`).

**Invitation Style (`EVT-15`, TASK-172, q1261, q1272, q1273).** Event module, `style/`:

```
GET /invitation-style-templates?occasion=&mood=&q=   signed in: the active templates, by occasion and mood
GET /events/:eventId/invitation-style                whoever may view the event: the resolved style (colours computed)
PUT /events/:eventId/invitation-style                an editor · @Requires('event.create.meetup') · flag invitation_style
                                                     in the service · a custom poster or hue also asks
                                                     can('event.invitation_style.custom') there (a template is free)
```

The resolved style names the poster (the template's artwork key, or an approved `poster` upload owned by an editor — never somebody else's media), `background`, `accent`, the **computed** `foreground` (`foregroundFor`: black or white, whichever contrasts more, ≥ 4.58:1), `font` and `effect`. It is drawn on `/events/:id`, the `/i/*` invitation page, the link-preview image (`event_link_previews`) and the invitation email's header colours. Effects are CSS and are none under `prefers-reduced-motion` or `prefers-reduced-transparency`.

**The `poster` upload purpose (q1273).** `POST /media` with `purpose=poster`: the still ladder as for any image, centre-cropped square from the first frame, and, when the source is animated, an `animated` variant — animated WebP, square, at most `media.max_animated_frames` frames and `media.max_animated_pixels` decoded pixels (frames × width × height), refused (`too_many_frames` / `too_many_pixels`) rather than flattened. Every other purpose still keeps the first frame only.
- `event_guests(id, event_id, user_id NULL, name, email_encrypted NULL, email_index NULL, status, plus_ones, plus_one_names text[], answers_json, first_rsvp_at, answered_at, approved_by NULL, pass_hash NULL, pass_expires_at NULL, created_at)` — the RSVP guests of a Meetup (share-link visitors and signed-in people; q1274), **one per account or per email per event** (two partial unique indexes), `status` CHECKed against `MEETUP_GUEST_STATUSES`; cost-share participants are **mirrored on read** from `event_participants`, never copied (a copy is a second truth). Settings: `event_rsvp_settings` gains `allow_maybe`, `approval_required`, `plus_one_names_required`, `share_link_rsvp`, `hide_guest_list`, `hide_guest_count` (TASK-173, migration `1789012530000`).
- TASK-174 (migration `1789012540000`, additive): `event_guests` gains `source` (`share_link` | `in_app` | `email`), `invited_by NULL`, `invited_at NULL`, `invite_token_encrypted NULL` (the invitation link's token sealed under the PII key, q1277), `last_sent_at NULL`; `event_rsvp_settings` gains `reminders_enabled` (default on); the broadcasts' `audience_kind` CHECK gains `declined` and `invited`. **No delivery table:** Sent/SendError are the guest's status, DeliveryError/Unsubscribed are read from `suppression_entries` (q1279); the SES webhook's idempotency is a Redis key per SNS `MessageId`.
- TASK-223 (migration `1789012800000`, additive; q1343): `event_guests` gains `qr_token_hash NULL` (SHA-256 of the guest's attendee QR, unique per event while set), `qr_issued_at NULL`, `checked_in_at NULL`, `checked_in_by NULL` (the host who scanned, marked or undid) and `check_in_method NULL` (`CHECK_IN_METHODS`; `qr` or `manual`), with `checked_in_at` set exactly when the method is. Routes: `POST …/guests/me/qr` (a Going/Approved guest, signed in or by `x-jeiger-guest-pass`; `qr_checkin` asked), `POST …/guests/check-ins` (the hosts' scanner, `qr_checkin` asked, inside `RSVP-3`'s window, idempotent), `POST|DELETE …/guests/:guestId/check-in` (manual mark and undo). The hosts' list row carries `checkedInAt`.
- `greeting_cards(id, owner_user_id, art NULL, palette NULL, custom_hue NULL, font, effect, message, to_name NULL, from_name NULL, status draft|shared|withdrawn, share_token_hash NULL UNIQUE, shared_at NULL, created_at, updated_at)` — exactly one of `palette`/`custom_hue`, every catalogue a `${list(X)}` CHECK, a hash exactly when shared (TASK-176, migration `1789012560000`, content module `greeting-cards/`: `POST /greeting-cards` · `PATCH|DELETE /greeting-cards/:id` · `GET /me/greeting-cards` · `POST /greeting-cards/:id/share` → `{url}` · `POST /greeting-cards/:id/withdraw` · `GET /greeting-cards/shared?t=` `@Public()`, no receipt; mutations `@Requires('greeting_card.create')`, q1285); `canva_connections(user_id, access_token_encrypted, refresh_token_encrypted, expires_at, scopes)` through `CREDENTIAL_VAULT` (TASK-177).
- `canva_connections(id, user_id UNIQUE, access_token_encrypted, refresh_token_encrypted, access_expires_at, scopes text[], status connected|reconnect, last_error NULL, created_at, updated_at)` and `canva_designs(id, user_id, event_id, canva_design_id, created_at, imported_at NULL, UNIQUE (user_id, event_id))` — Design with Canva (TASK-177, `EVT-18`, PRD §12 q1269, q1286; migration `1789012570000`, content module `canva/`). Routes: `GET /me/canva` (available, connected) · `POST /me/canva/connect` {eventId?} → {authorizationUrl} · `POST /me/canva/callback` {code, state} → {eventId|null} · `DELETE /me/canva` (revoke, then delete; never gated) · `POST /events/:eventId/canva/design` → {editUrl} (a 1080×1080 design, created once per person and event, its edit URL re-read with `GET /v1/designs/{id}` afterwards) · `POST /events/:eventId/canva/import` → the design's `MediaView` (export PNG 1080×1080, poll ≤ `canva.export_wait_seconds`, fetch `https` from `canva.export_hosts` with no redirects and ≤ `canva.export_max_bytes`, then `MediaService.ingest` as an image of the event; the web then sets it as the cover with `PATCH /events/:id { coverMediaId }`). `@Requires('canva.design')` on status, connect, callback, design and import, the flag `canva` gating that key in `can()`. The secret is `CANVA_CLIENT_SECRET` (`api-core` only); the token endpoint is `<canva.api_base_url>/v1/oauth/token` with HTTP Basic, and in production `canva.api_base_url`/`canva.authorize_url` must be Canva's own hosts (`api.canva.com`, `www.canva.com`) — loopback is accepted only outside production, for the fake Canva the tests run. The `state` is bound to the account and the session, and only the caller whose `DEL` removed it may use it. A refresh holds the connection's row lock across the call (one refresh token, one use). The web's `/api/canva/callback` forwards code and state with the session and lands on the event's edit page. Until TASK-172's poster picker exists the panel (`CanvaCover`) sits under the Meetup form's cover photo.

**Guest status (`RSVP-8`, TASK-173).** One machine per guest, a cost-share participant included:

```
Invited ──enqueue ok──▶ Sent ──provider bounce/complaint──▶ DeliveryError
   └──enqueue failed──▶ SendError ──resend──▶ Sent
Sent ─answer─▶ Going | Maybe | Declined            (cost-share Accept ⇒ Going; Reject ⇒ Declined)
Sent ─Going, capacity full─▶ Waitlist ─a place frees (FIFO by first_rsvp_at)─▶ Going
Going|Maybe ─approval on─▶ PendingApproval ─host approves─▶ Approved (counts as Going) | host declines ─▶ Declined
any answer ─guest withdraws─▶ Withdrawn
```

Approval and the waitlist combine: an approved guest past capacity waits; a promoted guest who still needs approval becomes PendingApproval holding the place. Unsubscribed is a delivery status, not an answer.

**Meetup RSVP (`RSVP-6`–`RSVP-9`, TASK-173, q1260, q1262, q1264, q1274–q1276).** The rsvp module, `meetup/`:

```
GET  /events/:eventId/guests                 the hosts: every guest, participants mirrored, statuses, answers, +1s
GET  /events/:eventId/guests/public          whoever may see it: Going and Maybe names (unless hidden), counts
GET  /events/:eventId/guests/me              the caller's own answer (session or guest pass)
POST /events/:eventId/guests/me {answer, plusOnes, plusOneNames, answers}   signed in · no @Requires (waived, an answer)
POST /events/:eventId/guests/email-code {email, name}             a share-link visitor asks for a code (throttled)
POST /events/:eventId/guests/email-code/verify {email, code, answer…} → the guest pass (set by the BFF as a cookie)
POST /events/:eventId/guests/pass {answer…} with the pass            a visitor changes their answer
POST /events/:eventId/guests/:guestId/approve|decline|admit         the hosts · @Requires('event.create.meetup')
GET  /events/:eventId/guests/answers.csv     the hosts, under `rsvp.answers_export`
```

An answer is Going, Maybe (when `allow_maybe`) or Declined, with +1s up to the settings' `maxGuests` (default `rsvp.plus_ones_max`, ceiling `rsvp.max_guests_per_rsvp`) and their names when `plus_one_names_required`. Under the event row lock: past `closes_at` it is refused; Going with approval on becomes **PendingApproval**; Going (or Approved) past capacity becomes **Waitlist**, ordered by `first_rsvp_at` — the first answer's instant, kept through changes of mind. A place freeing (a Going guest leaving, a decline, capacity raised) promotes the waitlist **FIFO** in the same transaction; a promoted guest who still needs approval becomes PendingApproval holding the place. `admit` is the hosts' capacity override: Going whatever the count. Capacity counts Going and Approved guests with their +1s and the accepted cost-share participants. A guest's own `withdraw` is Withdrawn. Every host decision is audited.

**The email challenge (q1275).** `identity/otp/email-challenge.service.ts` (port `EMAIL_CHALLENGE`): a 6-digit code to an address for one purpose (`meetup_guest:<eventId>`), hashed at rest in Redis under the address's blind index (never the address), expiring, on the phone OTP's own rows — `auth.otp_length`, `auth.otp_expiry_minutes`, `auth.otp_max_attempts`, `auth.otp_resend_limit`, `auth.otp_resend_cooldown_seconds`, `auth.otp_max_per_ip_per_hour` — plus `auth.otp_max_per_email_per_hour`; answers the same shape whether or not the address is known. Verified, the rsvp module creates or finds the guest row by `(event, email_index)` and mints a guest pass (32 random bytes; SHA-256 at rest; good until `rsvp.guest_pass_days` after the event ends). The web keeps it in an `HttpOnly` cookie scoped to `/events/<id>` and forwards it as `x-jeiger-guest-pass`; the page never sees it.

**The same challenge confirms an account's address (`AUTH-3`, q1509, TASK-306).** Two purposes, so a stranger typing an address cannot spend its owner's tries: `verify_email` for the signed-in account and `verify_email:signed_out` for the public route. Registration sends the first (`account.otp`; `account.verification`, the link, is no longer sent but links already mailed are still honoured at `POST /auth/verify-email`). The signed-in codes are not counted against `auth.otp_max_per_ip_per_hour`: a shared network would run out of sign-ups.

```
GET  /me/account/email/verification          {email, verified, codeLength, resendCooldownSeconds}; the open page polls it
POST /me/account/email/verification          a new code; 429 {reason: cooldown, retryAfterSeconds} when too soon
POST /me/account/email/verification/confirm  {code} → the same status; 400/429 with invalid | expired | attempts_exhausted
POST /auth/verify-email/resend               {email}, public, always 202
POST /auth/verify-email/code                 {email, code}, public; one refusal whatever was wrong
```

**The OAuth redirect's `iss` (RFC 9207, q1509).** The web callback forwards `code`, `state` and `iss`; `openid-client` requires `iss` from a provider whose discovery document sets `authorization_response_iss_parameter_supported`, as Google's does, and refuses a different issuer.

**The phone app signs in through the website's callback (q1509).** A provider returns only to its registered address, so the app starts with `appChallenge` (SHA-256 of a secret it keeps); the flow's `state` then begins `app.`, on which the web callback opens no session and redirects `code`, `state`, `iss` and `error` to `jeiger://auth`. The app posts them with `appVerifier`; the API refuses the flow without the right secret, because any app may claim a custom scheme. The app's own code screen is `/settings/email`.

**Address (q1276).** `GET /events/:eventId` omits `address` and `locationHint` for a Meetup unless the viewer is a host, an accepted participant, or a guest whose status is Going, Maybe, PendingApproval or Approved; the city and area remain. Erasure: an account's guest rows go with its other event rows; account-less rows are erased by the 28-day job once the event has ended `rsvp.guest_retention_days` ago.

**Invitations, delivery, reminders, blasts, QR (`NOT-3`, `NOT-4`, `EVT-13`, TASK-174, q1277–q1282).**

```
POST /events/:eventId/guests/invitations/preview  multipart `file` (CSV/XLSX ≤ event.guest_import_max_bytes) or JSON {text}
                                                  → rows + per-row problems; nothing stored · the hosts · @Requires('event.guest_import')
POST /events/:eventId/guests/invitations {rows:[{name,email}]}  Idempotency-Key · re-validated · one guest each, then each
                                                  invitation enqueued (`events.meetup_invitation`) → Sent | SendError
POST /events/:eventId/guests/:guestId/resend      the same link again · POST …/:guestId/link → {url} (copy) · POST …/:guestId/new-link
GET  /events/:eventId/qr.svg | qr.png             whoever may see the event; `${web_base_url}/events/:id`, ECC M, 4-module border
POST /notifications/ses-events                    SNS (text/plain), signature + cert host + TopicArn checked, once per MessageId
```

The web's `/events/:id/rsvp?t=` (a route handler) checks nothing itself: it stores the token as the guest-pass cookie and redirects to `/events/:id`, where the pass is checked like any other. Reminders: queue `reminder`, job `meetup-reminder` `{eventId, startsAt, offsetMinutes, audience}`, scheduled on publish and on a start change, per-guest triggers keyed `meetup-reminder:<event>:<guest>:<offset>` (`events.meetup_reminder`). Blasts: the organizer broadcasts' event audience source reads a Meetup's guests through the rsvp module's `MEETUP_GUEST_AUDIENCE` port; a page carries account ids **and** emailed guests (`{guestId, email, name}`), recorded as recipients only when they have an account; the two Meetup limits are checked in `BroadcastService.send` before the insert.

**Comments and photos on a Meetup (`EVT-16`, TASK-175, q1283, q1284).** No new route: EVT-9's comments (`events/:id/comments`) and the album (`POST /media` with `ownerType=event`, `GET /galleries/event/:id`) are reused. Two seams, both behind `meetup_guest_media`: the event module's `MeetupMediaGateRegistry` (the address gate's shape) — the rsvp module's contributor answers whether a signed-in Meetup guest may add photos (`event_rsvp_settings.guest_uploads_enabled`, migration `1789012550000`, option `guestUploads`), and is asked by the event media owner after the existing attendee rule fails — and `EventComments.create` running `POLICY_SCAN` on a Meetup's comment and refusing a `prohibited_term` finding (`comment_refused`, 422). An upload answered `pending` tells its uploader it waits for review.

**Capabilities.** Flags (all off): `event_invitee_picker`, `event_link_previews` (TASK-170); `meetup_cohosts` (171), `invitation_style` (172), `meetup_rsvp` (173), `meetup_guest_import`, `meetup_reminders`, `meetup_blasts`, `event_share_qr` (174), `meetup_guest_media` (175), `greeting_cards` (176), `canva` (177), `app_clip` (178). Feature keys for `can()` (asked by `@Requires` on the mutating routes): `event.cohosts` (171), `event.invitation_style.custom` (172: a custom poster or hue; templates are free), `event.guest_import` (174), `event.blast` (174, boolean; the per-event caps are config rows, q1281), `greeting_card.create` (176), `canva.design` (177). No plan or region is named in code; each key's cell is a plan-builder row.

### 8.14 Tournaments (`TRN-*`; TASK-244, ADR-182)

Owner, 2026-11-25. Research: `docs/research/tournaments/report.md`; open questions PRD §12
q1352–q1361. Pattern file: `.claude/rules/api-tournament.md`.

**Layers.**

| Layer | Where | What |
|---|---|---|
| Engine (pure) | `packages/contracts/src/tournament-{rulesets,draws,standings,states}.ts` | Ruleset zod schemas per sport (`.strict()`, versioned), score validation (`validatePickleballMatch` …), draw generators (`roundRobinRounds` — circle method, a bye slot for odd counts; `singleEliminationBracket` — size = next power of two, standard seed lines, byes to the top seeds, optional 3rd-place match; `poolsToKnockout` — snake pools, cross-pool seeding of qualifiers), advancement, `rankPool` (ordered tiebreak builder with tied-subgroup restart and a seeded lot), workload estimate. Property-tested: every entrant plays every other exactly once in a round robin; a bracket has `size − 1` matches; no bye is a match; rankings are a permutation |
| Module | `apps/api/src/modules/tournament/` | Stores, services, controllers; `@Requires('tournament.create')` on every organizer mutation (plus `tournament.paid_entry` when a division's fee > 0) unless the tournament's completion grant covers it |
| Admin | `apps/admin` Events ▸ Tournaments, ▸ Tournament Rulesets | Read every tournament and cancel one with a reason (`permission.community.manage`, audited, the organizer's refunds; PRD §12 q1371); create/version/publish/retire rulesets (`permission.tournament.rulesets`) |
| Consumer | `apps/web` `/tournaments`, `/tournaments/:id` (divisions, bracket, standings, my matches), organizer console `/tournaments/:id/manage` (q657: organizer consoles live in `apps/web`) | |

**Tables** (migration lane `1789014xxxxxx`).

| Table | Key columns |
|---|---|
| `tournament_rulesets` | `id`, `sport`, `key`, `version`, `name`, `settings jsonb` (validated by the sport's schema), `status` draft/published/retired, `created_by`, `published_at`; unique (`key`, `version`); a published row is never updated except to retire |
| `tournaments` | `id`, `organizer_user_id`, `group_id?`, `sport`, `title`, `description`, `region`, `currency`, `timezone`, `starts_at`, `ends_at`, `venue_business_id?`, `event_id?`, `ruleset_id`, `ruleset_snapshot jsonb`, `status`, `completion_grant_at?`, `fee_payer` organizer/participant, `prize_note?`, `version`, timestamps |
| `tournament_divisions` | `id`, `tournament_id`, `name`, `entry_kind` singles/doubles/team, `team_size`, `format` round_robin/single_elimination/pools_knockout (double_elimination: TASK-245a; aggregate: TASK-247; swiss: TASK-248; rotating_partners: TASK-248a), `course jsonb?` (golf, TASK-247), `format_settings jsonb`, `capacity`, `entry_fee_minor`, `eligibility jsonb`, `status`, `ordinal` |
| `tournament_entries` | `id`, `division_id`, `captain_user_id`, `display_name`, `admission` pending_partner/pending_payment/waitlisted/offered/confirmed/withdrawn/disqualified, `payment` not_required/pending/paid/refund_pending/refunded/failed, `payment_rail` card/offline/comp, `seed?`, `rating_snapshot jsonb?`, `offer_expires_at?`, timestamps |
| `tournament_entry_members` | `entry_id`, `user_id?`, `display_name`, `role` captain/partner/player/coach (coach: TASK-246), `status` invited/accepted/declined, `invite_token_hash?`, `invite_expires_at?` |
| `tournament_stages` | `id`, `division_id`, `ordinal`, `kind`, `settings jsonb`, `status` pending/generated/complete |
| `tournament_matches` | `id`, `stage_id`, `pool?`, `round`, `slot`, `entry_a?`, `entry_b?`, `source_a/source_b jsonb` (seed / winner-of / loser-of / pool place), `status` unassigned/scheduled/called/in_progress/awaiting_confirmation/disputed/final/void, `winner_entry?`, `court_label?`, `scheduled_at?`, `version` |
| `tournament_results` | append-only: `id`, `match_id`, `kind` reported/confirmed/disputed/ruled/corrected, `games jsonb`, `outcome` played/forfeit/retired/walkover, `reason?`, `actor_user_id`, `created_at` |
| `tournament_staff` | `tournament_id`, `user_id`, `role` director/scorer/check_in |
| `tournament_entry_payments` | TASK-244c: one member's share of a paid entry — `entry_id`, `tournament_id`, `payer_user_id?`, `rail` card/offline, `status` (the payment machine), `share_minor`, `fee_minor`, `fee_payer`, `fee_schedule_id?`, `amount_minor` (= share + fee when passed on), `currency`, `transaction_id?` (unique), `reference?`, `verified_by?`, `paid_at?`, `closed_at?` (its refund decision), `refund_minor`, `fee_refunded_minor`, `refund_transaction_id?`, `payout_transaction_id?`, `paid_out_at?`; `tournament_entries.payment_due_at` is the hold while `pending_payment` |
| `tournament_entry_payment_attempts` | TASK-244c: `transaction_id` (key) → `payment_id`, every card attempt, so a late success on an earlier attempt finds its share |

**State machines** (transition tables in contracts, every transition unit-tested).
- Tournament: `draft → published → registration_open ⇄ registration_closed → draw_locked → live → completed`; `cancelled` from any state before `completed`; `archived` after.
- Admission: `pending_partner → pending_payment → confirmed`; `waitlisted → offered → pending_payment | confirmed`; `withdrawn`, `disqualified` terminal. Payment is a separate machine; a refund never changes admission by itself.
- Match: `unassigned → scheduled → called → in_progress → awaiting_confirmation → final`; `awaiting_confirmation → disputed → final` (ruling); `void`. A match whose source is not final stays `unassigned`.

**Money (as built, TASK-244c).** `entry_fee_minor` is per player. A paid entry that gets a place is `pending_payment` (holding it until `payment_due_at`: `tournament.entry_hold_minutes` on card, `tournament.offline_payment_hours` offline) and every accepted member gets a **share** whose terms are frozen then; it is confirmed when every share is paid. Card shares are taken on-session through `commerce`'s `TOURNAMENT_ENTRY_BILLING` (ledger type `tournament_entry`, the organizer as payee, outcome back as `tournament.entry.payment.updated`), refused while the organizer has no payouts-enabled Connect account; a share paid while its entry still holds the place is honoured, money for a released place is refunded in full. Refunds are decided under the division lock and made through `RefundService`; a failed one is retried by the `tournament` queue's sweep (`tournament.sweep_cron`), which also pays each card share out after `ends_at` (`charged − refunded − fee kept`; a disputed charge waits). An offline share's fee is billed to the organizer once the tournament ends or is cancelled: one `tournament_fee_bills` row of the offline shares that ended paid (`none` at 0), charged off-session on their saved card as ledger type `tournament_fee_bill` and retried by `tournament.fee_bill_retry_hours` until they are `past_due`, which refuses publishing a priced tournament; a doubles entry's hold runs `tournament.partner_payment_hours` from its first paid share, and a captain may pay a partner's share (TASK-244h, PRD §12 q1362, q1363). Each paragraph below states the design; this one states what TASK-244c built.

**Browse, email invitations, divisions after publish and notices (as built, TASK-244i, PRD §12 q1365–q1369).** `GET /tournaments` (`@Public()`) lists published tournaments of the sports whose flags are on for the visitor — never a draft, cancelled or archived one — by sport, region, a `starts_at` window and open registration, soonest first, keyset-paged on `(starts_at, id)` after the cursor row the API looks up; `GET /tournament-rulesets?sport=` lists published rulesets for the organizer's picker, and `TournamentView.organizerName` is read through `PROFILE_NAMES` (`null` once erased). `TournamentManageViewSchema` is a contracts schema. A doubles partner may be named by `partnerEmail`: the member row has no account, a CSPRNG token's SHA-256 is `invite_token_hash` (unique while it stands), the address is sealed through `CONTACT_VAULT` (`tournament_entry_members.email`) and forgotten with the token whenever the invitation is answered, lapses, is claimed or its captain is erased; `POST /tournaments/:id/invitations/claim` (`InvitationThrottle`, `Idempotency-Key`) binds the signed-in account and accepts. A draft's division may be deleted; before the draw a published division nobody holds a place in is cancelled, and a published division changes only its name and capacity (never below the places held, under the division lock). The services decide `TournamentNotice`s inside their transactions and `TournamentNotifier` enqueues them after the commit with idempotency keys — entry confirmed, partner invited (account / email), waitlist offer, payment due, draw published, cancelled, fee bill failed.
**Money.** Entry fees reuse the paid-ticket rails (`RSVP-4`): `LEDGER`, `STRIPE_GATEWAY`, `FEE_ENGINE` (stream `tournament_entry_fee`; PDD said MON-2, but no `MON-*` line names it, so `FEE_STREAM_CATALOGUE` records `wave: null`), `PAYOUT_ACCOUNTS`; the organizer is paid out after `ends_at`. `tournament.payment_rails` (region-scoped) decides card vs offline; an offline payment is marked by a director and recorded in the append-only `tournament_audit` (actor, action, entry, reason, at) — never a fake gateway status. Refund percentage = `tournament.refund_schedule` (`{daysBefore, refundPercent}[]`, the `venueQuoteRefundPercent` shape). Capacity is counted under a per-division advisory lock.

**Gating.** Feature keys (organizer audience): `tournament.create` (boolean), `tournament.paid_entry` (boolean), `tournament.max_entrants` (limit per division), `tournament.divisions_max` (limit), `tournaments.per_month` (quota, counted at publish). Flags `tournaments`, `tournaments_pickleball`, (TASK-245) `tournaments_tennis` and `tournaments_table_tennis`, and (TASK-246) `tournaments_volleyball` and `tournaments_basketball`, and (TASK-247) `tournaments_golf` and `tournaments_bowling` (later `tournaments_<sport>`), and (TASK-248) the capability flags `tournaments_swiss`, `tournaments_circuits` and `tournaments_offline_scoring`, and (TASK-248a) `tournaments_rotating`, all off. The completion grant (`completion_grant_at` = publish instant) lets a published tournament's run/score/refund/export routes pass when `can()` answers `plan` for the organizer; it never covers publishing, a new division or a new paid entry.

**Scoring.** A score is accepted only when `validate<Sport>Match(snapshot, games)` passes; the reporter is a member of an entry in the match or staff; the other side confirms, disputes, or the result auto-confirms after `tournament.score_confirm_hours` (a BullMQ delayed job, idempotent by match id). Finalizing advances winners into `source` slots; a correction after a dependent match left `unassigned`/`scheduled` re-seats it, after it started it needs a director ruling. **As built (TASK-244d, PRD §12 q1370):** `TournamentMatchService` behind `/tournaments/:id/matches` (report, confirm, dispute, ruling, correction with uphold/reject, call, start, court/time singly or in a batch) and `GET …/divisions/:divisionId/standings`; every write runs under the division's advisory lock, moves the match by a conditional `UPDATE` on status and `version` and appends a `tournament_results` row (director acts also a `tournament_audit` row); `tournament_matches` gains the accepted result (`winner_side`, `outcome`, `games`), `reported_by_side`, `confirm_due_at`, `ruling_required_at` and `schedule_version` (migration `1789014400000`); seats are recomputed from final results by the pure `planSeats` in `tournament-scoring.ts` (so a dispute holds its dependents and the knockout is seeded once every pool match is final), a correction that would change a started match is recorded and flagged and answers 409 `ruling_required` until a director upholds or rejects it, the auto-confirm is a delayed `tournament-score-confirm` job plus the sweep, courts and times pass `scheduleProblems` across every division under the tournament's schedule lock, standings run `rankPool` with the snapshot's order and explain each row, and five `events.tournament_*` match notices are sent after the commit.

**R2 sports and draw engines (as built, TASK-245, PRD §12 q1372–q1377).** Tennis and table tennis are a schema each in `tournament-rulesets.ts` (`TennisRulesetSchema`, `TableTennisRulesetSchema`, presets `TENNIS_USTA_FAC_2025_PRESET` and `TABLE_TENNIS_ITTF_2026_PRESET`), an entry each in `TOURNAMENT_SPORT_FLAGS` and a flag each, so the module, the admin's schema-driven ruleset form and the score forms take them with no sport branch: every sport reports a match as `{a, b}` rows (a tennis set in games, a match tiebreak in points), `validateMatchReport` dispatches to `validateTennisMatch` / `validateTableTennisMatch` over a shared best-of reading (a tennis retirement may stop on an unfinished set), `maxMatchRows` sizes the score form, and `standingGamesFor(snapshot)` — passed to `poolResultsOf`/`planSeats` by `TournamentMatchService` — counts only completed tennis sets and a match tiebreak as one set and one game. ITTF group ranking is four tiebreak criteria (`match_points` 2/1/0 and three `head_to_head_*` steps over the tied group's own matches) inside the existing builder and its restart. The USTA draw sheet (`ustaDrawSheet`, seed and bye lines), double elimination with a none/single/double grand final (`doubleEliminationBracket`, `tournament-elimination.ts`) and ITTF team ties with stop-on-clinch (`teamTieState`, `tournament-team-ties.ts`) were **pure engine only** in TASK-245; TASK-245a wires the first two (below) and team ties wait for team entries (TASK-245b). No migration in TASK-245: the vocabularies behind CHECKs did not change, and the R2 ruleset rows are seeded a release later so a rollback never meets a row the release before cannot parse (q1377). DUPR submission (q1360) and a PayMongo/Xendit rail (q1354) wait for outside approvals.

**Double elimination and USTA seeding stored (as built, TASK-245a, PRD §12 q1374, q1375, q1377–q1380).** `1789014500000-TournamentR2Rulesets` seeds `tennis_usta_fac_2025` and `table_tennis_ittf_2026` v1 published (`ON CONFLICT DO NOTHING`). `1789014510000-TournamentDoubleElimination` re-creates the format and stage-kind CHECKs from the catalogues, adds `tournament_matches.bracket` (CHECK from `TOURNAMENT_MATCH_BRACKETS`; NULL outside a double elimination) and re-creates `tournament_matches_position_key` as `(stage_id, COALESCE(pool, -1), COALESCE(bracket, ''), round, slot)` — every change additive, so the release before keeps writing NULL brackets. A `double_elimination` division draws one stage (`planDivisionDraw` → `doubleEliminationBracket`, `settings.grandFinalReset`); winner/loser sources carry their `bracket` (jsonb), and `planSeats` / `feederMatchIds` key positions on bracket, round and slot, so a losers'-bracket drop-in reads the winners' bracket. The conditional reset (`grand_final`, round 2, `isConditionalReset`) is in the plan: `SeatPlan.resets` answers needed / not / unknown, `seatChanges` emits `reset: 'void'` (entries cleared) or `reset: 'reopen'` (from `void`, now a legal move to `unassigned`/`scheduled`), and `TournamentMatchService.advance` applies them under the division's lock like any re-seat — a started reset is a started change, so a correction that would void it asks for a ruling. `isFinalMatch` names both grand-final matches (or the winners' final under `none`). A single-elimination division with `format_settings.seeding = 'usta'` is drawn by `ustaDrawSheet` from the organizer-set seeds (`ustaSeedProblem` → `invalid_seed_count`) and a random lot seed, stored with the sheet's lines in `tournament_stages.settings`. Clients group a double elimination with `tournamentEliminationSections` (contracts; web `TournamentDraw`, phone `DrawView`), and name a side from another bracket ("Loser of winners' round 2, match 1").

**R3: team sports, rosters, work teams and the constraint scheduler (as built, TASK-246, PRD §12 q1381–q1386).** Volleyball and basketball are a schema each (`VolleyballRulesetSchema`, `BasketballRulesetSchema` with `variant` five_on_five / three_on_three), presets `VOLLEYBALL_FIVB_2025_PRESET`, `VOLLEYBALL_USAV_2026_PRESET`, `BASKETBALL_FIBA_2026_PRESET`, `BASKETBALL_FIBA_3X3_2026_PRESET`, an entry each in `TOURNAMENT_SPORT_FLAGS` and a flag each. Volleyball reports a set per row (`validateVolleyballMatch`, the deciding set to its own target), basketball one row per game (`validateBasketballMatch`, never tied, 3x3's score limit); standings add `set_points` (FIVB 3/3/2/1/0 by set score) and FIBA's `head_to_head_point_differential`, `head_to_head_points_scored`, `points_scored`, and a basketball `differentialCap` is applied by `standingGamesFor` (`cappedBasketballRow`). `GAME_SCORE_MAX` is 199. Both schemas carry the team fields `rosterMin`, `rosterMax`, `coachesMax`, `minRestMinutes`, `maxMatchesPerDay` (`teamRulesOf`, `scheduleRulesOf`). **Rosters** (`tournament-rosters.ts`): a `team` division (only where the ruleset's `entryKinds` names it; `team_size` = `rosterMin`) registers with a team name and its captain; `TournamentRosterService` (routes on `TournamentEntriesController`, waived `universal` like registration) lets the captain, the organizer or a director invite players and coaches by account, the invitee accept or decline, and a member leave or be removed, under the division's advisory lock with `rosterProblem` counting accepted members and open invitations; roster members (`player`, `coach`) never move admission (`settleDivision` lapses partner invitations only), a coach is not "entered" in a division, a team's fee is the captain's one share, and scoring is by accepted non-coach members. **Scheduling:** `scheduleProblems(candidates, others, rest, constraints)` adds `coach_overlap`, `daily_cap` (the tournament's zone decides the day), `floor_overlap` (`tournaments.court_groups`, set by `PUT /tournaments/:id/court-groups` under the schedule lock) and the **work team**: `tournament_matches.work_entry_id`, set per schedule item (`workEntryId`), an entry of the same division holding a place, never one of the match's own (`work_self`), never playing or working an overlapping match (`work_conflict`); `TournamentMatchDetailView.workEntry` is optional and omitted when none. Rest is the snapshot's `minRestMinutes` or `tournament.min_rest_minutes`. Migration `1789014600000-TournamentTeams` re-creates the member role CHECK from `TOURNAMENT_MEMBER_ROLES`, adds `tournament_matches.work_entry_id` (FK, `ON DELETE SET NULL`, indexed) and `tournaments.court_groups jsonb NOT NULL DEFAULT '[]'` — all additive, so the release before keeps writing and reading as it did. The four presets are seeded one release later by `1789014900000-TournamentR3Rulesets` (TASK-246a, q1386: published, version 1, `created_by` NULL, `ON CONFLICT DO NOTHING`, a `down` that spares rows a tournament plays under), and the web organizer console edits the court groups (`CourtGroupsEditor`, one box per floor, TASK-246a); table tennis team ties build on these rosters (TASK-245b).

**R4: golf and bowling as aggregate divisions (as built, TASK-247, PRD §12 q1387–q1395).** Golf and bowling are a schema each in their own files (`tournament-golf.ts`: `GolfRulesetSchema`, `GolfCourseSchema`, the WHS arithmetic — `courseHandicapScaled` (CH × 1130, exact), `playingHandicap`, `scrambleTeamHandicap`, `strokesReceived`, `stablefordPoints` — `golfLeaderboard` and `golfStartList`; `tournament-bowling.ts`: `BowlingRulesetSchema`, `bowlingAverageOf`, `bowlingHandicap`, `bowlingCardHandicap`, `bowlingLeaderboard`, `bowlingLaneList`, `bowlingLaneForGame`, `stepladderState`, `stepladderWinner`; the wire in `tournament-scorecards.ts`), joined to `TournamentRulesetSettingsSchema` and `TOURNAMENT_SPORT_FLAGS` (`tournaments_golf`, `tournaments_bowling`, off). Their divisions use the new format `aggregate` (the match sports offer `TOURNAMENT_MATCH_FORMATS` only); `planDivisionDraw` answers no stage for it. Migration `1789014700000-TournamentGolfBowling` re-creates the format and audit-action CHECKs from the catalogues and adds `tournament_divisions.course jsonb`, `tournament_scorecards` (`tournament_id`, `division_id`, `entry_id`, `round` 1–4, `starts_at?`, `start_hole?`, `group_no?`, `squad?`, `lane?`, `scores smallint[]` 0–300 with NULL = not entered, `handicaps jsonb` as entered, `version`, `recorded_by?`, `recorded_at?`; `UNIQUE (entry_id, round)`) and `tournament_stepladders` (`division_id` PK, `finalists uuid[]` in seed order, `handicaps int[]`, `games jsonb`, `version`, `created_by?`); its `down` refuses while any of them is used. `TournamentScorecardService` (store `TournamentScorecardStore`) serialises every write on the division's `scorecardsLockKey` and moves cards and the ladder by version (`scorecard_stale`); routes on `TournamentScorecardsController` (course, start list, cards, stepladder; waived `universal`) and the `@Public()` `TournamentLeaderboardPublicController` (`GET …/leaderboard`). The tee sheet and shotgun allocation are the tournament's own, not the restaurant module's tee ports (q1389). Erasure nulls `recorded_by`/`created_by` and keeps the cards. The web tournament page draws the leaderboard and a card form per card the viewer may record; the phone the same under the division (`LeaderboardView`); the admin ruleset form opens on the golf and bowling presets. **TASK-247a (PRD §12 q1403–q1407):** migration `1789015000000-TournamentR4Rulesets` seeds the four presets published at version 1 (`down` removes only unused platform rows); the organizer console (`/tournaments/:id/manage`) gains a **Course, starts and final** panel per aggregate division — `GolfCourseForm`, `StartListForm`, `StepladderPanel` (`components/tournaments/aggregate-console.tsx`), read by `lib/tournament-aggregate-console.ts` with the contracts schemas, actions `saveGolfCourse`, `saveStartList`, `seedStepladder`, `recordStepladderGame` over the existing routes; golf match play and four-ball (`matchPlayStrokes` on the unrounded difference at Appendix C's 100 %/90 %, `golfMatchPlay` holes up and "3&2", the better net ball, a side with no score losing the hole) and a summed bowling team (`bowlingTeamSeries`, the members' handicaps summed) are pure contracts engines. **TASK-247b (PRD §12 q1408–q1413):** golf match play and four-ball are an optional ruleset `matchPlay` (competitions, Appendix C allowances, `halvedMatch: extra_holes | higher_seed`) offering `single_elimination` golf divisions (`doubles` = a four-ball side, `golfDivisionFits`); each match keeps a card (`tournament_golf_match_cards`, `TournamentGolfMatchService` at `…/matches/:matchId/golf-card`) written under the match's write lock (`TournamentMatchService.writeMatchCard`), and a card that decides the match (`golfMatchDecision`) reports its one-row result — the holes each side won — through the normal report path (`validateMatchReport`'s golf case, `golfMatchReportVerdict`). A summed bowling team is an optional `teamFormat: summed` whose card holds every member's series (`bowlingCardSlots`, the scores CHECK widened to 60) ranked by `bowlingTeamSeries`. A round's tee times or shotgun are held on the course's tee sheet through a **tournament-owned venue booking** (`venue_bookings.tournament_id`, exactly one subject; `venue_tournament_holds`) the restaurant module offers through `VENUE_TOURNAMENT_HOLDS` (injected `@Optional()`): requested by the organizer (`TournamentVenueHoldService`, behind `tournament_venue_holds`), accepted by the course under the venue lock (`VenueTournamentHoldService`, `/businesses/:id/tournament-holds`) when nothing stands inside the window, which then closes it with a `tournament` tee block. Migrations `1789015100000-TournamentMatchPlayVenueHolds` (tournament tables) and `1789015110000-VenueTournamentBookings` (restaurant tables). The web keeps the golf match card on the tournament page and draws a summed team's card form; the phone reads the match card and enters a summed card. TASK-247c (q1414–q1419): migration `1789015200000-TournamentR5Rulesets` seeds `golf_match_play_whs_2024` and `bowling_summed_team_2026`; four-ball stroke play is a competition `four_ball_stroke` of `doubles` sides in an aggregate division (`fourBallStrokeRound`: each partner at the optional `fourBallStrokeAllowancePercent` of their own Course Handicap, the lower net per hole, a card of both partners' holes; the scorecards view's optional `fourBall`), its preset TASK-247d; a bowling round's lanes are held on the centre's units — lane `n` is its `n`-th active single-cell unit in layout order (`venueLanesByNumber`, `bowlingRoundLanes`), asked as `start: 'lanes'` and held by the acceptance's `holdUnits` (migration `1789015210000-VenueTournamentLanes`: `first_lane`, `last_lane`, `requested_by`); a request opens a `tournament_hold` thread and the notices `business.tournament_hold_request` / `events.tournament_venue_hold_decision` (copy migration `1789015220000`); the business dashboard's Bookings ▸ Tournament requests decides them, the web's manage page requests and withdraws, and the phone enters a match card.

**R5: Swiss, rotating partners, circuits and offline scores (as built, TASK-248, PRD §12 q1396–q1402).** The pairing engine is `tournament-matching.ts`: `maximumMatchingSize` (Edmonds' blossom, general graphs) and `pairFewestRepeats`, which pairs a list each step taking the first preferred partner that keeps a maximum "have not met" matching reachable — so a pairing repeats exactly `n/2 − ν` pairs, none whenever a repeat-free pairing exists. `tournament-swiss.ts` (`pairSwissRound`: bye to the lowest-ranked entry without one that keeps a repeat-free pairing, then S1-v-S2 within score groups with downfloats; `swissStandings`: score, then Buchholz / Median-Buchholz / Sonneborn-Berger in the division's order, then seed; `SwissSettingsSchema`, `SwissStageSettingsSchema`, `TournamentSwissViewSchema`) and `tournament-rotating.ts` (`rotatingPartnerRound`/`Schedule`, `rotatingStandings`; engine only) sit on it. `swiss` is a format, a match format and a stage kind; `format_settings.swiss` is optional on the wire (omitted elsewhere); the lock writes an empty `swiss` stage (`planDivisionDraw`), `TournamentSwissService.pairRound` writes each round's matches (seed sources) and the stage's `roundsPaired`/`byes` under `matchesLockKey`, and `advance` completes a Swiss stage only when no round is left. Circuits: `tournament_circuits` (`organizer_user_id?`, `name`, `description?`, `points jsonb`, `venue_league_id?` with no FK) and `tournament_circuit_stops` (`circuit_id`, `tournament_id`, `division_id`, unique per circuit and division); `TournamentCircuitService` places each stop's finished division (`eliminationPlaces`, `rankPool`, `swissStandings`; double elimination and aggregate not yet) and `circuitTable` adds people's points; a venue league is read through the restaurant module's `VENUE_LEAGUE_FACTS` port (optional injection). Offline scores: `tournament_offline_scores` (`client_id` unique, `user_id?`, `seen_result_id?`, `entry_a`, `entry_b`, `report jsonb`, `recorded_at`, `status`, `conflict?`, `resolved_by?`, `resolved_at?`); `TournamentOfflineScoreService.replay` runs each item through `TournamentMatchService.reportOffline` (decide under the match's write lock, report in the same transaction only on `apply`), `list` and `resolve` (dismiss, or apply through report / rule / correct). Migration `1789014800000-TournamentSwissCircuitsOffline` re-creates the format, stage-kind and audit-action CHECKs (adds `swiss_round_paired`, `offline_score_resolved`) and creates the three tables — additive; its `down` refuses while any is used. Flags `tournaments_swiss`, `tournaments_circuits`, `tournaments_offline_scoring`, off (`TournamentGate.featureIsOn`). Erasure keeps circuits and queued scores without the account. Web: Swiss settings on the division form, the Swiss standings with the pairing press, the Swiss rounds in the draw, the public circuit page; phone: "Your scores" — every score queued in the secure store and sent at once, kept on a `NetworkError`. Not built (TASK-248a): rotating-partner divisions, circuit and offline-conflict screens for the organizer, placing double elimination and aggregate stops, booking circuit stops through a league, center-scoring integrations (blocked by TASK-243q) and rating submission.

**R5 remainder: rotating partners stored, every format placed, the organizer's R5 screens (as built, TASK-248a, PRD §12 q1420–q1425).** `rotating_partners` is a format, a match format and a stage kind; a division registers `singles` entries (`formatEntryKindProblem`), carries `format_settings.rotating` (`rounds` 1–30, `courts` or `null`, `RotatingSettingsSchema`; optional on the wire) and needs four places. The lock writes an empty `rotating_partners` stage (`RotatingStageSettings`: `roundsPaired`, `sitOuts`); `TournamentRotatingService.generateRound` (organizer or director, flag `tournaments_rotating`, under `matchesLockKey`) rebuilds the history from the stored games (`rotatingHistoryOf`) and writes each game as an ordinary match whose `entry_a`/`entry_b` are each team's first player (seed sources) plus one `tournament_match_partners` row per side (`match_id`, `side`, `entry_id`, primary key `(match_id, side)`) — so report, confirm, dispute, ruling, correction and offline replay are unchanged; `sideOf` counts a partner on its side, and the match detail view carries an optional `partners` (omitted on every other match). `GET …/rotating` (public) answers `TournamentRotatingViewSchema` (rounds, games of four with points summed over the rows, sit-outs, individual standings from `rotatingStandings`, which now credits the side the accepted result names). `advance` completes a rotating stage only when no round is left. Circuits place every format: double elimination by `doubleEliminationPlaces` (the last grand final played, else the winners' and losers' champions; losers' round `r` shares `3 + later knock-outs`), golf and bowling by `aggregatePlaces` over the leaderboard (golf's first competition; a bowling stepladder's placings once bowled), rotating partners by its standings. The store now reads `format_settings.swiss` and `.rotating` back (q1422). Migration `1789015400000-TournamentRotatingPartners` re-creates the format, stage-kind and audit-action CHECKs (`rotating_round_paired`) and creates `tournament_match_partners`. Web: rotating settings on the division form, the rounds-and-standings panel with **Generate round N**, `/tournaments/circuits` (the organizer's circuits, create) and `/tournaments/circuits/:id/manage` (name, points schedule, a venue league named by one of its events, link and unlink stops), an **Offline scores** panel on `/tournaments/:id/manage` (apply with a reason, dismiss); phone: Swiss standings and rotating rounds on the division card, and "Your scores" per division card (the queue stays one per tournament). Booking a stop's courts from a league week, center scoring and rating submission are TASK-248b (q1424, q1425).

**R5 remainder: league-week stops and rotating partners in notices and the schedule (as built, TASK-248b, PRD §12 q1426–q1428).** `tournament_circuit_stops.league_week` (nullable `smallint`, ≥ 1; migration `1789015500000-TournamentCircuitLeagueWeeks`) names the week of the circuit's venue league a stop is played in. The restaurant module's `VENUE_LEAGUE_FACTS` gains `weekOf(leagueId, week)` over `VenueLeagueStore.bookedWeek` (the week's `accepted` booking in a league not cancelled: its units' labels in layout order and its slot, else `null`). `TournamentCircuitService.setStopWeek` (`PUT /tournament-circuits/:id/stops/:stopId/league-week`, 422 `league_week_invalid`) and `stopWeek` (`GET …/league-week`, `TournamentCircuitLeagueWeekView`); a league change clears the weeks. `TournamentMatchService` takes `TournamentCircuitStore` and the port `@Optional()`: `schedule` asks `leagueWeekProblems` (contracts) for every candidate of a stop with a week — 409 `league_week_conflict`, or 409 `league_week_unavailable` when the week is not booked or the port is absent. The schedule's slots and the notifier count a rotating game's `tournament_match_partners` as its players (overlap, rest, daily cap, work commitments; scheduled, called, to-confirm and final notices). API only; the week picker is a later task (q1428).

**Table tennis team ties (as built, TASK-245b, PRD §12 q1376, q1440–q1443).** A table tennis ruleset may offer `team` entries with an optional `team` roster block (`rosterMin`, `rosterMax`, `coachesMax`, read by `teamRulesOf`), so TASK-246's rosters are the team entries. A team division under it carries `format_settings.teamTie` (`{ system, stopOnClinch }`, one of `TEAM_TIE_SYSTEM_KEYS`; required there and refused elsewhere by `teamTieSettingsProblem`), made behind `tournaments_team_ties` (off). Each match of the division is a **tie**: an ordinary `tournament_matches` row whose rubbers are `tournament_tie_rubbers` rows (migration `1789016000000-TournamentTeamTies`: `(match_id, rubber)` unique, outcome, games, winner, `actor_user_id`; append-only by trigger except erasure nulling the actor; audit action `tie_rubber_recorded`). `TournamentTieService.record` (`POST /tournaments/:id/matches/:matchId/tie/rubbers`) takes **only the next rubber** under the match's write lock (`TournamentMatchService.writeMatchCard`), validates its games as a table tennis match against the frozen snapshot, and when `teamTieState` says the tie is complete (a clinch under `stopOnClinch`, else every rubber) reports the tie's result — the rubbers won, one `{a, b}` row — through `reportIn` in the same transaction, so confirmation, disputes, rulings, corrections, `planSeats` advancement and pool standings are the match's own. The match path's verdict passes the division's tie to `validateMatchReport` (`teamTie` option → `validateTeamTieReport`). Refusals: 409 `tie_rubber_refused` (`rubber_after_clinch`, `rubber_out_of_order`, `rubber_recorded`), 422 `not_team_tie`, `invalid_score` naming the rubber. `GET …/matches/:matchId/tie` answers `TournamentTieView`; the web draws it under "My matches" (`TeamTieCard`) and the phone on the division card (`TeamTies`), en/es. Lineups by lot, the late doubles nomination, rubber corrections and the ITTF team-event pool ranking are TASK-245c (q1443).

**Rating files and the JEIGER rating (as built, TASK-248d, PRD §12 q1450–q1454).** Pure engines in contracts: `tournament-exports.ts` (`duprMatchesCsv` — DUPR's club "Import Matches via CSV" 27 columns; `usattResultsCsv` — the `Match Results` sheet of USATT's Results Template; both keep only final, played results, each match once in match-id order, never a bye or a forfeit/walkover/retirement, cells inert through `toCsv`) and `tournament-ratings.ts` (Glicko-2 per Glickman 2013: `glicko2Period`, `glicko2Idle`, `rateRatingPeriod` — a period's matches rated as one batch against pre-period ratings, a doubles side as a composite opponent — `ratingPeriodOf`, `ratingExclusion`, the strict `TournamentRatingsResponseSchema`). Routes: `GET /tournaments/:id/exports/{dupr|usatt}` (organizer or director, `tournament_rating_exports`, the sport's own format; 422 `export_unavailable` otherwise), `GET /me/tournament-ratings`, `GET /tournament-ratings/:userId` (`tournament_ratings`; 404 across a block through `SOCIAL_GRAPH`). Tables (migration `1789016100000-TournamentRatings`): `tournament_rating_matches` (`match_id` PK → the match, `sport`, `period`, `recorded_at`, `rated_at`, `excluded`) and `tournament_ratings` (`user_id`, `sport` PK; `rating`, `rd`, `volatility` double precision, `matches`, `period`, `rated_at`). Flow: `TournamentMatchService` publishes the new domain event `tournament.match.final` after the commit for each `result_final` notice; `TournamentRatingListener` enqueues `tournament-rating-record` keyed on the match id; the worker records the match once and enqueues the period's close (`tournament-rating-close`, delayed to the period's end); `TournamentRatingService.closeDue` rates ended periods oldest first under the `tournament-ratings` advisory lock; the tournament sweep records final matches no event announced and closes due periods. Config: `tournament.rating_initial`, `tournament.rating_rd_initial`, `tournament.rating_rd_min`, `tournament.rating_volatility_initial`, `tournament.rating_tau`, `tournament.rating_period_hours`. Surfaces: the organizer console's "Rating files" panel (web, `/api/tournaments/:id/exports/:format` relay) and the "JEIGER rating" section on `/u/:userId` (web) and the phone's profile screen, en/es. Erasure deletes `tournament_ratings` rows; the data export lists them.

### 8.15 Product details by product type (`BIZ-3`, `BIZ-12`; TASK-292–TASK-296, PRD §12 q1500)

**Why a product type.** The product tree is Yelp's business categories (q1490): a Grocery sells sardines and
shampoo under one category, so a category cannot say which details a product has. Lazada and Shopee hang their
details on a **product leaf** ("Groceries › Canned Food › Canned Fish & Seafood", "Women's Clothing › Dresses",
"Mobiles & Tablets › Smartphones"). JEIGER keeps the Yelp category and adds a **product type** the merchant picks
after it, from the types linked to that category (or its root). The type decides the specification fields, the
permits a product must carry, whether it is a good or a service, and the variant axes offered first. A product
with no type keeps today's nine fields.

**Tables.**

```
product_types(id, key UNIQUE, label, path, kind goods|service, suggested_axes text[], status, position)
product_type_categories(product_type_id, category_id)            -- where it is offered; a root covers its kinds
product_spec_fields(id, product_type_id, key, label, input, units text[], options jsonb, allow_custom,
                    required, position)                           -- UNIQUE (product_type_id, key)
products + product_type_id NULL, unit_measure_value, unit_measure_unit, unit_base_value,
           duration_minutes, duration_max_minutes, price_type fixed|starts_at|range, price_max_minor
product_spec_values(product_id, field_id, value_json)            -- PK (product_id, field_id)
product_variants(id, product_id, options text[], sku, price_minor, stock_status, image_id, position,
                 status)                                          -- axes on products.variant_axes jsonb
product_type_permits(product_type_id, permit_kind, required)
business_permits(id, business_id, permit_kind, number, expires_on, proof_media_ids uuid[], status, note)
product_permits(id, product_id, permit_kind, number, expires_on, proof_media_ids uuid[], status, note)
```

**A. Specifications (TASK-292).** A field's `input` is `text`, `number`, `quantity` (a number and one of its
`units`, Shopee's QUANTITATIVE_WITH_UNIT: 155 g, 400 ml, 16 in), `date`, `single_select`, `multi_select` or
`boolean`; a select with `allow_custom` also takes a typed value (Shopee's combo box, `value_id=0`). The pure
`validateSpecValues(fields, values)` in contracts is the one rule: the API refuses a write with
`spec_invalid` and a field path, and refuses **publishing** while a `required` field is empty
(`spec_required`), so a draft can be saved half-filled. Values are written in the product's transaction and
replaced as a set. The fields come from Lazada's PH product pages (`docs/research/product-details-by-category.md`
§6), seeded by a migration and `pnpm db:seed` with `ON CONFLICT DO NOTHING`. The web and phone product pages
show a **Specifications** block (label, value with its unit, a date in the viewer's locale), in field order,
as Lazada's "Specifications of …" and Shopee's "Product Specifications" do; an empty optional field is left out.

**B. Unit price (TASK-293).** `unit_measure` is how much one item holds (155 g, 1 kg, 400 ml, 1 ct), and
`unit_base` the amount a price is quoted per (100 g, 1 kg, 100 ml), Google's `unit_pricing_measure` and
`unit_pricing_base_measure`, units mg/g/kg, ml/cl/l and ct, one family per product. The unit price is computed,
never stored: `unitPriceMinor(priceMinor, measure, base)` rounds half up to a whole minor unit, shown as
"₱24.19 / 100 g". "Sold by the kilo" is a measure and base of 1 kg.

**C. Variants (TASK-294).** At most **two axes** (Shopee's `tier_variation`: "color + size … maximum
supported"), each with its options and an optional photo per option; each combination is a `product_variants` row
with its own price, stock status, SKU and photo. The product's own price becomes the lowest active variant's
("from ₱X" on cards); a product with variants is gifted, wished and put into an event **as a variant**, and a
gift's charge reads the variant's price on the server, never the client's.

**D. Permits (TASK-295).** Patterned on Shopee's `certification_info` ("For PH product certification input.
Required for some category and attribute option") and its two levels (research §7):

- **A permit** is a kind, a number, an expiry date and one or more proof files. The proofs are private (admins
  and the business only).
- **Two levels.** A seller permit (`business_permits`: FDA LTO, Mayor's permit) is filed once per business. A
  product certification (`product_permits`: FDA CPR / CPN, NMIS, DTI PS/ICC, NTC) is filed per product.
- **Review.** An administrator approves or rejects each permit: `reviewing → approved | rejected`, and the
  business can withdraw one (`cancelled`), as Shopee reviews them.
- **Which kinds a type requires** is `product_type_permits(product_type_id, permit_kind, required)`.
- **No publishing while a required permit is missing.** A product cannot be published while one of its required
  permits is not approved, or has expired.
- **Expiry.** A daily job moves a product whose required permit has expired back to `draft` and tells the
  business.
- **What the shopper sees:** "FDA CPR" with its number, never the proof.

**E. Services (TASK-296).** A type of `kind = service` (barber, salon, spa, auto service) asks a **duration**
(minutes, or a range) and a **price type**: fixed, starts at, or a range up to `price_max_minor`, as Google
Business Profile Services and Reserve with Google's services feed carry them. A service is not stocked: its
status uses the booking words (q1491). Its page shows "45 min · from ₱250" and a Book button to the business's
appointments (`/biz/:slug/book`) when it takes them.

### 8.16 Daily business work in the phone app (`BIZ-14`; TASK-309–TASK-312, PRD §12 q1512)

- **Where.** `apps/mobile/app/b/[businessId]/…`, the dashboard's own paths. The You tab shows **My businesses**
  when `GET /me/businesses` is not empty and the flag `mobile_business` is on (default off). Which screens are
  offered comes from the `permissions` that read resolves at the listing, never from a role; every route checks
  them again.
- **No new API for the screens.**

  | Screen | Routes (`/businesses/:businessId/…` unless rooted) | Permission |
  | --- | --- | --- |
  | Messages and leads | `inbox`, `inbox/:id`, `inbox/:id/status`; `/conversations/:id/messages` | `permission.inbox.manage` |
  | Venue bookings | the venue-booking list, `accept`, `decline`, `propose-time` | `permission.reservation.manage` |
  | Reservations, waitlist | `reservations`, `reservations/:id/action`; `waitlist`, `waitlist/notify-next`, `waitlist/:partyId/action` | `permission.reservation.manage` |
  | Redeem a gift | `gifts`, `gifts/redeem` | `permission.gift.redeem` |
  | Review replies | `/reviews/business/:id`, `/reviews/:reviewId/replies` | as the reply route decides |

- **Alerts (309).** `business.message` gets its copy; a new `business.gift_purchased` is sent once a gift is paid
  for, to the members who hold `permission.gift.redeem` there. Neither carries the message's text or the gift's
  code. A reservation a guest makes, moves or cancels, and a party that joins the waitlist, alert the members
  who hold `permission.reservation.manage` there; today those notices reach the guest alone.
- **Links.** An alert stores the path `/b/:businessId/…`. The phone opens it; `apps/web` answers `/b/*` with a
  redirect to the same path on the dashboard's origin. A path the phone has no screen for opens the dashboard in
  the browser. `DASHBOARD_DEEP_LINK_TEMPLATES` and `isDashboardPath` (`@jeiger/contracts`) are that path's one
  definition; the redirect forwards only what `isDashboardPath` accepts.
- **Stays on the web:** setup, products, team, ads, billing, analytics, the floor plan and the Guest Manager.

### 8.17 Closing the gaps against Yelp's revenue lines (`ADS-4`, `ADS-5`, `SVC-2`, `PAGE-2`, `PLAN-4`, `RST-8`, `INB-2`, `PAY-4`, `MON-6`; TASK-313–TASK-340, PRD §12 q1513–q1520)

Each task below extends this section with what it built; the rules here are the ones fixed before any code.

- **Everywhere.** A new capability has a flag that is off. A rate, price, cap or window is a `config` or
  `fee_schedule` row with a Super Admin screen. A migration only adds, so the release before it still runs.
- **Competitor-page ads (`ADS-4`; built by TASK-314).** `business_page` joins `AD_PLACEMENTS` and draws listings
  only (`PLACEMENT_SUBJECTS`). The page names itself (`pageSubjectId`) and nothing else is believed: `AdServer`
  reads that listing's categories with their ancestors (`AdSubjectsService.categoryLineageOf`), and each
  listing campaign sold there carries the same reading of its own subject, taken when the candidate cache is
  built. A campaign is offered when the two share a category (`relatedByCategory`: the same one, a parent and
  child, or two children of one parent) and its owner is not the page's business; a category target is matched
  against the server's reading too. A page with no category, or no name, gets nothing. **No new flag:** the
  placement's switch is its `ads.inventory` entry, closed by default, and a row stored before the placement
  existed reads it as closed (`AD_PLACEMENTS_ADDED_LATER`). An organization's Enhanced Profile keeps other
  advertisers off this place as it does off the product feed; one listing's own Enhanced profile is TASK-326.
  A relevance floor is not built: relevance already orders the auction, and no document states a number.
  Drawn by `AdSlot` at the foot of the web listing page and under the phone's product-feed slot.
- **Pricing rule (`ADS-4`; built by TASK-315).** `clearingPrice` still clamps a bid to the fee row when the
  candidate cache is built; `ads.auction_pricing` (`first`, the default, or `second`) is read at the auction.
  Under `second`, `secondPriceMinor` charges each winner `ceil(bid × runner-up's rank ÷ its own rank)` — rank is
  proportional to the bid — never under the fee row's minimum, never over the bid, at least one minor unit. The
  runner-up is the next bidder ranked below that is **another advertiser's**; with none, the price is the floor,
  and with no floor either the bid stands. The ranking is untouched. The price travels on the win: a CPM
  impression reserves it, and the impression's record carries it, so a CPC click is charged it. An unreadable
  row is first price. Edited on Monetization ▸ Ad Auction & CPC.
- **Targets an advertiser can choose (`ADS-1`, `ADS-4`; built by TASK-316).** The campaign form draws boxes from
  `GET /businesses/:id/ads/targeting-options` (marketing permission): the listing's own categories and their
  parents, the areas above its place, and the interest catalogue in the reader's language. A choice a campaign
  carries that is no longer offered rides back in a hidden field. At the serve, `AdServer.factsFor` completes
  what the page said **only when a campaign that could serve asks**: a stated category gains its ancestors, so a
  campaign aimed at a parent serves on a child's page; and the home feed, which has no place of its own, hands
  over the edge's coordinates (`viewerPoint`), which become the containing place and its ancestors. With
  advertising off or the placement closed neither lookup runs, and nothing about the point is stored.
- **Ad credits (`ADS-4`; built by TASK-318).** `ad_credits` is append-only by trigger: `grant` (an administrator,
  with a source and a reason), `apply` (one per invoice) and `void` (one per grant). The balance is their sum per
  advertiser and currency, read under `pg_advisory_xact_lock('ad-credits:<business>')`, which the invoice run, a
  grant and a void all take. A credit **buys back auction spend**: when `invoiceUnbilled` raises an invoice,
  `applyAdCredit` takes the smaller of the balance and the auction part, `ad_invoices.credit_minor` records it,
  and `amount_minor` — what is charged — is already net (`ad_invoices_parts_check` re-created with the credit
  term). Email placements and network spend are not credited. The revenue split is apportioned over what is
  charged, so credited advertising is not revenue; an invoice a credit covers in full is `paid` as it is raised,
  with no ledger row and no card touched. A void takes back the smaller of the grant and the balance, since what
  invoices already spent stays spent. `GET /businesses/:id/ads/credits` (billing permission) and
  `/admin/ads/advertisers/:id/credits`, `/admin/ads/credits/:id/void`; both writes are audited in their
  transaction. Lead credits (`SVC-2`) are grants with source `lead` in the same ledger.
- **Card retry (`ADS-4`; built by TASK-318, q516).** `ads.card_retry_days` lists the days after each decline on
  which the daily run charges the saved card again (`adCardRetryAt`); it ships `[]`, which is never.
  `ad_invoices.next_retry_at` holds the instant; `AdInvoiceService.retryDue` moves a due invoice back to `pending`
  under its lock and charges it as a new attempt (new intent, new ledger row). `no_method` is never retried, an
  organization's invoice follows its contract, and paying by hand clears the schedule.
- **Ad policy (`ADS-4`; built by TASK-319).** A rejection names a rule from `AD_REVIEW_REASONS` beside its
  free-text note, stored as `ad_campaigns.review_reason` and cleared by an approval; a reviewer who picks none
  rejects for `other`. **The reason is not a field of `AdCampaign`:** the phone app already on devices parses
  that shape strictly, so it travels on its own read (`GET /businesses/:id/ads/campaigns/:id/review`, asked only
  for a rejected creative) and beside the campaign on the console's detail. `ads.restricted_category_ids` lists
  the categories whose listings may not advertise: `CampaignService.submit` refuses (`restricted_category`,
  403) a campaign whose subject is filed under one or under anything below it, before pricing or billing is
  asked. The list ships empty, and then the listing's categories are not read at all. **A promotion bought
  by a business meets the same rule** (`PromotionService.purchase`, through the one function both call,
  `campaigns/ad-policy.ts`): refused with the same reason after ownership is checked and before the campaign row
  is written or a card is asked, so nothing is charged. An organizer's own Event Boost is not asked: it has no
  listing of its own, and whether a venue's category should refuse a person's boost is undecided.
- **Super Admin for advertising (`ADS-4`; built by TASK-320).** Advertising ▸ Advertisers ▸ one advertiser
  (`/advertising/advertisers/<businessId>`, no §40 node of its own) reads the credit ledger and that business's
  invoices on `permission.ad.read`, and grants or takes back a credit on `permission.ad.manage`; "take back" is
  drawn only for a grant nobody voided while its currency holds a balance (`voidableGrantIds`), and the amount is
  the API's. A campaign's page gains **Performance** — `GET /admin/ads/campaigns/:id/report`, the advertiser's own
  report for the last thirty UTC days, with invalid clicks, click-through rate and average cost per click — and
  **Cancel for good**, `POST /admin/ads/campaigns/:id/cancel`, for an auction campaign only: the transition table
  always allowed it and no route took it. A paid promotion is refused (rejecting it in review refunds it; what a
  live one's cancellation owes its buyer is open). `GET /admin/ads/invoices` pages businesses' invoices.
- **Matching businesses (`SVC-2`; built by TASK-321).** `GET /me/service-projects/:id/matches` offers the
  businesses a project could be sent to. `SERVICE_PROVIDERS.near` — the business module filtering its own table —
  answers published, claimed listings filed under the project's `category_path` within
  `services.lead_rules.nearbyRadiusKm` of the work's rounded point, the mirror of Nearby Jobs; `ProjectService`
  drops any that already holds a lead, asks each the verdict `send` asks (`eligible` only), measures each with
  `computeResponseMetrics`, and orders them with `rankServiceMatches`: best responder, the faster of two alike,
  the nearer, the unmeasured last. At most as many as the project may still be sent to
  (`maxBusinessesPerProject` less its direct leads). A match carries its distance, never a coordinate, and is a
  suggestion — `send` asks every verdict again under its lock. On the web the send panel draws each as an
  unticked box beside the business the request started from; the phone's panel is TASK-321b.
- **Sponsored quote requests (`SVC-2`; built by TASK-322).** `quote_flow` joins `AD_PLACEMENTS` (listings only,
  closed until its `ads.inventory` entry opens it). `ProjectService.matches` asks `SPONSORED_UNITS` with
  `onlySubjectIds` — the matches it has already judged — so a campaign can only promote a business that would
  have been suggested anyway; promoted matches are drawn first, in the ad server's order, labelled `sponsored`
  (`withSponsoredFirst`), and each served unit is remembered on the server in `service_sponsored_offers`.
  **Being shown costs nothing.** When `send` has delivered a lead to such a business, after the leads commit,
  `SPONSORED_CLICKS.record` judges and charges the click by `ClickService`'s own rules, provided the unit is
  still the one served for that business; a valid click is written to `service_sponsored_leads` with the
  campaign and what it cost. A refused delivery, an invalid click, a unit past its click window or an ads
  outage charges nothing and never fails the send. The client sends nothing about sponsorship, so nothing it
  sends can be forged. (The plan said "in one transaction": the budget counters are Redis, so it is after
  the commit instead, which keeps the rule that an undelivered request costs nothing.)
- **Credit for an invalid sponsored lead (`SVC-2`; built by TASK-323).** A lead recorded in
  `service_sponsored_leads` may have its click asked back by its business, once, with one of four reasons a
  business can do nothing about (`LEAD_CREDIT_REASONS`; "did not hire me" is not among them and cannot be
  sent). `leadCreditRefusal` is the one rule, asked for the read (`GET …/leads/:id/sponsorship`, its own read:
  the lead's shape is not widened, since the phone parses it) and again for the write: not sponsored, nothing
  charged, no window set, already asked, window closed. `services.lead_credit_rules.windowDays` has **no
  default** — until the owner sets it nobody can ask. The request fixes the amount (the click's charge rounded
  down to whole minor units) and the currency of the campaign it was charged to, which must be that business's
  own (`AD_LEAD_CREDITS.campaignOf`). An administrator decides at Services Marketplace ▸ Leads ▸ Credit
  requests; an approval calls `AD_LEAD_CREDITS.grant` **with the deciding transaction**, so the request is
  marked approved and the `ad_credits` grant (source `lead`) is written together or not at all, and a request
  already decided is refused under its row lock. Never cash.
- **Per-listing subscriptions (`PLAN-4`; built by TASK-324).** `business_id` on `user_subscriptions` and
  `billing_subscriptions` is nullable: null keeps today's meaning (the account, every listing). A value is an
  **add-on** bought for that listing: a plan some active plan of the audience names in `addons`
  (`listingAddOnPlanIds`), sold at `POST /businesses/:id/plan-subscriptions` under `permission.billing.manage`
  and charged to the buying member's saved card. A listing holds a plan once whoever pays (a partial unique
  index per table, beside the account's own), several add-ons are several subscriptions, and any billing
  member may cancel one. `EntitlementMatrixService.resolve(owner, audience, businessId)` merges the owner's
  account plans with the listing's rows; the account's own read excludes listing rows, so an add-on is read at
  its listing and nowhere else. The listing reaches the matrix as `PlanHolder.businessId`, which the business
  subject guard writes — so, like the holder itself, it applies only while `business_plan_holder` is on. The
  merged matrix is cached per listing with a digest of the account matrix it was built on, so a change to the
  owner's plans can never be answered from a stale merge; a change to the listing's add-ons drops the
  listing's entry (`subscription.changed` carries `businessId`). The dashboard reads its own shapes
  (`ListingPlans`): `BillingSubscription` is parsed strictly by the phone and is not widened.
- **Super Admin for plans and add-ons (`PLAN-4`; built by TASK-329).** The plan form picks add-ons by name
  (the same audience's other plans; one it already names but the list no longer offers stays ticked). Each
  plan has a subscribers page (`GET /admin/plans/:id/subscribers`: entitling rows and rows in dunning, with the
  listing an add-on belongs to) carrying the two writes that had routes and no screen: **grant**
  (`POST /admin/users/:id/subscriptions`, now with an optional `businessId` for one listing) and **end**
  (`DELETE /admin/subscriptions/:id`). Both are audited and announce `subscription.changed` with the listing,
  so the account's and the listing's entitlement entries are dropped. Ending a purchased subscription stops
  what it entitles only; its billing stays the provider's, and the page says so.
  **The grant's account is found on the page**: the Users console's lookup (`UserSearch`, a GET form on `?q=`
  over `GET /admin/users`, `permission.user.read`) sits above the grant form and starts its account box with the
  id it found — by id, address or number, matched exactly. There is no search by name: the address and number
  are behind a blind index, no read lists accounts by name, and who may browse people is PRD §12 q722.
- **Branded profile, completed (`PAGE-2`; built by TASK-325).** *Highlights* are edited in the dashboard:
  `GET /businesses/:id/highlights/options` answers `business.highlight_keys` where the listing is beside what
  the listing holds (ungated; the write keeps `@Requires('highlights')`), and a key since removed from the
  vocabulary stays listed so saving does not drop it silently. *Meet the owner* is drawn on the consumer page
  only while `upgrades.branding` holds, its photograph resolved like any other picture. The slideshow takes
  **one video** of the listing's own (`BRANDING_SLIDESHOW_MAX_VIDEOS`): its id travels in
  `slideshowMediaIds` with the photographs, so no wire shape and no column changed; the logo stays a picture.
  A video may be chosen while it is still being transcoded or moderated, and the page plays it only once the
  media pipeline has approved it, transcoded it and not marked it sensitive (`pickVideo`) — never autoplayed,
  nothing loaded until asked.
- **Enhanced profile (`PAGE-2`, `ADS-4`; built by TASK-326).** One feature key,
  `page.no_competitor_ads` (business audience), that no plan grants until the builder ticks it; "bundled with
  the Branded rights" is that plan's other cells (`branding`, `highlights`), not code. On the `business_page`
  placement the ad server asks the listing's module (`BUSINESS_BRANDING.keepsCompetitorsOut` →
  `PageUpgradesService`) after the cheap refusals and serves nothing when the answer is yes — or when it
  cannot be read, so a page somebody paid to keep clear is never sold on a failed lookup. When the add-on
  ends the page is sold again within the entitlement cache's lifetime. A page asking about its own listing
  names it (`EntitlementContext.listingId`), so add-ons bought for that listing (TASK-324) count on its own
  page whatever the plan-holder switch says; before this the public page read only the owner's account plans.
  **The dashboard says so** on Listing ▸ Page upgrades, one line drawn only while the right is held, from a read
  of its own (`GET /businesses/:id/page/advertising` → `{ competitorAdsRemoved }`, `permission.business.edit`)
  that asks the same port the ad server asks. It is not `GET /me/can?businessId=` — no route gates the key, so
  that read would answer for the caller's own account and miss a listing's add-on — and not a field of the
  listing projection, which the installed phone app parses strictly. A failed read draws nothing.
- **Verified licence (`PAGE-2`, `VER-2`; built by TASK-327).** A licence is fields: trade, issuing authority
  and region in `verification_licences` (keyed by the verification, written once with the request), with the
  number in the request's `reference` and the expiry in `expires_at`. The API keeps them optional (a reviewer
  may still set the expiry with the decision) and refuses them only on a request that is not a licence; the
  dashboard's form asks for all five (`licenceFormProblems`). **Evidence is the listing's own media** — a
  document id that is not, whoever's it is, is one refusal. `verification.license_requires_plan` (off) makes a
  licence request ask the listing's plan and add-ons for `licenses`; off, the badge is open to every listing as
  before. **Expiry is one statement** (`expireVerificationRows`): rows past their date become `expired`, and a
  badge is cleared only when no other approved, unexpired row of that kind stands behind it, so a renewal keeps
  its badge when the old row lapses. `LicenceSweepService` runs it on the business module's existing daily job
  (after the permits), announces a listing whose badge went, tells the owner and the filer
  (`business.license_expired`), and warns `verification.license_expiry_notice_days` ahead
  (`business.license_expiring`) — each once, keyed by the verification, and not for a licence a later approval
  already covers. `GET /businesses/:id/licence` (public) answers what stands behind the badge, and the review
  queue reads the fields beside the number. **A badge whose paid right ended is withheld, not revoked.** The
  same daily pass (`LicenceSweepService.reconcilePaidRight`, after the expiries) asks, for every listing holding
  the badge, the two questions a request is asked — the switch where the listing is, then `licenses` on its plan
  and add-ons — and where the switch is on and the right is gone it clears `license_verified_at` and remembers
  the instant in `licence_badge_suspensions` (one row per listing; migration `1789020400000`). The verification
  stays `approved`. When the right is back, or the switch is off again, the pass returns the badge with its
  original instant if an approved, unexpired licence still stands, and deletes the row either way. An answer
  that cannot be read neither takes nor returns a badge. It is a pass and not a listener because a right ends in
  ways that announce nothing here (a period running out, a revoke, a cell unticked, the switch turned on).
  Nobody is told yet: no template exists for it. **Turning the switch on therefore takes away, at the next daily
  run, every badge whose listing holds no `licenses` right, including badges earned while the badge was free.**
- **Reservation fees (`RST-8`; built by TASK-330, answering q537).** A reservation has recorded what its
  policy says is owed since TASK-081a; now a person holding `permission.reservation.manage` decides it once at
  `POST /businesses/:id/reservations/:reservationId/fee`: charge it in full, in part, or waive it, with a
  reason. `reservationFeeRefusal` is the one rule for the read and the write: nothing due, already decided,
  no window (`reservation.fee_charge_rules`, **no default**), window closed, more than the policy fixed, no
  held card. A charge is also refused with no `fee_schedule` row on the new `reservation_fee` stream (the
  rate is the owner's) and for a venue with no payable account. The decision row
  (`reservation_fee_charges`, one standing answer per reservation by a partial unique index) and its
  `admin_audit` entry commit **before** money moves; then `RESERVATION_FEE_BILLING.charge` takes it off
  session from **the card the table was held with** (`savedMethodId`, never the payer's default), and on
  success `payOut` records a `payout` row and transfers the amount less the platform's share to the venue's
  Connect account. Every money call is keyed by the decision. A declined card leaves a `failed` row and the
  fee open; a charge the bank has not answered, and a share that could not be sent, are settled on the next
  read. Nothing charges a guest on its own. The guest-facing sentences on web and phone now say the venue
  may charge the fee to the held card, before a card is entered and on the booking.
  **A charged fee can be refunded from the same screen (2026-12-29).** The same permission gives a
  `succeeded` charge back **in full** at `POST /businesses/:id/reservations/:reservationId/fee/refund`, with a
  reason; never in part (PRD §12 q1523). `reservationFeeRefundRefusal` is the one rule for the button and the
  write: not charged, waived, not settled, already refunded. The refund is its own row
  (`reservation_fee_refunds`, migration `1789020420000`; one standing refund per charge by a partial unique
  index over `succeeded` and `pending`, a `failed` one kept beside the next try), written `pending` with its
  `admin_audit` entry (`reservation.fee_refund`) under the reservation's lock **before** money moves. Then
  `RESERVATION_FEE_BILLING.refund` calls `RefundService` — the finance desk's path — for what is left of the
  charge, keyed `reservation-fee-refund:<refund id>`, so the `refund` ledger row, the provider's refund and
  `chargeReturned` happen in one place and no commerce table is read from the restaurant module. Money that
  had already gone back by another door reads as refunded; a refusal is a `failed` row; an answer that never
  came leaves the row `pending` and the next read asks again with the same key. The fee's decision stays
  `succeeded` and stays the reservation's one answer, so a refunded fee is not charged again. The payout now
  names the charge it paid (below), is skipped for a charge with a refund standing, and is not sent for a
  charge the ledger says is `refunded`.
- **Server sections and rotation (`RST-8`; built by TASK-331, answering q877).** Whose turn it is is a
  **read over what already happened**: each live section's seatings in the venue's own day
  (`FloorRotationStore.standings`: last seated, guests at its tables now, guests today; a party counts once
  per section it touches), ordered by `rotationOrder` under the venue's rule (`last_seated` by default,
  `current_covers`, `total_covers`; every rule falls back to who was sat longest ago, then a fixed order).
  Nothing stores a queue, so seating a party anywhere is the whole update. A server marked off
  (`table_section_duty`: a row is off, none is on) and a section with no server are never suggested.
  `GET /businesses/:id/floor/rotation` is ungated; choosing the rule carries `@Requires('guest_manager')`;
  sending a server off or back carries nothing. `GET …/floor/servers` lists the people holding the
  reservation permission at the business by display name, which is what lets the floor set-up choose a
  section's server.
- **Inbox automation (`INB-2`; built by TASK-332, PRD §12 q1520).** A business keeps one settings document
  (`inbox_automation`: instant reply, away message, follow-up steps) and its saved replies
  (`inbox_saved_replies`), written through `/businesses/:id/inbox-automation` and `/saved-replies` at
  `permission.inbox.manage`. A `message.sent` listener records which side wrote
  (`inbox_thread_activity`), then: a customer's first message gets the instant reply once per thread; a
  customer writing while the business is away gets the away message once per away period; a business
  message schedules its follow-ups as rows (`inbox_follow_ups`, unique on thread, anchor and step) with the
  words frozen. A customer's message stops every waiting follow-up, and an opt-out word (`STOP` and the
  like, alone) stops them for good in that thread. A sweep on the `messaging-retention` queue
  (`inbox.automation_sweep_cron`) judges each due row again with the pure `followUpVerdict`, moves it out of
  `pending` first and only then writes the line, so nothing is written twice. Every automatic line is a
  `system` message whose text begins by saying it is automatic. The limits are `inbox.automation_rules`,
  which has no default: until it is set nothing can be saved and nothing is sent. **The customer is told by
  email and push** with `business.automatic_reply` (no `inbox` channel: the line is already in the thread),
  sent to the thread's `member` rows who have not muted it, with ids and which line and never the words, keyed
  by the claim that wrote the line (`instant:<thread>`, `away:<thread>:<message instant>`,
  `follow-up:<row id>`) so a retried job enqueues once; the template is seeded with no copy and switched off,
  and a person's own reply in a business thread still sends the customer nothing outside the app. **A booking
  stops a sequence**: the listener hears `reservation.updated` (`confirmed`), `service_appointment.updated`
  (`requested`, `confirmed`) and `venue.booking.updated` (`requested`, `accepted`, the actor being the
  customer unless they work at the business) through the pure `inboxBookingOf`, stamps
  `inbox_thread_activity.customer_booked_at` on that person's threads with that business and stops the
  sequences that began before it (`customer_booked`); the sweep reads the stamp again when a line is due. No
  other module's table is read. Not built: SMS copies (q1340); a reservation made by a guest with no account,
  and a waitlist party, stop nothing.
- **AI-drafted replies (`INB-2`, `AI-1`; built by TASK-333).** `POST /businesses/:id/inbox/:conversationId/reply-draft`
  (`permission.inbox.manage`) and `POST /reviews/:reviewId/reply-draft` (whoever may reply) answer
  `{ draft, aiAvailable }`. The draft fills the reply box on the dashboard; no route sends or posts one, so
  the person's own Send is the approval. Each calls `AI_ENGINE.run` once through `runBounded`
  (`inbox.reply_draft_timeout_ms`) with the prompt named by `inbox.reply_draft_prompt_key` or
  `review.reply_draft_prompt_key`. A thread's model input is who spoke (`customer`, `business`, `system`)
  and the words of its latest messages; a review's is the rating and the words. Any refusal by the engine
  (the kill switch, no such prompt, a quota, a timeout) is "no draft". No prompt is seeded, so no draft is
  offered until an administrator writes one. The phone's review replies and business thread screens call
  the same two routes on a press and fill their reply box; both clients read the answer with
  `replyDraftTextOf`, and the phone puts a draft below words already typed (`replyBoxWithDraft`).
- **Receptionist call minutes as a plan quota (`AIP-1`, `PLAN-2`; built by TASK-334).** A new quota key,
  `receptionist.minutes`, sold to the business audience. On an inbound call the receptionist asks
  `can()` as the owner without spending: at the limit the call is not answered (recorded `refused`) until
  the period resets, and `GET /businesses/:id/receptionist/minutes` tells the dashboard why. When a call the
  receptionist worked ends, one unit is spent per started minute, capped per call, and counting stops at
  the limit. A plan with no cell for the key is not metered, so existing receptionists keep answering. A
  count that cannot be read never stops a call. Guest texts have no quota: nothing sends a guest a text
  yet (PRD §12 q1340).
- **A budget per location on a brand campaign (`ADS-5`; built by TASK-335).** `ad_campaign_location_budgets`
  holds a daily amount per campaign and location, written whole through
  `PUT /organizations/:id/ads/campaigns/:campaignId/location-budgets` (its own read beside it; nothing is
  added to `AdCampaign`). The candidate cache reads the budgets once per build. At a serve, the locations
  that state a budget are read in one `MGET` and those whose spend today has reached it are left out before
  the brand's location is drawn (`locationsWithBudgetLeft`), so the others go on serving. Spend is counted
  under `loc:<campaign>:<location>`: a CPM impression when it is taken from the line, a CPC click when it
  is charged. The contract line's cap is unchanged and still applies to all of them together. A counter
  that cannot be read draws every location.
- **The operator's read of those budgets (`ADS-5`; TASK-335, 2026-12-29).**
  `GET /admin/ads/campaigns/:campaignId/location-budgets` (`permission.ad.read`, on
  `AdminAdContractsController`) answers the same `{ budgets }` for any organization's campaign: an empty
  list for a campaign that states none, 404 for a campaign that does not exist. It is a read of its own, so
  `AdCampaign` and the admin campaign detail gain no field. The console draws it as a "Budget per location"
  panel on Advertising ▸ Campaigns ▸ a campaign, only for a brand campaign (one that promotes an
  organization), by listing id. Read-only: stating a budget stays the organization's, and no document gives
  an operator the write.
- **A brand's public page and store locator (`ADS-5`; built by TASK-336, PRD §12 q973).**
  `GET /organization-pages/:organizationId` is public and on its own path, apart from the console's
  `/organizations`. It answers an **active** organization's name and description and its active locations
  whose listing is published; anything else is a 404. With `?lat=&lng=` the locations are nearest first
  with a distance each (`orderOrganizationLocations`, pure), otherwise by name; at most 200 are listed, the
  nearest ones. `GET /organization-pages/by-listing/:businessId` tells a listing's page which brand to link
  to, only when that brand lists more than one shop. The web page is `/brands/<id>`, open signed out; the
  visitor's point is asked for by a button, rounded to three decimals and kept only in the address.
- **Results by location and by location group (`ADS-5`; built by TASK-337).**
  `GET /organizations/:id/analytics/locations` (the dashboard's permission) answers, for each summed
  metric of the organization dashboard, its total over the range, each location's part, and
  `unattributed`, with `total = Σ byLocation + unattributed` on every row (`resultsByLocation`, pure). A
  listing's day-grain facts count on the days it was a location, asked of the business module through
  `ORGANIZATION_LOCATIONS.locationDaysOf` — the same pick, day by day, that derives the organization's own
  facts — and are read in one query (`factsOfSubjects`). Groups come with their members; a group's figure
  is the sum of its members' and groups need not add up, since a location may be in several.
- **The same breakdown in the organization's CSV export (`ADS-5`; TASK-337, 2026-12-29).**
  `GET /organizations/:id/analytics/export` appends three columns to the six every analytics CSV has —
  `breakdown`, `breakdown_id`, `breakdown_name` — and, after the daily rows, one row per metric and
  location (`location`, a zero included), `unattributed` ("Not attributed to a location", only when the
  locations do not account for the whole total), `total`, and one per location group (`location_group`).
  The rows are built by `organizationBreakdownCsvRows` over the same `byLocation` read the page draws, for
  the range the dashboard resolved, and every metric is in the file where the page shows one at a time.
  Nothing is reordered: a daily row keeps its six cells and leaves the three new ones empty; a breakdown
  row is a total over the range, so its `date` is empty. A reader that sums `value` without looking at
  `breakdown` would count a figure more than once, which is why the cell exists. The business, group and
  network exports are byte for byte what they were. Every cell still goes through `toCsv`/`csvCell`, so a
  location or group name that begins like a formula is made inert. Not on the phone, which has no
  organization console.
- **Merchant vouchers, first part: the offer and its review (`PAY-4`; TASK-338, PRD §12 q1517).** One
  object for a deal (`face > paid`, with a promotional end date) and a gift certificate (`face = paid`).
  `voucher_offers` holds what a business wants to sell; `POST /businesses/:id/voucher-offers` writes a draft,
  `POST …/:offerId/status` submits, withdraws, pauses, resumes or ends it, and `POST
  /admin/voucher-offers/:offerId/decision` (audited) approves or rejects. An offer is rewritable only as a
  draft or after a rejection. The limits are `voucher.rules`, which has no default; the fee stream is
  `voucher_fee` and the ledger type `voucher`. The money rules are pure contracts functions
  (`voucherBalance`, `splitVoucherRedemption`, `voucherRefundableMinor`): paid value is spent first and never
  expires, promotional value ends on its date, the merchant is paid the paid part less a fee taken in
  proportion (`floor(fee × paid redeemed ÷ paid)`), and a refund returns only unredeemed paid value. The
  terms and the fee are copied onto the voucher at purchase.
- **Merchant vouchers, second part: the money (`PAY-4`; TASK-338).** `POST /voucher-offers/:offerId/purchase`
  (signed in, `Idempotency-Key`) is refused before anything is written unless vouchers are open, the offer
  is on sale, the business has a payable account and a `voucher_fee` row prices it; it then counts the sale
  under the offer's lock, inserts a `pending` voucher and starts an on-session checkout
  (`VoucherBillingService`, a `PlatformChargeService` seller with no payee on the charge). A pending voucher
  becomes `active` when its payment is read as succeeded — `POST /me/vouchers/:id/confirm` or the next
  `GET /me/vouchers` — so no webhook wiring is needed; a failed one is cancelled and its place under the cap
  given back. `POST /me/vouchers/:id/code` shows a fresh code (stored as a hash; the one before stops
  working). At the counter, `POST /businesses/:id/vouchers/check` and `…/redeem` (`permission.gift.redeem`,
  token-guessing throttle, the code in the body) redeem an amount under the voucher's row lock by
  `splitVoucherRedemption`; the transfer for the paid part less the fee goes out after the commit, keyed
  `voucher-payout:<redemption>`, and one that failed is resent by `POST /admin/vouchers/:id/payouts`.
  `POST /admin/vouchers/:id/refund` (`permission.refund.issue`, audited) closes the voucher and returns its
  unredeemed paid value, keyed `voucher-refund:<voucher>:<amount>`, and retries a refund that did not go
  through. The table's CHECKs bound redeemed, fee taken and refunded amounts. On the consumer site a
  listing links to `/biz/<slug>/vouchers` (open signed out; buying asks for a sign-in), where an offer is
  bought with Stripe Elements and confirmed, and `/vouchers` lists a person's vouchers with their balance
  and a "Show the code" button.
- **Merchant vouchers, third part: holds, a buyer's refund request, and the console (`PAY-4`; TASK-338,
  PRD §12 q467, q1522).** Migration `VoucherHoldsAndRefundRequests` adds `vouchers.hold`
  (`dispute` | `charged_back` | NULL, with `hold_dispute_id` and `held_at`) and the table
  `voucher_refund_requests` (`open` | `approved` | `declined`, at most one open per voucher by a partial
  unique index; no words of the buyer's, and no name).
  - _Disputes._ `DisputeWebhookHandler` calls `VoucherService.disputeOpened` / `disputeClosed` for a charge
    of type `voucher` (found by `vouchers.transaction_id`). Opened: `hold = 'dispute'` and the code is
    emptied. Won: the hold is lifted and the buyer asks for a new code. Lost: `hold = 'charged_back'`, which
    is final whatever order the events arrive in; TASK-340's recovery takes back what the business was paid.
    While held, `revealCode`, `check` and `redeem` answer the existing `not_active`, `refund` answers
    `nothing_to_refund` (the bank holds the money), and `retryPayouts` sends nothing. **The hold is not a
    value of `VOUCHER_STATUSES`**: the phone app already installed parses a voucher's status against that
    list, so a new status would fail every voucher it reads. `Voucher` and `VoucherAtCounter` are unchanged.
  - _The buyer's read._ `GET /me/vouchers/standing` answers, per voucher, `hold`, the newest refund request,
    `mayAskRefund` and `refundableMinor` (`VoucherStandingListSchema`) — a read of its own, for the same
    reason.
  - _A refund request._ `POST /me/vouchers/:id/refund-request` (the buyer; no body) is judged by the pure
    `voucherRefundAskVerdict` under the voucher's lock: the rules must state `refundRequestDays` (an optional
    field of `voucher.rules`; absent, asking is closed), the voucher must be active, not held, with paid
    value unspent, inside that many days of its purchase. It records the request and **moves no money**;
    asking again while one waits answers that one. `POST /admin/vouchers/refund-requests/:requestId/decision`
    (`permission.refund.issue`) approves — which **is** `VoucherService.refund`, re-checking under the lock
    that this request is still the open one, closing the voucher, marking the request approved in the same
    transaction and returning what is unspent *then* — or declines with a reason (audited
    `voucher.refund_request.decline`). An administrator's direct refund of a voucher answers its open
    request as approved. A request whose voucher has nothing left to refund stays open for a decline.
  - _The console._ `GET /admin/vouchers?view=refund_requests|money_owed|held|recent`
    (`permission.finance.manage`, newest 100, no buyer named) feeds a "Sold vouchers" panel on Money ▸
    Gifts: Refund (naming the amount; a retry when a closed voucher's refund never went out), Retry payouts,
    and Approve / Decline on a request, each its own Server Action. On the consumer site `/vouchers` draws a
    held voucher's sentence in place of the code button, and the request's state or the "Ask for a refund"
    button when `mayAskRefund`.
  - **Not built:** the hold and the refund request on the phone's wallet (it shows the voucher as before,
    and a held voucher's code is refused with the API's sentence); a notification of the answer; filing a
    disputed voucher with Trust & Safety; any automatic refund.
- **Vouchers (`PAY-4`).** As built by TASK-338 (above): `voucher_offers` are a merchant's offers, `vouchers`
  what was bought, and `voucher_redemptions` an append-only list of the parts spent. Paid value is drawn
  first.
- **Click-outs (`MON-6`; built by TASK-339).** An Order tap was already a logged referral
  (`restaurant_order_referrals`, ADR-132), and a partner's reported order is a `pending` ledger row that the
  partner's statement settles or rejects (ADR-167) — that statement is the approval; no time-based
  "approved" state was added, because the money is real only when the partner says it owes it. TASK-339
  adds the **booking** links: `POST /businesses/:id/click-outs` (public, throttled, 204 always) writes
  `outbound_clicks` — listing, kind (`appointment_booking`, `venue_booking`), surface, and a page-made token
  that is unique, so a click is recorded once. No account, no address and **no destination**: the link the
  visitor follows is the one the listing's own read gave the page, the API never redirects (so there is no
  `/out/<id>` route and no open redirect), and the link opens whether or not the count is written.
  `GET /businesses/:id/click-outs/summary` and `GET /admin/click-outs/summary` count them by kind and by
  day. No link is marked as a paid link: no booking partner exists, and the only ordering provider that
  ships (`direct`) cannot earn, so the mark would be untrue today (PRD §12 q1519).
- **Referrals and reported orders as lists (`MON-6`; TASK-339, 2026-12-29).** Reads over rows that already
  existed; no table and no migration. For a business, each on `permission.business.analytics` at the
  listing: `GET /businesses/:id/ordering/referrals` (Order taps, with `reported` when a provider reported
  an order from the tap), `GET /businesses/:id/ordering/orders` (reported orders) and
  `GET /businesses/:id/click-outs` (booking links followed). Each answers `{ items, total }`, newest first,
  `?limit=` up to 100 (50 by default); there is no paging beyond the newest rows. An order carries a
  `standing` from one pure rule, `reportedOrderStanding`: `pending` until a provider's statement decides the
  claim, then `approved` or `rejected`, and `reversed` once the provider cancelled the order. The business's
  order has **no commission**: that is what the provider owes JEIGER. The dashboard draws the three lists on
  Analytics ▸ Referrals and reported orders (`/b/:id/analytics/referrals`), a sub-page of Analytics with no
  nav node and no verb on it. For an administrator: `GET /admin/ordering-referrals` and
  `GET /admin/ordering-referrals/orders` (`permission.plan.read`, with the commission, `status` and
  `reconciliation`) and `GET /admin/click-outs` (`permission.analytics.view`), each for every listing or
  `?businessId=`, drawn on Monetization ▸ Partnerships/Affiliates ▸ Ordering referrals, linked from Ordering
  statements. No row names a person: none of the three tables stores one, and the schemas are strict.
  **Not built:** the "paid link" mark (PRD §12 q1519), and paging past the newest 100.
- **Transfer reversal (`MON-6`; first part built by TASK-340).** When a dispute is lost on a charge whose
  payee was already paid, `PayeeRecoveryService.onChargeLost` (called by the dispute handler, never
  throwing) opens a `payee_recoveries` row for what the payee was sent — at most the lost amount, once per
  (charge, payout) — and asks the provider to reverse the transfer, keyed `recovery-reversal:<id>`. A
  reversal the provider refuses leaves the debt `open`; `deductFor(payee, currency, net, payout)` then
  holds it back from that payee's later payouts, oldest debt first (`offsetRecoveries`, pure), never more
  than the payout. Each payout is decided once (`payee_recovery_decisions`), so a retried transfer sends
  the amount its first attempt was going to. Which payout paid a charge is read from the ledger: a gift's
  payout by `gift_id`, a voucher's by `metadata.voucher_id`; gift and voucher payouts call `deductFor`.
  `GET /admin/finance/recoveries` lists them, and `GET /businesses/:id/earnings`
  (`permission.billing.manage`) is the business's one statement: every `payout` row whose payee is the
  listing, with the platform's share, what was sent, what was held back, and what is still owed.
- **The other sellers, and refunds after payout (`MON-6`; TASK-340, 2026-12-29; PRD §12 q484, q1523).**
  The recovery reads no seller's tables. Each seller tells it, through the `PAYEE_RECOVERIES` port
  (`commerce/recoveries/payee-recoveries.port.ts`, exported by the `@Global()` commerce module and injected
  `@Optional()` and last), which charges a payout paid: `recordPaid(payout, lines)` once the transfer has
  gone, one line per charge with the part of the payout that was for it. The lines are kept in
  `payout_charge_lines` (`PRIMARY KEY (payout, charge)`; migration `1789020410000`) **only when they add up
  to exactly what the payout sent** (`amount − fee` of its ledger row) and only the first time, so no
  recovery rests on an apportionment somebody guessed; a payout with no lines is not recovered from.
  `onChargeLost` finds a gift's and a voucher's payout as before and every other charge's by its lines, and
  never asks for more than the line. Who says what: dues, a tournament entry, a court payment and a
  reservation fee (`ReservationFeeBillingService.payOut`, 2026-12-29: the fee less the platform's share) say
  one line, the whole transfer (one transfer per charge); an event's ticket payout says each collected order's
  face value after discounts and refunds; a campaign's payout says each `paid` donation's gift; a
  settlement's payout says each share's amount less its refunds and its own commission — **only when no
  venue commission came out of the payout**, and never for a cancellation's retained deposit. Those six
  payouts, and the reservation fee's, also call `deductFor` before their transfer: what the payee owes is held back, a debt that takes
  the whole payout sends no transfer and the payout is still `succeeded`. A ticket payout is decided once
  per **event** (a retry records a new ledger row; the Stripe key is the event too), the others once per
  ledger row. **A refund after payout** is `chargeReturned(charge)`: `RefundService` calls it when a settled
  refund has returned the whole charge, and a ticket order's refund calls it always (an order's refund is
  everything left of its face value). It opens the same recovery for the reason `refund`. Nothing here can
  fail a payout or a refund: every call answers zero or false instead of throwing. **Not covered:** a
  settlement payout a venue commission came out of, a retained deposit, payouts made before this release
  (they have no lines), a part refund after payout, and a refund that Stripe reports `pending` and settles
  later (no webhook advances it).
- **The same on the phone (`SVC-2`, `PAGE-2`, `ADS-5`, `PAY-4`, `MON-6`; TASK-321b and the phone parts
  of TASK-328, TASK-336, TASK-338 and TASK-339).** No new API route and no new wire field: every screen
  reads what the web already reads. Each path is the site's own, so a shared link opens the same thing in
  the app: `/biz/:slug/portfolio`, `/biz/:slug/vouchers`, `/vouchers`, `/brands/:organizationId`. Four
  rules the two surfaces both apply moved to `@jeiger/contracts` first and the web calls them:
  `voucherSavingPercent`, `organizationDistanceKm`, `portfolioCostRange`, `playableVideoOf`.
  - _Send panel._ The request screen reads `GET /me/service-projects/:id/matches` when the project can be
    sent and offers each match unticked under the listing the request started from, with its distance,
    its response rate and "Sponsored" where it paid. The cap stays the API's: a business over it comes
    back under "Not sent to".
  - _Listing._ The custom call to action is one of the action row's own buttons, reworded and drawn
    first (`resolveCustomCta` against what the listing can offer); a button the phone does not draw
    (Save, Check in, Create event, View products) is not promoted. The slideshow's video is a tile with a
    Play button; pressing it mounts a WebView holding a page the app writes (`video-page.ts`): one
    `<video>` with the platform's controls, muted, JavaScript off, a policy that loads media and images
    only, and every navigation refused. The app carries no video player, and one clip does not earn a
    native dependency. The portfolio is its own screen, offered when an album is published.
  - _Vouchers._ What a listing sells and what a person holds are native; **the card stays in the
    browser** (q474, q688), so Buy opens the site's page for the listing and the wallet re-reads on focus.
    A code is made by a press, shown as characters and as a QR, and held in the screen's state only.
    The business redeems on the phone's gift counter (`/b/:businessId/gifts`, `permission.gift.redeem`),
    in a panel of its own: `POST …/vouchers/check`, then `…/redeem` with an amount read by the rule the
    dashboard's box uses. An amount over what the check answered is refused before it is sent, and a lost
    answer drops the balance on the screen so the code is checked again.
  - _Brand page._ Locations in name order until "Find the nearest" is pressed; only that press asks for a
    position (foreground, one reading, no system settings sheet), rounded to three decimals and sent to
    the public read alone. The location permission sentence names this use beside the dating fix.
    The organization console's overview links the page for an active organization. The dashboard reads
    the consumer origin at request time from `CONSUMER_SITE_URL`, which the chart derives from
    `hosts.consumer` for `web-business` alone; unset, the link is left out.
  - _Click-outs._ "Book on their site" and a venue's own booking site post
    `POST /businesses/:id/click-outs` with `surface: 'phone'`, no session and one token per link per
    screen visit; the link opens whether or not the count is written.

## 9. Rock-Paper-Scissors Game Architecture (`RPS-*`)

### 9.1 Lifecycle
```
Challenge (from Date Event submit)
  → invitee Accept via form ─▶ game.created ─▶ notify both (Play deep link)
  → invitee Reject          ─▶ event.cancelled ─▶ notify organizer
Game: cycle 1..N (best_of=3, ends when a player reaches 2 wins)
  each cycle: opens_at = now; closes_at = opens_at + cycle_minutes(30)
    both pick within window → resolve → next cycle
    one picks, other doesn't → forfeit cycle to picker
    neither picks            → forfeit match to challengee? (config `rps.double_no_pick = 'cancel' | 'replay' | 'challengee_wins'`; default 'replay' once, then 'cancel')
Result → cost-share binding (winner 0%, loser 100%) → event.confirmed → notify both
```
**TASK-211 (q1335 D1, q1338):** the last line becomes "Result → cost-share binding (winner 0%, loser 100%) → the loser confirms in a pop-up → event.confirmed → notify both".
- The result writes one `rps_payment_confirmations` row for the loser (`answer` NULL). The event stays `PartiallyAccepted`.
- `POST /events/:eventId/rps/confirm` `{ pay: boolean }`, with an idempotency key. Only the user named in a pending row may answer; anyone else, or a second answer, gets 409. Yes fires the existing `rps_resolved` (`PartiallyAccepted → Confirmed`), so settlement, `decidedByRps` and the `commission_rps` stream are unchanged. No closes the row; nothing is charged.
- After No the date stays open. The loser may send `POST /events/:eventId/rps/split` `{ loserPct }`: loser / winner 100/0, 90/10, 80/20, 70/30, 60/40 or 50/50, i.e. the `costshare.pct_steps` values ≥ 50 (no new key). It rewrites the CUSTOM shares and writes a pending row for the winner. The winner's Yes on the same confirm route fires `rps_resolved`; the winner's No returns the choice to the loser. Each step is server-checked: only the loser picks, only the winner confirms a picked split, any other caller gets 409.
- **Cancel the date** (the operator's amendment d): `POST /events/:eventId/rps/cancel`, the loser only, while the result or a choice is theirs. It reuses the existing `organizer_cancel` (`PartiallyAccepted → Cancelled`, the event module's own cancel) through a narrow port, `EVENT_GAME_CANCEL`: the event module's cancel without its edit check (the invitee cannot edit; cost share has proved, against its rows, that this is the person the result asked), with the cancel cutoff, `status = cancelled`, the `EVENT_AUDIT_ACTIONS.cancel` row naming the loser, and `event.cancelled`, which cost share answers with `organizer_cancel` as it does for any cancel. No new event state. Both people get `new.event_decision` ("… cancelled the date. Nobody is charged.").
- `GET /events/:eventId/rps/payment` tells either of the two people where they stand: `asked` (with the question's kind and share), `choosing` (the split steps and Cancel), `waiting`, or `none`.
- Gate (amendment e): confirm, split and cancel answer a result, so none carries `@Requires`; the requires sweep waives all three as `universal`, the reason it gives `GamesController` (gating on `rps.challenge` would refuse the invitee the only way to decline paying). Each needs an `Idempotency-Key` and runs on the `game` throttle bucket.
- No answer: the existing invite-expiry job, re-armed for `event.invite_expiry_hours` from the result, expires the event; nothing is charged.
- The client never names the payer: the row comes from the server's result, and `rps_game_log` stays append-only.
- The web shows the loser an animated pop-up (reduced motion respected), on the game screen and on the event page until answered. The winner sees "Waiting for the other person". The copy is public wording and needs the owner's approval through the prod operator. The phone shows the same pop-up on the play screen and the event screen (TASK-211b), with the web's approved words in the device's language (English, or Spanish on a Spanish device); it reaches phones with the next app build, and until then a phone player answers from the notice's link on the web. An unanswered result still expires without a charge.

### 9.2 Server design
- **Colyseus room `RpsRoom`** keyed by `gameId`; clients join with a short-lived JWT carrying `userId` and `gameId`. Matchmaking is by event ID only (no public lobby).
- **Commit-reveal:** on pick, client sends `commit = sha256(pick || nonce)`; when both commits (or window closes) the room requests reveals; server validates `sha256(pick||nonce) == commit`. Picks never transit in clear before both are committed. All commits/reveals are appended to Cassandra `rps_game_log`.
- **Authoritative timers:** cycle deadlines are stored in Postgres `rps_cycles` and mirrored as Redis keys with TTL; a BullMQ delayed job fires at `closes_at` to resolve forfeits even if no client is connected. The room is a view over this state, not the source of truth.
- **Reconnect:** Colyseus `allowReconnection(client, 300s)`; state rehydrates from DB on room restart. Spectators disabled (`maxClients = 2`).
- **Notifications:** at `game.created`, at each `cycle.opened`, and countdown reminders at configurable offsets (`rps.reminders = [10, 1]` minutes before close) via email/SMS/push. Reminders are cancelled when a pick is committed.
- **Failure fallback:** if the game server is unavailable for `rps.outage_grace_minutes`, the event falls back to scheme `FIFTY_FIFTY` with a notification, so event confirmation never blocks on the game (NFR availability). **TASK-211 (q1338):** the fallback writes a confirmation row for each of the two people; the event confirms when both say yes. One No ends it for both: nobody pays the 50/50, and the date stays open for the organizer's existing edit and cancel until it expires.
- **Trash talk (P84c, `RPS-8`; ADR-098):** an optional generated line per resolved cycle, behind `rps_trash_talk` and shipped off. It is **platform copy shown to both seats**, never a message one player composes for the other — PRD §12 q340's rule is about *relaying* a player's free text, and this is published, the standing `outcomeTextFor`'s hand-written sentences already have. A BullMQ job (`game-banter`, its own queue: `game-forfeit` decides matches) calls `AI_ENGINE.run()` after the decision commits — nothing needing a connection runs under the game row's lock — grounded in the cycle number, the two hands, the outcome, the winning **seat** and the score, and in nothing that could name a person. It is written once into `rps_cycles.banter` by a conditional `UPDATE`, rides `RpsRoomResolvedCycle.banter`, and is the one field of a resolved cycle that may arrive on a **later** read; a line already on screen is never replaced, and the flag is asked again at the read so switching AI off withdraws it.

### 9.3 Client (React Three Fiber / RN)
- Shared game-state hook consumes Colyseus schema; 3D scene renders hands, arena, countdown ring; skins resolved from the virtual-goods catalog.
- Mobile: low-end devices get a 2D fallback flag (`rps.render_mode = '3d' | '2d'`).
- Mobile (P63; its scene replaced by TASK-302, below): React Three Fiber's native `Canvas` over `expo-gl` (the SDK 57 pins are R3F 9.7's peers; PRD §12 q355), drawing the same `ScenePose` as the web from the projection now shared in `@jeiger/contracts` (`toViewState`, `poseFor`, `chooseRenderMode`); the native `RpsPickPanel` is one set of controls under both the GL view and `RpsArena2D`; the sealed pick waits in memory and the keychain (q356); the commitment is `expo-crypto`; cues are rendered WAV assets plus `expo-haptics` (q357); the Play link `jeiger://play/{gameId}` opens `/play/[gameId]` from a push's `data.deepLink` or a universal link, and a signed-out phone signs in and returns through a `next` path checked against the deep-link allow-list.
- Web (P62): the scene is `three` driven from one hook with R3F's shape — a pure `poseFor(state)` and a scene that only applies it — until a stable R3F accepts the app's React (PRD §12 q351); the pick controls (`RpsPickPanel`) are one DOM shared by the 3D and 2D arenas, so keyboard and screen-reader paths do not depend on `rps.render_mode`; the 2D fallback is the config row, reduced motion, missing WebGL 2, or the viewer's choice (q353); the sealed pick waits in memory and `sessionStorage` (q352); the client rules (`rps.render_mode`, `rps.reminders`, `rps.outage_grace_minutes`) are read from `GET /games/:gameId`.
- Web face-off motion (PRD §12 q1345): `face-off-motion.ts` writes damped springs straight to `style` (no React state per frame): the rooted elastic swing (a shear channel trails the lean's speed), the six-coin ring armed by this viewer's Commit, the piano keys (the panel's `rps-tile-*` or the `data-rps-key` row) and the winner's rain; `SWING_MS` replaces `PUMP_MS` on the web, and the sheet waits `SWING_HOLD_MS`. `/games/practice` drives the same `RpsArena3D` from a local view state, each round resolved by a Server Action with `resolveCycle`.
- The web round since TASK-301 (PRD §12 q1504): `packages/ui` `rps-bout.ts` is the bout as data (`RPS_BOUT`, `RPS_MOVES`, `BOUT_S`); `RpsRig`'s `fight` act moves each character by it and `FaceOffMotion.box` stages the same blows on the hall (`Hall.land`). `hall-crowd.ts` is the bleachers and the people. It replaces the rings, and the `tussle`, of the two notes below.
- Mobile arena since TASK-302 (PRD §12 q1505): `apps/web/scripts/build-phone-arena.mjs` builds `play/phone/arena-page.ts` (`FaceOffMotion` + `Hall`, no React) and its markup into `apps/mobile/assets/arena/arena-page.json`, one HTML page with a `default-src 'none'` policy and the round's timings. `FaceOff.tsx` opens it in `react-native-webview`, owns the clock and injects one `PhoneArenaState` at a time (`rps-phone-arena.ts`); the page answers only `ready` or `failed`. Rebuild and commit the page after changing the arena: `phone-arena-page.test.ts` compares.
- The web hall's look since TASK-300 (PRD §12 q1503): `paintRoom`/`paintRings`/`paintStage` draw a dark studio lit by each seat; the note below still describes how it is put together.
- Web arena since TASK-298 (PRD §12 q1502; replaces the `three` scene and the swing/rain of the two notes above): `hall.ts` projects the room and paints it on two 2D canvases around the DOM characters, `hall-look.ts` resolves its colours from the `ScenePose` (tokens, equipped skin and theme), `face-off-motion.ts` directs the round (`PUMP_UP_MS`, `DRAWN_AT_MS`, `BURST_AT_MS`, `ROUND_HOLD_MS`, `ROUND_MS`, the web's own clock; the contracts' `PUMP_MS`/`SHOW_MS`/`REVEAL_HOLD_MS` still belong to the phone) and `RpsRig` in `packages/ui` moves each character by springs. `FaceOff` stages are `live → pump → clash → show`; a seat reads `data-rps-act="clash"` until the explosion, so no winner is named early. The 2D fallback is now a missing 2D context rather than missing WebGL 2.

### 9.4 Virtual goods
`virtual_goods(id, kind, sku, price_coins, price_money_json, rarity, drop_rate)`, `user_inventory`, `coin_ledger`. A compliance guard rejects any catalog item with cash-out semantics; coins are non-transferable except cosmetic gifting.

- **As built (P102a, ADR-146).** `modules/game/economy`, behind flag `virtual_goods` (held `disabled` for the legal sign-off) and feature key `rps.cosmetics`. Tables: `virtual_goods` (kinds `arena_theme | skin | animation | emote | badge`, per-kind `.strict()` assets; `price_money_json` is P102b's), `user_inventory` (`UNIQUE (user_id, item_id)`; source `purchase | gift | drop | grant`), `user_cosmetic_equips` (four slots), `coin_balances` (the snapshot) and the append-only `coin_ledger` (reasons `earn | purchase | spend | refund | adjustment | revoke` — **no transfer**; the P68 trigger, signs and `balance_after ≥ 0`), every coin write under `pg_advisory_xact_lock('coins:'‖user)`; `coinLedgerViolations` is the invariant. The **compliance guard** (`virtualGoodComplianceViolations`: non-cosmetic kind, cash-out/transfer/wager vocabulary in any word or asset key, random-container vocabulary, assets off-schema, a priced default; plus active drop rates ≤ 1) runs on every admin write **and** at every purchase and gift. The **age gate** is hard (`virtual_goods.min_age_years`, never under 18, unknown refused) on buying, gifting (both people), equipping, earning and the room's read. **Earning** is participation (`virtual_goods.earn_rules`, no default; both players of a game decided by play, a UTC-day cap) plus free drops by `drop_rate`; nothing sells a random outcome. A **gift** spends the sender's coins on the recipient's item. The room reads each seat's cosmetics **at join** (`GET /internal/game/rooms/:gameId/cosmetics` → `RpsSeatState.arenaSkin/skin/victoryAnimation/badge`) and relays only owned or default emote ids. `COIN_WALLET` is the port P102b's money purchases credit. PRD §12 q1013–q1018.
- **As built (P102b, ADR-147).** Money buys **coins only**, as fixed **coin packs** in `modules/commerce/coins` (`coin_packs`, `coin_pack_prices` — country row, else global; `coin_pack_purchases` — one row per charge: the coins sold, `credited_at`, `revoked_coins`, `unrecovered_coins`); items stay priced in coins, so `price_money_json` is not built (q1019). Web: `POST /me/coins/purchases` (`@Requires('rps.cosmetics')`, `Idempotency-Key`, **the age gate before the card** via `COIN_WALLET.eligibility`) records a `pending` `transactions` row of type and stream `virtual_goods` (fee via `FEE_ENGINE`) and a PaymentIntent; `payment_intent.succeeded` credits through `COIN_WALLET.credit` once (`coin-pack:<transaction>`). Phone: an App Store consumable or Play one-time product mapped to a pack goes through P78's decider (`applyCoinPack`), credited whatever the flag says (q1021); `GET /me/coins/store-packs` lists them. **Reversals** — the finance console's refund, a lost dispute (an open one holds), a store refund/revocation — call `CoinPurchaseService.reconcile`/`revokeAll`, which takes `coinsToTakeBack` (the reversed share, rounded up; a revocation the whole pack) through `COIN_WALLET.takeBack`, **up to the balance**, keyed by what was already settled; the shortfall is `unrecovered_coins` (q1020). One store product maps to one thing across plans, consumables and packs. `GameModule` is `@Global()` for `COIN_WALLET`. `/admin/coin-packs` (`permission.plan.read`/`.edit`, audited; a code naming money or chance refused).
- **As built (P102c, ADR-148).** The clients: `/games/shop`, `/games/inventory`, `/games/coins` and a gift screen on the web (`apps/web`) and the phone (`apps/mobile`), over `GET /me/virtual-goods`, `GET /me/coins/ledger`, the purchase, gift and equip routes, and coin packs on each client's own rail (web `POST /me/coins/purchases` + Stripe Elements; phone `GET /me/coins/store-packs` + the store session, a `coins` purchase finished as a consumable). What an item is to a viewer is `shopEntryOf`/`shopSections`/`inventorySections` in `@jeiger/contracts` (`virtual-goods-shop.ts`); a SKU becomes a colour or glyph through `cosmeticsLookup`, which parses assets by kind and falls back to `SEEDED_DEFAULT_COSMETICS`. `toViewState` gains `glowOf`/`badgeOf` resolvers and the view state carries `skins.glow` (both seats), `RpsPlayer.badge` and `victory` (the winner's animation, `match_result` only); `poseFor` passes both glows; the HUD draws badges and `RpsVictoryBurst` plays the animation (decoration, none under reduced motion). Both `virtual-goods-stub.ts` files are gone. Gifts go to friends (PRD §12 q1022); the phone's default arena stays theme tokens while catalogue items paint their own colours (q1023).
- **As built (P102d, ADR-149).** The consoles: the item catalogue is the Games landing's "Assets and skins" panel (`permission.games.read`/`.manage`) — each item's look from its assets, create and edit by kind, the guard's 422 reasons worded per reason, and the same contracts guard run over every stored row so one the till would refuse is named; **Monetization ▸ Virtual Goods** (`permission.plan.read`/`.edit`) explains the `virtual_goods` flag against `docs/legal/VIRTUAL-GOODS-SIGNOFF.md` (a typed copy the unit test holds to the document), states `virtual_goods.min_age_years` and `virtual_goods.earn_rules` in sentences beside the config editor, and runs the coin packs. `GET /admin/coin-packs/sales` (new) answers per-pack totals — purchases, credited, coins credited, taken back and **unrecovered** (q1020) — never a buyer. A drop rate is typed as a percentage and kept to `numeric(7,6)`'s six places.

### 9.5 Standings, badges and integrity (`RPS-7`; P64, ADR-072)
- **Read models, recomputed:** `rps_player_stats` (one row per player, every figure derived from `rps_games` by `statsFromOutcomes` — never incremented, so the `rps.result` listener and the nightly job write the same row), `rps_leaderboards` + `rps_leaderboard_entries` (a board per period × region, replaced whole in one transaction), `rps_cheat_reports` (the feed; `UNIQUE (game_id, user_id, kind)`). All four are `modules/game`'s and are rebuilt by the `game-standings` queue in `api-worker` on `rps.stats_cron`: statistics → boards → badges → scan.
- **The rules are `@jeiger/contracts`** (`rps-standings.ts`, property-tested): ranking is wins, then win rate, then fewer forfeits given, then who got there first, then id; periods are the ISO week (UTC) and all time; a fallback game counts only as a fallback and a cancelled one not at all; `rpsBadgesEarned` reads `rps.badge_thresholds`; `detectCheats` reads `rps.cheat_rules`; `historyEntryToViewState` is the projection both clients draw `RpsHistoryRow` from.
- **Who may be listed is profile's answer:** `privacy.hideFromLeaderboard` plus `LeaderboardVisibilityRegistry` (P71 registers Incognito), through `LEADERBOARD_PROFILES`, which also answers the ISO country of `home_location_id` for the regional boards. A contributor that throws, a port that fails, or a port absent from the process hides everyone asked about; the viewer is told (`viewer.hidden`).
- **Badges** go through `EARNED_BADGES` in both directions (`rps_first_win`, `rps_hot_streak`, `rps_veteran`); an administrator's grant or revocation outranks the engine.
- **Cheat findings are cases, never actions:** the scan reads `rps_game_log` through `entriesFor` alone, records a finding once, and files it through `TRUST_DETECTIONS` (trust's rule-originated intake: `reporter_id NULL`, routed like a report, evidence appended, no reporter rules). `TS-2` stays the moderator's.
- **Routes:** `GET /games/history`, `GET /games/me/stats`, `GET /games/leaderboard` (declared before `:gameId`); `/admin/games/{rooms,results,leaderboards,cheat-reports}` under `permission.games.read`, `POST /admin/games/leaderboards/rebuild` under `permission.games.manage` (audited enqueue). Erasure deletes the person's derived rows and keeps `rps_games` (`retained`).

## 10. Dating Engine (`DATE-*`)

- **Candidate generation:** OpenSearch `people_index` query with geo radius, hard filters (age, gender, verified, Date Mode on, not blocked/passed/matched) → top-K → ranking service applies weighted scoring (`dating.weights` config), Premium+ priority and fast-track likes → Redis-cached page.
  - **As built (P65, ADR-073).** The document source is `modules/dating`'s `PeopleSearchContributor` over
    `ProfileModule`'s `DATING_PROFILES` port; every profile-field answer is indexed under
    `attributes.{terms,number,bool}.<field key>` (public answers only, plus the birthdate as `birth_days` and the
    candidate's own `who_i_want_to_date` as `seeking`); `search.index_rules.people` is the maintenance switch and
    `/search` never returns the index (`PUBLIC_SEARCH_TYPES`). The query has three layers — hard (searchable, the
    distance bound, the viewer's seeking against `gender`, mutual seeking and mutual age band, not the viewer or
    anybody blocked/passed/matched), basic (`dating_preferences` columns), advanced/ethnicity (`premium` fields and
    `filters.ethnicity`, handed over only when `can()` allows) — and "show others if I run out" re-runs the hard
    layer alone. Ranking is `rankCandidates` in `@jeiger/contracts`: six terms, `fast_track` as the priority,
    ties by a hash of `utcDay:viewerId`, so the order is deterministic for a viewer for a day and the cache
    (`dating_candidates:{viewer}:{seed}:{fingerprint}`) is a convenience rather than truth.
- **Swipes:** append to Cassandra `swipe_actions`; like quota is `INCR like_quota:{userId}` with TTL to next reset; mutual like detection via a Postgres `likes` unique pair check → `match.created`.
  - **As built (P66, ADR-074).** The current relation is PostgreSQL `dating_swipes` (one row per pair, two
    CHECKs: two actions, an undone row is a pass); the history is `swipe_actions` + `swipes_by_target` in the
    `core` keyspace, written after commit, append-only by the absence of a code path, and the only record of a
    backtrack. The like quota is `QuotaService` under `dating.likes` (`quota:v1:{user}:dating.likes:d<day>`),
    the ceiling the highest `dating.daily_like_quota` across the account's plans (`EntitlementResolver.planIdsOf`),
    "24h reset" the daily boundary in `quota.reset_timezone`, unset refusing likes, `dating.likes.unlimited`
    the bypass. `swipeDecision` (idempotent / `already_swiped`) and `backtrackDecision` (a live pass only, no
    chaining) are contracts tables; every write takes the actor advisory lock and a like the pair lock, under
    which `mutual` is read. `dating.swiped {actorId, targetId, action, mutual}` is published after commit;
    `DATING_LIKES` is the read port P67 verifies through before `match.created`. The `'swipes'` exclusion covers
    every live swipe, like or pass.
- **Match timers:** `matches(expires_at)` + delayed jobs; extend increments `extend_count` up to `match.extend_limit`.
  - **As built (P67, ADR-075).** `dating.swiped {mutual}` is subscribed to by `MatchCreatedListener`, which
    re-verifies through `DATING_LIKES` and `DATING_PROFILES` before `MatchService.createFromMutualLike` inserts
    the pair row under the pair advisory lock and opens the `match` conversation through social's `MATCH_CHATS`;
    the call that attaches the chat runs the effects (the expiry job, `match.created`, `dating.new_match` per
    recipient), so a redelivery never doubles them. Who moves first is `firstMoveDecision` over
    `match.first_move_rules` and the three `MATCH_RULE_INPUT_FIELD_KEYS` (`matchFactsOf`, whatever their
    visibility), stored on the row with the Opening-Move bypass (`firstMoveBypass`: the mover holds an Opening
    Move under the `opening_moves` flag). The window is `expires_at`; the `dating-match` queue's `match-expire`
    job carries the instant and re-checks it under `FOR UPDATE`, and any act that reaches a lapsed row settles
    it first (`settleDue`). The first message (`afterSent` from the send path, `message.sent` as the backstop)
    sets `first_message_at` and ends the timer; extend adds `match.extend_hours` up to `match.extend_limit`
    (`dating.extend`, unset refuses); rematch reactivates an expired row (`dating.rematch`); unmatch is terminal,
    hides the chat and may file a `TRUST_REPORTS` report after commit. `user.mode_changed` pauses and resumes
    (`resumedExpiresAt`, only when both are on). The chat is gated on every send and typing event by
    `matchChatDecision` through social's `ConversationRulesRegistry`, which refuses a gated kind nobody governs.
    `MatchRelationContributor` answers `ViewerRelationRegistry.isMatch` and `DateEventMatchRegistry`
    (active matches only); the `'matches'` exclusion covers every counterpart. Every rule is a pure contracts
    function and every rule value a config row.
  - **A second origin (P87c, `EVT-10`, ADR-108): Instant Match at an event.** `matches` gains `origin`
    (`MATCH_ORIGINS`: `mutual_like`, `event_qr`) and `origin_event_id`, paired by a CHECK and fixed at
    creation. An attendee mints `event_dating_codes(id, event_id, user_id, token_hash, issued_at, used_at,
    used_by, match_id)` — ADR-054's credential, `UNIQUE (event_id, user_id)` so a mint **replaces** the last,
    and **single-use** because the holder presses nothing when it is scanned (PRD §12 q670). Another attendee
    scans it; `MatchService.createFromEventScan` re-verifies both people's Date Mode, decides the same mover
    and the same expiry, inserts under the pair lock, and runs the scan's conditional claim
    (`UPDATE … WHERE used_at IS NULL`) **inside that transaction**, so two people presenting one code make
    exactly one match. **No `dating_swipes` row is written** — nobody liked anybody. The event half is the
    pure `instantMatchDecision` over `dating.instant_match_rules` (§11's "event access rules": which kinds,
    and a window that is `checkInWindow` with its own two offsets), asked once before the code lookup and
    again with the holder; who is at the event comes from `EventAttendanceRegistry.attendingAmong`, the
    optional hook `modules/rsvp` answers, which **refuses the act** when a source throws. The pair's own
    rules stay `SwipeService.assertSwipeable`. §29 sells no tier, so there is no feature key (q543): the
    switch is the `instant_match` flag, `gates: []`, asked in the service at both acts that begin something.
    ADR-108; PRD §12 q668–q672.
  - **A third origin (P105b, `DATE-7`, ADR-161): Dates powered by Bee.** Who is in the pilot is the `bee`
    arm of the `bee_pilot` experiment surface — which contains the flag's `beta` invite list and `countries`
    (ADR-015, ADR-160) — asked by `BeePilotGate`: `expose()` for the person acting (the request's country),
    `assignmentFor()` for anybody else (their profile's country, q1085); no running experiment is "not in the
    pilot" (q1083). A member answers an administrator-curated questionnaire (`bee_questions`, choices only,
    q1082). The first `GET /me/dating/bee/proposals` of a UTC day claims the day and draws: the deck's pool
    (`CandidateEngine.recommend`), minus everybody ever proposed with the viewer and anybody already in
    `bee.daily_proposals` proposals that day, **only people in the pilot with a complete questionnaire**,
    ranked by `beeCompatibility` and cut to `bee.shortlist_size`; the `bee.proposal_prompt_key` prompt (shipped
    unregistered) picks up to `bee.daily_proposals` by tag (`C1`…) from **answers alone**, and any failure
    falls back to the answers' ranking. Every read re-asks the other person (in the pilot, unblocked, in Date
    Mode, not hidden); an accept re-asks `SwipeService.assertSwipeable`, and the second accept calls
    `MatchService.createFromBee`, whose `claim` marks the proposal inside the match's transaction. §29 sells no
    tier (q543), so both mutating routes are waived `universal`; declining is never gated. The cohort manager
    rewrites `bee_pilot`'s `targeting.cohort`/`countries` through `FlagsService.update` (read-modify-write under
    the row lock, `permission.flag.edit`); the questionnaire CMS is `permission.catalog.*`; `/admin/dating/bee`
    is read-only. Erasure removes answers, both sides of every proposal and — new for every flag — the
    person's id from each `targeting.cohort` (q1087). PRD §12 q1082–q1088.
- **Liked You, Notes, SuperSwipe, Spotlight, Discover (as built, P68, ADR-076).** A SuperSwipe or a Note is the
  pair's `dating_swipes` like plus a `dating_like_signals` row, spending a `WALLET` credit and no daily like,
  published as `dating.swiped {action: 'like', signal}` so P67 matches on it; a Note is at most
  `messaging.note_max_length` and passes `NoteReviewRegistry` (P71's hook; none registered allows). Liked You is
  live likes on the viewer the viewer has not answered, Notes and SuperSwipes first; `can('dating.liked_you.full')`
  picks the full shape or the blurred one, which carries no identifying fact at all. Spotlight is a
  `dating.spotlight_minutes` window (queued, never overlapping) in which `rankCandidates` scores
  `(1 + score) × dating.spotlight_multiplier`; both keys ship unset and refuse. Discover is one stored set per
  Discover day (`discoverDayOf`, `discover.refresh_time` in `locale.default_timezone`), drawn from the feed's
  pool by `discover.compatibility_weights` and cut to `discover.recommended_count`; the `dating-discover` job
  only warms it. Liked You and Discover sit behind the `liked_you` and `discover` flags, seeded off.
- **Snooze and Incognito (as built, P71, ADR-079).** One `dating_visibility` row per dater. A snooze (one of
  `snooze.durations`, an optional `snooze_statuses` Away status, behind `snooze_mode`) hides the person twice —
  the indexer's `'snooze'` contributor makes the document `searchable: false` on `dating.visibility_changed`, and
  `CandidateEngine.hiddenFrom` filters every page, cached or fresh, and the stored Discover set — pauses their
  running windows (`pauseFor(…, 'snooze')`, whatever `dating.mode_off_effects` says), keeps the chats writable (a
  pause whose two people are in Date Mode is a snooze pause), and shows matches `counterpartAway`. `resumeFor`
  needs both people in Date Mode and unsnoozed; the `snooze-end` job carries the instant and re-checks it under
  the row lock. **Incognito** (`@Requires('dating.incognito')`) shows the person only to people they liked —
  decided at read time from `INCOMING_LIKES`, never an index hide — and keeps them off the RPS leaderboards; a
  plan change re-asks `can()` now and after the entitlement cache TTL (`incognito-recheck`).
- **Suggest a Date → Date Event:** `POST /events/drafts { type: 'date', matchId }` seeds both participants; **Share Date** reads the confirmed event to populate a shareable, updatable link with an expiring token.
- **Suggest a Date and Share Date (as built, P69, ADR-077).** `POST /events/drafts { type: 'date', matchId }`
  (optionally with `fromProductId`) asks the `suggest_a_date` flag — its targeting is the geo experiment, its
  state the rollback — then `DateEventMatchRegistry.counterpartOf`, an optional hook the dating module answers
  from `matches` (an **active** match the caller holds a seat in; anything else 404). The draft stores the
  counterpart (`event_drafts.invitee_user_id`; CHECKs: a source is a product, a match or both, a match only on a
  `date` draft), and conversion re-asks `date_event.require_match` before writing them as an account participant
  (403 `invitee_not_eligible`); send asks again (P61). **Share Date** is `modules/dating`'s: `POST
  /events/:eventId/share-date` (either dater of a `Confirmed` Date Event with a start; `share_date` flag; no
  `@Requires()`, a safety feature §29 sells no tier of) mints a 256-bit token stored as SHA-256, revokes the
  dater's previous link, seals optional trusted contacts (`share_date.max_contacts`) and sends them
  `dating.share_date` with the URL; `GET /share-date?t=` (public, invitation throttle) reads the event through
  `EVENT_DATE_FACTS` on every request, so a changed venue or time is what the friend sees next, and answers 404
  forged / 410 `share_revoked` / 410 `share_expired` (`share_date.expiry_hours_after_end` past the end);
  `DELETE` revokes, never gated. `event.updated` (`details`, `schedule`) and `event.cancelled` send the contacts
  `dating.share_date_updated` without the link. The Share Date manager is `GET /admin/dating/share-date-rules`,
  `GET /admin/dating/share-dates` (no names or contacts) and a revoke under `permission.dating.manage`.

## 11. Search and Indexing

- Change-data-capture via domain events (`business.updated`, `product.updated`, `event.published`, `profile.updated`) → indexer workers upsert documents.
- Filters map from `attributes/options` taxonomy to index fields at indexing time so admin-added attributes become filterable without code changes.
- **TASK-291 (`TAX-3`, PRD §12 q1499, q1501).** `category_attributes(category_id → categories, attribute_id → attributes, created_at, PK(category_id, attribute_id), both `ON DELETE CASCADE`, index on `attribute_id`)` scopes an attribute to categories beside `category_attribute_groups`, which scopes a family. A category is asked a family linked to it **or an ancestor**, and inside it an attribute with no `category_attributes` rows (anything an administrator made) or with a row on that ancestor path — one pure rule, `scopeAttributeTree` in contracts, applied by `GET /taxonomy/attributes?categoryId=`, the admin tree and the search filter panel through `CategoryService.attributeScope`. `insertYelpAttributeDefaults` (migration `1789018500000-YelpAttributes` and `pnpm db:seed`) seeds Yelp's amenities and per-leaf "Services offered" lists (`docs/research/yelp-attributes.md`) with `ON CONFLICT DO NOTHING`, writing options and links only for attributes the run created, so an administrator's relabel, removed option or removed link survives a re-seed. Twelve carry the feature map §5 filter mappings. The listing's answers are drawn by `listingAttributeSections` (contracts) on the web and the phone.
- Semantic search: embeddings generated through the `ai` module provider abstraction and stored as a `knn_vector` field (`dense_vector` is Elasticsearch's name for it and does not exist on OpenSearch); hybrid BM25 + kNN scoring with admin-tunable blend.
- **P83b (`SRCH-2`), ADR-092.** The blend is OpenSearch's `hybrid` query plus an **inline** `normalization-processor`: a `knn` clause with boosts would not blend, because BM25 is unbounded and a vector score is not. `hybrid` refuses `_score` beside any other sort, so its cursor is an offset bounded by `search.hybrid.paginationDepth` and `fingerprintOf` carries the mode — a keyword ordering and a hybrid ordering of one query are two orderings.
- **`search.vector` is a mapping and needs the index rebuilt**; `search.hybrid`, `search.nl`, `search.voice` and `search.suggestions` are read per search. `RebuildService` builds a new index with the current settings and moves the alias atomically, dual-writing change-data capture into it through a `<alias>-building` marker so nothing landing mid-run is lost.
- Natural-language search resolves a model's answer against the taxonomy and the geography this deployment actually carries; anything unresolved is dropped, and the interpretation is returned so a reader can take it back off. Voice search transcribes through the same provider abstraction and **stores no audio**.
- Suggestions and trending read `search_query_stats`, which carries no account id: a phrase is published only above a k-anonymity floor and only once the PII scrubber leaves it unchanged.
- **P83c (`SRCH-4`), ADR-093.** Personalised ranking is a `function_score` **wrapper**, so it changes `_score` and never the result set: `score = relevance × (1 + Σ wᵢ·tᵢ)` where a search has words and `Σ wᵢ·tᵢ` where it does not, because a filter-only query scores `0.0` and a constant `multiply` would order `SRCH-1`'s browse by document id. Six terms, not §5's seven — `engagement` has no signal in any document the indexer writes (PRD §12 q572). Every decay function is guarded by `exists`, because one on a document **missing** the field scores 1.0, and an always-matching base function is what makes both that guard and the `1 + Σ` multiplier true. `function_score` cannot wrap a `hybrid` query, so a semantic search carries the ranking on **each** of its two sub-queries.
- `ranking.weights` has **no default** and `ranking.scales` has working ones: a weight is an invented ordering, a scale cannot change a result while its weight is zero. With no weights row no wrapper is built and a search is scored exactly as it was before `SRCH-4`. `fingerprintOf` carries a signature of the weights, the scales, the rating ceiling and the viewer's affinity, beside the mode — a reader who joins a group has changed their own ordering.
- The `interest` term reads **`ViewerAffinityRegistry`**, this module's second contributor seam beside `SearchDocumentRegistry`: the module that owns the rows registers in its own `onModuleInit` and answers in taxonomy category and topic ids. A contributor that throws is left out, because a less personal ordering beats a directory that stops answering.
- **P83e (`SRCH-4`), ADR-094.** The discovery shelves are `GET /discovery` (`recommended`, `hot_and_new`, `popular`, `near_you`, `suggested_events`, `suggested_groups`), `GET /discovery/interests` and `GET /discovery/related` — three routes because the row's eight names have three shapes. A shelf is a **pool** and an **order**: the pool is a filter and is what the shelf's name promises, the order is `recommendation.weights` applied inside it, and keeping them apart is what stops a large `popularity` weight silently reordering Hot & New by popularity. The pools are measured against **`ranking.scales`** rather than a second set of numbers, because "how far is nearby", "how long is new" and "how many is popular" each have one answer per market.
- `recommendation.weights` has **no default** and is the **same schema object** as `ranking.weights`: §5 row 6 names one vocabulary for both, so `engagement` is refused in both places for one reason (q572). With no row a shelf is its pool ordered by a `random_score` seeded from `discoverySeedOf(shelf, region, day)` — a filter-only query scores `0.0`, so "no weights" cannot mean "no ordering clause" or a shelf comes back in document-id order. The seed carries the **shelf**, so two shelves on one page do not agree, and deliberately not the **viewer**: with nothing weighted there is no personalisation to express (q576). A shelf has no cursor; the reader who wants a scroll wants `/search` (q577).
- **P83d (`QA-1`, `SRCH-2`, `SRCH-4`), the surfaces.** One narrow read was added to the owner rather than guessed at in an app: `GET /businesses/:id/qa/rules` answers `canAsk` and the two `qa.limits` lengths, because the question list carries no page-level signal and a listing with no questions yet is exactly the one where somebody wants to ask (q580). **A Server Action on a dynamic, uncached page must `redirect()` to make its own write visible** — `revalidatePath` invalidates a cache that is not there, so a posted answer left "No answers yet" on screen; where a redirect is wrong because the form itself is gone (an admin removal, a dashboard answer), the outcome travels in the URL as a closed-list value or the re-render *is* the feedback (q581). A shelf's "see all" is an approximation of its **pool**, and the two shelves with no honest equivalent get no link (q585).
- **"People also search for" is not co-occurrence.** `search_query_stats` carries no account id and no session id (q67), so nothing can say two phrases were typed by one reader. `search_related_queries` instead holds how far two phrases' **result sets** overlap, rebuilt nightly in the `indexer` deployable from the same published population the suggestion panel draws on and replaced whole in one transaction. Every input is already public, so the table holds no personal data and needs no `AUTH-6` erasure contributor (q574).

## 12. Notification Engine (`NOT-*`)

Pipeline (each step configurable per template in Super Admin):

```
trigger event → template lookup → audience resolution → preference & suppression check
→ localization → render (subject/body/deep link) → channel fan-out (email/SMS/push/inbox)
→ delay policy (immediate / scheduled / batched) → throttle → provider adapter → delivery log → retry on failure
```

- Implemented with BullMQ queues per channel; providers behind adapters (Telnyx SMS and the TeXML voice OTP — Twilio until TASK-111, ADR-175 —, SMTP — Amazon SES in staging and production, Mailpit locally — then SendGrid/Brevo as fallbacks, FCM/APNs). `notification.email_provider_order` defaults to `[smtp, sendgrid, brevo]` (TASK-112, PRD §12 q1222).
- New trigger family: `event.invitation`, `event.counter_proposal`, `event.decision`, `rps.challenge`, `rps.accepted`, `rps.declined`, `rps.cycle_opened`, `rps.countdown`, `rps.result`, `gift.received`, `gift.redeemed`, `wishlist.item_gifted`.
- Deep links follow `jeiger://` (mobile) and `https://jeiger.com/…` (web) with universal-link association; the Play button and invitation forms resolve to the correct surface.
- A link **shared by a person** is the `https://` one on every surface, never the `jeiger://` one: a
  custom scheme in somebody's messaging app is an unclickable string for every recipient who has not
  installed the app, and the universal-link association already opens it for the ones who have. The
  `jeiger://` form is what a **push payload** carries, which the server builds (`buildDeepLinks`) and
  `pathFromDeepLink` resolves. `appUrl` on a response is therefore a field with no consumer (PRD §12
  q686). *(P87f, `PROF-6`.)*
- **Organizer broadcasts** are a *sender* of this pipeline, not a trigger family: their messages are
  `events.organizer_broadcast` in the `events` category. The audience is not the template's rule. It is
  resolved by the module that owns the people, through `BroadcastAudienceRegistry`:
  - `group`: active members;
  - `event`: the attendee list (Going or Maybe), Going, Maybe, or the live waitlist;
  - `network` (P100b, q690): every active member of the network's active, approved groups, **once
    each** — one `SELECT DISTINCT` keyset over (person, group) rows, asked `permission.group.broadcast`
    at the network;
  - any: a custom list of people;
  - `group`, `network` (P100e, ADR-140): a **saved segment** — the subject's members narrowed by a
    conjunction of rules (`group`, `joined_within`, `attended`, `rsvp_status`, `topics`), each answered by
    the module owning its rows through `SegmentRuleRegistry` (group, rsvp, profile) as a filter over a
    page of candidates. The rules are frozen on the broadcast at send (`segment_rules`) and asked of each
    page as it runs; the `broadcast_segments` flag gates saving and sending to one. P100k: the organizer
    console's Segments section (group and network) builds them with the API's live count, and each
    console's composer offers "A saved segment"; the web event composer does not (an event is not a
    segment subject, PRD §12 q948).

  A `broadcast` job pages that audience a page at a time and triggers once per page. Two sliding
  windows (`broadcast.subject_limit`, `broadcast.sender_limit`) are counted from `organizer_broadcasts`
  under advisory locks before anything is written. The template's `frequency_cap` stays the
  per-recipient throttle. Campaign figures (notified, in-app delivered and read, opened) are recomputed
  from `organizer_broadcast_recipients` and `inbox_items`. The export is a CSV **without addresses**
  (PRD §12 q690–q694). *(P88a, `NOT-1`, `SOC-4`, ADR-112.)*

## 13. Commerce and Monetization (`PAY-*`, `MON-*`)

- **Fee engine:** `resolveFee(stream, region, planId, partnerId, at)` selects the most specific active `fee_schedule` row (partner > plan > region > global) effective on date. All charges record `fee_amount` for attribution. **P92a (ADR-121):** the ledger fills the payer's plan in force (`PLAN_IN_FORCE`) and region (sale country, else billing country) *before* resolving the fee, copies `partner_id` off the cited row, counts any required dimension still missing (`jeiger.commerce.ledger_unattributed`) without refusing the record, and `GET /admin/finance/attribution` reports coverage. **P107b (ADR-170):** a query naming no partner takes the operator partner of the brand the movement goes through (`FeeQuery.brandId`, else the request's ambient brand), so a brand's prices are `fee_schedule` rows keyed on its operator; the ledger records `brand_id` by `movementBrandOf` (the paying account's home brand via `HOME_BRANDS`, else the request's, else the core), resolves the fee by that same brand, and copies it onto reversals; `brand` is a revenue dimension (`core` for none) and `BRAND_REVENUE` answers one brand's rows for its operator's report. **TASK-107i (ADR-171):** a brand's operator earns `resolveFee('brand_rev_share', charge region, —, operator, charge created_at)` applied to JEIGER's `fee_amount` on every parentless brand row whose money arrived (`succeeded` or a status only a succeeded charge reaches), capped at that fee and decided once per row (`UNIQUE (transaction_id)`, an unpriced charge or a row in another currency is a zero entry for good); each settled refund or lost chargeback reverses `floor(accrual × returned ÷ charge)` less what earlier returns reversed, under the charge's advisory lock. The hourly `brand-rev-share` job (`brand.rev_share_cron`) accrues, then decides per brand and currency with ADR-167's `affiliatePayoutOf` (accruals past `brand.rev_share_hold_days`, every reversal at once, nothing under `brand.rev_share_minimums[currency]`; neither has a default) for an **active** operator partner, and pays a `payout` row — the **core's** (`brand_id` NULL: JEIGER's money leaving, never the brand's revenue), `partner_id` the operator — and a Connect transfer to the operator's business (else account), both keyed `brand-payout:<id>` (PRD §12 q1182–q1186). **TASK-092d (ADR-124):** `GET /admin/fee-schedule/streams` lists every `FEE_STREAMS` stream by the `MON-*` line that names it (`FEE_STREAM_CATALOGUE`; `launch` = `MON-2`) with each row's state at an instant (in force, superseded, scheduled, inactive) and the stream `priced`, `scheduled` or `unpriced`; production ships the schedule empty and only `db:seed:staging` writes fixture rows (a `CA`/`CAD` row per launch stream, two plan variants, no global row).
- **Referral commissions (P106a, ADR-162):** a certified member's won Request-a-Quote lead opens a
  `referral_jobs` row; its first reported value resolves `resolveFee('referral_commission', listing
  country, —, programId, wonAt)` and fixes that row's terms on the job; `referralCommissionOf` applies
  them capped at the value, and every revision or upheld dispute appends the difference as a `charge`
  or `clawback` (`commissionStepTo`), so the entries always sum to what the job owes.
- **Partner statements (P106b, ADR-163):** an hourly run raises one `partner_statements` row per
  certification, UTC month and currency — the month's membership in advance
  (`resolveFee`'s winning `certified_membership` row, program as `partner_id`, applied to a base of
  zero; decided once a month in `partner_membership_months`, none while `certified_partners` is off),
  plus every commission entry recorded before the month began and on no statement, plus the credit
  brought forward (`partnerStatementTermsOf`: a negative total is `nothing_due` and carried, never
  refunded). It is charged off-session through `PARTNER_BILLING` as one `partner_statement` row on
  `certified_membership` (q1103); a decline makes the certification `past_due` (badge and new
  referrals withheld) until a billing member pays it by hand; `partner.payment.updated` and a ledger
  reconciliation settle it (PRD §12 q1102–q1107).
- **The program's console (P106f):** §40 Monetization ▸ Certified Partner Program reads
  `/admin/certified-programs`, `/admin/certifications` (a keyset page, `CertificationPageSchema`),
  `/admin/referral-jobs` and `/admin/partner-statements` on `permission.services.read`, and draws each
  write from the contracts' machines (`certifiedProgramTransition`, `certificationTransition`,
  `certificationAuditable` — now exported and asked by the service too —, `referralJobTransition`);
  certify is offered only after a passing latest audit, an open program's frozen criteria are sent back
  as stored, and statements stay read-only (PRD §12 q1132–q1134).
- **The business's half (P106g):** the dashboard's **Certified Partner** node (`/b/:id/certified`,
  `permission.billing.manage` like every partner route, so Billing Only works it) has three tabs —
  Programs (apply where no live place is held, `LIVE_CERTIFICATION_STATES`; withdraw where
  `certificationTransition` moves; standing, billing standing and the latest audit), Referred jobs
  (report and revise the value in the job's own currency — re-read by the action —, dispute; drawn
  from `referralJobTransition`) and Statements (become the billing member, the arithmetic and lines,
  pay a failed one where `partnerStatementPayable` — now in contracts and asked by the service — says).
  The refusal reasons (`PARTNER_REJECTIONS`) moved to contracts so every one is worded (PRD §12
  q1135–q1137).
- **The consumer's half (P106o):** `GET /businesses/:idOrSlug` names the programs behind the
  `certified` badge (`certifiedPrograms`, `CertifiedProgramBadge` = `{ programId, badgeLabel }`, through
  the port's `certifiedProgramsAmong`) and the listing's `region`; the page shows each program's label
  and its public fair-price ranges for that region beside Request Quote. Search cards gain
  `business.certifiedPrograms` and the `certified` badge from `decorateWithCertifications` — one
  batched port read per page after `decorateWithDigests`, never indexed, so a suspension shows on the
  next read (PRD §12 q1101, q1138). **P106h:** the phone draws the same on its listing (the labels in
  the badge row; a Fair-price estimate card with Request a quote exactly when the action row draws it)
  and its search cards; what `certified` reads as (`businessBadgeWords`) and which programs' ranges are
  shown (`fairPricesShown`) moved to contracts first, and the web calls them (PRD §12 q1147).
- **Affiliate commissions (P106c, ADR-164):** a public click on a partner's tracking code fixes a
  cookie window from the active contract (`clicked_at + cookie_window_days`); the signed-in buyer
  claims it. On `gift.updated`, `GIFT_FACTS` says whether the gift is paid and standing or undone:
  the last valid claimed click covering the product (or its business, for a venue link) inside its
  window is attributed once — refused when its partner is not active, when the buyer is the partner
  (`self_referral`) or faster than `affiliates.min_seconds_to_convert` — and
  `resolveFee('affiliate_commission', gift region, —, partnerId, paid_at)` is fixed on the conversion
  and capped at the price; an undone purchase reverses it once. JEIGER pays it (PRD §12
  q1108–q1115). **P106i (ADR-167):** `affiliate-payouts` (`affiliates` queue, `affiliates.payout_cron`,
  hourly) decides per active partner and currency, under the partner's advisory lock, what
  `affiliatePayoutOf` says the unclaimed entries come to — accruals at least
  `affiliates.payout_hold_days` old, less **every** reversal (so a reversal after a payout is carried
  against the next one) — and makes a payout when that reaches `affiliates.payout_minimums[currency]`,
  claiming each entry by one line (`UNIQUE (entry_id)`). Paying it records a `payout` transaction
  (`providerRef` and Stripe idempotency key both `affiliate-payout:<id>`, `partner_id` the partner)
  before a Connect transfer to the business or account the partner is; a failure (no payable account,
  a suspended partner, Stripe) leaves it `failed` for the next run or `POST
  /admin/affiliate-payouts/:id/retry`. Neither key has a default, so nothing is paid until both are
  written (PRD §12 q1155–q1157). Read at `/admin/affiliate-payouts[/:id]` and
  `/businesses/:id/affiliate-payouts` (the balance per currency: payable and still held). **P106u:** drawn on the console's Partnerships/Affiliates ▸ Payouts (Retry on a failed one) and ▸ Ordering statements (finance records a statement, one order per line), and on the dashboard's Affiliate program ▸ Payouts. **P106p:** a link is answered with the `url` a partner
  shares — `notification.web_base_url` + `affiliateLinkPath(code)` (`/a/<code>`). On the web, that
  route records the click with the forwarded client and keeps up to ten click ids, each until its
  window closes, in the `HttpOnly` `jg_aff` cookie; `writeSession` — where every web sign-in and
  refresh ends — claims them. The dashboard has two sections because the routes ask two
  permissions: **Affiliate program** (`permission.billing.manage`: apply, earnings) and **Affiliate
  links** (`permission.marketing.manage`: standing, find a listing by its address, make, disable)
  (PRD §12 q1139–q1142). **P106s:** the phone opens the same address — `/a/*` is in the iOS
  association — at `app/a/[code].tsx`, which records the click without a session
  (`surface = 'phone'`), keeps its id in the secure store under the cookie's rules (contracts'
  kept-clicks codec, which the web now re-exports) and lands on the product or venue;
  `adoptSession`, where every phone sign-in and refresh ends, claims them (PRD §12 q1148).
- **The affiliate and commission consoles (P106l):** §40 Monetization ▸ Partnerships/Affiliates reads
  `/admin/partners` (keyset, by state and kind), a partner's contracts and links, and
  `/admin/affiliate-conversions` on `permission.plan.read`, and draws every write on
  `permission.finance.manage` from the contracts' machines (`partnerTransition`, with the reason box
  from `partnerActionNeedsReason` — moved out of the service, which now asks it too —,
  `partnerContractTransition`, and Make a link only for a linking kind that is active with a contract in
  force); conversions are read-only, their accrual and reversal entries summed beside the API's figure.
  ▸ Commissions & Rev-Share is read-only over `/admin/fee-schedule/streams` (PRD §12 q1149–q1150).
- **Data licensing (P106d, ADR-165):** a dataset selects dimensions and measures from a source an
  owner registers in `DatasetSourceRegistry` (`content.reviews` first) and carries a `k`, never
  below `data_licensing.k_min` (no default: nothing is released until it is set). A release reads
  the source page by page, keeps only people `dataLicensingIncludes` admits under
  `data_licensing.consent_basis` (`opt_in` shipped), and `DatasetAccumulator` withholds every
  cell with fewer than `k` distinct people; no column is an identifier. A business's billing member
  requests, an administrator offers terms, the billing member accepts (terms frozen); the licensee
  pulls one release per export or per feed period, and every read is logged in
  `data_release_downloads`. **Invoicing (TASK-106j, ADR-168):** `data_licence_invoices` holds one
  invoice per licence and delivery period (`UNIQUE (licence_id, period)`) for the whole agreed price —
  an export once, a feed for every week or month its term touches (`dataLicenceBillingPeriods`) —
  raised and charged by the hourly `data-licence-billing` job (`data-licensing` queue, `api-worker`)
  or by the first release asked in the period, which is made only once the invoice is paid;
  commerce's `DATA_LICENCE_BILLING` charges the acceptor's (or a later payer's) saved card as a
  `data_licence` row on the `data_licence` stream, citing no `fee_schedule` row; a decline sets
  `data_licences.billing_status = 'past_due'` and refuses every release until the invoice is paid by
  hand (PRD §12 q1116–q1123, q1161–q1164). The business works it
  under **Data licensing** (P106r, `/b/:id/data-licensing[/datasets/:id|/licences/:id[/releases/:id]]`),
  one node on `permission.business.analytics` with Request, Accept/Withdraw (`dataLicenceLicenseeMoves`)
  and the period's release drawn only for members also holding `permission.billing.manage`; the table
  page is itself a recorded read and the CSV goes through the dashboard's
  `/api/data-licensing/release-csv`. The licence page also draws the bill to billing members
  (P106t): its invoices, Pay on a failed one (Stripe Elements, `Idempotency-Key`), Take over the bill,
  and `past_due`/`payment_pending` beside the release button; the console adds each licence's
  standing, payer and invoices and Data Licensing ▸ Invoices (`/admin/data-licence-invoices`),
  read-only (PRD §12 q1164, q1169). The person's answer is the switch on the web's
  `/settings/privacy` and the phone's Settings ▸ Privacy (P106h), each sentence chosen by contracts'
  `dataLicensingConsentState` (PRD §12 q1117, q1145–q1146).
- **The white-label brands console (P107e):** §40 Monetization ▸ White-label Brands reads
  `/admin/brands` (keyset, by state), a brand's domains, theme, feature set and `…/rev-share`, and
  `/admin/brand-payouts[/:id]` on `permission.plan.read`; the cross-brand split is
  `/admin/finance/revenue?dimension=brand` on `permission.analytics.view`, with brand names for the
  newest 100 brands. Every write is on `permission.finance.manage`: the moves come from `brandTransition`
  with a reason box for suspend/retire, and activate/reinstate are drawn only while the operator partner
  is active (the service's `partner_not_active`), otherwise the sentence in their place; a theme box is
  read into what the key's own catalogue schema accepts (`themeValueOf`, colours as `token = #rrggbb`
  lines); the feature set is every catalogued flag as a box; Verify only on a pending domain; Retry only on
  a failed payout. A retired brand draws no control (PRD §12 q1180, q1186, q1198).
- **The SDK licence console (P107j):** §40 has no node for the SDK licence manager, so it is a sub-page of
  Monetization ▸ API Plans & Metering (`…/api-plans-metering/sdk-licences`), whose routes ask the same
  keys: `/admin/sdk/licences[/:id[/keys|/usage]]` and `/admin/sdk/invoices[/:id]` are read on
  `permission.api.read`, every write on `permission.api.manage`. Issue offers the live business
  `integration` partners (the service's `mayHoldLicence`); the moves come from `sdkLicenceTransition` with
  a reason box for suspend/end, and activate/reinstate are drawn only while the licensee partner is active
  (`licensee_not_active`); the terms are replaced whole; Revoke only on a live key, never gated by the
  licence's state. Usage is a month of days × engines and the rollup; bills are read only, with
  `past_due` said beside the state and the keys' 402. The console never mints a key (PRD §12 q1199).
- **The brand operator's dashboard (P107f):** `apps/business` White-label brands (`/b/:id/brands`)
  reads and writes `/businesses/:id/brands/*` (thirteen routes, all `permission.brand.manage`, no
  `@Requires`). The list, a brand (standing said, never moved; domains — claim, verify while pending,
  remove; the four theme settings; the feature set over every catalogued flag) and its Reports (the
  brand's `…/revenue` over whole UTC days, at most 366, defaulting to the last 30; `…/rev-share`'s hold,
  payout account, balances and payouts). A theme box is read by contracts' `brandThemeValueOf` — moved
  from the console, which now wraps it — into what the key's own catalogue schema accepts, so both
  surfaces refuse a box alike before any request. A retired brand draws no control; another business's
  brand is the API's `not_found` (PRD §12 q1200).
- **The SDK partner console (P107k):** `apps/business` SDK licences (`/b/:id/sdk`) reads and writes
  `/businesses/:id/sdk/licences/*` (eleven routes, no `@Requires`): the list, a licence (`…/:id`, its
  `…/keys` and a month of `…/usage`) on `permission.developer.manage`, and its Bills page (`…/invoices`,
  `…/rev-share`, `…/invoices/:id/pay`, `…/payer`) on `permission.billing.manage`. The standing is said,
  never moved, with whether the keys are served in the gateway's order (`servingOf`); Mint is drawn while
  the licence has not ended and shows the `jsk_` secret once, from the action's result; Revoke only on a
  live key; Pay only on a failed bill (Stripe Elements, an `Idempotency-Key` minted on press); the
  declaration offers the term's ended months without a statement (`declarableMonths`, held to
  `sdkBillingMonths`) and reads the gross in the currency's own decimals. Another business's licence is
  the API's `not_found` (PRD §12 q1201).
- **Brand-aware rendering on the web (P107g):** `apps/web` never names a brand. Every per-request API
  call forwards the hostname the visitor addressed as `X-Forwarded-Host` (`ForwardedHeaders.host`, set by
  `forwardedFrom`/`forwardedFromHeaders` from `Host` when contracts' `normalizeBrandHostname` accepts it —
  never `localhost` or an address), which `BrandContextMiddleware` resolves against verified domains of
  active brands; so a brand account's session works on its own domain and a core account's is refused
  there (ADR-170 §2). A `"use cache"` read whose answer depends on the storefront takes the host as an
  argument (read outside the scope by `requestBrandHost`) and forwards only it — `GET /brand`, the public
  flags and the sign-in providers; every other cached read is the core's. The root layout draws
  `site.name` as the title and application name, `site.favicon_url` as the icon and `site.brand_colors` as
  `--jeiger-*` custom properties on `<html>` (`brandThemeStyle`: `#rrggbb` under `[a-z0-9-]+`, the rest
  dropped); the consumer and sign-in headers draw `site.logo_url`, or the name in `Wordmark`'s type. A logo
  or favicon is drawn only from the CDN's origin (`img-src`); a failed `GET /brand` draws the core,
  uncached. Mutations on a brand's domain are refused by `assertSameOrigin` until it admits verified brand
  origins (PRD §12 q1202).
- **A brand's own phone build (P107h):** `apps/mobile` is built per brand by `EXPO_PUBLIC_BRAND` (the slug; absent in
  JEIGER's app) and sends it as `x-jeiger-brand` on every API call (`api/http.ts`' `storefrontHeaders`, in `rawFetch` and
  `lib/can.ts`' entitlement client — the only two `fetch` callers, swept by a test). The root layout reads `GET /brand`
  without a session beside the keychain (`STOREFRONT_TIMEOUT_MS`, five seconds; a failure is the core) and
  `StorefrontProvider` re-reads it on every return to the foreground, offers it through `useStorefront()` and paints
  `site.brand_colors` on `@jeiger/ui-native`'s theme (`ThemeProvider`'s `brandColors` → `brandTheme`, the `--jeiger-*`
  cascade restated: palette steps re-resolve the semantic colours, semantic names replace themselves). `BrandMark` draws
  the logo from the CDN's origin or `Wordmark`'s tile; the home title and sign-in subtitle name the site. The rules the web
  and the phone share live in contracts' `brand-storefront.ts` (`CORE_STOREFRONT`, `brandColorsDrawn`, `brandAssetSrc`
  over a `URL`-free `httpOriginOf`). Store identity per brand is PRD §12 q1203.
- **The data licensing console (P106m):** §40 Monetization ▸ Data Licensing reads
  `/admin/dataset-sources`, `/admin/datasets` (keyset), a dataset's preview and `/admin/data-licences`
  with each licence's releases and downloads on `permission.plan.read`, explains and edits
  `data_licensing.k_min` and `data_licensing.consent_basis` through the config editor, and draws every
  write on `permission.finance.manage` from the contracts' machines (`datasetTransition`; a draft's
  rewrite; `dataLicenceAdminMoves` — new, the administrator's twin of `dataLicenceLicenseeMoves` —
  with Offer terms only while the dataset is published, the service's second precondition). A
  release is shown by its counts and checksum, never its rows (PRD §12 q1151–q1152).
- **Syndicated advertising (P106e, ADR-166):** networks are `ad_networks` rows naming an adapter
  registered in `AdNetworkRegistry` (none ships; no activation without one). A business opts an auction
  campaign in; the minutely flush syncs every opted-in **live** campaign to every active network and
  withdraws the rest (`syndicationActionFor`; the `ads_syndication` switch off withdraws everything). The
  daily run ingests yesterday's parsed delivery; the network's share is
  `resolveFee('ad_syndication_share', campaign region, —, networkId, day)`, fixed on the day and capped at
  the gross. Nothing is invoiced until TASK-106k (PRD §12 q1124–q1131). The business opts in and out
  on the campaign's own dashboard page (P106q, `NetworkReachPanel`): Opt in only for a campaign that
  `campaignCanSyndicate` (contracts, also asked by both services) while the switch is on and
  `can('ads.campaigns')` allows; Withdraw always.
- **Email advertising (P106e, ADR-166):** the sender of an email-ad template (`marketing.campaign`) asks
  `EMAIL_ADS` per page and triggers once per group carrying the same units (`ads` variable). The fill
  needs `ads` + `email_ads`, `ads.email.frequency_cap` (no default), an open slot and an approved booking
  whose campaign is live; `allocateEmailAds` suppresses accounts whose plan grants `ads.free`, caps the
  window, never passes a booking's allowance, never repeats an advertiser in one email. The decision is
  remembered in Redis before sends are taken, so a retried page keeps its groups and keys. A booking is
  priced once by a `fixed` `ad_email` row (per 1 000 sends) and reviewed; the link is the subject's page
  with `?eac=<token>`, reported to `POST /ads/email/clicks`. The business books, reads and cancels under
  Ads ▸ Email (P106q, `/b/:id/ads/email`, `…/:bookingId`), all on `permission.marketing.manage`; the price
  is shown once requested (PRD §12 q1143, q1144).
- **The syndication and email consoles (P106n):** two pages of §40 Advertising ▸ Placements.
  Syndication reads `/admin/ads/networks` and `/admin/ads/syndication/report` and draws Activate only
  for a draft whose adapter is installed (the service's `no_adapter`), Retire from
  `canTransitionAdNetwork`, a rename until retired and an adapter change only while a draft. Email reads
  `/admin/ads/email/slots` and `…/bookings` — parsed by `EmailAdSlotListSchema` and
  `EmailAdBookingPageSchema`, new, which the admin routes now return — and `…/report` (per slot
  totals and a fill rate, a dash when nothing was considered); approve and reject from
  `canTransitionEmailBooking`, the note required to reject; `ads.email.frequency_cap` homed there
  (`AD_CONSOLES.email`). Reads `permission.ad.read`, writes `permission.ad.manage` (PRD §12
  q1153–q1154).
- **Settlement:** on `event.confirmed`, a settlement job creates PaymentIntents per participant for `share_pct × final_cost` at the configured charge time (`event.charge_at = 'on_confirm' | 'T-24h' | 'after_event'`); venue payout uses Stripe Connect transfers minus commission. RPS loser is charged 100%.
  - **As built (P77, ADR-085).** `SettlementEventListener` opens a `settlements` row on `event.confirmed` (unique per event;
    terms fixed: `COST_SHARE_SETTLEMENT`'s final cost and parties, the venue and its country, `depositPct`, the stream —
    `commission_rps` when a game decided the shares, else `commission_costshare`) with one `settlement_charges` row per
    paying party (`allocateMinor`, 0% parties uncharged). A delayed `settlement-charge` job at `charge_due_at` (T-24h =
    start − 24 h, after_event = end, never before confirmation; carried instant re-checked under the lock, moved by
    `event.updated`) charges each share: a saved card off-session (a `settlement` ledger row `pending` first), otherwise —
    or on a decline / 3-D Secure — a pay link (`/pay/:chargeId?t=`, 256-bit token, SHA-256 stored, rotated per ask) within
    `settlement.payment_window_hours`, with reminders and saved-card retries, then `unpaid`. Nobody is charged for a venue
    without a payouts-enabled Connect account (`on_hold`). At the event's end a `settlement-payout` job pays the venue — only
    for an `accepted` booking (`VENUE_BOOKING_FACTS`) — by Connect transfer: a gross `payout` row (collected less the charges'
    commission) with `commission_venue_booking` as its fee (`settlementPayoutFor`). A card dispute holds the settlement and
    files a Trust & Safety case on the event (ADR-009 q2); an organizer's cancellation cancels unpaid shares and refunds paid
    ones, keeping the venue's deposit once it had accepted (`settlement.deposit_retained_on_cancel`). Finance: Money ▸
    Cost-Share Settlements (`/admin/settlements`: release, retry payout, refund, cancel — audited). PRD §12 q477–q488.
  - **A venueless Meetup pays its organizer (TASK-222, PRD §12 q1341 B, q1342; flag `meetup_organizer_payee`).**
    `settlements.payee_user_id` (migration `1789012850000`; `settlements_payee_check` is now "exactly one of venue and
    organizer, or nothing to settle", `settlements_one_payee_check` at most one). `SettlementService.open` charges every
    guest but the organizer; `settlementPayee()` answers whom a settlement pays and `payeePayable()` replaces the
    venue-only check at the charge, the hold release and the payout; the payout transfers to the organizer's `user`
    Connect account on the settlement's own stream with no venue commission and no booking check. Send asks
    `PAYOUT_ACCOUNTS` before the lock (`organizerPayoutErrors`, `payout_account_required`).
- **Donations (P103b, ADR-151):** a `donation` row on the donor-side `donation_fee` stream (charged on top of
  the gift, no fee row shipped — PRD §12 q1035), recorded `pending` before Stripe by `DONATION_BILLING` (on-session:
  the donor's card in Elements, no saved card), payee the event's organizer; refunds Stripe-first through
  `RefundService`; the outcome reaches `modules/rsvp` as `donation.payment.updated`. The organizer is paid one
  Connect transfer of the gifts, `fundraising.payout_delay_hours` after the campaign closes (q1038).
- **Food ordering (P98a, ADR-132):** `commission_ordering` — JEIGER's share of an order a provider reports as
  having come from a JEIGER referral, recorded as a `pending` `order` row (not a sale, not GMV) for the
  restaurant; see §8.10 and PRD §12 q882. P106i: the provider's statement moves it to `succeeded` or
  `failed` once (ADR-167).
- **Gifts:** PaymentIntent with gift fee → `gifts` row → recipient notification with redeem code → business fulfilment marks redeemed → payout. Unredeemed gifts follow breakage policy after `gift.expiry_days`. **TASK-191 (PRD §12 q1300, q1303):** the money's events arrive on two Stripe event destinations, each with its own signing secret: *Your account* (`payment_intent.*`, `charge.dispute.*`, `invoice.*`, `customer.subscription.*`, `radar.early_fraud_warning.*`, `review.*`) at `POST /webhooks/stripe` under `STRIPE_WEBHOOK_SECRET`, and *Connected accounts* (`account.updated`, `payout.*` of the businesses' Express accounts) at `POST /webhooks/stripe/connect` under `STRIPE_CONNECT_WEBHOOK_SECRET`. Both feed one dispatcher, idempotent on the event id. The SDK and both destinations are pinned to API version `2026-09-30.endive` (`stripe@23.0.1`).
  - **As built (P76, ADR-084).** `POST /gifts` (`@Requires('gift.send')`, `gift_this` flag) resolves `gift_fee`
    (charged on top) and `commission_gift` (taken at payout) for the sender's region, stores both on the gift,
    refuses a business with no payouts-enabled Connect account, records the gift and a `gift` ledger row
    `pending`, then the PaymentIntent. `payment_intent.succeeded` activates it once: a 60-bit Crockford code is
    minted, only its SHA-256 stored, the code sent by email/SMS (push/inbox link to "Show code", which rotates it).
    `POST /businesses/:id/gifts/redeem` (`permission.gift.redeem`) redeems under the row lock and pays the
    business by Connect transfer (`gift-payout:<id>` idempotency; a `payout` row gross with the commission as its
    fee). Expiry is settled on every touch and by the hourly `gift-sweep`; `gift.breakage_policy` refunds the
    sender (default) or retains. The sender may cancel an unredeemed gift (`gift.refund_rules`); a card dispute
    holds it and files a Trust & Safety case. PRD §12 q462–q473.
- **Paid tickets (`RSVP-4`):** tiers with an early-bird price, promo codes, a buyer-side service fee, Stripe checkout, refunds and an organizer payout.
  - **As built (P86b, ADR-104).** `modules/rsvp/tickets` — PDD §4 files tickets in `rsvp`, beside the
    `rsvps` row a ticket buys. **A settled order writes the buyer's `rsvps` row**
    (`guests = quantity - 1`), so capacity, the attendee list, P86a's rotating QR and the door list
    keep working and `RSVP_STATUSES` did not grow; there is no per-attendee ticket row (q648). An
    **unpaid order holds the places it is for** until `hold_expires_at` and the hold expires by being
    read, so `RsvpStore.headcount` is three terms (Yes answers, waitlist offers, checkout holds) under
    one advisory lock. `event_ticket_tiers` carries an optional early-bird price and deadline
    (`ticketPriceAt`); `event_ticket_promo_codes` reuses `applyCoupon`'s arithmetic and discounts the
    **eligible lines only** (`evaluateTicketPromo`), with a bad code reported on the quote rather than
    refused. `ticket_fee` resolves through `FEE_ENGINE` on the discounted subtotal for the buyer's
    region and is waived by **`fee.exempt`, asked of the buyer** (q651); the terms are fixed on the
    order. A `ticket` ledger row is recorded `pending` before the customerless PaymentIntent (q649);
    `commerce` announces `ticket.payment.updated` and `TicketPaymentListener` **re-reads `LEDGER`**,
    with `ticket-order-settle`, `ticket-sweep` and the buyer's own read as the guarantee. A refund
    goes **Stripe first** through commerce's `TICKET_BILLING` (`RefundService`, no self-service
    window; TASK-103e, q1033, ADR-154), then the transition, and
    returns the service fee while `ticket.service_fee_refundable` says so; a dispute holds the order
    and blocks the event's payout. The organizer is paid **once per event** after it ends
    (`ticket.payout_delay_hours`, 0) by Connect transfer of the face value — **there is no ticket
    commission** (q646, `ticketOrderProceeds`) — and nothing goes on sale until they hold a
    payouts-enabled account. `commerce` gained `PAYOUT_ACCOUNTS` and `LEDGER.findById`. Routes:
    `/events/:id/tickets/{tiers,quote,orders,sales}`, `…/tickets/manage/{tiers,promo-codes}`
    (`@Requires('event.ticketing')`), `/me/tickets`, `/admin/ticket-orders`. PRD §12 q644–q651.

  - **The surfaces (P86c, ADR-105).** Every `RSVP-*` screen, and three API fixes building them
    forced. **The organizer's event consoles live in `apps/web`** — `/events/:id/queue`,
    `/door` and `/tickets`, beside `/responses` and `/money` — because `EventAccess.canEdit` is
    the organizer *or* `permission.event.edit` at the event's **group**, and an event need not
    have one; `apps/business` is scoped to a business or a group and could not reach most of
    them (q657). Each read is a 404 for anybody else, so a page not for this viewer is
    `notFound()` and no surface works out what an editor is; the **door** admits editors *and
    hosts*. Which control a row draws is derived from the transition tables
    (`eventWaitlistAttendeeActions`, `eventWaitlistOrganizerActions`,
    `canTransitionTicketOrder`), and a **held place is judged by the instant, not the status** —
    an offer and a checkout hold both expire by being read, so the web passes the server's
    `now` down rather than trusting a browser clock. The QR carries the **bare token**
    (`qrPathData` in contracts; `uqr` on both clients), minting is a **button** because it
    retires the last code, and the scanner is a **typed field with a camera beside it**
    (`camera=(self)` on `apps/web`, `BarcodeDetector` where it exists) — q655. The phone prices
    a ticket natively and opens the web checkout for the card (q656). §40's five children are
    read-only, and QR Check-ins/No-shows are **one route under a different `?status=`**.
    **Three defects only a live run found**: a `@Public()` route carrying `@CurrentUser()`
    answers 401 to every visitor (q652, `public-routes.e2e.test.ts`); a query DTO without
    `@Type(() => Number)` answers 400 to any caller that pages (q653, `query-dtos.test.ts`); and
    `RSVP-1`..`RSVP-4` were unreachable from any browser — nothing could create an RSVP-taking
    kind, nothing could publish one, and `PUT …/rsvp-settings` had no caller at all (q654).
- **Mobile billing:** subscriptions and consumables purchased in-app use store SKUs mapped in `plans.store_products`; receipts validated server-side; entitlements updated on webhook.
  - **As built (P78, ADR-086).** `StoreBillingService` is the one decider for the phone's verify
    (`POST /me/store/purchases`), a restore (`POST /me/store/restore`), App Store Server Notifications v2
    (`POST /webhooks/apple`) and Play RTDN (`POST /webhooks/google`), each delivery claimed in `webhook_events`.
    Apple's signed transactions are verified with Apple's own `SignedDataVerifier` against the committed roots;
    a Play token is read back from the Developer API and the Pub/Sub push is authenticated by its OIDC token.
    State, not events: `billing_subscriptions` gains `store`, `store_original_id` (unique together),
    `store_product_id`, `store_environment`, `store_state_at` (older snapshots skipped) and `auto_renew`, then the
    P26 projection; Apple's billing grace period and Play's `IN_GRACE_PERIOD` are `grace` (entitling), billing
    retry, `ON_HOLD` and `PAUSED` are `past_due` (q492). A product maps to a plan through
    `PLAN_PRICING.planForStoreProduct` (any non-draft plan, q499) or to a pack through
    `consumable_skus.store_products`; each store charge is a `transactions` row on `(provider, provider_ref)` with
    its store-price parity in the metadata; a sandbox purchase is honoured at amount 0 (q493); a refund revokes
    what is left of the pack (`wallet_ledger` reason `revoke`). Ownership is the account's
    `store_accounts.app_account_token`, signed back by the store (q491). Store subscriptions are managed at the
    store (`409 managed_by_store`). PRD §12 q491–q499.
- **Dynamic pricing (TASK-092c, ADR-123, `MON-3`).** `PLAN_PRICING.quote(planId, { country, platform, userId, at })`
  resolves the **price book**: `plan_prices` rows (country, platform `web|apple|google`, price-test variant; in
  force `effective_from`..`effective_until`) plus the plan's own fields as its oldest rows, by `resolvePriceBook`
  (variant > country > platform; then the latest to take effect). A price is frozen by `plan_prices_frozen` (only its
  end moves; only a future one is withdrawn); `/admin/plans/:id/prices` schedules, ends and withdraws (audited,
  database "now"), `/admin/plans/:id/quote` previews. **Price tests** (`/admin/pricing/tests`; one running per plan)
  assign a buyer by the flags' hash (`rolloutBucket(userId, 'price_test:<key>')`), a visitor as control; the sale
  records its book row and variant on `billing_subscriptions`, counted by `/admin/finance/price-tests/:id/results`.
  The checkout charges the **list** price with an intro offer as a repeating Stripe discount (months =
  periods × months-per-period; none on a weekly plan), and a repeating coupon is mirrored per length in months
  (`wrong_interval` on a weekly plan). Store parity compares with the book's price for that store within
  `billing.store_price_parity_tolerance_bps`; `/admin/pricing/parity` reports the book's web vs store prices.
  `GET /plans` quotes the viewer. PRD §12 q797–q806.
- **Experiments (TASK-105a, ADR-160, `FLAG-1`).** An experiment runs on a catalogued **surface**
  (`EXPERIMENT_SURFACES`: `bee_pilot` swipe|bee, `suggest_a_date` shown|hidden, `liked_you_layout` grid|list —
  each with the flag whose audience it runs inside and the goals it may count). `assignExperiment` answers an arm
  or `null` (the status quo) through five gates — running, signed in, the surface flag (**the cohort gate**: the
  Bee pilot's invite list and countries are `bee_pilot`'s `beta` cohort and `countries`), the experiment's own
  audience and cohort, `rolloutBucket(userId, 'experiment:<key>:traffic') < trafficPct` — then
  `rolloutBucket(userId, 'experiment:<key>')` over the weights, which are frozen once started.
  `GET /experiments/assignments` reads; `POST /experiments/:surface/exposures` records the server's arm (one row
  per person per experiment, at most one write an hour); `match.created`/`event.sent` mark conversions;
  `/admin/experiments` (`permission.flag.*`, audited) creates, edits, starts/pauses/resumes/concludes, reports
  results per arm and explains one person's place. PRD §12 q1076–q1081. The `bee` arm is Bee's proposals
  (TASK-105b, ADR-161). **The web (TASK-105c)** reads the arms once per request (`myArmOf`, every failure
  `null`), renders them through tables keyed by the catalogue's variants (an unknown arm draws the control),
  and posts each exposure from the browser after paint through `POST /api/experiments/:surface/exposures`
  only where the arm is drawn (`ExposureBeacon`, ADR-160 §7, q1090); Bee's `bee_pilot` exposure is the
  People page's `GET /me/dating/bee` read (q1089). **The phone (TASK-105e)** reads the same arms
  (`myArmOf`, `?platform=ios|android`, every failure `null`), applies the same tables — moved to
  `@jeiger/contracts` (`experiment-arms.ts`, `bee-presentation.ts`) so the two clients cannot decide
  differently — and posts each exposure straight to the API from the screen once the arm is drawn
  (`ExposureBeacon`, body `{ platform }` only).
- **Bundles and lifetime plans (TASK-092b, ADR-122, `MON-3`).** The duration catalogue is `PLAN_INTERVALS`
  (`weekly`, `monthly`, `quarterly`, `semiannual`, `annual`, `lifetime`) with `PLAN_DURATIONS` saying what a
  provider bills (`{ unit, count }`, Stripe's `interval`/`interval_count`; `null` for lifetime) and
  `monthlyAmountOf` the MRR rule. A **lifetime plan is one payment**: `POST /me/subscriptions` refuses it
  (`409 one_off_plan`) and `POST /me/lifetime-purchases` (Idempotency-Key) records a `pending` `subscription`
  ledger row (stream by audience, region, plan, metadata `lifetime_plan_id`) before a PaymentIntent; on
  `payment_intent.succeeded` `LifetimePurchaseService.fulfil` makes one **perpetual** `billing_subscriptions` row
  keyed by the charge (`purchase_transaction_id` unique; an account-and-plan advisory lock; a second paid charge
  for a plan already held is refunded as `duplicate`) and projects it with `renews_at` and `ends_at` null. A
  browser-confirmed intent stays `pending` through a declined card. `billing_subscriptions_perpetual_check`
  refuses a period end, trial, grace, retry, dunning attempt, snooze, Stripe subscription, auto-renewal and
  cancel-at-period-end on a perpetual row, so nothing can renew one; dunning ignores it and cancel, snooze,
  resume and plan change answer `409 not_renewing`. It **ends only when its money is taken back**:
  `lifetimePurchaseEntitles` over the charge's ledger status (`disputed` still entitles; `refunded`, `reversed`
  never do; `partially_refunded` per `billing.lifetime_refund_policy.revokeOn`) is asked after every reversal
  door — the console refund, the self-service `POST /me/subscriptions/:id/refund` inside `windowDays`, a
  dispute — and a store refund revokes directly (`LifetimePurchaseService.revoke`). At the stores, an App Store
  **non-consumable** and a Play **one-time product** mapped to a lifetime plan (`plans.store_products_json`)
  become the same perpetual row keyed by `(store, store_original_id)`; Play's is acknowledged, never consumed;
  an auto-renewable product mapped to a lifetime plan is refused `unknown_product`. The plan builder refuses a
  trial, intro offer or grace period on a lifetime plan, and an interval change across the lifetime boundary
  once anybody holds the plan (`409`). PRD §12 q790–q796.
- **Per-group Pro pricing and free Starter (TASK-092f, ADR-125, `MON-2`).** An organizer plan may carry
  `quantity_rule_json` (`{ model: 'per_group', minimumQuantity >= 1 }`): its price — book, geo pricing, intro offer,
  coupons unchanged — is multiplied by `planQuantity(rule, groups)`, the subscriber's **approved** groups
  (`PER_GROUP_BILLABLE_STATUSES`, read through the group module's `ORGANIZER_GROUPS` port) and never fewer than the
  minimum. Stripe carries it as the subscription item's `quantity` (sent on subscribe and **always** on a plan
  change, which otherwise resets it to 1); `billing_subscriptions.quantity` mirrors it. A `group.updated` of kind
  `group`, `status` or `organizers` recounts the group's organizer **now** (`OrganizerSeatsListener` →
  `OrganizerSeatsService.recount`: recompute, never increment; absolute quantity to Stripe prorated by
  `billing.proration_behavior`; no lock held across the call — each recount re-reads the count after writing and
  goes round again if it moved), and `billing.organizer_seat_sweep_cron` recounts every live Stripe subscription
  daily for the organizer a transfer took a group *from*. A plan marked `first_time_free` is granted **free** to an
  account that has never held an organizer subscription: a `billing_subscriptions` row with `free_grant =
  'first_time_organizer'`, no provider, no period end and no card, entitling until cancelled (cancelling ends it at
  once; snooze, resume and plan change answer `409 not_renewing`); `billing_subscriptions_free_grant_once` makes the
  grant once per account. MRR counts a per-group row at its quantity and a free row at zero. The builder refuses
  both rules on a non-organizer plan (`organizer_only`), and per-group pricing on a lifetime or store-sold plan.
  PRD §12 q810–q814.
- **Ledger:** every money movement is a `transactions` row; wallet/coins use append-only `coin_ledger` with balance snapshots.
  - **As built for consumables (P68, ADR-076).** The wallet is `wallet_lots` + the `wallet_balances` snapshot + the
    append-only `wallet_ledger`, one per-account advisory lock over all three, `walletViolations` the invariant.
    A weekly `dating.superswipe|spotlight|note` cell becomes a **grant lot** of its limit expiring at the matrix's
    `resetsAt`, opened at the first wallet touch of the period — `QuotaService` never counts the three keys.
    Every touch settles expiry first (the `wallet-sweep` job is bookkeeping); spends take the soonest expiry;
    `WALLET.spend` asks `can()` and refuses at flag/geo/mode/role, while a plan/quota denial only means no grant.
    Packs are `consumable_skus` with country-else-global prices (both ship empty); a Stripe purchase records a
    pending `consumable` transaction before the PaymentIntent and is credited once on `payment_intent.succeeded`.
    Coins stay `coin_ledger`'s, P102. **TASK-210 (q1337):** `POST /me/wallet/purchases` is
    `@Requires('wallet.purchase')`, a boolean behind the `consumables` flag (off, `HELD` by both phase scripts); reading the wallet,
    weekly grants and spending are not gated by it, and recording a store purchase (`/me/store`) is unchanged.
- **Ad auction:** `rank = bid × quality × relevance` computed at query time from cached campaign state; invalid-click filtering by device/IP heuristics; pacing via Redis budgets.
  - **As built (P79, ADR-087).** `modules/ads`. An **advertiser** is a business billed through a *billing member*
    (a member with `permission.billing.manage`) whose saved card commerce charges via `AD_BILLING` (q501).
    **Auction campaigns** (`/businesses/:id/ads/campaigns`, `permission.marketing.manage` + `@Requires('ads.campaigns')`,
    behind the `ads` flag) are drafts until submitted, when the budget must sit within `ads.budget_limits` (no default,
    q506), the bid over the `fee_schedule` floor (`min`/`max` of the `ad_cpc` or new `ad_cpm` row, q508) and the
    advertiser be billable; then reviewed (`ads.review_mode` manual, q510). `SPONSORED_UNITS` (`AdServer`) is the one
    decision service: the `ads` flag → `ads.inventory` (closed by default, q504) → `ads.free` (`adFree: true`) →
    promotions first → the auction over `AdCandidateCache` (live, approved, paid-up, live subject, clamped price, 30 days
    of performance; `ads.cache_seconds`). Targeting is a hard filter; `rank = eCPM × quality × relevance`
    (`rankAdCandidates`: CPC valued at a smoothed pCTR, quality per creative, relevance as specificity over `ads.weights`,
    which has no default — no auction until set, q500); first price, one winner per business and subject. Budgets are
    Redis counters in milli-minor units per campaign day (the business's zone), reserved with INCRBY/DECRBY; `even`
    pacing optional; impression/click limits and a per-viewer frequency cap. Each unit is an impression with a random
    128-bit id (its only click credential); `POST /ads/clicks` (`@Public`, waived `beacon`) classifies clicks
    (`ads.invalid_click_rules`, salted daily viewer/network keys, q509) and charges a valid CPC click clipped to the
    budget. Counters flush minutely into `ad_daily_stats` (reports); leads (a business thread opened) and conversions
    (an RSVP `going`) are attributed within `ads.attribution_window_hours` (q511). The daily `ads-billing` job invoices
    completed days per advertiser and charges off-session (`ad_spend`, stream `ad_cpc`, q512); a decline makes it
    `past_due` (unserved) until paid on-session (q516). **Promotions** (`ad_packages`: Event Boost, Featured masonry
    placement; Spotlight stays P68's, q502) are prepaid (`boost`), reviewed, run from approval and served ahead of
    bids; refunded if rejected or cancelled before going live (q515). *P87a (`EVT-10`, ADR-106) gave the Event Boost
    its **organizer**: `/me/ads/promotions` sells the same package to the person who organizes the event — no
    advertiser row, no `@Requires()` (§29 sells no tier of it, q543), the `event_boost` flag on top of `ads` asked in
    the service, `ads.organizer_boosts_max` in flight at once, and `assertOrganizerOwned` through `EVENT_BOOKINGS`.
    Its **organic** half is feature map §11's "featured override": a running promotion puts `featured` on its
    subject's search document through `SPONSORED_SUBJECTS`, which `SRCH-4`'s existing `sponsorship` weight lifts —
    no seventh ranking term (q572), and zero lift until `ranking.weights` is set. `ad_campaign.updated` now carries
    the promoted subject so the indexer reindexes at both ends of a boost's life.* Surfaces: search pins units after editorial slots
    (`ad.impressionId`), the masonry interleaves them per page after the slice (`sponsored: true`), and
    `GET /ads/serve` serves event/group pages, the product feed and the phone. Admin: `/admin/ads` on
    `permission.ad.read`/`permission.ad.manage`, audited. PRD §12 q500–q519. *P101c (ADR-143) added a third advertiser, the organization under an enterprise contract: contract units take a placement's slots before promotions, priced and capped by their contract line (a CPM impression reserved against the line's shared `line:<id>` counters, a CPC click clipped to them, a flat line nothing per event); a brand is drawn as a covered location in the place asked about; an Enhanced Profile leaves only its organization's units on a covered listing's own page; contract invoices fall due under net terms and are charged by the same `AdInvoiceService` (q972–q981).*

## 14. API Design

- REST under `/api/v1`, versioned; resources mirror modules (`/businesses`, `/products`, `/events`, `/events/:id/participants`, `/events/:id/proposals`, `/games`, `/matches`, `/gifts`, `/plans`, `/admin/*`).
- WebSocket namespaces: `/ws/chat`, `/ws/notifications`; game traffic goes to Colyseus on a separate host/port.
- Public API (Places-style, Leads, Events, Products) exposed through the gateway with API keys, scopes, metering (`MON-3`). **P91a (ADR-118):** `/api/v1/public/{places,events,products,leads}[/:id]` behind `ApiKeyGuard` (a `jk_` key in `x-jeiger-api-key` or a `Bearer`, or a `jat_` token from `POST /public/oauth/token`, client credentials); records are masked to the caller's tier (`maskPublicRecord`: an unsold field is absent, never null; Places capped by `business.api_fields`); `GET /public/openapi.json` is the caller's tier's document and `GET /developer/api-plans/:slug/openapi.json` a tier on sale; the developer portal's API is `/businesses/:id/developer/*` (`permission.developer.manage`) and the plan builder `/admin/api/*`. **P91b (ADR-119):** each **closed** month is one `api_invoices` row — the tier's `price_minor` as it is when raised plus the overage the rollup priced, the payer fixed on it — raised hourly (`public_api.billing_cron`) and charged off-session through commerce's `API_BILLING` port (the `AD_BILLING` shape; both now delegate to `PlatformChargeService`) as one `api_overage` ledger row to the business's **billing member** (`PUT …/developer/billing`, `permission.billing.manage`). A decline, no card or no billing member fails it and sets `api_applications.billing_status = 'past_due'` — a column beside `status`, so a suspension and an unpaid invoice are lifted separately — and the gateway answers **402 `past_due`** until a member pays by hand (`POST …/developer/invoices/:id/pay`); the webhook's `api.payment.updated` settles it, and every run reconciles pending charges from the ledger. The guard counts rate-limited refusals and the interceptor cursor-paged lists as detector signals (`api_usage_signals_daily`, never billed); an hourly scan files a **burst** or **scrape** finding once per application and day through `TRUST_DETECTIONS` about the business, with `public_api.abuse_thresholds` shipped unset. After each rollup, `public_api.usage_alert_percents` of the included calls are announced once to the billing member. The console reads `GET /admin/api/{invoices,detections}` (`permission.api.read`).
- Integrations (`INT-1`). **P91c (ADR-120):** `/admin/integrations/providers` lists every catalogued provider (`INTEGRATION_PROVIDERS`: enabled, failover priority, per-minute ceiling, AI failover models, whether its secret is deployed or stored — never the value), `PATCH …/:providerKey` edits it and `PUT|DELETE …/:providerKey/credential` seals or forgets a `vault` provider's credential (`permission.api.manage`, audited); `/admin/integrations/errors` pages the error log (codes, never vendor messages). Failover is opt-in per provider and read by the email, geocoder and AI registries; CAPTCHA reads the switch and ceiling only. Outbound webhooks: `/businesses/:id/developer/webhooks` (`permission.developer.manage`) and `/admin/integrations/webhooks` (platform endpoints; any endpoint's edit, rotate, delete, resend) — register (`outbound_webhooks` flag; the `whsec_` secret shown once, sealed), topics from `GET …/webhook-topics`, deliveries and attempts, `POST …/deliveries/:id/redeliver`. Deliveries are `{id, eventId, topic, occurredAt, businessId, data}` signed `t=…,v1=…` in `x-jeiger-signature` (`@jeiger/contracts/webhook-crypto`), to `https` URLs whose every resolved address is public.
- Every mutating endpoint is guarded by `@Requires(featureKey)` and emits a domain event; idempotency keys required for payment and invitation endpoints.

## 15. Security and Privacy

| Concern | Design |
|---|---|
| Auth | OIDC with short-lived access tokens, rotating refresh tokens, device binding; OTP rate-limited per phone/IP |
| Invitation links | Single-use signed tokens, hashed at rest, expiring; form submissions bound to token + participant ID |
| Game integrity | Commit-reveal, server timers, room JWTs, immutable game log |
| PII | Column-level encryption for phone/email/ID data; ethnicity and sensitive dating fields region-gated and privacy-flagged |
| Payments | No card data touches JEIGER; Stripe Elements / store billing only; webhook signature verification |
| Moderation | Private Detector and Review-Before-Send run before content persists/sends; thresholds in config |
| Admin | RBAC with 16 internal roles; impersonation requires reason + is fully audited; immutable `admin_audit` |
| Compliance | GDPR/CCPA export jobs, 28-day soft delete then hard erasure across Postgres, Cassandra, search and object store; lawful-basis flags for location history |
| Identity verification (P70) | A selfie is private media (`verification` owner type, never public, reviewers see a signed URL); an ID document stays at the provider — JEIGER keeps its type, country and whether the holder was under age, never its number or the date of birth; the decision webhook is verified as an HMAC over the raw body; the last GPS fix for spoof detection is kept only where the location-history lawful basis allows (ADR-078); the review console (P74) lists under-age escalations in every status (`?underage=true`) and shows the evidence only through those signed URLs, never proxied (ADR-082, q447) |

## 16. Infrastructure and Deployment

- **Containers:** one image per deployable (`api-core`, `api-worker`, `notification-worker`, `indexer`, `colyseus`, `web-consumer`, `web-business`, `web-admin`).
- **Host (ADR-178, 2026-11-10):** production runs on **one AWS EC2 instance** (`r7i.large` in development since TASK-341 — `r7i.xlarge` before — and `r7i.2xlarge` for real traffic; Ohio `us-east-2`) as a single-node k3s cluster, so every replica count, PodDisruptionBudget and anti-affinity rule in the next line is superseded: one copy of each store and app, recovery from EC2 automatic recovery, hourly EBS snapshots and the off-site PostgreSQL archive in N. Virginia. The k3s, chart, release and backup mechanisms below stand.
- **Kubernetes (Contabo VPS):** namespaces `prod` / `staging`; HPA on CPU + queue depth; PodDisruptionBudgets for API and game server; StatefulSets for PostgreSQL (primary + replica), Cassandra (3 nodes), Redis (sentinel), OpenSearch (3 nodes).
  The stores live in their own `prod-data` / `staging-data` namespaces and are built by
  `infra/k8s/data` — see **ADR-044**, which carries three shapes this line does not imply:
  PostgreSQL is a **CloudNativePG** `Cluster` rather than a hand-written StatefulSet
  (Bitnami's images no longer publish a pinnable tag); Redis sits behind an **HAProxy** that
  presents whichever node Sentinel currently calls the master, because `apps/api` reads a
  single `REDIS_URL` and ioredis has no Sentinel URL form; and a nightly **restore-verify**
  CronJob rebuilds the latest backup in a scratch namespace, because a backup that has never
  been restored is a hypothesis.
- **Ingress:** NGINX ingress with cert-manager; sticky sessions for Colyseus; WebSocket upgrades enabled.
  The controller is **`nginx/kubernetes-ingress`** (NGINX Inc.), not the archived community
  `kubernetes/ingress-nginx` — see ADR-043, which also carries the annotation names.
- **CI/CD:** GitHub Actions → build, test, image push → Helm rolling deploy; database migrations run as pre-deploy jobs; feature flags default off for new capabilities.
  The chart is **`infra/helm/jeiger`** — one chart whose templates range over a map of
  deployables, not eight — and ADR-045 carries three shapes this line does not imply.
  "HPA on CPU + queue depth" above is **two mechanisms**: a plain `autoscaling/v2` HPA
  for the request-driven surfaces and a **KEDA** `ScaledObject` reading
  `jeiger:bull:<queue>:wait` for the three workers, because a worker's CPU is not its
  backlog; KEDA is a fourth cluster add-on and its operator is deliberately restricted to
  Secrets in its own namespace. The migration job runs **three** steps in order —
  PostgreSQL, Cassandra, and the OpenSearch index templates, which until P38 were applied
  only at boot by whichever pod started first. And a second pre-deploy hook copies the
  PostgreSQL and OpenSearch **CA certificates** out of `<env>-data`, because a Secret
  cannot be read across namespaces and a copy made by hand is wrong the day a CA rotates.
  The pipeline itself is **`.github/workflows/deploy.yml`** on a `v*` tag, with its logic in
  `infra/release/` so a rollback can be run by hand (`docs/RELEASE.md`, **ADR-046**). Four
  shapes this line does not imply. **Five images are promoted and three are built twice**:
  `next build` inlines `NEXT_PUBLIC_*`, so a web image is environment-specific and its tag
  says which — the chart's `jeiger.image` appends the suffix and `image-refs.sh` asks the
  chart what a release will pull, so what is pushed is what is pulled. **A prerelease never
  reaches production**, and a full release reaches it only through a GitHub Environment with
  required reviewers. **There is no cluster credential anywhere**: the deploy job mints a
  GitHub OIDC token that the API server validates against an `AuthenticationConfiguration`
  pinned to this repository, this owner's numeric id, `deploy.yml` and a job that named an
  Environment — so the approval decides which identity exists, not merely which button was
  pressed. And **the gate decides the rollback**: `--rollback-on-failure` covers a rollout
  that never became healthy, while `infra/release/smoke.sh` covers the commoner failure
  where every pod is ready and the application is wrong, after which the same suite runs
  again against the restored release. Because `helm rollback` runs **no** migration, a
  migration must be backward-compatible with the release before it.
- **Backups:** nightly Postgres base backup + WAL; Cassandra snapshots; object-store versioning.
  The Postgres archive goes through the **CNPG-I Barman Cloud plugin** (the in-core
  `barmanObjectStore` stanza is deprecated from CloudNativePG 1.26), and `archive_timeout`
  bounds the recovery point at five minutes. The object store is in-cluster MinIO, which is
  **not yet off-site** — PRD §12 question 191.

## 17. Observability (Grafana)

| Dashboard | Signals |
|---|---|
| API | p50/p95 latency, error rate, RPS per module, entitlement deny reasons |
| Queues | BullMQ depth/age per queue, notification delivery success by provider |
| Game | active rooms, reconnects, forfeits, cycle resolution latency, outage fallbacks |
| Event funnel | created → sent → accepted → confirmed, counter-proposal rounds, expiry rate |
| Dating funnel | likes (SuperSwipes, Notes) → matches → first move, match lifecycle, photo/ID verification rates, Date Events from matches, RPS endings |
| Profile referrals | **P87d:** `PROF-6`'s recommended → opened → accepted, and links their sender turned off (`jeiger.profile.referrals{step}`). Its own dashboard rather than a row on Dating, which is §34's and about a different thing; `opened` is first reads only |
| Commerce | PaymentIntent success/failure, settlement lag, payout status, revenue by stream |
| Data stores | Postgres replication lag, Cassandra compaction/latency, Redis memory, OpenSearch query latency |
| Alerts | SLO burn-rate alerts (99.9% API), queue age > 5 min, game timer job failures, webhook failures, replication lag, disk |

Traces propagate `eventId`, `gameId`, `userId` (hashed) as span attributes for end-to-end debugging of invitation → game → settlement.

The stack is **`infra/observability`** — kube-prometheus-stack, an OpenTelemetry
collector, Tempo, Loki and Alloy in one `observability` namespace — and **ADR-047**
carries six shapes this table does not imply.

**One namespace serves both environments.** There is no `prod-obs`/`staging-obs`
pair: every metric and every span already carries `k8s.namespace.name`, so one
Prometheus separates them with a label and a query can compare them, which is the
point of the component. That answers PRD §12 q186. **`deployment.environment.name`
is NOT the environment** — `otel.ts` sets it from `NODE_ENV`, which reads
`production` in staging too, so every dashboard variable and every SLO rule uses
`k8s_namespace_name`.

**Metrics reach Prometheus through the collector, not a `/metrics` route.**
`apps/api` pushes OTLP; the collector's `prometheus` exporter republishes on `:8889`;
Prometheus scrapes that. `resource_constant_labels` is an **allow-list of five**
resource attributes, because without one `process.command_args` — the full argv —
becomes a label on every series the platform produces.

**The "disk" alert needed a second `privileged` namespace, and finding that out is
worth recording.** It was first built on `kubelet_volume_stats_available_bytes` so
that no privileged pod was needed anywhere — on the argument that with `local-path`
storage a PersistentVolume *is* a directory on the node. `02-verify.sh --disk` tested
that rather than asserting it, and it is false: local-path provisions `hostPath`
volumes, whose kubelet plugin implements no metrics provider, so no volume carries a
`pvcRef` and there are no PVC statistics at all. The alert could never have fired. So
`prometheus-node-exporter` runs in `observability-node` — the only namespace besides
`nginx-ingress` that is not `restricted`, holding that one DaemonSet — and the alert
is on `node_filesystem_avail_bytes`.

**The four store exporters live beside their store in `<env>-data`** — two as
sidecars — because an exporter needs the store's password and a Secret cannot be read
across namespaces; Cassandra's JMX is loopback-only, so a sidecar is the only thing
that can read it at all. The ServiceMonitors that scrape them live in
`infra/observability`, because a CRD-typed object cannot be applied before its CRD
exists. Neither layer waits for the other.

**The API row's two halves come from two different instruments.** p50/p95 and the
error rate — and therefore the 99.9% SLO — are `http.server.request.duration`, from
the HTTP layer, which sees a 401 from a guard and the terminal 404. "RPS per module"
is `jeiger.http.server.requests`, recorded by a Nest interceptor, which runs *after*
the guards and so cannot be the SLO's denominator. Every metric name lives in
`apps/api/src/telemetry/metrics.constants.ts`, and
`test/infra/observability.test.ts` fails when a panel and an instrument disagree in
either direction — because a Grafana panel names a metric as text, and an empty graph
during an incident reads as "the system is quiet".

**One dashboard ships as a placeholder and says so on the panel.** Game's signals need
the Colyseus server (P59); the one live Game panel is the `game-forfeit` queue, which is
the authoritative half of §9.2's design. **Commerce's settlement lag and payout status are live since P77**:
`jeiger.settlement.lag` (seconds from confirmation to a share charged, `stage=charged`, and to the venue paid,
`stage=paid_out`) and `jeiger.settlement.payouts{outcome=paid|failed|held}`; revenue by stream stays P89's. **Dating funnel is live since P75**: `jeiger.dating.funnel{step}` (`DATING_FUNNEL_STEPS`) and an
`analytics_events` row per step (`dating_funnel.<step>`), recorded by `DatingFunnelRecorder` from
`DatingEvents` (swipes, matches) and the verification service — the feature map's calls and A/B
results have no producer yet and so no panel. **Referral steps are live since P87d**:
`jeiger.profile.referrals{step}` (`REFERRAL_STEPS`: `recommended`, `opened`, `accepted`, `revoked`)
and an `analytics_events` row per step (`referral.<step>`), recorded by `ReferralRecorder` — which
lives in `modules/profile` rather than here, because the placement rule both recorders above were
written under is that a recorder moves to `analytics` once **two** modules produce its steps, and
`ProfileRecommendationService` produces all four. `opened` is first reads only, and the figures a
console prints are recomputed from `profile_recommendations` rather than read off the counter
(PRD §12 q675, q676). **Event funnel is live since P47**: every step of §8's machines is one
increment of `jeiger.event.funnel{step, event_type}` and one `analytics_events` row
(`event_funnel.<step>`), recorded by `EventFunnelRecorder`, and the dashboard carries
PRD §9's sent → confirmed and counter-proposals-resolved-without-expiry ratios (ADR-055 §7).

The alert row is four families across `infra/observability/alerts/`: the 99.9% SLO as
a **multi-window multi-burn-rate ladder** (14.4× and 6× page, 3× and 1× ticket, each
threshold derived from the 0.1% budget rather than chosen), queue age, game timer
jobs and webhook failures — plus replication lag, disk, and the `absent()` guards
that fire when a metric an alert depends on stops existing. Every rule carries a
`runbook_url` into `docs/ALERTS.md`, and Alertmanager routes `page` to email and
Telegram, `ticket` to Telegram only, delivered silently (PRD §12 q1223).

## 18. Testing Strategy

- **Unit:** apportionment engine, entitlement resolver, fee resolver, state machines (property-based tests for sum = 100% and round bounds).
- **Integration:** invitation form flow with token expiry; counter-proposal loop to max rounds; RPS commit-reveal with forged reveals; settlement with Stripe test mode.
- **Load:** masonry feed pagination at 10× expected traffic; 1,000 concurrent Colyseus rooms; notification burst on cycle open.
- **Contract:** OpenAPI schema tests for public API tiers.
- **E2E:** Playwright (web) and Detox (mobile) for product → Date Event → RPS → confirmed.

## 19. Rollout and Migration

1. Ship Phase 1 with `date_events`, `rps_challenge`, `gift_this` flags **off**; masonry behind `masonry_home_v2` at 10% → 100%.
   *Implemented by P41a as the chart's `post-install,post-upgrade` seed hook — `db:seed` (reference data,
   safe anywhere) then `db:seed:staging` (the fixture). The three "off" flags are written on every
   release rather than left to `ON CONFLICT DO NOTHING`, because staging is long-lived and flags are what
   people toggle in it: a release has to put the environment back to the state this step names rather
   than inherit last week's experiment. `masonry_home_v2` was reset to `rollout 0` the same way until
   TASK-117a (2026-10-20): the home is the masonry now, so the flag is an administrator decision on staging
   as on prod and the seed no longer writes it. The seed refuses production three
   independent ways — `JEIGER_ENV` with no override, `STAGING_SEED_ALLOW`, and a Helm `fail` that will not
   render the hook for a `prod` release — because it creates thirty-four accounts whose passwords are
   derivable from one secret. ADR-048.*

   *P41b cut `v0.1.0` and released all eight deployables to staging through
   `infra/release/deploy.sh`, then drove the rollout with
   `infra/release/flag-rollout.sh --to 10`, `--to 100` and — the step this
   sentence does not name — `--enable`. **A rollout at 100% is not the same as
   `enabled`:** `evaluateFlag` resolves a `rollout` as
   `userId !== undefined && isInRollout(...)`, so an anonymous caller is refused
   at every percentage, and the masonry feed is the landing page for signed-out
   visitors. Taken literally, step 1 finishes with the home page returning 403 to
   everybody not logged in while every signed-in check reports success. PRD §12
   question 215.*
2. Enable Meetup Events and cost sharing for a pilot region; monitor funnel dashboard.

   *P57 took this step against staging with `infra/release/pilot-region.sh`, and
   three things about the sentence are worth writing down. **There is nothing to
   enable:** `event.create.meetup` has no flag — `EVENT_TYPE_RULES` gives
   `standard` and `meetup` a `flagKey` of `null` — so Meetup Events have been on
   everywhere since P23, and step 2 is a **restriction to one market**, written
   as one `geo_feature_rules` row. **That row is an allow-list for the whole
   key** (`evaluateGeoFeatureRules` semantic 3), so enabling the pilot removes
   the capability from every other country in the same instant; and **a caller
   whose country the request cannot establish is refused**, which on a
   deployment behind no edge is everybody. **And the two capabilities this step
   names are one dial:** every mutating cost-share route is gated by
   `event.create.<eventType>` and `FEATURE_KEYS` has no `costshare.*` member, so
   negotiation cannot be piloted apart from the event kind it happens on. The
   region is `CA` for the reason PRD §12 question 212 already gave. The matrix,
   the reversal and the live `can()` evidence are `docs/ops/PILOT-REGION.md`;
   PRD §12 questions 328 and 329.*
3. Enable Date Events and RPS for verified users in pilot cities; legal sign-off on virtual goods before coins go live.

   *P75 took this step against staging with `infra/release/pilot-date-events.sh`. **It is an enable,
   unlike step 2:** `date_events` and `rps_challenge` have been off everywhere since step 1, and they
   are turned on with targeting `{countries: [CA], cities: [Toronto, Ottawa, Hamilton]}` — AND across
   the two dimensions, so a caller whose edge supplied no city is outside the pilot. **"Verified
   users" needs no new mechanism:** `photo_verification_required` on in the country makes P70's
   `VerificationModeHook` refuse every Date Mode capability, these two among them, at `can()` step 3
   for a dater without `photo_verified`; `photo_verification` goes on beside it so a dater can earn
   the badge. The evidence is `can()` for two seeded daters — verified in a pilot city allowed;
   unverified refused at `mode`; outside the cities, outside the country and with no edge headers
   refused at `flag`. **Coins stay off:** `virtual_goods` is `disabled` and both pilot scripts fail
   a run that finds it on; the sign-off is `docs/legal/VIRTUAL-GOODS-SIGNOFF.md`, unsigned. Walking
   PRD §7.1 inside the pilot found five defects no earlier suite could see — the deck escaped the
   verification rule, web writes carried no country, an RPS confirmation published no
   `event.confirmed` (so no venue booking), and a Share Date link could not be opened by its
   recipient twice over. Because the staging seed resets the step-1 flags on every release, the
   script is a post-release step. PRD §12 questions 450–457; ADR-083.*
4. Expand streams in `fee_schedule` without deploys as partners and regions onboard.

   *P96 took this step against staging with `infra/release/fee-stream.sh`, which proves it rather than
   asserts it. **The expansion is one audited `POST /admin/fee-schedule`** (a row is never edited: a price
   change is a new row with a later `effective_date`, and the old one is deactivated). **"Without deploys"
   is the part that needs evidence**, so the script asks the same resolver a charge runs
   (`GET /admin/fee-schedule/preview`) before the write, after it and after the deactivation, for the
   onboarded region and for a control region that must not move. It also compares the Helm revision and
   api-core's pods and restart counts before and after. The resolver reads rows on every resolution and
   caches only `commerce.fee_schedule_ref`, so the next charge sees the row. On staging: CA's gift fee on
   10,000 CAD went from the seeded 150 to 500 and back, US stayed 0, and revision 13's one pod never
   restarted. The same release turned Phase 4's flags on in two waves, 10% → 100% → enabled, through
   `infra/release/phase4-flags.sh`. The model-backed flags, the two outbound senders and `virtual_goods`
   stay off (PRD §12 q864). **The first production release did not happen**: there is no remote, no VPS
   and no second reviewer (q865, TASK-096b).*

   *P108 released Phase 5 the same way: `v0.5.0` to the staging rehearsal, and Phase 5's flags in two waves,
   10% → 100% → enabled, through `infra/release/phase5-flags.sh` — the engine those steps share is now
   `phase-flags.sh`. **Nobody has signed off a Phase-5 flag**, so the waves are the owner's choice for staging
   (PRD §12 q1204): the capabilities that move no money, then those that do. Held off: `virtual_goods` (step 3's
   sign-off, still unsigned, though RPS-8's economy is now built — P102a–d), `ai_receptionist` and
   `data_licensing` (open legal questions, q895 and q1117), `calls` (no Jitsi, q1062), the model-backed
   `menu_vision` and `bee_pilot`, and the three that send outside the platform. Production is TASK-108b, behind
   TASK-096b (q1205).*

## 20. Risks and Mitigations

| Risk | Mitigation |
|---|---|
| Game server outage blocks date confirmation | Outage grace + automatic 50-50 fallback (§9.2) |
| Invitation SMS deliverability / cost | Provider failover, email fallback, per-organizer invite throttles |
| Cost-share disputes after settlement | Charge timing config, dispute workflow in Trust & Safety, venue refund rules |
| Entitlement cache staleness after plan change | Invalidate on subscription webhook; TTL ≤ 60 s |
| Cassandra operational load on a VPS cluster | Start with 3 nodes, strict TTLs on logs, roll older analytics into Postgres aggregates |
| Regulatory classification of RPS + coins | Non-cash-out design, compliance guard, regional flag `rps_challenge` |
| Safety of Date Events with non-matched invitees | Default `date_event.require_match=true` in Date Mode; Share Date and verification gating |

## 21. Appendix — Configuration Keys Introduced

| Key | Default | Purpose |
|---|---|---|
| `rps.best_of` | 3 | Games per match |
| `rps.cycle_minutes` | 30 | Pick window per cycle |
| `rps.reminders` | [10, 1] | Countdown reminder offsets (minutes before close) |
| `rps.double_no_pick` | replay | Resolution when neither player picks |
| `rps.outage_grace_minutes` | 60 | Fallback trigger when game server unavailable |
| `rps.stats_cron` | `15 3 * * *` | When statistics, boards, badges and the cheat scan are recomputed (UTC) — P64, ADR-072 |
| `rps.leaderboard` | `{ size: 100, minGames: 1 }` | Ranks per board; decided games needed to appear (region-scoped) — P64 |
| `rps.badge_thresholds` | `{ hotStreakWins: 3, veteranGames: 10 }` | What earns `rps_hot_streak` and `rps_veteran`; `rps_first_win` needs one win — P64 |
| `rps.cheat_rules` | `{ minCommitMs: 500, minFastCycles: 2 }` | What the scan reports as a timing anomaly — P64 |
| `rps.cheat_report_reason` | `rps_cheating` | The `report_reasons` key a finding is filed under — P64 |
| `rps.stats_lookback_days` | 2 | How far back the nightly scan reads decided games — P64 |
| `rps.render_mode` | 3d | Client render mode |
| `rps.trash_talk_prompt_key` | `rps.trash_talk` | The `ai_prompts` key the trash-talk bot runs; must answer `{"line":"…"}`. It is shown the cycle number, the two hands, how the cycle ended, which **seat** won and the score — never a name, an account or an event. Ships unregistered and carries **no `feature_key`** (a job has no account) — P84c, ADR-098 |
| `rps.trash_talk_timeout_ms` | 15000 | How long one trash-talk job waits for the model. A *worker's* bound, not a person's: nobody is waiting, and a cycle with no line renders exactly as before — P84c (working default) |
| `rps.trash_talk_max_length` | 140 | The longest line the bot may say, bounded above by `RPS_BANTER_HARD_MAX`. A longer answer is **refused**, never cut — half a joke broadcast to two people is worse than silence — P84c (working default) |
| `event.max_participants` | 50 | Meetup Event participant cap |
| `tournament.score_confirm_hours` | 24 | After this long an unanswered reported result is confirmed — TASK-244 (q1353, working default) |
| `tournament.partner_accept_hours` | 72 | How long an invited doubles partner has to accept before the provisional entry lapses — TASK-244 |
| `tournament.waitlist_offer_minutes` | 120 | How long the head of a division's waitlist holds an offered place — TASK-244 |
| `tournament.entry_hold_minutes` | 15 | How long a paid entry's checkout holds its place — TASK-244 |
| `tournament.offline_payment_hours` | 72 | How long an entry paying offline holds its place while a director verifies the payment (region-scoped) — TASK-244c (q1354) |
| `tournament.partner_payment_hours` | 24 | How long an entry holds its place after its first share is paid (1–168; never past the start) — TASK-244h (q1362) |
| `tournament.fee_bill_retry_hours` | `[24, 48]` | Hours after an offline-fee bill is written at which a declined card is tried again; when spent the organizer is past due — TASK-244h (q1363) |
| `tournament.sweep_cron` | `*/5 * * * *` | When the tournament sweep runs: lost webhooks, lapsed holds, failed refunds, payouts after `ends_at` (UTC) — TASK-244c |
| `tournament.min_rest_minutes` | 15 | Least time between two of one player's matches; the scheduler refuses less — TASK-244 |
| `tournament.match_minutes_default` | 25 | Court minutes per match for the workload estimate when the ruleset names none — TASK-244 |
| `tournament.refund_schedule` | `[{daysBefore: 7, refundPercent: 100}, {daysBefore: 2, refundPercent: 50}, {daysBefore: 0, refundPercent: 0}]` | Participant withdrawal refunds by days before the start; an organizer cancellation always refunds in full — TASK-244 (q1359) |
| `tournament.payment_rails` | `["offline"]` (region `US`: `["card", "offline"]`) | Which entry-fee rails a region's organizers may use — TASK-244 (q1354, q1357) |
| `tournament.platform_fee_refundable` | false | Whether the platform fee is returned with a refund — TASK-244 (q1359) |
| `tournament.prize_mode` | *(none)* | Must be set before any prize text is shown; `organizer_or_sponsor` is the only value v1 accepts — TASK-244 (q1352) |
| `tournament.rating_initial` | 1500 | The JEIGER rating an account starts a sport at — TASK-248d (q1453, Glickman 2013) |
| `tournament.rating_rd_initial` | 350 | An unrated account's rating deviation, and the RD ceiling — TASK-248d (q1453, Glickman 2013) |
| `tournament.rating_rd_min` | 30 | The RD a JEIGER rating never falls below — TASK-248d (q1453, working default) |
| `tournament.rating_volatility_initial` | 0.06 | An unrated account's Glicko-2 volatility — TASK-248d (q1453, Glickman 2013) |
| `tournament.rating_tau` | 0.5 | Glicko-2's system constant τ — TASK-248d (q1453; Glickman suggests 0.3–1.2) |
| `tournament.rating_period_hours` | 24 | Length of a JEIGER rating period (fixed UTC windows) — TASK-248d (q1453, working default) |
| `event.counter_proposal_max_rounds` | 3 | Renegotiation bound |
| `event.invite_expiry_hours` | 72 | Invitation link/expiry |
| `event.charge_at` | on_confirm | Settlement timing — read once when a settlement opens (P77, q486) |
| `settlement.payment_window_hours` (region) | 72 | How long a payer asked to pay through the link has before the share is `unpaid` — P77, ADR-085 (q482) |
| `settlement.payment_reminder_hours` (region) | [24, 60] | Reminders after the first ask; none at or past the window — P77 (q482) |
| `settlement.retry_schedule_hours` (region) | [24, 48] | Saved-card retries after a decline — P77 (q482) |
| `settlement.max_attempts` (region) | 3 | Saved-card attempts per share, the first included — P77 (q482) |
| `settlement.deposit_retained_on_cancel` (region) | true | An organizer cancellation after the venue accepted keeps the venue's deposit — P77 (q481) |
| `event.min_theme_products` (brand) | 1 | Theme products a Meetup or Date Event needs before Send; 0 turns the rule off — TASK-240 (q1347) |
| `event.occasion_category_kinds` (brand) | Events & Venues, Hotels & Lodging, Restaurants → `hospitality`; Sports & Recreation, golf courses, bowling alleys → `sport` | Category slug (any level) → venue kind: which product cards offer Host a Party / Get a Friendly Game Going; the venue types a business offers count too — TASK-251 (q1479) |
| `event.occasion_call_off_cron` (global) | `*/15 * * * *` | When the sweep runs that calls off friendly games short of players inside their call-off window (UTC) — TASK-251b (q1479) |
| `settlement.dispute_report_reason` | `payment_dispute` | The `report_reasons` key a disputed share is filed under — P77 (q485) |
| `settlement.sweep_cron` / `settlement.sweep_batch_size` | `*/15 * * * *` / 200 | The sweep that re-drives charge times, retries, reminders, windows and payouts — P77 |
| `event.counter.auto_reverify_venue` | false | Re-request venue on venue counter-proposal |
| `event.max_templates` (brand) | 50 | How many `EVT-10` blueprints one account may **keep**. It bounds nothing about applying one — whether templates work at all is `event.create.template` and the `event_templates` flag — P87b, ADR-107 (working default) |
| `date_event.require_match` | true | Restrict Date Event invitees to matches |
| `costshare.pct_steps` | [10..100 step 10] | Allowed custom percentages |
| `gift.expiry_days` | 90 | Unredeemed gift policy |
| `gift.limits` (region) | `{ perSenderPerDay: 10, openPerSender: 50 }` | Gifts a sender may buy per UTC day and hold open — P76, ADR-084 (PRD §12 q463, working default) |
| `gift.breakage_policy` (region) | `refund_sender` | An expired, unredeemed gift refunds the sender, or `retain` books breakage — P76 (q464) |
| `gift.refund_rules` (region) | `{ senderMayCancel: true, refundGiftFee: true }` | Whether a sender may cancel an unredeemed gift, and whether the gift fee is refunded — P76 (q465) |
| `gift.dispute_report_reason` | `payment_dispute` | The `report_reasons` key a disputed gift is filed under — P76 (q467) |
| `gift.expiry_sweep_cron` / `gift.expiry_sweep_batch_size` | `40 * * * *` / 200 | The breakage sweep; expiry is also settled on every touch — P76 |
| `masonry_featured_ratio` | 1/6 | Featured interleave in home feed |
| `ads.weights` | — (no default; no auction until set) | Relevance weights (keyword, category, geo, interest) and the CTR prior a CPC bid is valued with — P79, ADR-087 (PRD §12 q500) |
| `ads.inventory` (region) | every placement disabled, 0 slots | Per placement: open, units per response, per-viewer daily frequency cap, bid models — P79 (q504) |
| `ads.budget_limits` (region) | — (no default; campaigns cannot be submitted) | Currency and the smallest and largest daily budget of a self-serve campaign — P79 (q506) |
| `ads.invalid_click_rules` | `{ clickWindowMinutes: 60, minMsAfterServe: 500, maxClicksPerViewerPerCampaignPerDay: 3, maxClicksPerIpPerHour: 20 }` | When a click is counted but not charged — P79 (q509, working default) |
| `ads.attribution_window_hours` | 24 | How long after a valid click a lead or conversion is credited — P79 (q511) |
| `ads.review_mode` | `manual` | Whether submitted campaigns and paid promotions wait for an administrator — P79 (q510) |
| `ads.billing_cron` / `ads.flush_cron` | `30 14 * * *` / `* * * * *` | The daily invoice run (after every zone's midnight) and the counter flush (UTC) — P79 |
| `ads.cache_seconds` | 30 | Lifetime of the auction's cached campaign state — P79 |
| `ads.organizer_boosts_max` (region) | 3 | How many Event Boosts one organizer may have awaiting payment, in review or running at once. An anti-spam bound, not a commercial number, which is why it ships with a value where `ads.weights` does not — P87a, ADR-106 |
| `ads.upgrade_prompt_hours` | 24 | How long after a "remove ads" prompt is served a checkout carrying it is credited to that serve — TASK-092g, ADR-126, q818 |
| `ads.offline_attribution` | `{ reportLagHours: 72, maxConversionKeys: 2, dialTimeoutSeconds: 30 }` | Offline attribution: how late a conversion may be reported after the window, active Conversion API keys per organization, how long a tracked call rings — P101d, ADR-144 (q983) |
| `ads.audiences` | `{ maxAudiencesPerOrganization: 50, retargetingDays: 30, maxVariantsPerCampaign: 5 }` | Enterprise audiences and creatives: audiences an organization keeps, how long retargeting remembers a viewer, variants a campaign rotates — P101g, ADR-145 (q995) |
| `support.response_sla_hours` (region) | `{ priority: null, standard: null }` | Hours to a first answer per support tier; unset, the queue is ordered and promises no deadline — TASK-092g, ADR-126, q820 |
| `support.open_requests_max` | 5 | How many support requests one account may have open at once; an anti-spam bound — TASK-092g, q821 |
| `services.lead_rules` (region) | `{ maxBusinessesPerProject: 10, nearbyRadiusKm: 40, maxNearbyLeadsPerProject: 5, projectOpenDays: 30, maxLiveProjectsPerUser: 10, maxSendsPerDay: 5 }` | Request a Quote distribution and consumer limits — P80, ADR-088 (PRD §12 q520, working default) |
| `services.metrics_rules` | `{ windowDays: 90, graceHours: 24, minLeads: 3 }` | Response time/rate window, grace and minimum — P80 (q523, working default) |
| `services.guarantee_rules` (region) | — (no default; nobody Guaranteed until set) | Minimum counted leads, response rate and slowest median response — P80 (q524) |
| `services.appointment_rules` (region) | `{ minNoticeMinutes: 60, maxDaysAhead: 60 }` | JEIGER-calendar appointment notice and horizon — P80 (q527, working default) |
| `services.suggest_prompt_key` / `services.suggest_timeout_ms` | `services.suggest` / 2000 | The service-suggestion prompt and the wait before the taxonomy answers — P80 (q526) |
| `venue.request_on_send` | false | Request venue availability at send vs confirm |
| `menu.vision_prompt_key` | `restaurant.menu_vision` | The `vision` prompt that reads a photographed menu into a draft; ships unregistered — P98a (q883) |
| `menu.vision_timeout_ms` | 20000 | How long a Menu Vision import waits for the model before it is refused — P98a |
| `menu.vision_image` | `{ maxWidth: 2048, maxBytes: 4000000 }` | Which derived variant of the menu photograph the model is shown; never the original — P98a |
| `ordering.providers` | `['direct']` | Ordering adapters a restaurant may link; `direct` reports no orders, so earns no commission — P98a (q883) |
| `ordering.attribution_window_hours` | 24 | How long after an Order tap a provider-reported order is credited to JEIGER (`commission_ordering`) — P98a (q884) |
| `reservation.booking_rules` (region) | `{ minNoticeMinutes: 30, maxDaysAhead: 60, maxLiveHoldsPerUser: 3, maxUpcomingPerUser: 10 }` | The booking window a restaurant may narrow but not widen, and one account's holds and upcoming bookings — P81, ADR-089 (PRD §12 q532) |
| `reservation.hold_minutes` | 5 | How long a table is held while a guest fills in their details — P81 (q532) |
| `reservation.reminder_offsets_minutes` | `[1440, 120]` | Minutes before a reservation its guest is reminded; one job per offset, empty sends none — P81 (q533) |
| `reservation.no_show_grace_minutes` | 15 | How long after the start a booking may be marked a no-show; nothing marks one automatically — P81 (q534) |
| `reservation.partner_providers` | `[]` | Reservation partner adapters switched on; none ships — P81 (q538) |
| `reservation.sweep_cron` | `*/10 * * * *` | When lapsed holds are marked expired (UTC). Bookkeeping: a lapsed hold holds nothing whatever this says — P81 |
| `rsvp.waitlist_claim_window_minutes` | 1440 | How long a promoted waitlist entry has to claim its place — P86a (q640) |
| `rsvp.waitlist_max_entries` | 1000 | How many people may queue on one event at once — P86a (q640) |
| `rsvp.waitlist_priority_bonus_minutes` | 0 | Minutes of seniority a `waitlist.priority` holder is credited. 0 is no weighting — P86a (q638) |
| `rsvp.checkin_opens_before_minutes` / `rsvp.checkin_closes_after_minutes` | 60 / 1440 | The scanner window, `RSVP-3`'s own numbers, measured from the start and the **end** — P86a (q637) |
| `rsvp.attendance_retention_days` | _(unset)_ | Days a check-in history row is kept. Unset keeps every row — P86a (q640) |
| `rsvp.attendance_retention_cron` | `30 4 * * *` | When that sweep runs (UTC) — P86a (q640) |
| `rsvp.form_field_types` (region) | every `FORM_FIELD_TYPES` value | The question types an organizer may add to a registration form — P100d (ADR-139) |
| `rsvp.form_sensitive_fields` (region) | ethnicity, orientation, religion, political_views, health — allowed, with terms | Sensitive categories, whether forms may ask them and the words that make a question one; a match must declare its category, is never required, and stays off the export by default — P100d (q925) |
| `rsvp.answers_export` (region) | `{ roles: ['editor'], includeSensitive: false }` | Which event roles may download the answers file and whether sensitive columns go on it — P100d (q927) |
| `rsvp.answer_retention_days` | _(unset)_ | Days after an event ends that its registration answers are kept. Unset keeps them — P100d (q928) |
| `rsvp.answer_retention_cron` | `45 4 * * *` | When that sweep runs (UTC) — P100d |
| `waitlist.status_link_hours` | 12 | How long a no-account party's status link works after it joined — P81 (q540) |
| `waitlist.estimate_rules` | `{ defaultMinutesPerParty: 10, lookbackMinutes: 120, minSamples: 3, maxMinutes: 240 }` | The fallback wait estimate: the pace assumed with too little history, the lookback, the samples needed and the ceiling — P81 (q539) |
| `waitlist.estimate_prompt_key` / `waitlist.estimate_timeout_ms` | `restaurant.wait_estimate` / 1500 | The wait-estimate prompt (answers `{"minutes": n}`) and the wait before the heuristic answers — P81 (q539) |
| `survey.template` (region) | four aspects, NPS on, no custom questions | The guest experience survey as asked — §16's Super Admin column is the template and the question library, so it is a row and not a per-business setting — P85d, ADR-102 |
| `survey.delay_minutes` / `survey.expiry_hours` | 120 / 168 | How long after a visit closes the survey is texted, and how long the link works — P85d (q624) |
| `survey.sentiment_prompt_key` / `survey.summary_prompt_key` | `restaurant.survey_sentiment` / `restaurant.survey_summary` | Both ship **unregistered**: no guest's words reach a model until somebody writes the prompt — P85d (q625) |
| `survey.ai_timeout_ms` | 10000 | The bound on each survey model call; it runs in `api-worker`, so it is well above the interactive bounds — P85d |
| `survey.summary_window_days` / `survey.summary_min_responses` / `survey.summary_min_interval_minutes` | 30 / 5 / 360 | How far back the figures reach, how many answers a written summary needs, and the shortest gap between two of them — P85d (q624) |
| `dating.weights` | `{ priority: 1, likedYou: 1, proximity: 0, recency: 0, sharedInterests: 0, verified: 0 }` | The six candidate ranking terms; ships as §10's "Premium+ priority and fast-track likes", the levers inert — P65, ADR-073 |
| `dating.candidate_pool_size` | 500 | Nearest eligible people retrieved and ranked per viewer before the ordering is cached — P65 |
| `dating.candidate_cache_seconds` | 300 | How long a viewer's ranked ordering is cached in Redis — P65 |
| `dating.daily_like_quota` | — (no default; likes refused until set) | Likes per day for an account without `dating.likes.unlimited`; plan-scoped, the highest across the account's plans; resets at the daily boundary in `quota.reset_timezone` — P66, ADR-074 (PRD §12 q7, q372) |
| `search.index_rules.people` | true | Whether the candidate index is maintained; `/search` never returns it — P65 |
| `match.default_expiry_hours` | 24 | The first-move window from a match's creation or rematch — P67 |
| `match.extend_hours` | 72 | What one extend adds to the deadline — P67 |
| `match.extend_limit` | — (no default; extends refused until set) | Extends per match — P67, ADR-075 (PRD §12 q7) |
| `match.first_move_rules` | `{ rules: [] }` (either party may move first) | Who must write first, by gender/orientation keys, evaluated both ways; an unlisted gender falls through to "either" — P67, ADR-075 (PRD §12 q381) |
| `match.expiring_notice_hours` | — (no default; no notice until set) | Hours before the deadline the "expiring match" notice is sent, per person — P67 (PRD §12 q383) |
| `dating.mode_off_effects.pauseMatchTimers` / `.chatsWritable` | true / false | Date Mode off pauses running windows; a paused match refuses sends unless writable — enacted by P67 (ADR-018, PRD §12 q21, q385) |
| `dating.instant_match_rules` (region) | `{ eventTypes: RSVP_EVENT_TYPES, opensBeforeMinutes: 60, closesAfterMinutes: 1440 }` | §11's "event access rules": which kinds Instant Match runs at and the window around one. A **working** default, because every field is a restriction and no row would be none; the `instant_match` flag is what ships off. The two offsets are `RSVP-3`'s scanner window, the only one any document states around an event — P87c, ADR-108 (PRD §12 q671) |
| `bee.proposal_prompt_key` | `dating.bee_proposals` | The `ai_prompts` chat key Bee picks proposals with; **shipped unregistered**, so no answer reaches a model until somebody writes it — Bee then ranks by answers. Given `{{viewer}}` and `{{candidates}}` (answers only, tagged `C1`…), it answers `{"picks":[{"tag","reason"}]}` — P105b, ADR-161 (PRD §12 q1084) |
| `bee.daily_proposals` (region) | 3 | People Bee proposes to somebody per UTC day, and the most proposals one person is drawn into per day — P105b (q1084) |
| `bee.shortlist_size` | 20 | Candidates, best answers first, the model chooses from — the prompt's size and the vendor's bill — P105b (q1084) |
| `bee.proposal_expiry_hours` | 72 | How long a proposal waits for both answers; expiry is derived on read — P105b (q1084) |
| `bee.ai_timeout_ms` | 8000 | How long the draw waits for the model before ranking by answers; a person is waiting — P105b (q1084) |
| `profile.recommendation_rules` (global) | `{ expiryHours: 168, maxLive: 25 }` | `PROF-6`'s "deep-link security": how long a recommendation link lives and how many unaccepted ones one account may hold. A **working** default because both are restrictions; the `profile_recommendations` flag is what ships off, and its country targeting is how a market decides whether the feature runs there — P87d, ADR-109 (PRD §12 q673) |
| `broadcast.subject_limit` (region) | `{ max: 3, windowHours: 24 }` | How many organizer broadcasts one group or one event may send in any sliding window, whoever sends them; counted from rows under an advisory lock, 429 with `resetsAt` — P88a, ADR-112 (PRD §12 q691, working default) |
| `broadcast.sender_limit` (region) | `{ max: 10, windowHours: 24 }` | How many broadcasts one account may send in any sliding window, across every subject — P88a (q691, working default) |
| `broadcast.page_size` | 200 | Recipients one broadcast trigger addresses as the fan-out pages the audience — P88a |
| `broadcast.title_max_length` / `broadcast.body_max_length` | 120 / 5000 | The broadcast's copy; the title is the email subject and the push title — P88a |
| `broadcast.segments_max_per_subject` | 50 | How many saved segments one group or one Pro Network may keep; counted under an advisory lock per subject — P100e, ADR-140 (PRD §12 q933, working default) |
| `forum.limits` (region) | `{ threadsPerDay: 5, repliesPerDay: 50, titleMax: 200, bodyMax: 10000, replyMax: 5000 }` | What one account may post to the Talk forum per rolling day and how long a title, an opening post and a reply may be; counted from the rows, refused 403 `quota` with `resetsAt` — P88b, ADR-113 (PRD §12 q699, working defaults) |
| `calls.limits` (region) | `{ ringTimeoutSeconds: 45, maxDurationMinutes: 60, perDay: null, video: true }` | How long a call rings before `missed`, how long an answered call lasts before `limit`, calls one account may place per UTC day (null: no ceiling), whether video is allowed — TASK-104a, ADR-155 (PRD §12 q1056, working defaults) |
| `calls.rtc_provider` (global) | `none` | Who carries calls: `none` (unavailable) or `jitsi` (the deployment's own Jitsi Meet; `JITSI_APP_SECRET` signs room tokens) — TASK-104a, ADR-156 (q1060) |
| `calls.jitsi` (global) | `{ domain: null, appId: null, audience: 'jitsi' }` | The self-hosted Jitsi Meet: its hostname, Prosody's `app_id` (the tokens' issuer) and the audience it accepts — TASK-104a, ADR-156 (q1062) |
| `calls.relay_only` (global) | `true` | Every call stays on the Jitsi videobridge (P2P off in the session; the deployment's `config.js` must agree), so no address is exchanged — TASK-104a, ADR-156 (q1057) |
| `calls.conversation_kinds` (global) | `['direct', 'match']` | The two-person conversation kinds a call may be placed in — TASK-104a (q1055) |
| `calls.require_reply` (global) | `true` | A call may be placed only once the callee has written in the thread — TASK-104a (q1055) |
| `forum.default_sort` | `activity` | How a Talk board is ordered when the reader does not choose — P88b |
| `analytics.event_ttl_days` | `90` | Days a raw `analytics_events` row lives; the PostgreSQL rollups are kept — P89, ADR-115 (PRD §12 q712, closes q68's period) |
| `analytics.hourly_cron` | `5 * * * *` | When the previous UTC hour of the event stream is rolled up — P89 |
| `analytics.nightly_cron` | `30 2 * * *` | When the daily figures are recomputed from every owning module, the stream and the active-account counter (UTC) — P89 |
| `analytics.recompute_days` | `3` | Days the nightly pass recomputes, counting back from yesterday (late events, refunds, answers posted later) — P89 |
| `analytics.max_range_days` | `366` | The longest range one analytics read may ask for — P89 |
| `dating.spotlight_minutes` | — (no default; Spotlights refused until set) | One Spotlight window, in minutes; region-scoped — P68, ADR-076 (PRD §12 q390) |
| `dating.spotlight_multiplier` | — (no default; Spotlights refused until set) | A live Spotlight scores `(1 + score) × multiplier`; region-scoped — P68 (q390) |
| `discover.compatibility_weights` | every term 0 (a seeded daily draw) | The six ranking terms for Discover's Recommended set — P68, ADR-076 (q391) |
| `discover.refresh_cron` | `5 * * * *` | When the Discover warm-up draws today's sets for recent users (UTC); never the correctness path — P68 |
| `discover.precompute_lookback_days` | 7 | Warm the set for people who opened Discover within this many days — P68 |
| `wallet.expiry_sweep_cron` | `20 * * * *` | When the wallet sweep writes `expire` rows for wallets nobody touched (UTC) — P68, ADR-076 |
| `wallet.expiry_sweep_batch_size` | 500 | Wallets one sweep settles before re-enqueuing — P68 |
| `share_date.expiry_hours_after_end` | 24 | A Share Date link works until this many hours after the date ends (start + duration), recomputed from the live event — P69, ADR-077 (PRD §12 q399, working default) |
| `share_date.max_contacts` | 5 | Trusted contacts one Share Date may name for JEIGER to send the link to; 0 = link only — P69 (q400, working default) |
| `verification.photo_rules` | `{ autoApproveAt: null, autoRejectBelow: null, underageBelowYears: 18 }` | Selfie decisions; null thresholds send every selfie to a person — P70, ADR-078 (q408, q419) |
| `verification.retry_rules` | `{ maxAttempts: 3, windowDays: 30 }` | Failed attempts per kind in a rolling window — P70 (q409, working default) |
| `verification.face_compare_provider` | `none` | Which vendor compares a selfie; none sends it to review — P70 (q408) |
| `verification.id_provider` | `none` | `none` or `veriff`; Veriff needs `VERIFF_API_KEY` and `VERIFF_SHARED_SECRET` — P70 |
| `verification.id_accepted_documents` (region) | `PASSPORT, DRIVERS_LICENSE, RESIDENCE_PERMIT` | Documents accepted at the caller's region — P70, feature map §30 |
| `messaging.review_rules` (region) | `{ warnAt: null, requireEditAt: null, blockAt: null, timeoutMs: 2000, onUnavailable: 'allow' }` | Review Before You Send: harm-score thresholds (null never fires; all null asks no model), the send's wait, the fail direction — P71, ADR-079 (q420) |
| `messaging.review_prompt_key` | `safety.message_review` | The `ai_prompts` key the review runs; must answer `{"score": 0..1}` — P71 |
| `messaging.gif_provider` | `none` | `none` or `giphy` (needs `GIPHY_API_KEY`) — P71 (q422) |
| `messaging.gif_rating` (region) | `pg-13` | Highest GIF rating searched or sent — P71 (q422, working default) |
| `messaging.gif_search_limit` | 24 | GIFs per search — P71 |
| `messaging.question_max_length` | 300 | Longest custom Question Game question — P71 (q424) |
| `qa.enabled_categories` | `[]` | Categories whose businesses have a Q&A section; empty means every category, a non-empty list is an allow-list over the category path — P83a, ADR-091 (q557) |
| `qa.limits` (region) | `{ questionsPerDay: 10, answersPerDay: 30, questionMax: 500, answerMax: 2000, answersPerQuestion: 3 }` | What one account may ask and answer per day, how long each may be, and how many answers ride on a question in a list — P83a (q559, working defaults) |
| `qa.rag_prompt_key` | `qa.business_answer` | The `ai_prompts` key the grounded answer runs; must answer `{"answer","citations":["<tag>"]}` citing only supplied tags. Ships unregistered — P83a (q562) |
| `qa.rag_timeout_ms` | 5000 | How long the AI answer waits before answering that none is available — P83a |
| `qa.rag_grounding` | `{ reviews: 10, answers: 10, excerpt: 400 }` | How many reviews and prior answers ground the AI answer, and how much of each is quoted; the listing is bounded per line — P83a (q561, working defaults) |
| `event.ai_draft_prompt_key` | `event.draft` | The `ai_prompts` key that drafts an event; must answer `{"title","description"}` within the two length limits, which are sent to it as variables. Ships unregistered, so `POST /events/ai-generate` refuses at `unknown_prompt` before `can()` spends anything — P84a, ADR-096 |
| `event.ai_draft_timeout_ms` | 10000 | How long an event draft waits for the model before it is refused (503, quota released). Twice `qa.rag_timeout_ms` because a description is prose — P84a (working default) |
| `event.ai_plan_prompt_key` | `event.plan` | The `ai_prompts` key the AI event planner runs; must answer venue, product and split picks **by the tags it was offered** (`V1`, `P1`, `organizer`/`G1`). Ships unregistered — P84a, ADR-096 |
| `event.ai_plan_timeout_ms` | 15000 | How long a plan waits for the model before it is refused — P84a (working default) |
| `event.ai_plan_candidates` (region) | `{ venues: 10, products: 20 }` | How many venues and products the planner shows the model. The cost lever: a call costs mostly what was shown. Zero for either **drops that section from the prompt** rather than turning the planner off — P84a, ADR-096 |
| `event.max_cohosts` | 10 | How many co-hosts one event may have, Pending ones included — TASK-171 (PRD §12 q1265, working default) |
| `event.share_link_rsvp` | true | The default of a Meetup's "people with the link may RSVP" setting — TASK-173 (q1265) |
| `rsvp.plus_ones_max` | 1 | The +1s a Meetup's RSVP settings start from, bounded by `rsvp.max_guests_per_rsvp` — TASK-173 (q1265) |
| `rsvp.guest_pass_days` | 30 | Days after a Meetup ends that a guest pass (an account-less guest's cookie) stops working — TASK-173 (q1275, working default) |
| `rsvp.guest_retention_days` | 30 | Days after a Meetup ends that its account-less guests are erased, by the 28-day erasure job — TASK-173 (q1262, working default) |
| `auth.otp_max_per_email_per_hour` (brand) | 5 | Email codes one address may be sent per hour across challenges — the per-phone ceiling's twin — TASK-173 (q1275) |
| `event.email_invites_max` | 500 | Guests one Meetup may invite by email; `event.max_participants` still bounds the cost-share participants — TASK-174 (q1265) |
| `event.meetup_reminders` | `{ unansweredMinutes: [10080], goingMinutes: [120] }` | When a Meetup's Maybe/unanswered and Going guests are reminded, before the start; idempotent per (event, guest, offset) — TASK-174 (q1265) |
| `broadcast.event_blasts_max` | 10 | Text blasts one Meetup may send — TASK-174 (q1265) |
| `broadcast.event_blast_unanswered_max` | 100 | A blast is refused while more invitees than this have not answered — TASK-174 (q1265) |
| `event.guest_import_max_bytes` | 524288 | The largest CSV/XLSX guest import file (an XLSX's entries may unpack to at most eight times this) — TASK-174 (q1278, working default) |
| `notification.ses_event_topic_arns` | `[]` | The SNS topics whose SES bounce/complaint notifications are accepted; empty refuses every message — TASK-174 (q1279) |
| `event.invitee_suggestions_max` | 20 | The most suggestions one picker read answers — TASK-170 (q1266, working default) |
| `media.max_animated_frames` | 120 | The most frames an animated poster keeps; more is refused — TASK-172 (q1273, working default) |
| `media.max_animated_pixels` | 50000000 | The most decoded pixels (frames × width × height) an animated poster may have — TASK-172 (q1273, working default) |
| `gift.suggest_prompt_key` | `gift.suggest` | The `ai_prompts` key that suggests gifts; must answer `{"suggestions":[{"product":"<tag>","why"}]}` naming only offered tags. Ships unregistered — P84a, ADR-096 |
| `gift.suggest_timeout_ms` | 8000 | How long a gift suggestion waits for the model before answering `available: false` — P84a (working default) |
| `gift.suggest_candidates` (region) | 24 | How many candidate products a gift suggestion shows the model, of which at most ten come back — P84a (working default) |
| `business.ai_digest_prompt_key` | `business.digest` | The `ai_prompts` key that writes a business digest; must answer `{"summary","summaryCitations","highlights":[{"text","source"}],"offerings":[{"product","why"}]}` naming only offered tags. Ships unregistered, and carries **no `feature_key`** — a nightly job has no account, so a key would refuse every rebuild at `can()`'s `plan` step — P84b, ADR-097 (q592) |
| `business.ai_digest_timeout_ms` | 30000 | How long one digest job waits for the model. *Longer* than every P84a bound, because nobody is holding an HTTP request open — P84b (working default) |
| `business.ai_digest_grounding` (region) | `{ reviews: 40, products: 30, excerpt: 400 }` | How many reviews and how many of the listing's own products the digest is grounded in, and how long each excerpt may be. `qa.rag_grounding`'s shape and its per-line bound — P84b (working defaults) |
| `business.ai_digest_refresh` (region) | `{ minReviews: 5, minIntervalHours: 168, reviewDelta: 5 }` | When a digest is (re)written, and when it is **withdrawn**: below `minReviews` an existing digest is deleted, because the text outlives its sources. `minIntervalHours` is the real cost control — P84b, ADR-097 (working defaults) |
| `business.ai_digest_sweep_cron` | `20 4 * * *` | When the nightly pass looks for listings whose reviews have moved. Not optional: `review.created` fires only on a person's *first* review of an entity, so edits, deletions and moderator removals reach a digest no other way — P84b |
| `business.ai_digest_sweep_max` | 200 | The most digests one sweep rebuilds. A ceiling on a **vendor bill**; zero switches the sweep off without touching the flag — P84b (working default) |
| `services.lead_summary_prompt_key` | `services.lead_summary` | The `ai_prompts` key that summarises a quote request for the business inbox; must answer `{"summary":"…"}`. Ships unregistered, carries no `feature_key` — P84b, ADR-097 |
| `services.lead_summary_timeout_ms` | 20000 | How long one lead-summary job waits for the model. A worker's bound, like the digest's — P84b (working default) |
| `ai.max_images_per_call` | 8 | Most images one `vision()` call may carry. `ai.max_input_tokens`' sibling, and unlike it a **cost control**: a vision call is billed mostly per image. Over it **refuses** (`too_long`) rather than truncating, because the prompt names the images it was promised; zero refuses every vision call without touching `ai.enabled` — P84c, ADR-098 |
| `profile.guidance_prompt_key` | `profile.guidance` | The `ai_prompts` key that advises somebody on their own profile; must answer `{"tips":[{"area":"<a completion element key it was offered>","text"}]}`. Ships unregistered — P84c, ADR-098 |
| `profile.guidance_timeout_ms` | 12000 | How long profile guidance waits before answering `available: false` — P84c (working default) |
| `profile.photo_insights_prompt_key` | `profile.photo_insights` | The `ai_prompts` key, of capability **`vision`**, behind photo feedback and Best Photo; must answer `{"best":"<tag>","why","notes":[{"photo":"<tag>","text"}]}`. A row of any other capability is `unknown_prompt`, because the row's capability picks the provider. Ships unregistered — P84c, ADR-098 |
| `profile.photo_insights_timeout_ms` | 20000 | How long photo feedback waits before answering `available: false`. The longest synchronous bound in the codebase, because the images genuinely take longer — P84c (working default) |
| `profile.photo_insights_max` (region) | 6 | How many of somebody's own photographs a Best Photo call shows the model — the cost lever, since a vision call is billed mostly per image. Zero offers written guidance and no photo feedback, without touching the flag both share. Bounded above by `ai.max_images_per_call` — P84c, ADR-098 |
| `ranking.weights` (region) | **no default** | How much each of `SRCH-4`'s six terms counts (location, interest, date, popularity, quality, sponsorship). Unset: no `function_score` is built and results rank by relevance alone — P83c, ADR-093 (q571, q572) |
| `ranking.scales` (region) | `{ locationScaleKm: 50, upcomingScaleDays: 30, recencyScaleDays: 90, popularityReference: 50 }` | The distance, the age and the count at which each ranking term has halved or reached a full mark. Inert while its term's weight is zero, which is why it may have a default where the weights may not — P83c (q571, working defaults) |
| `recommendation.weights` (region) | **no default** | How much each term counts when ordering a **discovery shelf** — the same six terms and the same schema as `ranking.weights`, because §5 row 6 names one vocabulary for both. Unset: each shelf is its own pool in a stable daily shuffle, which is what its name promises and nothing more — P83e, ADR-094 (q574) |
| `recommendation.related` | `{ enabled: true, phraseLimit: 200, sampleSize: 50, minOverlap: 0.1, maxPerQuery: 8 }` | The nightly "People also search for" build: how many published phrases it considers, how many documents it compares per phrase, the smallest result-set overlap that counts as related, and how many relations each phrase keeps. Operational bounds, not an ordering, which is why they ship values where the weights do not — P83e, ADR-094 (q574) |
| `upload.allowed_audio_mime_types` | recorder formats (incl. `video/webm`, `video/mp4` containers) | What a `voice` upload may be, by its bytes — P71 (q423) |
| `upload.max_audio_bytes` | 10 MB | Largest voice-note upload — P71 |
| `media.max_voice_note_seconds` | 120 | Longest voice note; longer is rejected by the worker — P71 (q423) |
| `media.max_audio_per_entity` | 5,000 | Voice notes one conversation may hold — P71 |
| `media.audio_bitrate_kbps` | 64 | Mono AAC bitrate a voice note is transcoded to — P71 |
| `moderation.thresholds` | **none** | Confidence at or above which each detector holds an item `pending` for a person. No default: a safety decision. Nothing is ever auto-rejected — P85a, ADR-099 |
| `moderation.blur_thresholds` | **none** | Confidence at or above which each detector marks an item `sensitive`, so it is shown blurred until the viewer asks. The Private Detector. No default, for the reason above and because the number at which a platform hides people's photographs from each other is a product decision — P85a, ADR-099 (q610) |
| `moderation.media_prompt_key` | `moderation.media_vision` | The `ai_prompts` **vision** key the detectors run, shipped **unregistered**; it answers `{"scores": {...}, "labels": [...]}`. With no prompt, no threshold and the `media_ai_moderation` flag off, nothing is sent to a vendor — P85a |
| `moderation.media_timeout_ms` | 5,000 | How long an upload waits for the detectors before being held instead. Somebody is watching a progress bar, so far below `ai.timeout_ms` — P85a (working default) |
| `moderation.media_vision_image` | `{ maxWidth: 1024, maxBytes: 4000000 }` | Which **derived** variant the detectors are shown. The original is never sent: it still carries the EXIF the pipeline strips on re-encode — P85a, ADR-098/099 (working defaults) |
| `trust.location_spoof_rules` | `{ maxSpeedKmh: 1000, velocityMinDistanceKm: 50, ipDistanceKm: 500, weights: { impossibleVelocity: 2, ipCountryMismatch: 1, ipDistance: 1 }, flagAt: 2, fixRetentionHours: 24 }` | GPS vs IP vs velocity; a flag opens a T&S case — P70, ADR-078 (q412, working default) |
| `review.recommendation_thresholds` (region) | **none** | Confidence per policy-finding kind at which a review stops being **recommended** (`REV-2`). No default, and this is the third key to take that posture for the same reason as `moderation.thresholds` and `trust.detector_thresholds`: the number at which a machine decides that what somebody wrote does not count is a policy decision. Empty — the shipped state — recommends every review however P85b's detector scored it, which is a **fifth** independent off-switch on top of ADR-100's four — P85c, ADR-101 §2 (q620) |
| `review.elite_criteria` | `{ windowDays: 365, gold: { minReviews: 20, keepReviews: 15, … }, black: { minReviews: 50, keepReviews: 40, … } }` | When each Elite tier is earned and kept (`REV-3`). Working numbers with hysteresis, on `group.super_organizer_criteria`' terms: awarding a badge harms nobody and a tier that flickers night to night is worse than no tier. The two tiers are **exclusive** — Elite Black replaces Elite rather than stacking — and `maxNotRecommended` is the one place `REV-2` and `REV-3` meet — P85c, ADR-101 §2 (q620) |
| `review.review_of_the_day` | `{ lookbackDays: 30, minLength: 200, minRating: 4, minHelpfulVotes: 0, requireMedia: false, weights: { helpful: 0, length: 0, recency: 0, rating: 0 } }` | Which reviews may be Review of the Day, and how the day's pick is ordered **inside** that pool. A pool and an order, kept apart (ADR-094 §2): the pool is what the feature's name promises and has defaults, every weight is zero because a weight is an invented ordering, and with nothing weighted the pick is a **seeded draw** on `(day, reviewId)` reporting a null score — P85c, ADR-101 §4 (q622) |
| `review.recognition_cron` | `40 4 * * *` | When the nightly pass recomputes reviewer recognitions and picks the Review of the Day. One job, two steps in that order — P85c |
| `public_api.base_url` | `https://api.jeiger.com` | Public origin the public API's documents and token URL are written against — never the request's Host — P91a, ADR-118 |
| `public_api.oauth_token_ttl_seconds` | `3600` | Lifetime of a client-credentials access token; revoking the client ends it sooner — P91a |
| `public_api.applications_max_per_business` | `5` | API applications one business may hold (suspended ones count) — P91a |
| `public_api.credentials_max_per_application` | `10` | Live keys plus live OAuth clients per application — P91a |
| `public_api.page_size_max` | `100` | Largest `limit` a public list answers; a list is one metered call — P91a |
| `public_api.flush_cron` | `* * * * *` | When Redis call counters are copied into `api_usage_daily` (UTC) — P91a |
| `public_api.rollup_cron` | `5 * * * *` | When each application's month is recomputed and ended months are closed (UTC) — P91a |
| `public_api.billing_cron` | `20 * * * *` | When closed months are invoiced and charged, and pending charges reconciled (UTC) — P91b, ADR-119 |
| `public_api.abuse_scan_cron` | `35 * * * *` | When the burst and scrape detectors read today's and yesterday's signals (UTC) — P91b |
| `public_api.abuse_thresholds` | _(none — q762)_ | Per application and UTC day: rate-limited refusals (`burst`) and cursor-paged lists (`scrape`) that open a Trust & Safety case; unset asks nothing — P91b |
| `public_api.abuse_report_reason` | `api_abuse` | The `report_reasons` key an API finding is filed under — P91b |
| `public_api.usage_alert_percents` | `[80, 100]` | Shares of a tier's included calls announced once per month to the billing member — P91b |
| `integrations.error_log_retention_days` | `30` | How long a provider failure stays in `integration_errors`; pruned as new errors are written — P91c, ADR-120 |
| `webhooks.retry_schedule_seconds` | `[60, 300, 1800, 7200, 21600, 43200]` | Delays before each retry of an outbound webhook; the first attempt is immediate — P91c |
| `webhooks.timeout_ms` | `10000` | How long one webhook attempt waits for the receiver — P91c |
| `webhooks.max_endpoints_per_owner` | `10` | Webhook endpoints one business (or the platform) may register — P91c |
| `webhooks.delivery_retention_days` | `30` | How long a finished delivery and its attempt log are kept — P91c |
| `webhooks.sweep_cron` | `*/5 * * * *` | When overdue deliveries are re-enqueued and finished ones pruned (UTC) — P91c |
| `billing.store_price_parity_tolerance_bps` | `0` | How far (bps of the catalogue price) a store price may differ and still be parity — TASK-092c, ADR-123, q803 |
| `billing.organizer_seat_sweep_cron` | `'40 3 * * *'` | When every live per-group organizer subscription is recounted against the groups its holder runs (UTC); bookkeeping for a transfer's previous organizer and a lost event — TASK-092f, ADR-125, q810 |
| `billing.lifetime_refund_policy` | `{ windowDays: 14, revokeOn: 'full_refund' }` | How long after buying a lifetime plan its buyer may refund it themselves, and whether a partial refund ends the plan (a full refund or a lost dispute always does); region-scoped — TASK-092b, ADR-122, q791 |
| `receptionist.telephony_providers` | `['telnyx']` (`['twilio']` until TASK-111) | Which voice adapters may sell a business its receptionist number, first preferred — P99a |
| `receptionist.turn_prompt_key` | `receptionist.turn` | The prompt that answers one caller utterance with a strict `ReceptionistTurn`; ships unregistered — P99a (q891) |
| `receptionist.summary_prompt_key` | `receptionist.summary` | The prompt that summarises a finished call; ships unregistered — P99a (q891) |
| `receptionist.turn_timeout_ms` | 8000 | How long one turn waits for the model before asking for a message — P99a |
| `receptionist.faq_top_k` | 5 | FAQ entries one turn is grounded in — P99a |
| `receptionist.languages` | en-US, es-US | Languages a receptionist may speak, named in themselves — P99a (q893) |
| `receptionist.voices` | Warm, Calm (Polly Neural) | Voices a business may pick, per language per provider — P99a (q893) |
| `receptionist.phrases` | en, es | The fixed sentences spoken around the greeting and the model's replies — P99a (q893) |
| `receptionist.host_phrases` | en, es | The sentences a restaurant's Host skills answer with — a booking made, moved or cancelled, a refusal, the line, the wait, a dietary answer, an ordering link — P99b (q898) |
| `receptionist.call_limits` | 12 turns, 10 min, 2 silences, 6 s, 20 s ring | How long and how patient one call is — P99a (q892) |
| `receptionist.spam` | 5/h per number, withheld answered | When a call is rejected before a word — P99a (q894) |
| `receptionist.retention` | recordings 30 d, words 90 d | When a recording is deleted at the provider and a call's words and number are erased — P99a (q895) |
| `receptionist.retention_cron` | `20 3 * * *` | When the retention sweep runs (UTC) — P99a |
| `network.admins_max` | 25 | How many Network Admins one Pro Network may have; the last cannot be removed — P100a (q909) |
| `enterprise.import_max_rows` | 500 | How many rows one organization bulk-update file may hold; applied in the request — P101a (q958) |
| `enterprise.routing_max_rules` | 50 | How many lead-routing rules one organization may keep, the fallback aside — P101b (q966) |
| `brand.disabled_features` | `[]` | The flags switched off on a brand's storefront, written at `brand:<slug>` by its operator; a brand can only take features away — P107a (ADR-011 §4, q1175) |
| `brand.rev_share_hold_days` | — (none) | Days a brand operator's share waits before it is paid out (the refund window); a reversal counts at once; unset pays nothing — TASK-107i (ADR-171, q1182) |
| `brand.rev_share_minimums` | `{}` | Per currency, the least an operator payout may be (minor units); a currency not listed is never paid — TASK-107i (q1182) |
| `brand.rev_share_cron` | `55 * * * *` | The hourly accrue-then-pay run (UTC) — TASK-107i (ADR-171) |
| `sdk.keys_max_per_licence` | 5 | Live keys one SDK licence may hold; revoked keys do not count — TASK-107c (ADR-172, q1189) |
| `sdk.flush_cron` | `* * * * *` | How often the engine-call counters are copied from Redis to `sdk_usage_daily` (UTC) — TASK-107c |
| `sdk.rollup_cron` | `15 * * * *` | How often each licence's month is recomputed per engine and ended months closed (UTC) — TASK-107c |
| `sdk.billing_cron` | `25 * * * *` | How often SDK invoices are raised for ended months, bills charged and pending charges reconciled (UTC) — TASK-107d |
| `canva.client_id` | `''` | The Canva Connect app's client id; empty leaves Design with Canva unavailable — TASK-177 (q1269) |
| `canva.redirect_uris` | `[]` | The redirect URIs registered at Canva; the derived `<notification.web_base_url>/api/canva/callback` is used only when listed here — TASK-177 (q1286) |
| `canva.authorize_url` | `https://www.canva.com/api/oauth/authorize` | Canva's authorization page; in production it must be on `www.canva.com` — TASK-177 (q1286) |
| `canva.api_base_url` | `https://api.canva.com/rest` | Canva's Connect API, the token endpoint included; in production it must be on `api.canva.com` — TASK-177 (q1286) |
| `canva.export_hosts` | `["export-download.canva.com"]` | The hosts an export may be downloaded from (`https`, no redirects) — TASK-177 (q1286) |
| `canva.export_max_bytes` | 10485760 | The largest export downloaded; then the upload's own `upload.max_image_bytes` applies — TASK-177 (q1286, working default) |
| `canva.export_wait_seconds` | 20 | How long an import waits for Canva's export job before answering "try again" — TASK-177 (q1286, working default) |
| `notification.voice_otp_ring_seconds` | 60 | How long the voice OTP call rings before Telnyx gives up (its `Timeout`, 5–120 s); 60 lets a failed first carrier fail over to the next — TASK-111c (ADR-175 §4) |
