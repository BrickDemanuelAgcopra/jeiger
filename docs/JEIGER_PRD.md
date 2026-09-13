# JEIGER — Product Requirements Document (PRD)

| Field | Value |
|---|---|
| Product | JEIGER — unified local discovery, community events, dating and product-feed platform |
| Document | PRD v1.0 |
| Date | 2026-09-05 |
| Source | JEIGER Consolidated Feature Map (Yelp + Meetup + Bumble + JEIGER add-ons) |
| Companion | JEIGER Product Design Document (PDD) — architecture and technical design |
| Status | Draft for review |

---

## 1. Executive Summary

JEIGER is a single web and mobile platform that merges three product categories that today live in separate apps:

- **Local business discovery and reviews** (Yelp pattern)
- **Groups, communities and events** (Meetup pattern)
- **Dating discovery and matching** (Bumble pattern)

On top of these, JEIGER adds four differentiating capabilities that no source platform offers:

1. A **Pinterest-style product masonry home feed** that surfaces real products from registered businesses.
2. **Product-driven event creation** — any product card can spawn a *Meetup Event* or *Date Event* with the product as the theme and a registered business as the venue.
3. A **cost-sharing and proposal / counter-proposal workflow** that turns an invitation into a negotiable form (approve / reject / counter-propose).
4. A **Rock-Paper-Scissors 3D multiplayer game** that decides who pays for a Date Event (winner free, loser pays), with a non-gambling virtual-goods economy.

The platform ships as three surfaces — **Consumer app** (web + iOS + Android), **Business / Organizer Dashboard**, and **Super Admin** — and a single monetization engine where every fee, plan and entitlement is data rather than code.

## 2. Problem Statement

Users currently need three apps to find a place, find people to go with, and find someone to go with. Businesses need separate tools for reviews, reservations, advertising and event hosting. Organizers cannot easily attach real venues and products to their events, and dating apps stop at "match" without helping two people actually plan and pay for a date.

JEIGER closes the loop: **discover a product → propose an event around it → invite people → agree on cost → book the venue → meet → review.**

## 3. Goals and Non-Goals

### 3.1 Goals
| # | Goal | Success signal |
|---|---|---|
| G1 | Deliver one account, one profile (with optional dating extension) and one navigation across all three modes | Single sign-on; Date Mode is a toggle, not a separate app |
| G2 | Make products the entry point to discovery and events | ≥ 30% of events created from a product card within 6 months of launch |
| G3 | Turn invitations into negotiable, self-settling agreements | Event funnel created → sent → accepted → confirmed measured and improving |
| G4 | Give businesses one dashboard for listings, inbox, reservations, products, venue bookings and ads | Business dashboard replaces ≥ 3 external tools for a pilot cohort |
| G5 | Make every capability configurable without redeploy | Zero hard-coded plan or region checks in client code |
| G6 | Monetize through a multi-stream revenue engine | Revenue by stream visible in Super Admin from day one |

### 3.2 Non-Goals (v1)
- Cash-prize or wagering mechanics of any kind (RPS is engagement-only; no gambling).
- Native POS replacement — JEIGER integrates with POS, it does not become one.
- Fully white-label deployments at launch (tenant manager is designed for, delivered post-v1).
- Additional game modes beyond RPS (catalog is extensible; only RPS ships in v1).

## 4. Target Users and Personas

| Persona | Surface | Primary jobs-to-be-done |
|---|---|---|
| **Everyday consumer** | Consumer app | Find places, browse products, save/wishlist, review, join groups, attend events |
| **Dater** | Consumer app (Date Mode) | Swipe, match, propose a Date Event, share date details safely |
| **Event creator / organizer** | Consumer app + Organizer Dashboard | Create Meetup/Date events, invite, negotiate cost, book venue, collect RSVPs, check in |
| **Merchant / restaurant / service pro** | Business Dashboard | Manage listing, products, reservations, waitlist, quotes, inbox, ads, venue bookings |
| **Pro network / multi-location operator** | Business Dashboard (Enterprise/Pro) | Bulk manage locations or groups, cross-group events, analytics, API |
| **Advertiser** | Business Dashboard (Ads) | Run CPC/CPM campaigns, boosts, featured placements |
| **Internal staff** | Super Admin | Configure everything, moderate, support, finance, analytics |

## 5. Product Scope

### 5.1 Surfaces
| Surface | Platforms | Merges |
|---|---|---|
| JEIGER Consumer | Web (Next.js), iOS & Android (React Native) | Yelp consumer, Meetup member, Bumble dater, product feed, event creator, RPS player |
| JEIGER Business / Organizer Dashboard | Web | Yelp for Business, Meetup Organizer/Pro |
| JEIGER Super Admin | Web | All inferred admin panels → one configuration-driven admin |

### 5.2 Core entities
User · Profile (+Dating extension) · Business · Product · Group · Network · Event (Community / Meetup / Date / Online / Hybrid / Network) · RSVP/Invitation · Match · Conversation · Review · Collection/Wishlist · Gift · CostShareProposal · RPSGame · Transaction · Plan/Entitlement · Content · Report/Case.

### 5.3 Universal design rule
Every capability resolves through:

```
feature flag → geo eligibility → category/mode eligibility → subscription entitlement → role permission → quota
```

Clients ask `can(user, "event.create.date")`, never `if (plan === "premium")`.

## 6. Functional Requirements

Requirements are grouped by domain. IDs use the prefix of the domain. Priority: **P0** = launch-blocking, **P1** = launch target, **P2** = post-launch. The **§** column references the source feature map section.

### 6.1 Authentication, Accounts and Sessions (§1)
| ID | Requirement | Pri |
|---|---|---|
| AUTH-1 | Register via email or phone; social login with Google, Apple, Facebook | P0 |
| AUTH-2 | Phone number mandatory to enable Date Mode; OTP with configurable length, expiry, retry and resend limits, voice fallback | P0 |
| AUTH-3 | Email verification, password reset, login/logout, revoke all sessions | P0 |
| AUTH-4 | Optional 2FA for consumers; optional or enforced for business accounts; passkeys/biometrics; CAPTCHA | P1 |
| AUTH-5 | Date Mode toggle with defined effect on matches and chats | P0 |
| AUTH-6 | Account deletion with 28-day restore window and immediate-erasure request; GDPR/CCPA data export | P0 |
| AUTH-7 | Super Admin can suspend, ban, reinstate, impersonate (audited), and set country/age eligibility | P0 |
| AUTH-8 | Activity/audit trail per user; login/device/location history where lawful | P1 |

### 6.2 Profiles (§2)
| ID | Requirement | Pri |
|---|---|---|
| PROF-1 | Unified public profile: display name, bio, photo/media library (N items, reorderable), home location, language | P0 |
| PROF-2 | Dating extension: structured attributes (birthdate, gender, pronouns, height, education, occupation…), lifestyle fields, orientation, intentions (max 2), interests, prompts (max 3), Opening Moves (max 3), Spotify artists (max 10), ethnicity (regional, show/hide) | P0 |
| PROF-3 | Every field is catalog-driven from Super Admin: options, visibility, required/optional, region availability, premium/filterable flags | P0 |
| PROF-4 | Profile completion %, preview, AI photo feedback / Best Photo / profile guidance | P1 |
| PROF-5 | Privacy settings (hide groups/interests, DM controls, field-level privacy); badges (Elite, Meetup+, verified) | P0 |
| PROF-6 | Recommend profile to a friend via secure deep link | P2 |

### 6.3 Taxonomy and Geography (§3–4)
| ID | Requirement | Pri |
|---|---|---|
| TAX-1 | Category/subcategory hierarchy for businesses, groups, events and products with icons, SEO slugs, synonyms | P0 |
| TAX-2 | Topics (event max 5), trending, merge and disable tools | P0 |
| TAX-3 | Business attribute schema `categories → attribute_groups → attributes → options` mapped to search filters | P0 |
| TAX-4 | Per-category feature eligibility (RAQ, reservations, portfolio, receptionist, venue) | P0 |
| GEO-1 | Geo hierarchy country → state → county → city → neighborhood → postcode with polygons, featured/unsupported locations | P0 |
| GEO-2 | GPS/IP/saved location, geocoding, map pins, radius search, timezone/currency/language per region | P0 |
| GEO-3 | Travel Mode (virtual dating location, premium) with spoof detection; country-level feature flags | P1 |

### 6.4 Search and Discovery (§5)
| ID | Requirement | Pri |
|---|---|---|
| SRCH-1 | Global keyword / category / location / near-me / map search across businesses, products, groups, events, people | P0 |
| SRCH-2 | Suggestions, trending, typo tolerance, synonyms; natural-language, voice and semantic (vector) search | P1 |
| SRCH-3 | Business filters (open now, price, rating, distance, reservation, waitlist, RAQ, delivery, accessibility…) and event/group filters (date, online/in-person, distance, category, time of day) | P0 |
| SRCH-4 | Personalized ranking with admin-tunable weights (location, interest, date, popularity, engagement, quality, sponsorship) | P1 |
| SRCH-5 | Sponsored/featured results with clear labeling; search analytics | P0 |

### 6.5 Home — Product Masonry Feed (§6) **[JEIGER add-on]**
| ID | Requirement | Pri |
|---|---|---|
| HOME-1 | Masonry grid of product cards, ordered featured → random across businesses, infinite scroll, responsive columns | P0 |
| HOME-2 | Card shows product image, business name, price; icons **Share** and **Visit Site** | P0 |
| HOME-3 | Card meatball menu: **Like**, **Wishlist**, **Rate**, **Gift this**, **Create Event ▸ Meetup Event / Date Event** | P0 |
| HOME-4 | Create Event opens the event form pre-filled with the product as Theme | P0 |
| HOME-5 | Gift this: send product to user/email/phone, pay via Stripe or app store; business fulfils/redeems; refund policy | P1 |
| HOME-6 | Business dashboard shows per-product likes/wishlists/ratings/gifts/events; Super Admin has global visualizations by product, business, category, region, time | P1 |
| HOME-7 | Feed rules (featured weight, randomization seed, freshness, geo, breakpoints) are admin-configurable | P0 |

### 6.6 Business Listings, Detail Pages and Products (§7–9)
| ID | Requirement | Pri |
|---|---|---|
| BIZ-1 | Full listing management: name, slug, description, address, map pin, service area, contact, regular/special hours, closures, price range, amenities, payment methods, accessibility | P0 |
| BIZ-2 | Add-a-business with duplicate detection, claim and ownership transfer, verification and license badges | P0 |
| BIZ-3 | Product catalog CRUD (name, images, price, description, category, tags, stock) with featured products; feeds masonry and Theme search | P0 |
| BIZ-4 | **Venue-capable flag** with capacity, venue pricing and booking availability; per-category venue eligibility | P0 |
| BIZ-5 | Detail page actions: Call, Directions, Website, Message, Request Quote, Book, Reserve, Join Waitlist, Order, Save, Share, Check-in, **Create Event here**, **View products** | P0 |
| BIZ-6 | Result cards with rating, price, distance, open/closed, sponsored label, badges, AI snippet, media | P0 |
| BIZ-7 | Suggested edits, duplicate/fraud reports, rebrand/relocation workflows | P1 |

### 6.7 Groups and Communities (§10)
| ID | Requirement | Pri |
|---|---|---|
| GRP-1 | Create group with custom URL, cover, location, topics, category, currency, social links, albums; approval workflow with policy scan | P0 |
| GRP-2 | Public/private groups; open vs approval membership; up to 5 membership questions; member directory; remove/ban/reinstate | P0 |
| GRP-3 | Roles: Primary, Co-, Assistant, Event Organizer, Event Host, Network Admin with RBAC permission matrix | P0 |
| GRP-4 | Discussions (create/reply/like/follow/lock/report), group statistics, organizer reputation and Super Organizer badge | P1 |

### 6.8 Unified Event Engine (§11)
| ID | Requirement | Pri |
|---|---|---|
| EVT-1 | Event types: in-person, online, hybrid, repeating, network, paid, free, fundraising, template, community, Elite-only, **Meetup Event**, **Date Event**; each type individually flaggable and entitlement-gated | P0 |
| EVT-2 | Events may belong to a group or be standalone (required for Date Events and product-card events) | P0 |
| EVT-3 | Create/edit: title, rich description, photo, date/time, duration, timezone, topics (≤5), hosts, venue, address, map, "how to find us", draft, copy, AI generation | P0 |
| EVT-4 | **Venue = registered business** via search over venue-capable profiles; business receives booking request and confirms availability | P0 |
| EVT-5 | **Theme = registered products** via search box with "+" to add more (admin max) | P0 |
| EVT-6 | Participant list with names, emails, phone numbers; non-members invitable; admin max participants and anti-spam | P0 |
| EVT-7 | Cost-sharing scheme selector (see 6.9) | P0 |
| EVT-8 | Recurrence engine, online/hybrid with Zoom and link-hidden-until-RSVP | P1 |
| EVT-9 | Event photos, reviews, comments, chat; save, personal calendar, .ics / Google Calendar | P1 |
| EVT-10 | Event Boost with budget and targeting; Pro templates; Instant Match via QR | P2 |

### 6.9 Cost Sharing, Invitations, Proposal / Counter-Proposal (§12) **[JEIGER add-on]**
| ID | Requirement | Pri |
|---|---|---|
| CS-1 | Meetup Event schemes: (1) Organizer covers all; (2) Equal % split; (3) Custom % per participant in 10–100% steps (sum must equal 100%) | P0 |
| CS-2 | Date Event schemes (2 persons): (1) **RPS Challenge** (winner free, loser pays; hides other cost inputs); (2) Organizer covers all; (3) 50-50; (4) Custom % | P0 |
| CS-3 | Estimated cost auto-computed from venue and product prices, editable, shown as an apportionment table | P0 |
| CS-4 | On submit, each participant receives email + SMS with event details (product pictures for Date Events) | P0 |
| CS-5 | Invitation is a **form** with Approve / Reject / **Counter-propose** (new %, date, venue), reachable via secure expiring link or in-app | P0 |
| CS-6 | Organizer notified per response; can approve/reject counter-proposals; renegotiation loop bounded by `event.counter_proposal_max_rounds` and auto-expiry | P0 |
| CS-7 | Event state machine: Draft → Sent → Partially accepted → Confirmed / Cancelled / Expired | P0 |
| CS-8 | Settlement charges agreed shares via Stripe / app store; payouts to venue business; refunds and disputes | P1 |
| CS-9 | Admin visualization: events by type, acceptance rate, counter-proposal rate, revenue, RPS outcomes | P1 |

### 6.10 Rock-Paper-Scissors Game (§13) **[JEIGER add-on]**
| ID | Requirement | Pri |
|---|---|---|
| RPS-1 | Challenge issued from Date Event form; invitee accepts/rejects via email/SMS form; reject → organizer notified and event cancelled | P0 |
| RPS-2 | Accept → both notified with **Play** deep link into a 3D game room (React Three Fiber client, Colyseus server, one room per game, matchmaking by event ID, reconnect supported, no spectators) | P0 |
| RPS-3 | Best-of-3; each cycle has a 30-minute pick window; no pick → forfeit to opponent (`rps.best_of`, `rps.cycle_minutes` configurable) | P0 |
| RPS-4 | Notifications at challenge acceptance and at the start of every cycle with countdown reminders (e.g., T-10, T-1) via email/SMS/push | P0 |
| RPS-5 | Result binds to cost share: winner 0%, loser 100%; event auto-confirmed; both notified | P0 |
| RPS-6 | Server-authoritative picks with commit-reveal anti-cheat; immutable game logs | P0 |
| RPS-7 | Game history, stats, badges, leaderboard | P1 |
| RPS-8 | Virtual-goods economy: cosmetic skins, arena themes, animations, emotes; earn or buy with coins; **no cash prizes or wagering** | P2 |

### 6.11 RSVP, Tickets, Waitlist and Check-in (§14)
| ID | Requirement | Pri |
|---|---|---|
| RSVP-1 | RSVP Yes/Maybe/cancel, plus-ones, capacity, opening date, deadline, RSVP questions, registration forms | P0 |
| RSVP-2 | Event waitlist with auto-promotion, claim window, premium priority, organizer override | P1 |
| RSVP-3 | QR tickets and attendee QR; scanner window 1h before → 24h after; manual check-in; statuses and attendance history | P1 |
| RSVP-4 | Paid tickets: tiers, early-bird, promo codes, service fees, premium fee exemption, Stripe checkout, refunds, payouts, disputes | P1 |
| RSVP-5 | Fundraising campaigns and membership dues with renewals and reminders | P2 |

### 6.12 Dating Discovery and Matching (§15)
| ID | Requirement | Pri |
|---|---|---|
| DATE-1 | Swipe feed with daily like quota (24h reset), unlimited likes (paid), Backtrack, exclusion of blocked/passed | P0 |
| DATE-2 | Candidate generation and ranking by location, preferences and admin weights; basic and premium filters; regional ethnicity filter | P0 |
| DATE-3 | Discover tab with daily 09:00 refresh and N "Recommended for You" | P1 |
| DATE-4 | Matching: mutual like → match; 24h first-move timer with gender/orientation rules; Opening-Move bypass; extend (+72h, limited), rematch, unmatch — all values in config tables | P0 |
| DATE-5 | Liked You (blurred free / full premium), Notes (150 chars, weekly quota), SuperSwipe, Spotlight | P1 |
| DATE-6 | **Suggest a Date routes into the Date Event form**; **Share Date auto-populates from the confirmed Date Event** | P0 |
| DATE-7 | Snooze Mode, Incognito Mode, Bee AI assistant pilot | P2 |

### 6.13 Reviews, Ratings, Media and Collections (§16–18)
| ID | Requirement | Pri |
|---|---|---|
| REV-1 | 1–5 star + text + media reviews for businesses, products, events, groups; sorting, helpful votes, owner replies (public/private), reporting | P0 |
| REV-2 | Recommended vs non-recommended reviews via fake-review detection; Review of the Day; minimum thresholds before display | P1 |
| REV-3 | Reviewer recognition programs (Elite, badges, first-to-review, Super Organizer, RPS badges); guest experience survey with AI sentiment | P2 |
| MED-1 | Upload/moderate photos and videos across all entities; galleries; AI classification, Menu Vision, Private Detector, weapon/QR/celebrity detection | P1 |
| COL-1 | Save to default "Want to go" and **Wishlist** collections; custom, shareable, collaborative collections; featured/city collections | P0 |
| COL-2 | Gift registry — others can "Gift this" from a shared Wishlist | P1 |

### 6.14 Social, Messaging, Q&A (§19–20)
| ID | Requirement | Pri |
|---|---|---|
| SOC-1 | Friends, followers, block/report; 1-to-1 and group DMs with read state, archive, mute, rate limits, retention | P0 |
| SOC-2 | Chat extras: GIFs, voice notes, Question Game, verification request; Review Before You Send safety model | P1 |
| SOC-3 | Voice and video calls without number exchange, geo-gated | P2 |
| SOC-4 | Event comments/chat, group discussions, Talk forum, Community Managers | P1 |
| QA-1 | Business Q&A with helpful votes, owner indicator, follow question; AI RAG Q&A over business data | P1 |

### 6.15 Business Suites (§21–25)
| ID | Requirement | Pri |
|---|---|---|
| SVC-1 | Request a Quote: questionnaire, photos, AI service suggestion, multi-business send, quote comparison, project lifecycle, response metrics, appointments | P1 |
| RST-1 | Reservations (availability, party size, holds, reminders, no-show tracking), remote waitlist with AI wait estimate and SMS, kiosk check-in | P1 |
| RST-2 | Guest Manager front-of-house console (tables, floor plans, shifts, guestbook, texting, reports) — paid add-on | P2 |
| RST-3 | Menu and ordering with Menu Vision and delivery/takeout integrations | P2 |
| RST-4 | **Venue event bookings** from Meetup/Date Events block tables/rooms and pre-order themed products; business accepts/declines | P0 |
| AIP-1 | AI Receptionist / Host phone system (24/7 answering, FAQ/RAG, lead capture, reservation handling) — paid add-on | P2 |
| INB-1 | Unified business inbox: messages, quotes, AI lead summaries, status, spam, CRM sync; **venue and theme-product requests route here** | P0 |
| PAGE-1 | Page upgrades (highlights, logo, CTA, remove competitor ads), business posts, portfolio, branding, sponsors | P1 |

### 6.16 Advertising, Enterprise and Networks (§26–27)
| ID | Requirement | Pri |
|---|---|---|
| ADS-1 | Self-service campaigns with budget, targeting, objective, creative, reporting; placements across home feed, search, event/group pages, mobile | P1 |
| ADS-2 | Event Boost, Spotlight, Featured masonry placement as promotion SKUs; ad-free entitlement for premium | P1 |
| ADS-3 | Enterprise ads and multi-location management with bulk updates, permissions, lead routing, API feeds | P2 |
| NET-1 | Pro Networks: unlimited groups, network admins, cross-group events and messaging, analytics, registration form builder, segmentation | P2 |

### 6.17 Payments, Plans and Entitlements (§28–29)
| ID | Requirement | Pri |
|---|---|---|
| PAY-1 | Stripe (web) and Apple/Google billing (mobile) with receipt validation, saved methods, Stripe Connect payouts | P0 |
| PAY-2 | Consumables wallet/ledger (SuperSwipes, Spotlights, Notes, coins) with expiry | P1 |
| PAY-3 | Gifts, cost-share settlements, RPS-loser charges, venue deposits handled by a fee engine with split payments | P1 |
| PLAN-1 | Consumer plans Free · Plus · Boost · Premium · Premium+; business plans Free page · Upgrade · Ads · Guest Manager · AI Receptionist · Starter/Standard/Pro organizer · Enterprise — all built in one plan builder | P0 |
| PLAN-2 | Data-driven entitlement matrix covering every gated capability incl. Date Event, RPS challenge, gifts, events per month; weekly reset scheduler; credit expiry | P0 |
| PLAN-3 | Lifecycle: renewals, cancellation reasons, upgrades/downgrades, refunds, failed-payment recovery, purchase history | P0 |

### 6.18 Verification, Trust and Safety (§30–31)
| ID | Requirement | Pri |
|---|---|---|
| VER-1 | Selfie verification (mandatory by region) with auto compare + human review, under-age detection; government ID via third-party provider | P0 |
| VER-2 | Business, license and organizer verification workflows | P0 |
| TS-1 | Report any entity (user, business, group, event, message, review, product, gift…); unified case model with priority, assignee, appeals, immutable audit | P0 |
| TS-2 | Enforcement actions: warn, remove, suspend, ban, cancel event, restrict, freeze payments, refund attendees, revoke badges | P0 |
| TS-3 | Automated detection: spam, fake profiles/reviews, scams, hate/harassment, Deception Detector, Private Detector, duplicates, location spoofing — with tunable thresholds | P1 |

### 6.19 Notifications, AI, Analytics, CMS, Integrations, Flags, Config (§32–38)
| ID | Requirement | Pri |
|---|---|---|
| NOT-1 | Unified notification engine (email/SMS/push/in-app) with template → localization → trigger → channel → delay → audience → throttle → retry pipeline; per-category user preferences | P0 |
| NOT-2 | New trigger family: invitation form, counter-proposal, approval/rejection, RPS challenge/accept/decline, RPS cycle start + countdown, RPS result, gift received/redeemed, wishlist item gifted | P0 |
| AI-1 | Single AI administration for search, summaries, vision, receptionist, profile guidance, safety models, event generation, **AI event planner and gift suggestions**; global kill switch; usage/cost dashboard | P1 |
| ANA-1 | Business, organizer, super-admin and dating analytics incl. **event funnel, counter-proposal rate, RPS games/forfeits, gift GMV, revenue by stream** | P1 |
| CMS-1 | Editorial CMS for homepage/masonry rules, landing pages, legal, content catalogs, navigation with role/plan/country visibility | P1 |
| INT-1 | Integration console for maps, search, Stripe, app billing, Twilio, email, push, LLM/vision/speech, POS/CRM, Zoom, Veriff, RTC, storage/CDN, **Colyseus**; public API developer console | P1 |
| FLAG-1 | Feature flags with enabled/disabled/beta/% rollout and targeting; A/B experiments; flags include `date_events`, `rps_challenge`, `gift_this`, `masonry_home_v2` | P0 |
| CFG-1 | Central settings and config tables for dating rules and new rules (`rps.best_of`, `rps.cycle_minutes`, `event.max_participants`, `event.counter_proposal_max_rounds`, `event.invite_expiry_hours`, cost-share % steps, gift limits, masonry featured ratio) | P0 |
| CFG-2 | Business RBAC (Owner → Billing Only), organizer roles, 16 internal admin roles, support console, immutable admin audit log | P0 |

### 6.20 Monetization (§39)
| ID | Requirement | Pri |
|---|---|---|
| MON-1 | Every fee (ad CPC, commission %, service fee, API overage, referral commission, gift fee, virtual-goods price) is a `fee_schedule` row keyed by `stream × region × plan × partner × effective_date` | P0 |
| MON-2 | Launch streams: ad auction/CPC, page upgrades, consumer and organizer subscriptions, consumables, ticket/dues fees, transaction commissions (venue bookings, gifts, cost-share settlements, RPS-loser payments), gift fees | P0 |
| MON-3 | Second-wave streams: restaurant SaaS add-ons, syndicated and email ads, Certified Partner Program, Places-style API tiers, data licensing, dynamic pricing, lifetime plans, virtual goods | P1 |
| MON-4 | Later streams: white-label/multi-brand, SDK licensing, partnerships/affiliates | P2 |
| MON-5 | Revenue attribution dashboards: by stream/region/plan/surface, GMV vs net, LTV, ARPU/ARPPU, take-rate, forecasting | P1 |

## 7. Key User Flows

### 7.1 Product → Date Event → RPS → Confirmed
1. User browses masonry feed, opens meatball menu on a product card → **Create Event ▸ Date Event**.
2. Event form opens with product as Theme; user searches venue-capable businesses and picks one; adds the invitee (name, email, phone).
3. User selects cost scheme **RPS Challenge**; other cost inputs hide.
4. Submit → invitee receives email + SMS with event details, product pictures and an Accept / Reject form.
5. Accept → both receive **Play** deep link; Colyseus room opens; best-of-3 with 30-minute cycles and countdown reminders.
6. Result → loser share = 100%, event state = Confirmed; venue receives booking; Share Date auto-populates for the dater.
7. Settlement charges the loser at the agreed time; venue paid out via Stripe Connect.

### 7.2 Product → Meetup Event → Counter-proposal loop
1. Create Event ▸ Meetup Event from a product card; add up to `event.max_participants` participants.
2. Choose scheme (organizer covers / equal split / custom %); apportionment table validates sum = 100%.
3. Invitations sent; each participant Approves, Rejects or Counter-proposes (%, date, venue).
4. Organizer reviews responses; accepts or rejects counter-proposals; loop bounded by max rounds and expiry.
5. State moves Sent → Partially accepted → Confirmed; settlement and venue booking follow.

### 7.3 Business onboarding to venue
Add/claim business → verify → add products → mark "available as venue" with capacity and pricing → receive booking requests in the unified inbox → accept/decline → appear in Theme and Venue search.

## 8. Non-Functional Requirements

| Area | Requirement |
|---|---|
| Platforms | Web (responsive), iOS, Android at feature parity except where a capability is flagged per platform |
| Performance | Masonry feed first paint < 1.5 s on 4G; search p95 < 500 ms; RPS pick round-trip < 200 ms within region |
| Availability | 99.9% for consumer and business APIs; game server degradation must never block event confirmation (fallback to manual scheme) |
| Scalability | Horizontal scaling of stateless services on Kubernetes; Cassandra for high-write feeds/messaging; Redis for sessions, quotas, rate limits |
| Security | OAuth 2.0 / OIDC, signed and expiring invitation links, server-authoritative game state, secrets in K8s secrets, encrypted PII at rest |
| Privacy & compliance | GDPR/CCPA export and erasure, regional field availability (e.g., ethnicity, Opening Moves in CA), age gating, lawful location logging |
| Accessibility | WCAG 2.1 AA for web and business dashboard; screen-reader labels on all card actions |
| Localization | Timezone, currency and language per region; all templates and catalogs localizable |
| Observability | Grafana dashboards for API latency, error rates, queue depth, game rooms, notification delivery, revenue events |
| Auditability | Immutable audit log of every admin action and moderation decision |
| Configurability | No plan/region/feature conditionals in client code; all rules in flags, entitlements and config tables |

## 9. Success Metrics

| Metric | Target (6 months post-launch) |
|---|---|
| Events created from product cards / all events | ≥ 30% |
| Event funnel: sent → confirmed | ≥ 45% |
| Counter-proposal acceptance rate | ≥ 60% of counter-proposals resolved without expiry |
| RPS challenge completion (no forfeit) | ≥ 80% |
| Venue booking acceptance by businesses | ≥ 70% within 24 h |
| Wishlist → Gift conversion | ≥ 3% |
| Consumer paid conversion (Free → any paid) | ≥ 5% |
| Business claimed listings adding ≥ 1 product | ≥ 50% |
| Revenue visible by stream in Super Admin | 100% of transactions attributed |

## 10. Release Plan

| Phase | Scope |
|---|---|
| **Phase 1 — Foundation** | Auth, profiles, taxonomy, geo, search, business listings and products, masonry home with all card actions except Gift, collections/wishlist, reviews, unified notifications, plan builder and entitlements, feature flags, Super Admin core, Trust & Safety core |
| **Phase 2 — Events & Cost Sharing** | Unified event engine, Meetup and Date Events, venue and theme search, participant invitations, cost-sharing schemes, proposal/counter-proposal workflow, state machine, venue bookings in business inbox, RSVP basics |
| **Phase 3 — RPS & Dating** | Colyseus game server, 3D RPS client, cycle timers and notifications, cost-share binding, dating swipe/match/Liked You/Notes/SuperSwipe/Spotlight, Suggest a Date → Date Event, Share Date, verification |
| **Phase 4 — Business & Monetization** | Gift this and gift fees, settlements and payouts, ads and boosts, RAQ, reservations and waitlist, business posts/portfolio, analytics dashboards, API console, fee_schedule streams |
| **Phase 5 — Scale** | Guest Manager, Kiosk, AI Receptionist/Host, Pro Networks, enterprise multi-location, virtual goods, data licensing, white-label, SDK licensing |

## 11. Assumptions and Dependencies
- Stripe Connect is available in all launch countries for venue payouts; app-store billing covers mobile subscriptions and consumables.
- Twilio (or equivalent) supports SMS delivery in launch regions for invitation and RPS notifications.
- Venue availability is confirmed by the business manually in v1; real-time table inventory integration comes with the Restaurant Suite.
- Colyseus is hosted alongside core services on the same Kubernetes cluster with regional rooms.
- Legal review confirms RPS with virtual goods does not constitute gambling in launch jurisdictions.

## 12. Open Questions
1. Should Date Events be limited to matched users, or can any user invite by phone/email in Date Mode? (Safety implication.)
2. What happens to a Date Event if the RPS loser disputes the charge — auto-refund to venue, or hold?
3. Should counter-proposals on **venue** trigger a fresh availability request to the new business automatically?
4. Are product prices authoritative for cost estimation, or should venues quote per-event pricing?
5. Which launch regions require mandatory selfie verification before Date Mode can be enabled?
6. Minimum age for RPS virtual-goods purchases and coin economy?
7. Feature map §38 lists three dating rules by description only — the daily like quota, the Discover
   refresh time and the snooze durations — and gives no value for `match.extend_limit` (§15 says
   "extend (+72h, limit)") or for `dating.weights` (PDD §10). What are the key names for the three
   unnamed rules, and the numbers for the two named ones? *(Raised by TASK-003 while building the
   `CONFIG_KEYS` catalogue in `packages/contracts`.)*
   **Partly resolved by TASK-007.** The three names are fixed by `docs/IMPLEMENTATION_PLAN.md` P07 as
   `dating.daily_like_quota`, `discover.refresh_time` and `snooze.durations`, and two of them have a value
   in feature map §15 — "daily refresh (09:00)" and "24h/72h/1wk/indefinite". **Still open:** the numbers
   for `dating.daily_like_quota`, `match.extend_limit` and `dating.weights`.

8. Feature map §38's Central Settings row names twenty-six settings by description only ("default radius",
   "review min length", "tax", "throttling", "security", …) with no key names and, for most, no values.
   What are the keys and the numbers? *(Raised by TASK-007 while implementing `modules/config`. Working
   answer in `docs/adr/ADR-014-central-settings.md`: key names derived as `<namespace>.<setting>`, working
   defaults given and sourced per key, and the nine values that are product or legal decisions — tax rate,
   the four weight sets, moderation thresholds, AI models, and the two dating numbers above — deliberately
   left without one.)*

9. Feature map §38 lists **throttling** and **security** as Central Settings, but TASK-004 recorded the
   opposite for rate limits: `THROTTLE_BUCKETS` are "reviewed constants, not PDD §21 `config` rows", because
   an operator loosening a limit should not be a config write. Which governs? *(Raised by TASK-007.
   Working answer in ADR-014: both. The keys are catalogued and seeded from the constants, and a config row
   may only **tighten** a control — the consuming prompt clamps against the code constant, and
   `security.password_min_length`'s schema enforces its floor directly.)*
10. Should JEIGER also buy `@nestjs/observe` (Nest's hosted APM) alongside self-hosted tracing? The package
   was named in the TASK-004 prompt as the OpenTelemetry layer, but it is not one: it requires an
   `appKey`/`appSecret` from `observe.nestjs.com`, ships a proprietary wire contract to its own hosted
   collector rather than OTLP, and uploads source fragments by default — so it cannot feed
   `infra/local/otel/collector.yaml` or Jaeger. Adopting it would be a *product* decision about paying for a
   managed APM, not an implementation detail. *(Raised by TASK-004 while wiring PDD §17 observability.)*

11. Feature map §6 lists "column/breakpoint config" for the masonry home feed under Super Admin, but
   names no configuration key and gives no values — neither the column counts per breakpoint nor the
   breakpoints themselves. What is the key (or keys), and does an administrator set column *counts*, a
   minimum column *width*, or both? *(Raised by TASK-004b while importing the design system into
   `packages/ui`.)*

12. PDD §6 step 1 calls `flags.isOn(key, ctx)` with a **`FeatureKey`** (`event.create.date`), while
   `FLAG-1` and feature map §37 name flags in a different vocabulary (`date_events`). The two lists overlap
   in meaning and share no names, and nothing states the mapping. What is it — and, relatedly, feature map
   §37 gives four flag states and nine targeting dimensions in one row without saying how they combine:
   does targeting narrow an `enabled` flag, and what happens when a flag is restricted to a country and the
   caller's country is unknown? *(Raised by TASK-008 while implementing `modules/flags`. Working answer in
   `docs/adr/ADR-015-feature-flags.md`: a `gates` field on the flag catalogue, filled in only where the two
   names are unambiguously the same capability and left empty otherwise; targeting applies to every state
   except `disabled`, AND across dimensions and OR within one, and a dimension the context cannot answer
   does **not** match.)*

13. Feature map §37 writes one example key as `ai_photo_feedback.US` — a flag key with a region suffix. Is
   the key space really per region? *(Raised by TASK-008. Working answer in ADR-015: no. The key is
   `ai_photo_feedback` and the region is `targeting.countries`; a key per region cannot express a rollout,
   multiplies with every new market, and would need a deploy to enter one.)*

14. PDD §12 and feature map §32 give users "per-category email/push/SMS/inbox toggles", and PDD §12
   also routes verification links, OTPs and security alerts through the same engine. Can a user
   switch off a message the product needs them to receive? And does a suppression — a bounce, a
   complaint, an unsubscribe — obey the same rule as a preference? *(Raised by TASK-009 while
   implementing `modules/notification`. Working answer in
   `docs/adr/ADR-016-notification-engine.md`: no and no. **Suppression always wins**, transactional
   included, because continuing to send to an address that complained is what gets a sending domain
   blocklisted. **Preferences win except for the seven Account templates**, which are marked
   `transactional` in the catalogue — a verification link the user cannot receive makes the account
   unverifiable.)*

15. Feature map §32 lists a "suppression list" under compliance and gives it no columns. Does it hold
   the address? *(Raised by TASK-009. Working answer in ADR-016: no — it holds a SHA-256 of the
   normalised address, and a database CHECK constraint refuses anything else. Every question the list
   answers is an exact-address lookup, so a hash suffices, and a Cassandra keyspace and a
   mail-provider log then never hold an email address. The cost is that the Super Admin can *check*
   an address but not browse the list by one.)*

16. Neither PDD §12 nor feature map §32 states a retention period for `notification_log` or for a
   read in-app inbox item. How long is each kept? *(Raised by TASK-009. Working answer in ADR-016:
   the delivery log has **no TTL** — silently expiring evidence of what was sent is not a default
   worth guessing, and P89 owns retention across the Cassandra keyspaces and can `ALTER` the table
   when the number exists. A *read* inbox item is kept `notification.inbox_retention_days = 365`; an
   unread one is never swept, because expiring it would make the product forget to tell someone
   something.)*

17. Neither PRD `AUTH-3` nor feature map §1 says whether an account may sign in before its email
   address is verified. May it? *(Raised by TASK-010. Working answer in ADR-017: yes —
   `auth.require_verified_email_for_login` defaults **false**. Off is the reversible choice: turning
   it on later is a config write, whereas shipping it on strands every account whose verification
   mail bounced, with no self-service path until P12 adds support-assisted recovery. The capability
   gating that matters — Date Mode, Date Events, RPS — arrives with P11 and P14 through `can()`,
   which is where a verification requirement belongs if the product wants one.)*

18. Feature map §32 lists both "registration" and "verification" in the Account family and does not
   say when the registration (welcome) message is sent. At registration, or once the address is
   confirmed? *(Raised by TASK-010. Working answer in ADR-017: **on successful verification**, so the
   welcome lands in an inbox that has just been proven to work and a new user does not receive two
   emails in the same second. `account.password_reset` was also added to the catalogue here, because
   `AUTH-3` requires a reset and §32's example list happens not to name it.)*

19. PRD `AUTH-2` and feature map §1 require OTP "length, expiry, retries, resend limits" and
   PDD §15 adds "rate-limited per phone/IP", and none of the five names a number. What are they?
   *(Raised by TASK-011. Working answer in ADR-018: eight catalogued keys with defaults chosen
   against one criterion — the tightest a person entering a code they actually received will never
   notice. The per-phone and per-IP ceilings are a **different** limit from the per-challenge resend
   cap and exist because that cap resets whenever a caller starts over; without them an SMS bill is
   unbounded.)*

20. Neither PDD §5.2 nor feature map §1 says how a social identity is stored, or what a provider's
   assertion is allowed to do to an account that already exists. What are the linking rules?
   *(Raised by TASK-011. Working answer in ADR-018: a `user_identities` table keyed on the
   provider's `sub` — not the address, which Apple and Google both let a user change — and six
   rules, of which two are refusals: an **unverified** provider address may not adopt an existing
   account, and a provider that shares no address at all may not create one. Both are recorded
   because the first is an account-takeover boundary and the second would otherwise produce an
   account nobody could recover, reset or contact.)*

21. PRD `AUTH-5` requires Date Mode "with defined effect on matches and chats" and the P11 prompt
   names three effects — hidden from candidate generation, match timers paused, chats remain
   readable. May those readable chats still be **written** to? *(Raised by TASK-011. Working answer
   in ADR-018: no. `dating.mode_off_effects.chatsWritable = false`, which is the reading "readable"
   invites and the reversible direction — letting messages through later breaks nothing, whereas
   having allowed them cannot be taken back. P67 builds the chat gate against this row.)*

22. Facebook publishes no `email_verified` claim anywhere in its Graph response, and the linking
   rules turn on exactly that field. Is a Facebook-supplied address verified? *(Raised by TASK-011.
   Working answer in ADR-018: yes — Facebook only ever returns an address it has confirmed, and the
   alternative refuses every Facebook sign-in whose address already has a JEIGER account. An
   administrator who disagrees turns the provider off, which is a config write.)*

23. `AUTH-2` makes a verified phone the precondition for Date Mode, and nothing says what happens
   when a user wants to **remove** their number. *(Raised by TASK-011, revisited by TASK-012 and
   **still open**. Deleting an account is not the same as removing one identifier from a live one:
   an account holds an address, a number, or both (`users_identifier_check`), and the endpoint that
   removes one has to decide what happens to Date Mode and to any match it is holding open. P12
   built deletion and erasure and deliberately did not answer this. Changing a number is supported
   today: the new one is verified before the old one is replaced.)*

24. PRD `AUTH-4` says business accounts may have 2FA "optional or enforced" and names neither as the
   default. Which ships? *(Raised by TASK-012. Working answer in ADR-019: `optional`. It is the
   reversible direction — turning it on later prompts every business account to enrol at its next
   sign-in, while shipping `required` would lock out every business account created before anyone
   could enrol. For the same reason a `required` policy does not refuse an account that has enrolled
   nothing: refusing it would lock somebody out of the very screen where they would enrol.)*

25. `AUTH-6` names the 28-day restore window and nothing else, and `AUTH-4` names no number at all.
   How many recovery codes? How long does a data-export download live, and how often may one be
   asked for? When does the erasure sweep run? *(Raised by TASK-012. Working answers in ADR-019, all
   configuration: ten recovery codes and the RFC 6238 TOTP parameters as constants — they are a
   security control and every authenticator app implements them identically —
   `privacy.export_download_ttl_hours = 72`, `privacy.export_cooldown_hours = 24` (GDPR Art. 12(5)'s
   allowance for manifestly excessive repeat requests), `privacy.erasure_sweep_cron = '0 3 * * *'`
   in UTC, and `privacy.erasure_batch_size = 100`.)*

26. `AUTH-8` is "location history **where lawful**" and PDD §15 makes it a per-country flag, but no
   document says which countries, or what a row should look like where there is no basis. *(Raised
   by TASK-012. Working answer in ADR-019: `privacy.location_history_lawful_basis` is region-scoped
   and defaults **false** — no country on the request, no row for it, or a config store that cannot
   answer all record no location — so enabling it is a decision taken one jurisdiction at a time.
   The flag is written on every row either way, so an empty location is a recorded decision rather
   than a gap that looks like a bug. **Still open:** which jurisdictions get a `true` row, which is
   a legal decision rather than an engineering one.)*

27. PDD §9.2 says that when the game server is unavailable for `rps.outage_grace_minutes` the event
   falls back to scheme `FIFTY_FIFTY` "so event confirmation never blocks", but no document says what
   the players are shown once that has happened, or whether either of them can dispute it. The
   imported design draws only the *grace period* — "paused for 60 minutes, resumes automatically" —
   and has no screen for the fallback having actually been applied. *(Raised by TASK-012b while
   importing the RPS design. Working answer in ADR-012 §5: `RpsFallbackNotice` renders both states,
   keyed on whether `closesAt` is still set, with PDD §9.2's own wording — a running clock says "hold
   on", a null one says "the cost is split fifty-fifty". **Still open:** whether a player may contest
   an applied fallback, which is the same question as §12 question 2 for a disputed RPS charge.)*

28. `RPS-4` requires "countdown reminders (e.g., T-10, T-1)" and PDD §21 catalogues
   `rps.reminders = [10, 1]`, but both describe **outbound** notifications. No document says whether
   the game surface itself changes at those offsets — a banner, a colour, a sound — or only the
   ring's own countdown. *(Raised by TASK-012b. Working answer: nothing new appears in-app.
   `CountdownRing` already turns danger inside the last tenth of the window, and `RpsHud` renders the
   configured offsets as a static strip so a player can see what will be sent. P60 owns the
   notification templates and is where an in-app reminder would be added if one is wanted.)*

29. `rps.double_no_pick` defaults to `'replay'` once and then `'cancel'` (PDD §9.1), but no document
   says what happens to the *event* when the game is cancelled — whether the organizer is returned to
   the cost-share form, whether the event is cancelled with it, or whether it falls back the way an
   outage does. The imported design draws the replay and not the cancel. *(Raised by TASK-012b.
   Working answer: `RpsFallbackNotice` says the match ended without deciding the cost share and that
   the event goes back to its organizer to settle another way — the least destructive reading, and
   the one the design's own "Settle another way" button implies. **Still open:** the event-side
   behaviour, which P44's event state machine owns.)*

30. PDD §6 step 5 is `rbac.allows(ctx.roles, key)` and takes a **`FeatureKey`**, while feature map §10
   and §38 write roles and permissions in a different vocabulary (`permission.group.edit`,
   "Owner → Billing Only"). Nothing states the mapping — which capabilities is a role actually
   required for? *(Raised by TASK-013 while implementing the RBAC engine. Working answer in
   `docs/adr/ADR-020-rbac-and-impersonation.md`: the same `gates` mechanism ADR-015 uses for step 1,
   filled in only where the key's plan audience is **exclusively `business`** — the ten dashboard
   capabilities a named team member exercises. Every consumer- or organizer-reachable key is left
   ungated, because JEIGER consumers hold no roles at all and a gate nobody can satisfy is a
   capability nobody can use. **Still open:** whether an organizer capability inside a group —
   `event.online`, `event.ticketing`, `group.dues`, `registration.forms` — should be gated on
   `permission.event.create`, which P42/P43 will be able to answer once events have a group.)*

31. `AUTH-7` gives the Super Admin "country/age eligibility", but PDD §6 fixes the deny reasons at
   `flag | geo | mode | plan | role | quota` and its step 2 is `geo.eligible(key, country, city)`.
   Which reason does an **age** denial carry, and where does the age come from? *(Raised by
   TASK-013. Working answer in ADR-020: `geo`, because an age restriction is a pre-plan
   availability rule exactly like a country one — nothing the user can buy or turn on changes the
   answer, which is what the client renders `geo` as. Inventing a seventh reason would change a
   contract PDD §6 fixes and P14's client SDK is built against. The age comes from the profile's
   birthdate, which P18 stores; until then every age rule **denies**, which is the fail-closed
   reading CLAUDE.md's "age gating enforced server-side" requires. **Still open:** nothing about
   the mechanism; the open part is which jurisdictions get a rule, which is a legal decision.)*

32. Feature map §38 writes the business ladder as "Owner → Administrator → Manager → Marketing →
   Customer Service → Restaurant Host → Analyst → Billing Only" and gives no permissions for any
   rung. Is the arrow a strict nesting? *(Raised by TASK-013. Working answer in ADR-020: **no**, and
   it cannot be — a strictly nested reading gives a Restaurant Host the billing screen, which is
   plainly not what a list ending in a role called "Billing Only" means. The first three nest
   (Owner ⊇ Administrator ⊇ Manager) and the last five are specialists, each a subset of Manager
   except Billing Only which is a subset of Owner. Billing is the axis that separates Owner from
   Administrator, because §38 giving "Billing Only" its own rung is the document saying billing is
   separable. **Still open:** the per-rung permission sets are derived from the feature map's own
   section verbs rather than stated anywhere, so a business owner reviewing them may want to move
   individual cells.)*

33. `PLAN-1` names fourteen plans and feature map §29 lists roughly forty capabilities the
   entitlement matrix must cover — "unlimited likes, SuperSwipes/wk, Spotlights/wk, … Date Event,
   RPS challenge, gifts, events per month". Neither states **which plan grants which capability**,
   nor a single quota allowance, nor a price. What is the matrix? *(Raised by TASK-014 while
   implementing `modules/entitlement`. Working answer in ADR-021: the seed writes the fourteen plan
   rows and **zero `entitlements` rows**. A cell is an administrator decision written through the
   plan builder — like `config` and `feature_flags` rows and unlike `roles`, which are upserted
   from a catalogue because a role's permissions are a statement about the code rather than about
   the business. The consequence is deliberate and asserted by a test: on a freshly migrated
   database every gated capability denies with reason `plan`. Deriving six hundred cells from the
   tier ordering the plan names imply, and inventing a dozen allowances, would ship answers to a
   product question as behaviour — in the one table nobody re-reads once the product looks like it
   works. **Still open:** every cell, every allowance and every price.)*

34. Feature map §29 writes "SuperSwipes/**wk**" beside "events per **month**" and PDD §6 says
   "quotas live in Redis with a weekly/daily reset scheduler", but no document says **when a period
   begins** — which day a week starts on, or in whose timezone midnight falls. *(Raised by
   TASK-014. Working answer in ADR-021: the cadence travels in the entitlement cell rather than
   being global, so one key can be weekly and another monthly; the boundary is computed in
   `quota.reset_timezone` (UTC, region-scoped) rather than the account's own zone, because two
   replicas resolving one request must agree to the second and the account's local midnight is not
   knowable without a profile read on every gated action; and the week begins on
   `quota.week_starts_on` (Monday, region-scoped), which ISO-8601 fixes and `locale.date_format`
   already follows. Both are config rows, so a market that wants local midnight or a Sunday week
   gets one without a deploy.)*

35. `PLAN-1` names a "Free" consumer plan and a "Free page" business plan, and PDD §5.3 makes
   effective entitlements "the union of active plans + add-ons" — but a free tier is not something
   anybody subscribes to, so what does an account with no `user_subscriptions` row hold? And the
   organizer ladder is "Starter/Standard/Pro" with no free rung: what does an organizer with no
   subscription hold? *(Raised by TASK-014. Working answer in ADR-021: `plans.is_default` marks the
   tier every account of an audience holds without a row, with a partial unique index allowing
   exactly one per audience — a column rather than a magic slug, because "Free" is a name product
   may change, and a column rather than a row per user, because a row per user for a plan nobody
   bought is millions of rows encoding a constant. Consumers and businesses get one; **organizers
   get none**, because the documents name none, so an organizer with no subscription is entitled to
   nothing beyond the ungated. Inventing a free organizer tier to make the shape symmetrical would
   be inventing a product.)*

36. Feature map §4 gives the Super Admin "Geolocation & IP provider settings" and names **no vendor**;
   no other document names one either. Which IP-geolocation service does JEIGER integrate with, and
   what happens to a request it cannot place? *(Raised by TASK-015 while implementing `modules/geo`.
   Working answer in ADR-022: **none is integrated**, and that is a decision rather than an omission —
   writing a response contract for a service nobody chose would be inventing a requirement. What ships
   is a port (`IpGeolocationProvider`) with two adapters: `header`, the default, which reads the geo
   headers an edge such as Cloudflare already adds — no vendor, no credential, no outbound call, and no
   IP address ever in JEIGER's hands, which is what ADR-019's "never an IP address, in any form" needs —
   and `none`. A request the adapter cannot place resolves to **nothing**, which `evaluateGeoFeatureRules`
   and `evaluateEligibility` both treat as a denial for any restricted capability: a misconfigured edge
   makes restricted features unavailable rather than available everywhere. **Still open:** whether a
   commercial vendor is wanted, and which.)*

37. Feature map §4 gives the Super Admin "Geocoder/map provider config" and `GEO-2` requires geocoding,
   but no document says **which vendor**, what happens when none is configured, or how long an answer
   may be reused. *(Raised by TASK-015. Working answer in ADR-022: `geo.geocoder_provider = 'none'`,
   mirroring `security.captcha_provider` — a vendor is a deployment decision with a credential attached,
   and Nominatim, the one that needs none, caps an application at a request a second and would mean using
   donated infrastructure without asking. Adapters for Google, Mapbox v6 and Nominatim all ship.
   `GET /geo/geocode` answers **503** rather than an empty result set, because "switched off" and "no
   such address" are different things. Nothing else degrades: point-in-polygon, radius search and
   `resolveLocation({gps})` read the hierarchy and need no vendor. The cache TTL is
   `geo.geocode_cache_ttl_seconds = 2592000` (30 days) — three orders of magnitude above every decision
   cache in the platform, because an address is a *fact* and every provider bills per request.
   **Still open:** which vendor a launch region buys.)*

38. Feature map §4 lists "Radius values, distance algorithm" as a Super Admin setting and names **no
   algorithm**. *(Raised by TASK-015. Working answer in ADR-022: `geo.distance_algorithm = 'geodesic'`,
   region-scoped — `ST_Distance(…, use_spheroid := true)`, the WGS-84 ellipsoid and PostGIS's own
   default, accurate to millimetres. `spherical` is the other option PostGIS offers and is wrong by up
   to ~0.3%, which is 300m over 100km; it is available for an operator whose radius queries dominate a
   hot path. The radius *values* are not new keys — `search.default_radius_km` and
   `search.max_radius_km` were catalogued by ADR-014 and are reused, with a per-location exception in
   `locations.override_json` for the case a region scope cannot express.)*

39. `GEO-1` requires a country/state/county/city hierarchy and the P15 prompt requires an import job for
   "an initial country/state/city dataset (document source + licence)", but no document names the
   dataset. *(Raised by TASK-015. Working answer in ADR-022 and `docs/geo/LOCATION_DATASET.md`:
   **GeoNames, CC BY 4.0** — the only openly licensed source carrying all four tiers in one identifier
   space. The attribution obligation is real and is recorded against the surfaces that must carry it.
   `countryInfo.txt`, `admin1CodesASCII.txt`, `admin2Codes.txt` and `cities15000.zip` are imported;
   the `postcode` tier is **not** — GeoNames publishes it as a separate multi-hundred-megabyte dump with
   different columns — and neither is `neighborhood`, which is not in the gazetteer. Both tiers exist in
   the schema and arrive by admin upload, as feature map §4's "neighborhood polygons" implies. The
   gazetteer is points and no boundaries at all, which is why the GPS resolver falls back to the nearest
   city centroid.)*

40. `TAX-2` says "Topics (event max 5)" and feature map §3 adds "group topics" and "trending/popular
   topics, merge, disable" with **no number for either**. How many topics may a group carry, and what
   makes a topic trending? *(Raised by TASK-016. Working answer in ADR-023:
   `taxonomy.max_topics_per_group = 10` — a group is a standing community rather than one evening, so
   it describes itself more broadly than an event does, and twice the event limit is the smallest
   defensible reading of "more". Trending is `taxonomy.trending_window_days = 7`,
   `taxonomy.trending_min_assignments = 3` and `taxonomy.trending_limit = 20`: a week is long enough
   that a quiet Tuesday does not empty the list and short enough that "trending" means this week, and
   three is the smallest count one organiser cannot produce alone. All five are config rows, so product
   can change any of them without a deploy.)*

41. Feature map §2 names thirty profile fields, §3 names eleven attribute families and §35 names nine
   content catalogs — and **not one of them enumerates a single option, prompt, interest, quality,
   cause, snooze status or report reason**. What are the items? *(Raised by TASK-016. Working answer in
   ADR-023: **nothing is seeded**. The catalogue of catalogues is code and is reviewed — thirty
   `profile_fields` rows, eleven `attribute_groups` rows, nine catalogue names — and the items inside
   them are administrator content written through `/admin/catalogs`,
   `/admin/attribute-groups/:id/attributes` and `/admin/profile-fields`. That is the posture
   `notification_templates` already takes, and it matters more here than there: several of these lists
   — gender, ethnicity, religion, political views — are decisions a jurisdiction may constrain, and a
   seeder that invented one would ship a legal decision as behaviour. **Still open:** every item.)*

42. Feature map §2 writes "Opening Moves (max 3, text/photo, **mandatory in CA**)" and gives no other
   regional rule anywhere. Is `CA` Canada or California? *(Raised by TASK-016. Working answer in
   ADR-023: read as **ISO-3166-1 alpha-2 — Canada**, because that is the only alphabet
   `profile_fields.region_rules_json` speaks, and every other regional rule in the platform
   (`auth.registration_countries`, `eligibility_rules`, `privacy.location_history_lawful_basis`) is
   keyed the same way. It is one administrator edit to change if California was meant; a sub-national
   rule would need `region_rules_json` to carry a second dimension, which no other requirement asks
   for.)*

43. `PROF-3` asks for "premium/filterable flags" and "required/optional" on every profile field, and no
   document says **which** fields carry them. *(Raised by TASK-016. Working answer in ADR-023:
   `premium` ships **false on every field**, on the `entitlements` precedent (question 33) — which
   fields cost money to filter on is a pricing decision, and a catalogue that guessed would be a price
   nobody agreed. `required` ships true on **`birthdate` alone**, because age gating is enforced
   server-side (CLAUDE.md) and `can()` step 2 reads the age it establishes; every other requiredness is
   an administrator decision, except the one feature map §2 states (Opening Moves in `CA`, question 42
   above). `filterable` is **derived** from the field's type rather than chosen, and `rec_signal` marks
   the fields that express taste or intent — never a demographic one, and deliberately never ethnicity.
   **Still open:** the premium set and the required set.)*

44. Feature map §17 gives the Super Admin "labels" for photos and videos and names **not one label**.
    Is the label vocabulary a fixed list (a content catalogue, like report reasons), a per-category one,
    or free text an uploader types? *(Raised by TASK-017 while implementing `modules/content/media`.)*

45. Feature map §17 lists "popular photos" with "Ranking, UI config" in the Super Admin column, and no
    document states a **weighting**. What signals rank a photo — views, likes, recency, the reviewer's
    reputation — and in what proportion? *(Raised by TASK-017. Related to question 8's rule that a
    ranking weight gets no default.)*

46. Feature map §2 puts profile media behind the viewer and §17 gives the same table one "CDN/storage"
    row for every entity. **Is a profile photo ever public** — servable from a CDN URL to a logged-out
    visitor — or is every one of them always behind a short-TTL signed URL? The dating surfaces (§15)
    imply the second; a public profile page would imply the first. *(Raised by TASK-017.)*

47. MED-1's moderation half is AI (P85). Until those detectors exist, **should an uploaded photo be
    visible immediately or wait for a human?** Feature map §17 gives the Super Admin a "Moderation queue"
    and states no posture. *(Raised by TASK-017.)*

48. Feature map §2's Business/Organizer column for the public-profile row reads "Owner/rep profile",
    and **no document enumerates a single field specific to a business owner or representative**. Is
    the rep profile the same unified profile, or does it carry fields of its own — a role at the
    business, a contact preference, working hours? *(Raised by TASK-018. Working answer in ADR-025:
    the **same** profile. `/me/profile` serves every `userType`, `PROF-1` calls the profile
    "unified", and the dating extension is simply unanswered on an account that does not use it.
    A rep-only field would be a `profile_fields` row with an audience the catalogue has no column
    for — which is a schema change, and therefore a decision somebody should make on purpose.)*

49. `PROF-5` and feature map §16 both give the Super Admin an "approve/revoke" badge console, and
    §16 additionally asks for a "Rule engine, thresholds". **Which badges are ever automatic, and on
    what thresholds?** *(Raised by TASK-018. Working answer in ADR-025: **none are, yet**. P18 builds
    the console half only; `BadgeDefinition.awardedBy` records where each badge is expected to come
    from — `earned` for the recognitions (P22), `plan` for Meetup+ (P26), `verification` for the two
    identity badges (P70) — so those prompts claim their rows rather than inventing a second table.
    **Still open:** every threshold. Feature map §16 also names "RPS badges", which are not
    catalogued: §13 describes those as cosmetics bought with coins, which is a different table.)*

50. `PROF-2` gives a profile "Spotify artists (max 10)" and feature map §2 gives the Super Admin a
    "Third-party integration". **Does the list refresh itself, and what should disconnecting do at
    Spotify's end?** *(Raised by TASK-018. Working answer in ADR-025: **no refresh, and nothing**.
    The authorization code is exchanged, the top artists are read once and both tokens are discarded
    — so there is no credential to refresh with and none to revoke. Re-connecting is the refresh, and
    withdrawing JEIGER's access is done in the user's own Spotify settings. Keeping a refresh token
    would mean a new encrypted column, a rotation story and a revocation story for a display list.
    **Still open:** whether product wants the list to stay current on its own.)*

51. `PROF-1` calls the profile a "unified **public** profile" and feature map §2's Consumer column is
    "Edit". **May a logged-out visitor read one?** *(Raised by TASK-018; the same question question
    46 asks of the photos. Working answer in ADR-025: **no** — `GET /profiles/:userId` requires
    authentication. The profile carries dating answers, and shipping it open is the direction that
    cannot be taken back. Opening it later is one route decorator and, if it should be regional, one
    config row.)*

52. `PROF-5` asks for "field-level privacy" with three values (`public | matches | hidden`) and
    feature map §2 asks for "DM controls" with four audiences, one of which is `friends`. **Should
    field-level privacy have a `friends` audience too?** *(Raised by TASK-018. Working answer in
    ADR-025: **no**. `ViewerRelation` has three values because that is exactly what the visibility
    column can distinguish, and adding an audience no stored value can name would create a question
    nothing answers. The DM control is enforced by `modules/social` (P24), which knows what a friend
    is; this module only stores the setting.)*

53. Feature map §7 gives the Super Admin "Business Highlights" with "highlight definitions" in its
    column and names **not one highlight**. What is the vocabulary, and is it global, per region or
    per category? *(Raised by TASK-019 while implementing `modules/business`. Working answer in
    ADR-026: `business.highlight_keys` is catalogued with an **empty** default, so the column, the
    editor and the `@Requires('highlights')` gate are all real and nothing is selectable until an
    administrator writes the list. Seeding "Free Wi-Fi" would be inventing a product decision and
    then enforcing it.)*

54. Feature map §7's fourth badge is a "response-quality badge" with "AI scoring" in the Super Admin
    column, and no document says what a response quality **is** — reply rate, median reply time,
    both, or something a model produces. *(Raised by TASK-019. Working answer in ADR-026: the badge
    is derived from a reply rate and a median reply time against `business.response_quality`, and
    **both inputs are P24's business inbox**. Until P24 measures either, both are absent and the
    badge is never awarded — not defaulted to zero, which would withhold it from everybody, nor to a
    hundred, which would award it to everybody.)*

55. Feature map §8 names a "duplicate-detection engine" over "name+geo+phone similarity" and gives
    no thresholds, no weighting and no statement of what happens at each score. *(Raised by
    TASK-019. Working answer in ADR-026: `business.duplicate_thresholds` with four numbers
    (`0.85` name similarity, `150 m`, `0.9` auto-reject, `0.6` review), a phone match scoring
    `1` outright, and name conjoined with proximity rather than added to it. These have a default —
    unlike question 8's weights — because the consequence of getting them wrong is a queue item
    rather than a wrong charge, and both errors are recoverable.)*

56. Feature map §8's last row is "Major change, rebranding, relocation" with "**New-listing vs
    existing decision**" in the Super Admin column, and no document says who decides or on what
    grounds. *(Raised by TASK-019. Working answer in ADR-026: the business states a
    `preferredOutcome` and the administrator's `outcome` on the decision **overrides** it — two
    fields, because they are two opinions and collapsing them would lose the fact that the business
    asked for one thing and got the other. A new listing closes the old one **permanently** rather
    than removing it, so somebody searching the former name finds out what happened. **Still open:**
    the grounds.)*

57. `ADR-016` makes **only the Account family** transactional, so a business-family template obeys
    the recipient's category preference. Feature map §8's "email verify" is a business-family
    template whose link an add-a-business or claim submission cannot proceed without — so a
    submitter who has muted business email cannot complete a submission. **Should a
    proof-of-address template be transactional regardless of family?** *(Raised by TASK-019.
    Working answer in ADR-026: **no change**, because widening the transactional rule is a bigger
    decision than one prompt should take. `business.submission_verify` is non-transactional; the
    refusal is a `notification_log` row, the submission stays unverified, and `POST
    /businesses/submissions/:id/resend` is the recovery.)*

### 12.1 Working defaults (ADR-009, ADR-010, ADR-012, ADR-014, ADR-015, ADR-016, ADR-017, ADR-018, ADR-019, ADR-020, ADR-021, ADR-022, ADR-023, ADR-024, ADR-025, ADR-026, ADR-027, ADR-028, ADR-029, ADR-030, ADR-031, ADR-032, ADR-033, ADR-034, ADR-035, ADR-036, ADR-037)

Each question above has an interim answer so implementation is not blocked. Every default is **configuration, not code**, so product or legal can reverse any of them without a deploy. Recorded in `docs/adr/ADR-009.md` (questions 1–7), `docs/adr/ADR-014-central-settings.md` (questions 8–9), `docs/adr/ADR-010.md` (question 10), `docs/adr/ADR-012-design-system.md` (question 11), `docs/adr/ADR-015-feature-flags.md` (questions 12–13), `docs/adr/ADR-016-notification-engine.md` (questions 14–16), `docs/adr/ADR-017-identity-and-sessions.md` (questions 17–18) `docs/adr/ADR-018-phone-oidc-and-modes.md` (questions 19–23) `docs/adr/ADR-019-account-security-and-data-rights.md` (questions 24–26) and `docs/adr/ADR-012-design-system.md` §5 (questions 27–29), `docs/adr/ADR-020-rbac-and-impersonation.md` (questions 30–32) and `docs/adr/ADR-021-entitlements-and-quotas.md` (questions 33–35) and `docs/adr/ADR-022-geo-hierarchy-and-providers.md` (questions 36–39) and `docs/adr/ADR-023-taxonomy-and-catalogs.md` (questions 40–43) and `docs/adr/ADR-024-media-pipeline-and-moderation.md` (questions 44–47) and `docs/adr/ADR-025-profile-privacy-and-completion.md` (questions 48–52) and `docs/adr/ADR-026-business-listings-and-hours.md` (questions 53–57) and `docs/adr/ADR-027-products-and-action-log.md` (questions 58–62) and `docs/adr/ADR-028-search-indexing-and-query.md` (questions 63–69) and `docs/adr/ADR-029-collections-and-reviews.md` (questions 70–78) and `docs/adr/ADR-030-masonry-feed-and-drafts.md` (questions 79–83) and `docs/adr/ADR-031-social-graph-and-messaging.md` (questions 84–88) and `docs/adr/ADR-032-trust-cases-and-enforcement.md` (questions 89–96) and `docs/adr/ADR-033-commerce-fees-and-billing.md` (questions 97–106) and `docs/adr/ADR-034-ai-provider-abstraction.md` (questions 107–113) and `docs/adr/ADR-035-web-consumer-shell.md` (questions 114–120) and `docs/adr/ADR-036-consumer-discovery-surfaces.md` (questions 121–127) and `docs/adr/ADR-037-consumer-account-surfaces.md` (questions 128–134); keys are the PDD §21 configuration keys.

| # | Working default | Config key / mechanism |
|---|---|---|
| 1 | Date Event invitees must already be a match while Date Mode is on | `date_event.require_match = true` |
| 2 | A disputed RPS-loser charge is **held**, not auto-refunded, and opens a Trust & Safety case | Trust & Safety dispute workflow (PDD §20); settlement gains a held state |
| 3 | A venue counter-proposal does **not** automatically re-request availability | `event.counter.auto_reverify_venue = false` |
| 4 | Product and venue prices are authoritative for the estimate; an organizer override is stored alongside the computed value for analytics | PDD §8.3 apportionment engine |
| 5 | Mandatory selfie verification is a **per-region flag, default off**; a region is opted in explicitly | region flag on VER-1 |
| 6 | Minimum age for virtual-goods purchases and coins is **18** | virtual-goods age gate (PDD §9.4) |
| 7 | **Names fixed, three values still open.** All eight dating rules are catalogued; `discover.refresh_time` (09:00) and `snooze.durations` (24/72/168/indefinite) take the values feature map §15 states. `dating.daily_like_quota`, `match.extend_limit` and `dating.weights` are catalogued with **no default** and listed in `CONFIG_KEYS_WITHOUT_DEFAULT`, so `ConfigStore` refuses to serve them until an administrator sets one. Guessing a like quota or a ranking weight would ship an answer to a product question as behaviour. | `CONFIG_KEYS_WITHOUT_DEFAULT` (`packages/contracts/src/config-keys.ts`) |
| 8 | **Keys derived, working defaults given, sourced per key.** Every §38 setting is catalogued as `<namespace>.<setting>`; where this repository already reviewed a number the catalogue imports or mirrors it (`DEFAULT_PAGE_SIZE`, `THROTTLE_BUCKETS`, the `--jeiger-*` brand layer) rather than restating it. Nine values that are product or legal decisions get no default. | `CONFIG_KEYS` + ADR-014 |
| 9 | **Both.** `throttle.buckets` and `security.*` are config rows seeded from the reviewed constants, and a row may only *tighten* a control: the consuming prompt clamps against the code constant, and `security.password_min_length`'s schema enforces its floor. A unit test asserts the catalogue default equals `THROTTLE_BUCKETS`. | `throttle.buckets`, `security.*` + ADR-014 |
| 10 | **No.** `apps/api` traces with the OpenTelemetry SDK to the self-hosted collector, which is what PDD §17 describes and what makes traces visible in Jaeger locally and Tempo in the cluster. `@nestjs/observe` stays unadopted; it would be additive, and buying it is a decision for whoever owns the observability budget. | `docs/adr/ADR-010.md` |
| 11 | **Answered by P23: the key is `feed.columns`.** P04b left this open because no document named one, and shipped the mechanism as an overridable design token — a 220px minimum column width with a 2/3/4/5 ladder available as an override. Feature map §6 does name the *surface* (“column/breakpoint config” under Super Admin) and `MasonryGrid` already pointed at `MASONRY_ADMIN_SURFACE = '/admin/feed/rules'`, so P23 catalogues the key and takes its default **from `masonryDefaults` itself** — “an existing reviewed constant in this repository”, the catalogue's own third permitted source. Nothing is invented and the API now serves what the components already default to. **Closed.** | `feed.columns`; `masonryDefaults` (`packages/ui/src/tokens.ts`) + ADR-012, ADR-030 |
| 12 | **Derived, and only where it is unambiguous.** Each `FLAG_KEYS` entry carries `gates: FeatureKey[]`, populated for the nine flags whose name and a feature key are plainly the same capability (`date_events`→`event.create.date`, `rps_challenge`→`rps.challenge`, `gift_this`→`gift.send`, `hybrid_events`→`event.hybrid`, `member_dues`→`group.dues`, `travel_mode`→`geo.travel_mode`, `ai_assistant`→`ai.assistant`, `menu_vision`→`menu_vision`, `ai_photo_feedback`→`photo.insights`) and left empty for the other eleven. `can()` step 1 is `flags.allowsFeature(key, ctx)`: false when any gating flag is off, true when none gates the key. Targeting applies to every state but `disabled`; it is AND across dimensions and OR within one, and a dimension the context cannot answer does **not** match, so an unknown country cannot slip past a regional restriction. | `FLAG_KEYS.gates` (`packages/contracts/src/flag-keys.ts`) + ADR-015 |
| 13 | **No.** The key is `ai_photo_feedback`; the region is `targeting.countries: ['US']`. A key per region cannot express a rollout, multiplies with every new market, and would need a deploy to enter one — which is what the targeting column exists to avoid. | `feature_flags.targeting_json` + ADR-015 |
| 14 | **Suppression always wins; preferences win except for a transactional template.** A bounce, a complaint or an unsubscribe stops the message whatever the template says. The seven Account templates are marked `transactional` in the catalogue and ignore the category toggle, because a verification link the user cannot receive makes the account unverifiable and an OTP is the second factor of a login in progress. Every other template honours the toggle. | `NOTIFICATION_TEMPLATES[].transactional`; `suppression_list` + ADR-016 |
| 15 | **The suppression list holds a SHA-256, never an address.** `suppression_list(channel, address_hash)` with a CHECK constraint refusing anything but 64 hex characters; the same hash is in the unsubscribe token and in `notification_log.address_hash`. The Super Admin can check one address and cannot browse the list by address. | `suppression_list.address_hash` + ADR-016 |
| 16 | **The delivery log has no TTL; a read inbox item is kept 365 days.** Expiring evidence of what was sent is not a default worth guessing, so `notification_log` sets `default_time_to_live = 0` and P89 sets a real number when one exists. An *unread* inbox item is never swept. | `notification.inbox_retention_days = 365`; `notification_log` (no TTL) + ADR-016 |
| 17 | **Yes, and it is a config row that ships off.** `auth.require_verified_email_for_login = false`: an unverified account can sign in, and an administrator can tighten that per brand or region without a deploy. Shipping it *on* is the irreversible direction — it strands accounts whose verification mail bounced until P12 ships support-assisted recovery — and the capability gating that actually matters (Date Mode, Date Events, RPS) lands in P11/P14 through `can()`. | `auth.require_verified_email_for_login = false` + ADR-017 |
| 18 | **The welcome is sent on verification, not on registration.** Registration sends only `account.verification`; confirming the address sends `account.registration` and marks `email_verified_at`. So the welcome reaches an inbox that has just been proven to work, and nobody receives two emails in one second. `account.password_reset` is added to the catalogue by the same prompt (PRD `AUTH-3` requires it; feature map §32's examples do not name it). | `NOTIFICATION_TEMPLATES` (`account.registration`, `account.password_reset`) + ADR-017 |

| 19 | **Eight catalogued keys, all tunable per brand and region.** `auth.otp_length = 6`, `auth.otp_expiry_minutes = 10`, `auth.otp_max_attempts = 5`, `auth.otp_resend_limit = 3`, `auth.otp_resend_cooldown_seconds = 60`, `auth.otp_max_per_phone_per_hour = 5`, `auth.otp_max_per_ip_per_hour = 20`, `auth.otp_voice_fallback_enabled = true`. The two hourly ceilings key off the phone's blind index and the hashed IP, never the values, and **fail closed** — an unreachable Redis refuses, because a failed check there costs real money to an attacker's benefit. | `auth.otp_*` + ADR-018 |
| 20 | **The `sub` is the identity; an unverified address may not adopt an account.** `user_identities(provider, subject)` UNIQUE, with the provider's asserted address stored as a blind index only. Six rules, two of them refusals (`link_requires_password`, `email_required`), plus a third that stops an unlink leaving an account with no way in (`last_credential`). | `user_identities`; `OAUTH_DENY_REASONS` + ADR-018 |
| 21 | **Readable, not writable.** `dating.mode_off_effects = {hiddenFromCandidates: true, pauseMatchTimers: true, chatsReadable: true, chatsWritable: false}` — the first three stated by the P11 prompt, the fourth the reversible reading of "readable". | `dating.mode_off_effects` + ADR-018 |
| 22 | **Yes, and it is a provider switch away from being reversed.** Facebook's `email` field is populated only for a confirmed address; treating it as unverified would refuse every Facebook sign-in whose address already has an account. | `oauth.providers.facebook.enabled` + ADR-018 |
| 23 | **Still open after P12.** A phone number can be *changed* (the new one is verified before the old is replaced) but not removed. P12 built deletion and erasure and did not answer this: deleting an account and removing one identifier from a live one are different questions, and the second has to decide what happens to Date Mode and to any open match. | — |
| 24 | **`optional`, and it is the reversible direction.** `auth.business_2fa = 'optional'`, tunable per brand and region. A `required` policy demands a factor at sign-in only from an account that *has* one; an account with none is let through and told to enrol (`MfaStatusResponse.setupRequired`), because refusing it would lock somebody out of the enrolment screen. Consumers are always optional — `AUTH-4` says so, and the key is named for the audience it governs. | `auth.business_2fa` + ADR-019 |
| 25 | **Five catalogued rows, plus two security constants.** `privacy.deletion_restore_window_days = 28` (the one number the documents state), `privacy.export_download_ttl_hours = 72`, `privacy.export_cooldown_hours = 24`, `privacy.erasure_sweep_cron = '0 3 * * *'` in `privacy.erasure_sweep_timezone = 'UTC'`, `privacy.erasure_batch_size = 100`. Ten recovery codes and the RFC 6238 parameters (SHA-1, 6 digits, 30s, ±1 step) are **constants**: they are what every authenticator app implements, both ends must agree exactly, and changing one breaks every enrolled device at once. | `privacy.*` + ADR-019 |
| 26 | **Off everywhere, region by region, and the decision is on every row.** `privacy.location_history_lawful_basis = false`, region-scoped. It fails closed for an unknown country, an absent row and an unreachable config store alike, and `user_audit_trail.lawful_basis` is written whether it is true or false — so "we did not record where you were" is a fact rather than a gap. **Still open:** which jurisdictions get a `true` row, which is a legal decision. | `privacy.location_history_lawful_basis` + ADR-019 |

| 27 | **Both states are drawn, and `closesAt` tells them apart.** A grace clock still running says "play is paused for up to `rps.outage_grace_minutes`"; a null one says "the cost is split fifty-fifty". One field rather than a second boolean, because two ways of saying the same thing can disagree. | `rps.outage_grace_minutes` + ADR-012 §5 |
| 28 | **Nothing new appears in-app at T-10 or T-1.** `CountdownRing` turns danger inside the last tenth of the window regardless, and `RpsHud` renders the configured offsets as a static strip so a player can see what is coming. The reminders themselves are notifications (P60). | `rps.reminders` + ADR-012 §5 |
| 29 | **A cancelled match decides nothing and returns the event to its organizer.** The least destructive reading, and the one the design's own "Settle another way" button implies. **Still open:** the event-side behaviour, which P44 owns. | `rps.double_no_pick` + ADR-012 §5 |

| 44–47 | **Raised by P17 and unanswered.** The label vocabulary, the popular-photo ranking weights, whether profile media is ever public, and the default moderation posture. | ADR-024 |
| 48 | **The same unified profile.** `/me/profile` serves every `userType` and `PROF-1` says "unified"; a rep-only field would need an audience column `profile_fields` does not have, which is a schema change somebody should make on purpose. | `profiles` + ADR-025 |
| 49 | **No badge is automatic yet.** P18 builds §16's "approve/revoke" half; `BADGES[].awardedBy` records which later prompt owns each one (`earned` → P22, `plan` → P26, `verification` → P70). **Still open:** every threshold. | `BADGES` (`packages/contracts/src/badges.ts`) + ADR-025 |
| 50 | **No refresh, and nothing to revoke.** The artists are read once and both Spotify tokens are discarded, so there is no credential to keep current or withdraw; re-connecting is the refresh. **Still open:** whether the list should stay current on its own. | `spotify.integration` + ADR-025 |
| 51 | **Signed-in accounts only.** The profile carries dating answers and no document says a logged-out visitor may read one, so the irreversible direction is not shipped. Opening it is one decorator away. | `GET /profiles/:userId` + ADR-025 |
| 52 | **Three audiences, not four.** `ViewerRelation` is exactly what `profile_field_values.visibility` can express; the four-way DM control is a *setting* this module stores and `modules/social` (P24) enforces. | `VIEWER_RELATIONS`, `DM_CONTROLS` + ADR-025 |
| 53 | **Empty, and that is the answer rather than the absence of one.** `business.highlight_keys` defaults to `[]`: the feature is live and nothing is selectable until an administrator defines the vocabulary. On a fresh platform the only legal write is the empty list. **Still open:** the vocabulary and its scope. | `business.highlight_keys` + ADR-026 |
| 54 | **Thresholds now, inputs at P24.** `business.response_quality` holds a reply rate and a median reply time; the business inbox that measures them is P24. Absent inputs mean an absent badge. **Still open:** whether "AI scoring" means something other than these two numbers. | `business.response_quality` + ADR-026 |
| 55 | **Four numbers, name conjoined with proximity, phone decisive.** `{nameSimilarity: 0.85, distanceM: 150, autoRejectScore: 0.9, reviewScore: 0.6}`; a shared phone scores 1 and refuses outright; a name-only match reaches review and never an automatic refusal. | `business.duplicate_thresholds` + ADR-026 |
| 56 | **The administrator decides, and overrides what the business asked for.** `preferredOutcome` on the submission, `outcome` on the decision. A new listing permanently closes the old one rather than removing it. **Still open:** the grounds for the call. | `business_submissions.outcome`; `SubmissionDecision` + ADR-026 |
| 57 | **No change: only the Account family is transactional.** `business.submission_verify` obeys the recipient’s preference like every other business template; a suppressed or opted-out send is a `notification_log` row and the resend endpoint is the recovery. | `NOTIFICATION_TEMPLATES` + ADR-016, ADR-026 |
| 58 | **A Like is recorded as an event, and `product_stats.likes` counts events.** Feature map §6 says "Like CRUD", which implies a like can be taken back; PDD §7 step 4 describes card actions as writes to an append-only log. P20 ships the log. **Still open:** whether a like is a toggle — if so, the durable "has this person liked this" is a P22 collection and the counter becomes a distinct-user count. | `product_action_log`; `POST /products/:id/actions` + ADR-027 |
| 59 | **Four working defaults, because the documents name the limits and no numbers.** `product.max_per_business` 500 (plan-scoped), `product.max_tags` 20, `product.name_max_length` 200, `product.description_max_length` 4000, and `product.likes_per_user_per_day` 500 as an anti-spam ceiling. Feature map §6 and §7 say "limits" five times and give no value. **Still open:** every one of the five numbers. | `product.*` in `config-keys.ts` + ADR-027 |
| 60 | **https-only, and an empty block-list.** `product.url_policy` refuses any scheme but `https` — a security decision — and blocks no host at all, because which hosts are unwelcome is an editorial decision no document has made. The gate is real; the list is an administrator's. **Still open:** the vocabulary, and whether a *listing's* `website` should pass the same rule. | `product.url_policy`; `isProductUrlAllowed` + ADR-027 |
| 61 | **`product_action_log` has no TTL.** The `user_audit_trail` argument: no design document states a retention period for engagement history, and `HOME-6`'s "over time" charts are the reason to keep it. Erasure deletes a person's rows through `product_actions_by_user`, which is the retention rule that *is* documented. **Still open:** a platform retention period, which would need one on both tables. | `product-action-log.ts` + ADR-027, and question 16 |
| 62 | **P20 counts ratings; P22 averages them.** `product_stats.rates` is how many times somebody rated a product, which is what `HOME-6` asks for. The average a card renders is a review aggregate and belongs to `REV-1`, which owns the "hidden below threshold" rule — two averages computed in two places would eventually disagree in public. | `ProductStats`; `PRODUCT_STAT_FIELDS` + ADR-027 |
| 63 | **The fourteen named business filters are the taxonomy's, not fourteen fields.** Feature map §5 lists Wi-Fi, parking, dog-friendly, outdoor seating, happy hour, accessibility, reservation, waitlist, RAQ, delivery and takeout; `TAX-3` deliberately seeds attribute *groups* and no attributes, so none of them exists yet. P21 ships the mechanism — any attribute with a `filterMapping` is filterable the moment it is catalogued — rather than the copy. **Still open:** who writes the fourteen, and whether reservation/waitlist/RAQ/delivery/takeout become attributes or capabilities when P80 and P81 build them. | `AttributeFilterMapping`; `buildAttributeValues` + ADR-028 |
| 64 | **Four time-of-day bands, at the conventional civil boundaries.** `search.time_of_day_bands` ships `morning 05:00–12:00`, `afternoon 12:00–17:00`, `evening 17:00–21:00`, `night 21:00–05:00`, region-scoped and wrapping past midnight. Feature map §5 names the filter and no boundaries. **Still open:** all four numbers, and whether the bands differ by market in practice. | `search.time_of_day_bands`; `timeOfDayRanges` + ADR-028 |
| 65 | **A synonym change needs a reindex; a typo-tolerance change does not.** Fuzziness is a query parameter and is live on the next search; a `synonym_graph` is index settings, so an existing index keeps the analyzer it was created with. The asymmetry is the analyzer's rather than a shortcut, and `/admin/search/reindex` is the answer. **Still open:** whether staging and production want the rebuild automated on a synonym write, which would make one editorial edit a cluster-wide operation. | `search.synonyms`; `buildAnalysis` + ADR-028 |
| 66 | **`GET /products/search` stays on Postgres, against P20's expectation.** The Theme picker is a form control: a business adds a product and looks for it seconds later, and read-your-writes is not something an index fed by an at-least-once bus can promise. `SRCH-1`'s product search is `GET /search?types=product`. **Still open:** nothing, unless the picker grows discovery behaviour — ranking, geo, sponsorship — at which point it is the same query and should move. | `ProductSearchQuerySchema` + ADR-027, ADR-028 |
| 67 | **Search analytics carry no account id, in either store.** Feature map §5 asks "what are people searching for", which is a population question; attributing a query to an account turns it into a browsing history subject to `AUTH-6` erasure, and `modules/analytics` has no eraser registered until P89. `analytics_events.user_id` exists and P21 writes `null`. **Still open:** whether per-person search history is wanted at all, and if so under which lawful basis. | `search_query_stats`; `AnalyticsEventsService` + ADR-028, and question 16 |
| 68 | **`analytics_events` has no TTL.** The `user_audit_trail` and `product_action_log` argument, for the third time: the P89 prompt writes "analytics_events (TTL)" without a period and no other document states one. P89 sets it alongside the retention decision it is making anyway. **Still open:** the period, and whether it differs by `event_type`. | `analytics-events.ts` + ADR-028, and questions 16 and 61 |
| 69 | **A suspended listing's products leave the index on the next rebuild, not on the suspension.** `ProductSearchContributor` refuses a product whose business is not `published`, but suspending a listing changes no product row and fires no `product.updated` — so the products stay indexed until a reindex or an unrelated product edit. The listing itself disappears immediately. **Still open:** whether `business.updated` should fan out to the listing's products, which is an unbounded write on a CDC path. | `product-search.contributor.ts` + ADR-028 |
| 70 | **Three, and the count is shown either way.** Feature map §16 asks for a "minimum-threshold before display" and names no number. `review.min_reviews_for_display` defaults to 3 — the smallest count at which one outlier does not decide the average — and below it a card shows the honest review *count* with no star, because "no reviews yet" and "two reviews, not enough to average" are different things a reader can act on. **Still open:** the number. | `review.min_reviews_for_display`; `visibleAggregate()` + ADR-029 |
| 71 | **Always, for both.** `review.edit_window_hours` and `review.reply_edit_window_hours` default to null. No document states a window, and the irreversible direction is the one that locks somebody out of correcting what they wrote about a named business. An operator who wants a window writes one number. **Still open:** whether either market needs one. | `review.edit_window_hours`, `review.reply_edit_window_hours` + ADR-029 |
| 72 | **Yes, and one reply and one private note.** `review.helpful_vote_withdrawable` is true — feature map §38 gives the Super Admin "vote rules" and states none, and a vote that cannot be taken back is a misclick nobody can undo. `review.replies_per_review` is 2, because §16 describes a reply as the owner's response, singular. **Still open:** both. | `review.helpful_vote_withdrawable`, `review.replies_per_review` + ADR-029 |
| 73 | **Eight working defaults, and feature map §18 states not one number.** Its Super Admin column is "Limits, naming rules, privacy, sharing, collaboration limits, moderation": `collection.max_per_user` 200 and `max_items` 1,000 (both plan-scoped), `max_collaborators` 20, `name_max_length` 100, `note_max_length` 1,000, `default_visibility` **private** (a saved-places list that is public the moment it is created is the surprise a privacy default exists to prevent), and `sharing_enabled`/`follow_enabled` true and region-scoped. **Still open:** every one of them. | `collection.*` in `config-keys.ts` + ADR-029 |
| 74 | **Nobody is told about a new review yet, and that is recorded rather than hidden.** `ContentSubjectRegistry` answers *whether* a principal may act as an entity's owner and cannot enumerate who they are — asking it to would mean `modules/content` holding every module's team model. So `reviews_content.new_review` fires with **no recipients**, which `NotificationsService` records as a refusal with a reason rather than dropping silently. P44 builds the business inbox and owns the fan-out. **Still open:** whether a listing's whole team is told, or only a named contact. | `ReviewService.ownerRecipients` + ADR-029 |
| 75 | **`user.registered` is a new event name no design document writes down.** TASK-022's acceptance criterion is that the two default collections exist *on registration*, and `modules/content` may not read `users` while `modules/identity` may not know collections exist — so an event is the only mechanism CLAUDE.md leaves. It carries `userType`, country and the door the account came in by, and no PII. Creating the rows lazily on first read *alone* was rejected: an account that never opens the tab would never have them, and `COL-2` gifts from a shared Wishlist. **Still open:** nothing, unless another module wants a different payload. | `DOMAIN_EVENT_NAMES`; `IdentityEvents` + ADR-029 |
| 76 | **Three collection visibilities, not two, and an unlisted one is reachable only by its link.** Feature map §18's `public/private, share, follow` is two things that are not the same: a link that only works for a public collection is a URL, and a collection discoverable the moment it is shareable is a privacy surprise. `unlisted` sits between them. The slug is 128 random bits rather than anything derivable, revoking nulls it, and re-sharing mints a new one — so revocation is real. **Still open:** whether the product wants the middle rung at all. | `COLLECTION_VISIBILITIES`; `isShareable`/`isListed` + ADR-029 |
| 77 | **A place-scoped editorial slot goes with its place, unlike every other `location_id` in the schema.** `businesses.location_id` and `search_featured_slots.location_id` are `ON DELETE SET NULL`; this one is `CASCADE`. Nulling it on a `city` slot violates the check that a city slot names a city, and PostgreSQL then refuses the *location's* own deletion — an editorial pin blocking a geography edit, found by the integration suite. Cascading is also better on its own terms: widening a city pick to the whole platform is a promotion nobody chose. **Still open:** nothing. | `collection_editorial_slots_location_fkey` + ADR-029 |
| 78 | **`review.created` fires on the first review only, so an edited rating reaches the index later than a new one.** Its consumers are the owner's notification and the search document; a second "somebody reviewed you" for a review already seen would be noise, and making every edit a document rewrite would put an unbounded fan-out on a CDC path that must stay small. An edited average reaches the index on the next write to that entity or the next reindex. **Still open:** whether a rating change large enough to move a displayed average deserves its own event. | `ReviewEvents.created`; `SearchCdcConsumer.onReviewCreated` + ADR-029 |
| 79 | **`feed.masonry_weights` has a default, and it is the one key of its kind that does.** `ranking.weights`, `recommendation.weights` and `ads.weights` are all in `CONFIG_KEYS_WITHOUT_DEFAULT` because no document states a number. This one ships `{featured: 1, freshness: 0, proximity: 0, imageQuality: 0, engagement: 0}` — because `HOME-1` *does* state the shipped ordering in full (“ordered featured → random across businesses”), and with only the featured term weighted that is exactly what the formula produces. The four zeros are the rest of the argument: any non-zero value would be the invention the rule refuses. Agreed with the user before implementation. **Still open:** what the other four should be once somebody decides — one config write each. | `feed.masonry_weights` + ADR-030 §2 |
| 80 | **Candidate generation is recency and featured; ranking is the formula.** A pool has to be bounded — `modules/feed` ranks it in memory and caches the sequence — and “the newest N, featured first” is the one ordering that needs no weights to compute, so retrieval cannot smuggle a ranking decision into itself. The consequence is stated rather than hidden: an old product with enormous engagement does not enter a pool already full of newer ones, whatever `w_engagement` says. Irrelevant while a region's catalogue is smaller than `feed.max_ranked_items` (1 000), which is every region for a long time. **Still open:** what candidate generation becomes when a region outgrows that — most likely `product_index`, where geo and recency are already indexed. | `ProductFeedPort.candidates` + ADR-030 §6 |
| 81 | **An unconverted `event_drafts` row has no lifetime.** No document states how long a half-finished pre-fill lives and no `event.draft_*` key exists, so P23 invents neither. The table is bounded by *intent* rather than by traffic instead: a partial unique index on `(created_by, from_product_id, type) WHERE converted_event_id IS NULL` makes a repeated tap one row, so a double-tap, a retry and an impatient reload cost nothing. **Still open:** a retention period, which P43 sets alongside the event lifecycle it is building anyway. | `event_drafts_open_unique` + ADR-030 §7, and questions 16, 61, 68 |
| 82 | **The masonry's proximity anchor is a place, not a person: coordinates rounded to one decimal degree, about eleven kilometres.** No document says at what granularity the feed is personalised. An exact anchor would make every reader's ordering unique — no cache, a full rank per request, and a cursor that stops resolving when somebody walks down the street — so the rounded value is both the anchor *and* the cache key, which is what stops an ordering being served under an anchor that did not produce it. **Still open:** the granularity. Eleven kilometres suits a metropolitan `feed.proximity_radius_km` of 50 and is wrong for a dense city if that radius is ever tightened. | `ANCHOR_PRECISION` (`masonry.service.ts`) + ADR-030 §5 |
| 83 | **A masonry rule change takes effect within `feed.order_cache_seconds`, and the console says so rather than sweeping.** Cached orderings are keyed by region, anchor, category and seed, so invalidating them precisely would mean a `SCAN` over a keyspace shared with sessions, quotas and four other caches — the operation that takes a production Redis down. `/admin/feed/rules` answers `takesEffectWithinSeconds` instead. **Still open:** whether an operator changing a weight expects it to be instant, which would need a per-region generation counter in the cache key rather than a sweep. | `FeedOrderCache`; `takesEffectWithinSeconds` + ADR-030 §10 |
| 84 | **A consumer DM and a friend request produce no notification at all.** Feature map §32's six trigger families are the closed vocabulary `NOTIFICATION_CATEGORIES` is derived from, and not one of them covers "somebody messaged you" outside dating or a business inbox — so P24 fires `business.message` (catalogued by P09, copy still pending) and nothing else. Inventing a template key or a seventh family would be shipping a product decision as code. The `/ws/notifications` push, the `/ws/chat` per-account room and the unread count carry the feature meanwhile. **Still open:** whether §32 gains a `social` family, or whether these belong under `reviews_content` as `collection_invite` does. | `NOTIFICATION_CATEGORIES`; `MessageService.notifyBusinessInbox` + ADR-031 |
| 85 | **Messages are kept for ever until an administrator says otherwise, and retention is per *conversation*.** Feature map §19 and §24 both list "retention" as a Super Admin control and neither states a period, so `messaging.retention_days` is in `CONFIG_KEYS_WITHOUT_DEFAULT` and the nightly sweep logs once and returns. When a period is set, the unit of deletion is a whole conversation that has gone quiet — every month-partition of it — because Cassandra deletes cheaply only by partition and a tombstone per message would turn a retention run into a compaction problem. An active thread therefore keeps its whole history and a dormant one loses all of it. **Still open:** the period, and whether per-message expiry is wanted instead. | `messaging.retention_days`; `MessageRetentionProcessor` + ADR-031 §11 |
| 86 | **The retention sweep reads its period at *global* scope, although the key is region-scoped.** A market with a stricter law can set a shorter period and `ConfigStore` will resolve it for a request that carries a country — but a sweep walks every conversation and has no region, and no document says a conversation carries a jurisdiction. The global value is the floor an operator sets. **Still open:** where a conversation's jurisdiction comes from — the participants' countries, the business's, or the region it was opened in — which P25's compliance surface has to answer anyway. | `messaging.retention_days` (scope `region`); `MessageRetentionProcessor.handle` + ADR-031 §11 |
| 87 | **No follower ceiling and no friendship ceiling are stated anywhere**, so `social.friends_max` (5 000), `social.friend_requests_pending_max` (500) and `social.follow_limits` (7 500 people / 5 000 collections / 5 000 businesses) are ADR-014 working defaults. Two of the three are **plan**-scoped, which is what lets a tier differ without a `FeatureKey` — feature map §29 sells no follow capability. A target type absent from the limits row is **unlimited** rather than zero, so a type added later is not silently unfollowable. **Still open:** every number. | `social.friends_max`, `social.follow_limits` + ADR-031 §1 |
| 88 | **`modules/social` cannot check that an account exists, and does not pretend to.** Following or befriending resolves a block and nothing else, because `identity`'s entire exported surface is one `authenticate()` for the guard and this module may not read `users`. A follow of an id that was never real is a row nobody reads and a follower count of one on nothing; the erasure path removes rows pointing at accounts that go away. **Still open:** whether `identity` should export an existence check, which `social`, `group` (P42) and `event` (P43) would all use. | `UserFollowTargetContributor`; `FollowTargetRegistry` + ADR-031 §3 |
| 89 | **Four report tables outlive the unified case model, on purpose.** `user_reports` (P24), `media_reports` (P17), `review_reports` and `collection_reports` (P22) each stay where their own module put them; `POST /reports` is the intake every new surface uses and is the one that opens a `cases` row. Converging them would be a data migration across four modules on the commit that introduces the case model, and those modules would then be reading a table in `trust` — the rule CLAUDE.md forbids. The older rows remain historical evidence a moderator can be shown. **Still open:** whether the four affordances are re-pointed at `POST /reports` (and their tables backfilled and dropped) or kept as module-local intakes that publish into it. | `reports`; `CreateTrustTables1789001800000` + ADR-032 §1 |
| 90 | **A report about an id that does not exist opens a case anyway.** `modules/trust` cannot check that an entity exists — it may not read `businesses`, `media`, `reviews` or `users` — and a registry asking each owning module to confirm an id would be a sixth registry whose only effect is to let a reporter distinguish "that id is real" from "that id is not", which is an enumeration oracle pointed at private content. A case about an unresolvable id is one a moderator dismisses in a click. **Still open:** whether P32's console resolves the entity for display through `ContentSubjectRegistry`, which would answer the display half without answering the existence half to a reporter. | `ReportService.file` + ADR-032 §6 |
| 91 | **Trust & Safety cannot revoke a badge, cancel an event, freeze payments or refund attendees.** `ENFORCEMENT_PERMISSION` maps each of feature map §31's thirteen actions onto a permission that already exists in the §38 catalogue, so no role gains a power it did not have — and those four are Community Manager's (`permission.badge.manage`, `permission.community.manage`) and Finance/Billing's (`permission.finance.manage`, `permission.refund.issue`). §38 also describes Trust & Safety as owning "the whole enforcement ladder", so the two readings of §38 disagree. The console composes permissions rather than overriding them and names the missing one in the refusal, so the hand-off is visible rather than discovered. **Still open:** whether Trust & Safety gains those four, or whether the ladder is genuinely shared. | `ENFORCEMENT_PERMISSION` (`packages/contracts/src/trust.ts`) + ADR-032 §5 |
| 92 | **Only the account a case is about may appeal it, so a case about a photo has no appellant.** `AppealService.request` refuses any case whose `entity_type` is not `user`, because "who owns this reported item" is `ContentSubjectRegistry`'s question and the console that would ask it is P32's. A reporter deliberately cannot appeal a dismissal: they were not sanctioned, and letting them would make the appeals queue a second reporting queue. **Still open:** whether an owner-appeal path opens for content once the registry can name an owner. | `AppealService.mustBeSubject` + ADR-032 §7 |
| 93 | **A moderation case survives the erasure of the account it is about; only the reporter pointer is nulled.** A case is the platform's record of a decision it made, usually because of harm to somebody else, and deleting it would make "delete my account" a way to erase a ban and come back clean. The lawful basis taken is legitimate interest in enforcing the platform's terms. **Still open:** confirmation by counsel, and whether a retention period applies to a closed case — `privacy.*` has no key for one. | `TrustDataRightsContributor` + ADR-032 §10 |
| 94 | **Six case states and six appeal states, and no document names either vocabulary.** PDD §5.2 gives `status` and `appeal_status` as columns with no values; feature map §31 gives the verbs ("routing, escalation, tiered review, appeals"). The sets shipped are the smallest in which every verb has a state to be in, expressed as total transition tables so every allowed and forbidden pair is enumerable. **Still open:** every value, and in particular whether `reopened` earns its distinction from `open`. | `CASE_STATUSES`, `APPEAL_STATUSES` + ADR-032 §7 |
| 95 | **Nothing escalates itself and no restriction expires on its own.** `trust.auto_escalate_report_count` and `trust.restriction_default_days` both default to `null`, in the same direction and for two different reasons: a number in the first would let a brigade of reporters move a case up the ladder, which is the failure co-ordinated reporting exploits; a number in the second would mean an enforcement decision ended because nobody typed one. An administrator who wants either writes it. **Still open:** both numbers, and whether `trust.routing_rules[].minReports` is the better home for the first. | `trust.auto_escalate_report_count`, `trust.restriction_default_days` + ADR-032 §11 |
| 96 | **`trust.appeal_window_days` is 30 and region-scoped; `trust.report_rate_per_day` is 20 and global.** Feature map §38's central-settings row names "moderation thresholds" and nothing else about cases, so both are ADR-032 working defaults. Thirty days is the same order as `privacy.deletion_restore_window_days` (28) for the same reason — somebody away for a fortnight can still object — and is region-scoped because local law says how long an appeal takes. Twenty reports a day is set where a person acting in good faith will not meet it and a script will. **Still open:** both numbers, and whether a jurisdiction sets the appeal window by statute. | `trust.appeal_window_days`, `trust.report_rate_per_day` + ADR-032 §11 |
| 97 | **`commerce` never writes `user_subscriptions`, and keeps its own row beside it.** The P26 prompt says the Stripe webhooks "update `user_subscriptions`"; that table belongs to `modules/entitlement`, so the verb crosses a port (`SUBSCRIPTION_WRITER`) and the row stays there. `billing_subscriptions` holds what the projection has no column for — Stripe ids, a cancellation reason, a dunning counter, a snooze window, a coupon binding — because growing that table six columns it never reads would put two modules' concerns in one row. Every change writes commerce first and projects second, so a failure between them costs a stale entitlement cache rather than an entitlement nothing can explain. **Still open:** whether the two ever converge, which only matters if a second provider (P78's app stores) turns out to need a different shape. | `SUBSCRIPTION_WRITER`, `PLAN_PRICING` (`modules/entitlement/subscriptions`) + ADR-033 §6 |
| 98 | **Stripe sends no receipts, because the Stripe customer carries no address.** `modules/commerce` may not read `users` (CLAUDE.md), so `ensureCustomer` sends the account id as metadata and nothing else — no email, no name. The consequence is a behaviour change rather than an omission: JEIGER sends its own receipts through `NotificationsService`, which honours the suppression list and the account's category preference, and Stripe's hosted receipt is never raised. **Still open:** whether a Stripe-hosted receipt is wanted, which would need `identity` to export an address and would put a second sender in front of the same person. | `BillingService.ensureCustomer`; `account.renewal` + ADR-033 §6 |
| 99 | **Connect onboarding answers 503 on a fresh database, on purpose.** `billing.connect_countries` and `billing.connect_currencies` are in `CONFIG_KEYS_WITHOUT_DEFAULT`: which markets JEIGER may open a payout account in is a licensing question per jurisdiction and a currency it settles in is one it holds a balance in, and an empty array would read as "everywhere" to the resolver. The service distinguishes "no list has been set" from "your country is not on it". **Still open:** both lists. | `billing.connect_countries`, `billing.connect_currencies` + ADR-033 §10 |
| 100 | **Four billing rules have ADR-033 working defaults and no document names any of them.** `billing.dunning_schedule_hours` = `[24, 72, 168]` with `billing.dunning_max_attempts` = 3 (two keys, because the useful schedules are not evenly spaced and because `0` must mean "leave recovery to Stripe"); `billing.proration_behavior` = `create_prorations` (the middle of three, since `none` gives an upgrade away free and `always_invoice` is a surprise card charge); `billing.snooze_max_days` = 90 (an unbounded pause is a free plan with extra steps); `billing.refund_window_days` = 14, which is the one number downstream of something real — the EU distance-selling cooling-off period — and bounds only the self-service path. **Still open:** all four. | `billing.*` (`packages/contracts/src/config-keys.ts`) + ADR-033 §8 |
| 101 | **Two closed vocabularies nothing in the documents enumerates.** `PLAN-3` names "cancellation **reasons**" and feature map §29 says "cancellation & reasons"; neither lists one, so `SUBSCRIPTION_CANCEL_REASONS` is the six a churn survey actually distinguishes plus `other`, which is required to carry a comment or it records nothing. `MON-5` wants revenue "by … surface" and feature map §39 wants "attribution (originating surface)"; neither lists one, so `COMMERCE_SURFACES` is the smallest set in which every place a user can start spending has a name. **Still open:** both lists. A wrong reason list produces a year of unusable churn data. | `SUBSCRIPTION_CANCEL_REASONS`, `COMMERCE_SURFACES` (`packages/contracts/src/commerce.ts`) + ADR-033 |
| 102 | **JEIGER archives Stripe's invoice rather than rendering its own.** An invoice's layout, numbering, tax wording and retention are decided by the jurisdiction it is issued in; Stripe produces one, numbers it and keeps it compliant, and it is the document the cardholder's statement reconciles against. A second document with JEIGER's own layout would be two records of one transaction that can disagree. A worker fetches the hosted PDF into the private bucket and the console serves a signed URL, kept for `billing.invoice_pdf_retention_days` = 2 555 (seven years, the common statutory floor). **Still open:** the period, and whether a platform that later bills outside Stripe needs its own renderer after all. | `billing.invoice_pdf_retention_days`; `InvoicePdfProcessor` + ADR-033 §12 |
| 103 | **A ledger row and an invoice survive an erasure, detached rather than deleted.** `modules/commerce` is the first data-rights contributor in this platform that *retains*: `transactions.payer_id`/`payee_id` and `invoices.user_id` are nulled, and the money stays countable. The lawful basis taken is a legal obligation to keep financial and tax records, which survives a withdrawal of consent — and deleting them would make "delete my account" a way to erase a chargeback history, the same argument `TrustDataRightsContributor` makes about a case. The Stripe customer *is* deleted, so the erasure reaches the processor. **Still open:** confirmation by counsel, and the retention period — `privacy.*` has no key for a financial one. | `CommerceDataRightsContributor` + ADR-033 §5 |
| 104 | **A refund carries no fee of its own, and the original charge keeps the one it had.** Whether the platform retains its commission when a charge is refunded is a commercial decision nothing in the documents answers; recording zero on the reversal and leaving the parent's `fee_amount` standing is the neutral reading, and the finance console shows both numbers so neither is hidden. **Still open:** whether a refund should reverse the fee proportionally — which is what most marketplaces do and what a merchant will expect. | `LedgerService.recordReversal` + ADR-033 §5 |
| 105 | **Fraud alerts are a read model over `webhook_events`, not a table and not a case.** Feature map §28 lists "fraud alerts" beside fifteen other finance-console columns and says nothing about working them. The Radar payloads are already stored and already signature-verified, so a thirteenth table whose every row is a copy of one would be a second thing to keep in step. **Still open:** whether an alert has to be assigned and resolved — in which case it becomes a `cases` row in `modules/trust` rather than a row here. | `WebhookLogStore.fraudAlerts`; `FRAUD_ALERT_EVENT_PREFIXES` + ADR-033 §14 |
| 106 | **The Stripe test keys `docs/IMPLEMENTATION_PLAN.md` §5 lists as a P26 prerequisite were not supplied, so the acceptance criterion is met against a fake gateway.** `STRIPE_GATEWAY` is a port and `FakeStripeGateway` models Stripe's behaviour; everything else in the chain is real, including the signature verification, which is deliberately **not** behind the port because a fake that verified a signature would prove nothing about the thing most worth proving. `commerce-stripe-live.integration.test.ts` runs six assertions against the real test API and skips itself until `STRIPE_SECRET_KEY` is a real `sk_test_` key. **Still open:** the keys. | `FakeStripeGateway`; `commerce-stripe-live.integration.test.ts` + ADR-033 §11 |
| 107 | **What an AI call costs is not a `transactions` row and `MON-5` does not see it.** `transactions` records a movement between a payer and a payee; a model provider's invoice is a platform operating cost, like a server. It lives in `ai_usage_daily.cost_micros` in **micro-units** of currency, because token prices are fractions of a cent and minor units cannot represent one call. **Still open:** whether `MON-5`'s revenue read models should ever net AI cost against revenue — which would need a cost-of-goods concept the finance console does not have. | `ai_usage_daily.cost_micros`, `costMicrosFor` + ADR-034 §7 |
| 108 | **The AI call log holds metadata and never the prompt or the response.** Feature map §33 asks for "usage/cost/errors/logs" and says nothing about what a log contains; storing the text would turn an operations log into a searchable archive of everything users typed into every feature that ever uses the module. A record carries the prompt key and version, model, provider, token counts, cost, latency, outcome and the *count* of PII redactions. **Confirmed with the user.** **Still open:** whether a short-retention debug capture is wanted for a named prompt during an incident, which would need its own switch and its own expiry. | `UsageService`; `AiLogRowResponse` + ADR-034 §9 |
| 109 | **`ai.providers`, `ai.models` and `ai.model_pricing` ship with no default, and `ai.enabled` ships `true`.** Which vendor, which model and what it costs are purchasing decisions, so an empty deployment refuses every call at `no_provider` or `unknown_prompt` — which is what makes a kill switch that defaults *on* safe rather than reckless, and is why it is exercised from the first day. **Still open:** all three values, and whether a market's data-residency rules constrain the provider choice per region (the key is global; `ConfigStore` could scope it). | `CONFIG_KEYS_WITHOUT_DEFAULT`; `ai.enabled` + ADR-034 §2 |
| 110 | **`ai_prompts.plan_required` is stored, shown in the console and never read by any code.** The P27 prompt's column list names it and CLAUDE.md forbids branching on plan names; both hold only if the column is an advisory label and the enforceable gate is `feature_key` → `can()`. **Still open:** whether the column earns its place at all, or whether the console should derive the label from the entitlement matrix and drop it. | `ai_prompts.plan_required`; `AiPromptInputSchema` + ADR-034 §3 |
| 111 | **There is no fallback between AI providers, and no prompt is seeded.** Answering a Google call with OpenAI would send a prompt — and whatever user content it carries — to a vendor the deployment did not choose, which is a data-processing decision rather than a resilience feature; and `ai_prompts` ships empty because a prompt is copy, like notification templates. **Still open:** whether a *declared* fallback chain per capability is wanted once a product feature depends on availability, and who writes the first prompts. | `ProviderRegistry.resolve`; `CreateAiTables1789002000000` + ADR-034 §11 |
| 112 | **`AiEnginePort.run` blocks for up to `ai.timeout_ms` (60s) and has no queued variant.** A frontier model answering a long prompt takes tens of seconds, which makes it unsuitable for a synchronous HTTP handler without a shorter caller-side bound. A queue built now would fix the wrong answers about where the result goes and who is told, with no caller to be wrong about. **Still open:** the queued shape, owned by P84; and whether streaming is wanted, which the port has no vocabulary for. | `AiEnginePort`; `ai.timeout_ms` + ADR-034 §12 |
| 113 | **AI usage aggregates are summed in TypeScript rather than by `GROUP BY`, and mixed currencies are reported rather than converted.** `ai_usage_daily` is already an aggregate, so a month is thousands of rows; and a total across two currencies would be a number that means nothing, so a window says which currencies it holds and this module keeps no FX rate. **Still open:** the rollup table this needs if a deployment's volume outgrows it, and whether `MON-*` should own a platform FX rate that every console could share. | `UsageReportService`; `ai.usage_retention_days` + ADR-034 §7 |
| 114 | **`taint` is deferred and `server-only` is the boundary instead.** CLAUDE.md names `taint` for server-only data, but Next's flag "also enables the React `experimental` channel for the `app` directory" and its own docs say it is "not recommended for production" — which loses against CLAUDE.md's latest-stable prohibition. `lib/server/*` is marked `server-only` (a build error, not a review comment), and BFF return types cannot carry a token. **Confirmed with the user.** **Still open:** when the flag stabilises; `lib/server/taint.ts` holds every call site behind one boolean. | `lib/server/taint.ts`; `next.config.ts` + ADR-035 §1 |
| 115 | **The browser learns the CAPTCHA provider from `NEXT_PUBLIC_*`, not from `security.captcha_provider`.** A site key is public by definition and the widget must load before any request is made, but no API endpoint exposes the config row — so the two can drift, and a widget for the wrong provider produces a token the API refuses. **Confirmed with the user.** **Still open:** whether to add a public `GET /auth/config` returning the active provider, its site key and the enabled OAuth providers, which would make one source of truth. | `NEXT_PUBLIC_CAPTCHA_PROVIDER`; `components/auth/captcha-field.tsx` + ADR-035 |
| 116 | **Two message catalogues ship, English and Spanish, and the locale never appears in a URL.** Translated copy is content, like `notification_templates` — shipping eight machine-translated catalogues nobody has reviewed would be worse than shipping two. The locale is a cookie because an invitation token is bound to a path, and `/en/i/abc` and `/es/i/abc` would be two paths for one single-use token. **Still open:** which languages the platform actually needs, and who writes them. | `apps/web/messages/`; `src/i18n/locales.ts` + ADR-035 |
| 117 | **The JEIGER palette does not meet WCAG 2.1 AA, which CLAUDE.md requires.** Measured by axe in a real browser: the brand orange (`--color-ember-600`, `#d84a00`) gives **4.15:1** for the primary button's text and **3.98:1** for a body link, against a 4.5:1 threshold. jsdom cannot evaluate colour, so axe silently skips the rule in `packages/ui`'s own audit and P28 is the first thing to measure it. Darkening a brand colour is a design decision rather than an engineering one, so it is recorded rather than changed. **Still open:** the fix — one ramp step (`ember-700`) is the obvious candidate and is already the hover colour. | `e2e/a11y.spec.ts` (`test.fail`); `packages/config/src/tailwind-preset.ts` + ADR-035 |
| 118 | **The CSP ships Report-Only, and the nonce costs every static shell.** A nonce and a prerendered shell are mutually exclusive — the shell is built with no request — so every route is dynamically rendered and `"use cache"` caches data rather than pages. **Still open:** when to promote the policy to enforcing (one constant, `CSP_RESPONSE_HEADER`), and whether `experimental.sri` should buy the static shells back with hash-based CSP once it leaves experimental. | `lib/security/csp.ts`; `app/layout.tsx` (`instant = false`) + ADR-035 §5 |
| 119 | **There is no route-level `loading.tsx`, because Next 16.3.4 emits the loading boundary's chunk without a nonce.** Every page reported a `script-src-elem` violation until the file was removed — verified by removing it and watching the violation disappear. `<PageSkeleton>` inside a page's own `<Suspense>` is nonce-clean and keeps the capability. **Still open:** restoring the route-level boundary once Next nonces those tags. | `components/page-skeleton.tsx` + ADR-035 §5 |
| 120 | **`/api/csp-report` accepts unauthenticated reports and logs them, so anybody can flood the log.** That is inherent to the mechanism rather than to the implementation — browsers post these with no session — and is why the line is `info` rather than an alert. The body is bounded, the fields are a fixed set, each is truncated, and `script-sample` is deliberately ignored because it carries a fragment of the page's own script. **Still open:** whether to sample or rate-limit before the policy is enforced, and whether the reports should reach a dashboard rather than stdout. | `app/api/csp-report/route.ts` + ADR-035 |
| 121 | **The consumer map draws pins and no basemap, because nothing names a tile provider.** Feature map §4 puts "Geocoder/map provider config" under Super Admin and P15 catalogued `geo.geocoder_provider`, which ships **`none`** because a vendor with a credential is a deployment decision. Tiles are the same decision and have no key at all, so `SRCH-1`'s map is real — Web Mercator, pan, zoom, a latitude-corrected scale bar, "Search this area" writing `bounds` — over a graticule. The cost is context; the gain is no new dependency, no third-party origin in `img-src`, and no vendor learning where every visitor is looking. **Confirmed with the user.** **Still open:** whether a `geo.map_tile_url` key (an XYZ template, empty by default) should exist, and which provider a deployment uses. A raster layer slots in behind the pins with no other change. | `lib/map-projection.ts`; `components/search/search-map.tsx` + ADR-036 §2 |
| 122 | **`BIZ-5`'s five service buttons are keyed to taxonomy attributes whose keys no document fixes.** Request Quote, Book, Reserve, Join Waitlist and Order are gated on a listing declaring `raq`, `appointments`, `reservations`, `waitlist` and `delivery`. Feature map §5 enumerates the *filters* by those names and nothing states them as `TaxonomyKey`s. `TAX-3` seeds no attributes, so none renders today and each begins rendering the moment an administrator catalogues its attribute — with no deployment. **Still open:** the five keys. An administrator who catalogues one under a different name gets no button, and the fix is a rename rather than a code change. | `BUSINESS_ACTION_DEFINITIONS` (`packages/contracts/src/business-actions.ts`) + ADR-036 §3 |
| 123 | **A missing listing answers `200` with the not-found page, not `404`.** Under `cacheComponents` the response is committed before the dynamic part runs, so `notFound()` from the layout, the page or `generateMetadata` all arrive too late to set the status; `dynamic = 'force-dynamic'` is rejected by `cacheComponents` outright and `connection()` changes nothing. All five were measured. What ships is `noindex` in the head — twice, from the page and from `app/not-found.tsx` — which is what a crawler acts on, so a directory does not keep dead listings. **Still open:** the status code, which needs either a Next change or abandoning `cacheComponents`. `e2e/business.spec.ts` asserts the 200 so the day it changes the suite says so. | `app/(consumer)/biz/[slug]/page.tsx`; `e2e/business.spec.ts` + ADR-036 §4 |
| 124 | **Two reads have no batch endpoint, so a page of results is a request per row.** `SearchResultCard` carries `imageIds` and the only public read is `GET /media/:id`; `GET /collections/:id/items` carries entity *references* and each has to be resolved. Both go through `"use cache"` scopes that are anonymous by construction and both are concurrent, so the second visitor to a popular search pays nothing — but a batch read would be better than caching around its absence. **Still open:** whether `apps/api` should expose `GET /media?ids=…` and a collection read that resolves its entries, which is what `MediaCardsPort.cardsFor` already does internally for the masonry. | `lib/server/media.ts`; `components/collections/collection-entries.tsx` + ADR-036 |
| 125 | **A card's Like and Wishlist state is optimistic and local to the session, because nothing on the wire carries it.** `ProductStats` carries counts and `GET /collections/saved` answers only for one entity at a time, so a feed of twenty cards cannot ask "which of these have I liked" without twenty requests. Every card therefore starts "not liked", which is honest — it reflects this session — rather than wrong. **Still open:** whether `MasonryPage` should carry the viewer's own like and wishlist state per card, which is one join on a read that is already per-caller. | `components/feed/masonry-feed.tsx` + ADR-036 |
| 126 | **The logo slot on a listing header renders an initial, because nothing says a listing bought one.** Feature map §9 puts "logo (upgrade)" under a subscription and "subscription eligibility for logo" under Super Admin; `BusinessResponse` has no field for it and the gallery has no label that means "this is the logo". **Still open:** where a logo lives — a `media` label, a column, or an entitlement the listing read resolves — owned by P33, which is where the upgrade is sold. | `components/business/business-header.tsx` + ADR-036 |
| 127 | **Search suggestions are recent queries, trending topics and category matches, because `SRCH-2` has no endpoint.** Feature map §5 lists "search suggestions, trending searches" with the algorithms under Super Admin and separately "natural-language, voice & AI semantic search", which is `SRCH-2` and P83's. Inventing a suggestions endpoint here would be inventing a requirement, so the panel is built from what the platform can answer today: this browser's `localStorage` history (not a credential), `GET /taxonomy/topics/trending`, and the category list the page already loaded. **Still open:** the suggestion and trending algorithms, and whether recent searches should sync to the account. | `components/search/search-field.tsx` + ADR-036 |
| 128 | **A brand-new account has no profile, and no name on the one it does not have.** Registration writes `users.display_name` and creates no `profiles` row; the first write to `/me/profile` creates one, and the profile's own `display_name` is a **different column** that nothing copies the registration name into. So `GET /profiles/:id` and `/me/profile/preview` answer 404 until somebody edits their profile, and until they set a name there they appear as "Someone" in anybody's message list. Every screen renders that honestly — the preview says there is nothing to preview yet — rather than pretending. **Still open:** whether registration should create the row and seed the name from it, which is one insert in `RegistrationService` and a product decision about whether the two names are the same name. | `ProfileService.preview`; `profiles.display_name` + ADR-037 |
| 129 | **Nothing serves the address or number an account signs in with.** `AuthenticatedUser` carries `email` and `phone`, and the only route that answers it is the login response — there is no `GET /me` on the identity module, and the session cookies hold tokens rather than a copy. Calling `POST /auth/refresh` to find out would rotate the refresh token on every page view, and a token presented twice revokes the family: that is not a read, it is a way to sign somebody out. Both settings forms work without it. **Still open:** whether `identity` should expose `GET /me`, which every consumer surface after this one will want. | `components/settings/account-identifiers.tsx` + ADR-037 |
| 130 | **The web app receives typing indicators and never sends one.** The relay is receive-only because a second request cannot reach the socket the SSE request opened: a process-local map works on one replica and silently misses on another, and a socket per keystroke is a connection per debounce. An indicator that works sometimes is worse than none, because nothing says which you got. **Still open:** whether typing is wanted from web at all — feature map §19 does not list it among the chat extras — and if so, whether it belongs on a shared Redis channel rather than on a per-request socket. | `lib/server/chat-relay.ts` + ADR-037 §2 |
| 131 | **Enrolling a second factor or a passkey is not built, and the state is.** `/settings/security` shows whether TOTP is on, how many passkeys exist and what `auth.business_2fa` resolved to, and lets a device be signed out — feature map §1's "Session & device administration" row. What it does not do is walk somebody through a QR code or a `navigator.credentials` registration; the API routes for both exist and are unused. **Still open:** which prompt owns those two screens. `AUTH-4` is P28's on paper and P28 built the *login* half. | `app/(consumer)/settings/security/page.tsx`; `actions/security.actions.ts` + ADR-037 |
| 132 | **The three composite profile fields have no editor.** `prompts`, `photo_prompts` and `opening_moves` are a repeating pair of a catalogued prompt and a written response, capped at three each, and the form renders them as a line saying so. Building three pair-editors against catalogues that ship empty would have been three screens with nothing to choose from. **Still open:** the editor, and whether `photo_prompts` picks from the media library or uploads inline — the value is a `mediaId` either way. | `lib/profile-form.ts` (`kind: 'composite'`) + ADR-037 §4 |
| 133 | **The edge's geolocation header names are written in two places.** `geo.ip_headers` is a config row the API reads, and `apps/web`'s BFF has to know which inbound headers to forward *before* it can ask the API anything — reading the API's config to learn what to send the API would be circular. Both lists are Cloudflare's default set. **Still open:** whether the forwarded set should be an environment value on the web app, so a deployment behind a different edge changes one row and one variable rather than one row and a deploy. | `forwardedFrom` (`lib/server/bff.ts`); `geo.ip_headers` + ADR-037 |
| 134 | **A follow of a collection or a business shows its id, not its name.** `GET /follows` answers `{targetType, targetId, followedAt}` and the three types are owned by three modules; only the person rows resolve, through `GET /profiles/:id`. **Still open:** whether the follow read should resolve its targets, which is the same batch-read shape questions 124 and 128 describe and the third place it has come up. | `app/(consumer)/following/page.tsx` + ADR-037 |
| 135 | **The Super Admin console is English only, and carries no `next-intl`.** CLAUDE.md's "i18n per region" is a *consumer* requirement — feature map §35 puts Localization under the public surfaces — and a console whose copy is translated makes every audit screenshot ambiguous about what the operator actually saw. **Confirmed with the user.** **Still open:** whether a staff surface should ever be localised, and if so whether the audit log should record the locale a decision was taken in. | `apps/admin/next.config.ts`; `app/layout.tsx` + ADR-038 |
| 136 | **The §40 Users cohorts have no list, because no endpoint answers a segment query.** Consumers, Business Owners/Staff, Organizers, Plus/Premium, Elite/Recognitions, Verification and Suspended/Banned are each a criterion over a table the analytics module has not built. Each page states what the cohort *is* and names the task that will list it, rather than rendering an empty table that would read as "there is nobody in this group". **Still open:** whether the segments belong to `analytics` (TASK-089) as read models, or to the modules that own the rows as `@AdminOnly()` list routes. | `USER_COHORTS` (`lib/server/users.ts`) + ADR-038 |
| 137 | **The support dossier's panel data is rendered as JSON, because each panel's shape belongs to the module that registered it.** `SupportPanel.data` is `unknown` by design — the registry exists precisely so the console does not have to know nine table shapes — and a renderer per panel would be nine renderers that break whenever a module changes its shape, on the screen that most needs to keep working. **Still open:** whether the typed renderers arrive with their modules (TASK-032 for verification and subscription, TASK-070 for the identity queue) or whether `SupportPanel` should carry a display hint. | `components/support/dossier-panels.tsx` + ADR-038 |
| 138 | **Cron shows schedules and cannot show runs.** `cron.schedules` is a config row and ships empty by design — a schedule belongs to the job, and the jobs arrive with the workers that own them — but nothing writes a job-execution row, so there is no last run, no next run and no failure count. Inventing one would answer the exact question somebody opens the page to ask, wrongly. **Still open:** whether BullMQ's completed/failed sets should be exposed through an `@AdminOnly()` route, or whether this stays a Grafana question (TASK-040). | `app/(admin)/system/cron/page.tsx`; `cron.schedules` + ADR-038 |
| 139 | **The console's e2e fixtures turn `security.mfa_required_for_internal_roles` off for a run.** It defaults to **true**, so a freshly granted operator answers `setupRequired: true` and the console's fourth gate closes on them. Enrolling a real TOTP factor from a fixture would mean reproducing the `PiiCipher` HKDF derivation outside the API, which is the kind of thing a test must not reimplement. The gate that *is* the acceptance criterion — the permission-derived UI — has its own spec. **Still open:** whether a local-only helper route or a seeded operator with a known TOTP secret should exist, so the 2FA gate is covered in a browser too. | `e2e/support/fixtures.ts` + ADR-038 |
| 140 | **`admin_audit` has no `entity_type` catalogue, so the viewer's filter is a short hand-written list.** Each module names its own verbs and entity type as private constants — `CONFIG_AUDIT_ENTITY_TYPE`, `FLAG_AUDIT_ENTITY_TYPE`, `RBAC_AUDIT_ENTITY_TYPE` — which `apps/admin` cannot import, and a filter that sent the wrong string shows an empty log rather than an error. The unfiltered page still renders every type, because the reader knows none of the shapes. **Still open:** whether the entity types and actions should be catalogued in `packages/contracts` the way flag and config keys are. | `AUDIT_ENTITY_TYPES` (`lib/server/audit.ts`) + ADR-038 |
| 141 | **`ADMIN_IP_ALLOWLIST` reads `X-Forwarded-For`, which a client can write unless an ingress overwrites it.** That is why it narrows who may reach the surface and is never an authorisation — every route is gated again at the API. It also does not apply to `/api/*`, because `proxy.ts`'s matcher excludes them so a kubelet's liveness probe is not 404ed by an allow-list of office ranges. **Still open:** whether the ingress should be required to overwrite the header, and whether the pod CIDR belongs in the deployment's own allow-list documentation. | `lib/ip-allowlist.ts`; `src/proxy.ts` + ADR-038 |
| 142 | **A console page view costs several API calls, against a bucket sized for browsing.** The layout reads `/me/roles` and `/me/mfa` on every render and a screen reads two to five more; the default throttle bucket is 300 requests a minute **per address**, so a few operators behind one office IP share it. P31 deduplicated the two gate reads per request with React `cache()`, which halves the fixed cost. **Still open:** whether the console should hold a short server-side cache of the gate decision, and whether the throttler should key on the authenticated principal rather than the address for routes that require one. | `currentSession`, `mfaGate` (`lib/server/*`); `THROTTLE_BUCKETS.default` + ADR-038 |
| 143 | **`GET /me/mfa` was in the `auth` throttle bucket because its controller's writes are credential operations.** Twenty a minute is right for enrolling a TOTP secret and wrong for a status read a client makes before rendering a gated surface — the console hit 429 within a few page views and correctly failed closed, which looked like a broken 2FA gate. P31 added `@DefaultThrottle()` for exactly this shape and applied it to that one handler. **Still open:** whether any other read sits on a tightened controller for the same reason; nothing sweeps for it. | `DefaultThrottle` (`security/throttle-buckets.ts`); `MeMfaController.status` + ADR-038 |
| 144 | **`@jeiger/ui`'s base rules were unlayered, so no Tailwind utility could override them.** Unlayered CSS beats every cascade layer whatever the specificity, so `a { text-decoration: none }` silently won against `.underline` in `@layer utilities` — `hover:underline` on a link had never worked anywhere in this platform, and neither had a colour utility on an `<a>`. Found by axe reporting `link-in-text-block` on a link whose class list said `underline`. Now `@layer base`. **Still open:** whether any surface was relying on the old behaviour; `apps/web`'s own axe and CSP sweeps pass unchanged, which is the evidence available. | `packages/ui/src/styles/tokens.css` + ADR-038 |
| 145 | **The console's not-found page answers 200.** The same `cacheComponents` limitation `apps/web` measured on a missing listing (question 123): the response is committed before the dynamic part runs, so `notFound()` from the §40 catch-all arrives too late to set the status. What ships is `X-Robots-Tag: noindex` on every response, which a crawler acts on and which this surface needs anyway. `e2e/csp.spec.ts` asserts the 200, so the day it changes the suite says so. | `(admin)/[...section]/page.tsx`; `e2e/csp.spec.ts` + ADR-038 |

| 30 | **Derived, and only where the key's audience is exclusively `business`.** Each permission carries `gates: FeatureKey[]`, populated for the ten dashboard capabilities a named team member exercises (`ads.campaigns`, `masonry.featured.buy`, `portfolio`, `raq`, `reservations`, `kiosk`, `receptionist`, `menu_vision`, `licenses`, `highlights`) and empty everywhere else. `can()` step 5 allows any key no permission gates, and holding **any one** gating permission is enough. | `PERMISSIONS[].gates` (`packages/contracts/src/rbac.ts`) + ADR-020 |
| 31 | **`geo`, and the age fails closed until P18.** An age restriction is a pre-plan availability rule, which is what the client renders `geo` as — hide the control rather than offer an upgrade. `eligibility_rules` ships **empty**, a `deny` rule wins over an `allow` one, and a `deny` rule whose dimension the caller cannot answer still denies. | `eligibility_rules`; `GeoEligibilityRegistry` + ADR-020 |
| 32 | **Not a strict nesting.** Owner ⊇ Administrator ⊇ Manager, with Marketing, Customer Service, Restaurant Host and Analyst as specialists below Manager, and Billing Only as a subset of Owner alone. Billing separates Owner from Administrator, because §38 gives "Billing Only" its own rung. The Read-only Auditor is **derived** as every internal permission that changes nothing, so a mutating permission added later is already outside it. | `ROLES` (`packages/contracts/src/rbac.ts`) + ADR-020 |

| 33 | **Nothing is seeded.** Fourteen plan rows, zero `entitlements` rows: a cell is an administrator decision, like a `config` or `feature_flags` row and unlike `roles`. On a fresh database every gated capability denies with reason `plan`, which is the reversible direction and is asserted by a test. **Still open:** every cell, every allowance, every price. | `entitlements` (empty) + ADR-021 |
| 34 | **The cadence is per cell; the boundary is configured, not local.** A grant carries its own `daily \| weekly \| monthly` period. Boundaries are computed in `quota.reset_timezone = 'UTC'` and weeks begin on `quota.week_starts_on = 'monday'`, both region-scoped, so a market that wants local midnight or a Sunday week gets one without a deploy. | `quota.reset_timezone`, `quota.week_starts_on` + ADR-021 |
| 35 | **A column, and only two audiences have one.** `plans.is_default` with a partial unique index per audience; consumers get "Free", businesses get "Free page", **organizers get none** because the documents name none. An organizer with no subscription is entitled to nothing beyond the ungated. | `plans.is_default` + ADR-021 |

| 36 | **No vendor is integrated, and the default reads what the edge already knows.** `geo.ip_provider = 'header'` over a port with a `none` sibling; the five header names are `geo.ip_headers`, defaulting to Cloudflare's. Cloudflare's `XX` and `T1` are filtered, because "unknown wearing a two-letter code" is what must not look located. A request that cannot be placed resolves to nothing, which every restricted capability treats as a denial. | `geo.ip_provider`, `geo.ip_headers` + ADR-022 |
| 37 | **`none`, and it refuses rather than answering empty.** `geo.geocoder_provider = 'none'` mirroring `security.captcha_provider`; Google, Mapbox v6 and Nominatim adapters all ship. `GET /geo/geocode` is a 503 until an administrator picks one, and nothing else in the module degrades. Answers are cached for `geo.geocode_cache_ttl_seconds = 2592000` — an address is a fact, not a decision. | `geo.geocoder_provider`, `geo.geocode_cache_ttl_seconds` + ADR-022 |
| 38 | **Geodesic, region-scoped.** `geo.distance_algorithm = 'geodesic'` — the WGS-84 ellipsoid, PostGIS's own default; `spherical` trades ~0.3% accuracy for speed. The radius values reuse `search.default_radius_km` / `search.max_radius_km`, with a per-location exception in `locations.override_json`. | `geo.distance_algorithm` + ADR-022 |
| 39 | **GeoNames, CC BY 4.0**, with the attribution obligation recorded against the surfaces that must carry it. Countries, admin1, admin2 and `cities15000` are imported; `postcode` and `neighborhood` are not, and arrive by admin upload. The import is idempotent on `external_ref` and never overwrites `featured`, `supported` or `override_json`. | `geo.import_source_url`; `docs/geo/LOCATION_DATASET.md` + ADR-022 |
| 40 | **Ten group topics, and trending is a 7-day window with a floor of three and a cap of twenty.** Five config rows, so product changes any of them without a deploy. | `taxonomy.max_topics_per_group`, `taxonomy.trending_*` + ADR-023 |
| 41 | **Nothing is seeded.** Thirty `profile_fields`, eleven `attribute_groups` and nine catalogue *names* are code; every item in them is administrator content, like notification copy. Several of these lists are decisions a jurisdiction may constrain. **Still open:** every item. | `/admin/catalogs`, `/admin/profile-fields`, `/admin/attribute-groups` + ADR-023 |
| 42 | **Canada.** `region_rules_json` speaks ISO-3166-1 alpha-2 and so does every other regional rule in the platform; one administrator edit changes it if California was meant. | `profile_fields.region_rules_json` (`opening_moves`) + ADR-023 |
| 43 | **`premium` false everywhere, `required` on `birthdate` alone**, on the question-33 precedent; `filterable` derived from the field's type and `rec_signal` never set on a demographic field. **Still open:** the premium and required sets. | `PROFILE_FIELDS` (`packages/contracts/src/profile-fields.ts`) + ADR-023 |
| 44 | **Free label keys, and no list at all.** `MediaLabelSchema` accepts a lowercase key of at most 60 characters and nothing validates it against a vocabulary, because inventing one would ship a product decision. The wire shape does not change when a catalogue arrives — a later prompt binds this to `catalog_items` the way P25 binds report reasons. **Still open:** the vocabulary. | `MediaLabelSchema` (`packages/contracts/src/media.ts`) + ADR-024 |
| 45 | **Views, then recency, over a configurable window.** `media.popular_window_days = 30`; the ordering is `view_count DESC, created_at DESC`, and `view_count` is incremented by an explicit call from the full-screen viewer rather than by every gallery read. No weight is invented: a weighting is a ranking decision, and question 8's rule gives those no default. **Still open:** the signals and their proportions. | `media.popular_window_days`; `MediaStore.popular` + ADR-024 |
| 46 | **Never public.** `media.public_owner_types` defaults to business, product, group, event and review — profile is absent, so a profile photo is only ever served through a short-TTL signed URL. One config write reverses it, and P18's own privacy rules will replace `ProfileMediaOwnerContributor` regardless. The asymmetry is deliberate: the cost of being wrong this way is a slower page; the other way it is a dating photo served to someone the user blocked. | `media.public_owner_types` + ADR-024 |
| 47 | **Visible immediately, with one switch that reverses it.** `moderation.media_review_required = false`: the rules-only pass approves anything it has no deterministic rule against, because with no detectors a queue every upload enters is a product that does not work rather than one that is safe. The console can still reject anything and a report still routes to Trust & Safety. `true` holds every item for a human. | `moderation.media_review_required` + ADR-024 |
| 146 | **No route reads another account's in-app inbox, and P32 did not add one.** `inbox_items` is a per-account mailbox and `GET /me/notifications` is its only reader, so §40's *Notifications ▸ Inbox* shows the **channel** — which triggers deliver to it, and the operator's own mailbox as proof the delivery path works — rather than a cross-account view. The question a support agent actually has is "why did this person not get it?", and `notification_log` answers that better because it records every refusal with its reason. **Still open:** whether the support dossier should gain an inbox panel, which would be a registry contribution rather than a new console. | `(admin)/notifications/inbox/page.tsx`; `operatorInbox` (`lib/server/notifications.ts`) + ADR-039 |
| 147 | **A matrix edit invalidates no subscriber's cached entitlements, so a grant is felt when the cache lapses.** `PlanService.setEntitlements` says why: enumerating a popular plan's subscribers would be one Redis delete per account inside an admin request, and there is no per-account event because the thing that changed is not any one account's subscription. The bound is `entitlement.cache_ttl_seconds`, capped at sixty by its own schema. The console now states this on the screen — an earlier draft of it claimed the opposite. **Still open:** whether a plan-scoped invalidation message is worth building once the event bus carries enough traffic to make a fan-out cheap. | `entitlement.cache_ttl_seconds`; `EntitlementGrid`; `(admin)/subscriptions/entitlements` + ADR-039 |
| 148 | **Provider credentials are environment values and no console reads them, so *Notifications ▸ Email/SMS/Push* show an order and not a state.** `notification.email_provider_order` is a config row filtered at send time to the adapters whose credentials are deployed, and SMS is Twilio in production and a console sink elsewhere, chosen the same way. So a provider named in the order but not configured is skipped silently, and the console cannot tell an operator which of the two it is looking at. **Still open:** whether a health probe should report *which adapters resolved*, without ever reporting their credentials. | `notification.email_provider_order`; `ChannelScreen` + ADR-039 |
| 149 | **`GET /admin/service-areas` has no platform-wide query, so the console is a lookup.** The table is indexed on `(owner_type, owner_id)` and an "every service area" page would be a sequential scan on every render of a table that grows with the number of businesses. The screen also offers no editor: a service area is the owner's own statement about where they work, and an administrator redrawing somebody's coverage with no way to tell them is not a flow the product has. **Still open:** whether a support case ever needs the write, which `permission.location.edit` already allows at the API. | `(admin)/locations/service-areas/page.tsx`; `AdminServiceAreasController` + ADR-039 |
| 150 | **Neither `apps/web` nor `apps/admin` had a tracked `public/` directory.** `infra/docker/web.Dockerfile` copies it as its own layer and a `COPY` of a missing directory fails the image build; `scripts/serve-standalone.mjs` does the same locally, which is how P32's first e2e run found it. Git does not keep an empty directory, so both apps built on the machine that created theirs and nowhere else. `apps/admin` now ships a `robots.txt` that a console wants anyway, and the standalone script fails with a sentence rather than an `ENOENT`. **Still open:** `apps/web/public` holds only a `.gitkeep`, which P28 should replace with the favicon and `robots.txt` a consumer surface needs. | `apps/admin/public/robots.txt`; `apps/admin/scripts/serve-standalone.mjs` + ADR-039 |
| 151 | **The e2e seeders find an account by display name, which was not unique enough to be a key.** An address is stored encrypted behind a keyed blind index, so a fixture cannot look one up by email without the HKDF subkey it has no business reading — the display name is the only handle, which makes its uniqueness load-bearing. P31's `freshAccount` used `unique.slice(0, 6)`: the first six characters of a base-36 millisecond clock, which change every 1 296 ms, so two accounts seeded in one second collided and a seeder returned the *other* account's id. P32 lost an evening to it. Fixed by using the whole suffix and by refusing an ambiguous match instead of taking an arbitrary one. **Still open:** whether the API should expose an internal-only "find by email" for test seeding, which would remove the handle problem and add a route that must never ship enabled. | `freshAccount`, `onlyAccountNamed` (`apps/admin/e2e/support/fixtures.ts`) + ADR-039 |
| 152 | **Sixteen of §40's twenty-eight sections still render the task that will build them.** That is the shape ADR-038 chose and P32 kept: a node the catalogue knows renders a page naming its task, and a node it does not know is a 404. What changed is that a *child* may now name a different task from its section, so ten nodes inside built sections — Content ▸ Q&A, Subscriptions ▸ Consumables, Trust & Safety ▸ Verification and the rest — say so rather than rendering an empty table. **Still open:** nothing about the mechanism; the sections themselves are the remaining prompts. | `BUILT_TASKS` (`apps/admin/src/lib/nav.ts`); `test/unit/nav.test.ts` + ADR-039 |
| 153 | **`apps/web`'s add-a-business form had never produced a valid submission.** It sent `address.city` where `BusinessAddressSchema` names the field `locality`, and the schema is `.strict()` — so `BusinessSubmissionPayloadSchema` refused **every** `add` with `Unrecognized key: "city"` from P29 until P33's dashboard went through the same union and the mismatch became visible. Fixed in `apps/web`; pinned by a test in `apps/business`. **Still open:** nothing about this instance. The general question is whether a form's field names should be derived from the contract rather than typed twice — the same shape as question 140. | `actions/business.actions.ts` (`apps/web`); `test/unit/forms.test.ts` (`apps/business`) + ADR-040 |
| 154 | **What a "business activity log" is meant to contain, the documents never say.** The prompt names one; feature map §38's audit row is the Super Admin's. `TASK-033` made it the listing's own `admin_audit` rows — its edits, its venue and product changes, its submissions, verifications and closures, its team grants, and any administrator action on it — which meant the *business* side had to start recording, since only admin paths did. **Still open:** whether a business should see the actor's *name* rather than an account id (no route resolves another account's display name for a business, and one would let any business look up any account), and whether the grant and revoke rows of somebody who has since left should stay reachable — they are in `admin_audit` and are not, because the ref list comes from current grants. | `BusinessActivityService`; `BUSINESS_AUDIT_ACTIONS` + ADR-040 |
| 155 | **A reopen request is a timestamp beside the closure's status rather than a status of its own.** §7 gives the business "request closure/**reopen**" and P19 built only the operator's half. A sixth `CLOSURE_REQUEST_STATUSES` value was rejected because the hours engine reads `approved` as "shut right now" — moving a closure out of it would reopen the shop the moment somebody filled in a form, with no approval in it. So `reopen_requested_at` records the ask and `decideClosure('reopened')` stays the only thing that reopens. **Still open:** whether the §8 queue should filter on it, which is what a status would have bought. | `AddClosureReopenRequests1789002200000`; `HoursService.requestReopen` + ADR-040 |
| 156 | **`GET /plans` publishes a price list and no feature comparison.** Every read of `plans` was behind `permission.plan.read` until `TASK-033`, which is correct for a plan *builder* and stops being correct the moment a dashboard has to draw a subscribe button. The public route returns name, description, price, interval, trial and intro offer, and withholds store product ids, eligibility lists, geo pricing, tax and who last edited it. The **entitlement matrix is absent**: feature map §29 lists roughly forty capabilities per plan, and rendering them as a comparison is a pricing-page problem rather than a dashboard one. **Still open:** whether this route grows an `entitlements` field, or whether a marketing surface owns the comparison. | `PlansController`; `PublicPlanResponse` + ADR-040 |
| 157 | **The dashboard language is a cookie, so it is per browser.** `PROF-*` has no "dashboard language" field and inventing one would be inventing a requirement; `jg_locale` is shared with `apps/web`, so somebody who chose Spanish on their public page is not asked again. Signing in on a phone starts from `Accept-Language` again. **Still open:** whether the preference belongs on the account — which needs a profile field an administrator has defined (`TAX-1`'s catalogue) — and whether a business's *notifications* should follow it. | `setLocaleAction`; `LOCALE_COOKIE` + ADR-040 |
| 158 | **A team member is added by account id, because there is no invite-by-email flow.** `POST /businesses/:id/team` grants a role to an account that already exists. An invitation that created one would be an account created by somebody other than its owner, with an address only the inviter has verified — the account-takeover boundary `AUTH-1` draws elsewhere. The roster shows ids for the same reason: no route resolves another account's display name for a business, and one would let any business look up any account. **Still open:** what the invitation flow should be — a signed single-use link like `CS-4`'s is the obvious shape, and it is `CFG-2`'s to specify. | `inviteTeamMemberAction`; `TeamRoster` + ADR-040 |
| 159 | **`GET /me/can` cannot answer `venue.book`, so the venue screen has no client-side gate.** PDD §6 step 3 asks the category registry whether a business of this kind may be a venue, and the hook needs `categoryIds` — which `BusinessCategoryContextGuard` puts on the *write* request and nowhere else. A `<Gate>` on the key would therefore resolve `mode` for every listing the moment any eligibility rule exists, and hide the form from businesses entitled to it. The form is always drawn and the three refusals arrive from the action. **Still open:** whether `/me/can` should accept an optional scope — a `businessId` — so a screen can pre-resolve a scoped capability. | `app/(dashboard)/b/[businessId]/venue/page.tsx` + ADR-040 |
| 160 | **A `notFound()` reached after streaming has begun answers 200, so the dashboard's 404s are asserted by content.** `cacheComponents` streams the shell before the segment that calls `notFound()` resolves, and the status is committed by then. The page a visitor sees is correct — the same "No such screen" for an unknown path and for a listing they do not work at, which is what keeps the second from confirming that an id names a real business. **Still open:** whether the `businessId` check should move into `proxy.ts`, where a redirect or a 404 can still be issued, at the cost of a `GET /me/businesses` on every request. | `e2e/csp.spec.ts`; `app/not-found.tsx` + ADR-040 |
| 161 | **The dashboard's own 404 page reports a `style-src-elem` violation in WebKit.** Next injects an inline `<style>` into its error boundary without the request's nonce, so the report-only policy records it on `/b/:id/not-a-section` and on a listing the account does not work at. Nothing is blocked — the policy is Report-Only — and no *built* screen reports anything, which is what `e2e/csp.spec.ts` sweeps. **Still open:** whether this has to be resolved before the policy can be promoted to enforcing, and whether it affects `apps/web` and `apps/admin` equally (neither sweeps its 404). | `app/not-found.tsx`; `lib/security/csp.ts` + ADR-040 |
| 162 | **The holiday-template picker is read-only, because no route lists the templates on offer.** `PUT /businesses/:id/hours/holiday-template` adopts one by id and `/admin/holiday-templates` is the operator's. A text box for a uuid would be a control nobody can use. **Still open:** whether a public or authenticated `GET /holiday-templates` should exist, scoped by country the way the templates themselves are. | `app/(dashboard)/b/[businessId]/hours/page.tsx` + ADR-040 |
| 163 | **The map pin is two number fields.** `validateBusinessCoordinates` refuses `(0, 0)` and a point outside the named location, so the platform catches the failure a map would prevent — but typing a latitude is not how anybody places a shop. A draggable map needs a tile provider and `NEXT_PUBLIC_MAPS_PUBLIC_KEY`, which a deployment may not have. **Still open:** whether the dashboard should share `apps/web`'s `pin-picker`, and what it should render when no maps key is configured. | `components/listing/listing-editor.tsx` + ADR-040 |

| 164 | **`apps/mobile` pins the Expo SDK's versions, not the registry's latest — the one documented exception to CLAUDE.md's dependency rule.** Two concrete failures forced it. `react-native@0.87.1` was the latest; SDK 57 bundles `0.86.3`, and `@expo/metro-config` requires `react-native/rn-get-polyfills`, which 0.86 ships and 0.87 removed — `expo export` died **after bundling 3,535 modules**. Worse, 0.87 replaced React Native's `AbortSignal` polyfill (`abort-controller@3.0.0`, instance side only, no statics at all) with a real implementation *and added `static timeout`/`static any` to its types*, so the API client's `AbortSignal.timeout(ms)` + `AbortSignal.any([...])` type-checked and threw `TypeError: AbortSignal.timeout is not a function` on the runtime that ships — before `fetch` was ever called, on **every request**. `check-sdk-pins.mjs` now fails `pnpm lint` on any drift in `apps/mobile` or `packages/ui-native`. **Still open:** whether the same gate should cover `apps/web`'s React pins, and whether Dependabot must be told to leave the bundled set alone — it will keep proposing 0.87. | `scripts/check-sdk-pins.mjs`; `src/lib/api/http.ts`; `test/http-deadline.test.ts` + ADR-041 |
| 165 | **Two pins deliberately disagree with `expo install --check`: `jest@30.5.1` (it wants `~29.7.0`) and `typescript@7.0.2` (it wants `~6.0.3`).** Both are the monorepo's toolchain and neither ships in the app, so downgrading `apps/mobile` alone would split the workspace for a build-time tool. `jest-expo@57.0.5` declares **no peer on `jest`**, so nothing conflicts; its internals are `^29.2.1` and pnpm links them separately. The evidence is 59 tests here and 309 in `packages/ui-native` passing, with **no suite using snapshots** — `jest-snapshot` is the jest-29 internal where a runner mismatch would actually show. **Still open:** whether a snapshot test added later would break under the mixed versions, which nothing currently detects. | `apps/mobile/package.json`; `apps/mobile/README.md` + ADR-041 |
| 166 | **The EAS build is unrun, so "EAS dev build succeeds" is not evidenced.** It needs an Expo account and a cloud builder, or a local Android SDK and Xcode; none is available. What *is* executed is `expo export` for both platforms — the real Metro graph and Hermes bytecode, which is what fails first when a dependency or a config is wrong and is what caught question 164 — and `expo config --type introspect` under `JEIGER_PROFILE=staging`, which resolves every config plugin and shows the pinned domains, the `networkSecurityConfig` attribute and `usesCleartextTraffic: false`. Neither proves that Gradle and Xcode link the native side. `eas-cli` is not a dependency: it peers on TypeScript `^5` against this workspace's 7, which `strict-peer-dependencies` refuses, so it runs via `npx`. **Still open:** who provisions the Expo account and the store credentials, and whether the build belongs in `ci.yml` or only in `deploy.yml`. | `eas.json`; `apps/mobile/README.md` + ADR-041 |
| 167 | **The Detox suite is unrun, so the P34 acceptance journey is specified and not executed.** Beyond needing a built binary (question 166), Detox's Android side needs an instrumentation runner registered in the generated `android/` project, which needs a config plugin to survive `expo prebuild` — and `@config-plugins/detox` is published for `expo@^53`, three majors behind SDK 57, so installing it fails this workspace's peer check. `e2e/journey.test.ts` is the journey (login → feed → like → collection) against `testID`s only, and asserts the feed *or* its flag-off fallback so a correct app in a correct environment cannot fail it. `TASK-035` owns running it. **Still open:** whether to hand-write the instrumentation as a local config plugin (the same shape as `with-tls-pinning.js`) or wait for the upstream package to support SDK 57. | `.detoxrc.cjs`; `e2e/journey.test.ts` + ADR-041 |
| 168 | **No push has reached a real device: FCM and APNs credentials are an operator prerequisite and are not provisioned.** The adapters are unit-tested through their transport port — the FCM OAuth assertion with its cached, de-duplicated token exchange, the APNs ES256 provider token and pooled HTTP/2 session, and both pruning paths — but `UNREGISTERED` from Google and `410` from Apple have only ever come from a fake. `isConfigured()` reads `FCM_PROJECT_ID` / `APNS_TEAM_ID`, so the channel stays honestly dark rather than dead-lettering all 41 push templates. `APNS_ENVIRONMENT` is **explicit and defaults to `production`** rather than derived from `NODE_ENV`, because a staging build signed with a production profile must still reach the production host. **Still open:** the credentials themselves, and whether a staging deployment should point at the sandbox host by default. | `fcm-push.adapter.ts`, `apns-push.adapter.ts`; `APNS_ENVIRONMENT` + ADR-041 |
| 169 | **Universal links do not work yet, because the association files are not hosted.** iOS needs `/.well-known/apple-app-site-association` and Android needs `/.well-known/assetlinks.json`, both on `jeiger.app`, both containing real signing fingerprints — which do not exist until question 166 produces a signed build. Until then the Android `intentFilters` (`autoVerify: true`) fall back to the app chooser and iOS opens Safari; the `jeiger://` scheme works regardless, so every notification deep link still resolves. **Still open:** which deployable serves `/.well-known/*` — `apps/web`, the ingress, or the CDN — and how the fingerprints get there without being a committed secret. | `app.config.ts` (`associatedDomains`, `intentFilters`) + ADR-041 |
| 170 | **`SRCH-1`'s map on mobile renders results and bounds and has no tile layer.** A tile provider is a cost and a contract decision the documents do not make — Google, Apple MapKit and MapLibre are all defensible — and each needs a key a deployment may not have. The screen sends `lat`/`lon` or a bounding box and draws the result list; it does not draw a basemap. The same gap is open on the web (question 163, the two-number-field pin picker). **Still open:** the provider, the key's name, and what the screen renders when no key is configured. | `app/(tabs)/search.tsx` + ADR-041 |
| 171 | **`device_tokens.token_hash` is unique across the whole table, so a shared handset receives for one account at a time.** A per-user index would leave the previous owner's row alive when a phone changes hands, and every notification for *their* account would be delivered to the new owner's device — a privacy breach with no symptom on either side. Registration therefore upserts on the hash alone and re-points the row. The accepted cost is that two people who genuinely share a device cannot both be reachable. **Still open:** whether that is ever a real pattern worth supporting, which would need the platform to distinguish "this token moved" from "this token is shared" — and the OS gives it nothing to tell them apart. | `1789002300000-CreateDeviceTokens.ts`; `DeviceTokenStore.register` + ADR-041 |
| 172 | **A passkey-only account cannot complete `AUTH-4`'s second factor on the phone.** `POST /auth/mfa/passkey/verify` needs a WebAuthn assertion, which on a device means the platform authenticator through a native passkey API — not something `expo-local-authentication` provides, since that is a local unlock rather than a credential. The screen offers `totp` and `recovery_code`, and tells a passkey-only account to use `jeiger.app` on the same device. It reads the challenge's `methods` list, so it never names the user's devices. **Still open:** which library supplies native WebAuthn under Expo, and whether it can ship without a config plugin. | `app/(auth)/mfa.tsx` + ADR-041 |
| 173 | **`@RequiresCaptcha` has no native widget, so any action `security.captcha_required_on` covers cannot be completed from the app.** The guard **fails closed**, which is correct and means an operator who enables CAPTCHA on registration or OTP locks mobile out of that action until a widget exists; with `security.captcha_provider = 'none'` the token is not demanded and every flow works. The client sends `captchaToken` when it has one, so the wire shape does not change when a widget arrives. **Still open:** whether to embed the provider's web widget in a `WebView` or use its native SDK, and whether `security.captcha_required_on` needs a per-platform dimension so the web can require one while the app does not. | `src/lib/api/identity.ts`; `security.captcha_required_on` + ADR-041 |
| 174 | **Password reset opens the web rather than completing in the app.** A reset is a credential change and the web screen already implements the whole flow — the emailed token, its expiry, the reuse refusal — so duplicating it would mean two implementations of one security boundary. The app collects the address, triggers the email and hands off. **Still open:** whether it should instead be a deep link back into the app (`jeiger://password/reset?token=…`), which makes the token traverse the OS link handler and so needs the single-use, short-expiry argument written down before it ships. | `app/(auth)/forgot-password.tsx` + ADR-041 |
| 175 | **Four composite profile field types render read-only in the mobile editor.** `optionsFor` handles the whole `ProfileFieldOptions` union — `inline`, `catalog`, `none` — but the field types needing a bespoke control (a prompt with a free-text answer, a media slot, and the two pairing a value with a unit) need the dating UI that `P72`/`P73` own, and a broken control is worse than a displayed value. The completion percentage still counts them, so a profile can read as incomplete with no way to finish it here. **Still open:** nothing about the mechanism; the editors are `P72`/`P73`'s. | `src/components/ProfileFieldEditor.tsx` + ADR-041 |
| 176 | **Two screens are resolvers rather than forms, deferred to `P56`.** `events/new` shows the `HOME-4` draft a card created and the fields it still needs; `i/[eventId]` resolves an invitation token and shows what it is for. Neither submits. `P56` owns the counter-proposal and cost-share controls, and half a form that can submit an invalid proposal is worse than a screen saying what is coming — while without the resolver, the deep link a notification carries would be a dead link in the user's own inbox. **Still open:** nothing about the split; the forms are `P56`'s. | `app/events/new.tsx`; `app/i/[eventId].tsx` + ADR-041 |
| 177 | **The friends and collections lists show account ids where a name belongs.** `Friend` carries `userId` and no display name, because `social` does not read `profiles` — the module rule working as intended — and resolving twenty rows would be twenty requests. The rows render an `Avatar` seeded from the id, which is stable and meaningless. **Still open:** a batch resolver — something like `POST /profiles/resolve`, taking ids and returning display name and avatar only — which is the same shape the collections screen needs for its entity refs, and which must not become a way to enumerate accounts. | `app/friends/index.tsx`; `app/collections/index.tsx` + ADR-041 |
| 178 | **`range` filters in mobile search show "Set on the web for now" instead of a control.** The server's filter panel describes a range with a field-specific scale (price bands, distance, rating), and the native design system has no slider — adding one is a design-system change with accessibility obligations, not a screen change. `terms` and `boolean` filters work. **Still open:** whether `packages/ui-native` gains a `Slider` primitive, and whether the panel should carry enough metadata (step, unit, formatting) for one generic control to render every range filter correctly. | `app/(tabs)/search.tsx` (`FilterSheet`) + ADR-041 |
| 179 | **React Compiler is off for `apps/mobile`, where CLAUDE.md turns it on for the Next.js surfaces.** `babel-preset-expo` can enable it and SDK 57 documents it as experimental for React Native; the feed is the one screen whose render cost would benefit, and also the screen whose recycling a mis-memoised component breaks most visibly. Nothing measured either. **Still open:** whether to enable it once there is a performance baseline to compare against — `PERF-*`'s masonry pagination load test is the obvious place to get one. | `babel.config.cjs` + ADR-041 |

| 180 | **Passwords are not checked against a breached-credential corpus, which is the one ASVS L2 authentication requirement Phase 1 does not meet.** Length is the only check (`security.password_min_length`). Satisfying it means consulting a corpus, and both options are product decisions: the k-anonymity Have I Been Pwned range API adds a **third-party call in the registration and password-change path** — with a decision about what to do when it is down, and `fail closed` there means nobody can register during somebody else's outage — while an embedded list is a data set whose size and source somebody has to choose. Neither appears in the PRD, the PDD or the feature map. The compensating controls are the `auth` throttle bucket (20/min), `@RequiresCaptcha('login')`, Argon2id at the OWASP cost, and 2FA, which together make credential stuffing expensive rather than impossible. **Still open:** which corpus, and what a lookup failure does. This has to be answered before the production release — a breached password is the most likely way a real account is taken over. | `docs/security/phase1-review.md` finding 10 + ADR-042 |
| 181 | **CLAUDE.md's "`@Requires('<feature.key>')` on every mutating endpoint" is not satisfiable as written, and P35 enforces a weaker rule instead.** 121 of 243 mutating routes carry no capability: `POST /auth/login` has no principal for the pipeline to resolve one for, `POST /webhooks/stripe` has no user at all, and `POST /collections` is a capability feature map §29 sells no tier of — a key for it would be an `entitlements` row every plan has to grant, which is enforcement-shaped and enforces nothing. `test/requires-sweep.e2e.test.ts` therefore asserts that every mutating route carries `@Requires`, **or** `@RequiresPermission`, **or** a waiver whose stated reason matches the route's shape. **Still open:** whether CLAUDE.md's wording should be amended to the rule actually enforced, and whether the five waiver reasons are the right five — `universal` is the one doing the most work and the one a future plan tier could make wrong. | `test/requires-sweep.e2e.test.ts`; `GATE_WAIVERS` + ADR-042 |
| 182 | **"10× expected traffic" has no number behind it, because no document states expected traffic.** PRD §8 gives latency targets (masonry first paint < 1.5 s on 4G, search p95 < 500 ms) and PRD §9 gives conversion ratios; neither gives a request rate, a concurrent-reader count or a DAU figure, and PDD §16 sizes the cluster without saying what it is sized for. P35's load run therefore states its own assumption in `docs/quality/phase1-load.md` and measures against that, which makes the number reproducible rather than authoritative. **Still open:** the expected-traffic figure itself, per region and per surface — which is also what an HPA target and a Cassandra node count need (P37, P38). | `docs/quality/phase1-load.md`; `apps/api/test/load/masonry-pagination.k6.js` + ADR-042 |
| 183 | **The coverage floor now requires Docker, so there is no fast command that enforces it.** Moving the measurement onto the whole suite was the only honest option — the stores are tested by Testcontainers and a unit-only number counted every repository as dead code — but it means the gate takes minutes and cannot run on a machine without a Docker daemon. `test:cov:unit` is the fast report and deliberately has its thresholds off, because a unit-only number is not the floor. **Still open:** whether Vitest's `--merge-reports` should be used to combine two separately-run coverage blobs, which would let the fast job enforce its own share and the slow job add the rest — at the cost of a two-step gate that can disagree with itself. | `apps/api/package.json`; `turbo.json` + ADR-042 |

| 184 | **The ingress controller PDD §16 names is archived and unpatchable, so P36 installs a different NGINX.** `kubernetes/ingress-nginx`'s own README states that maintenance ended in March 2026 with "no further releases, no bugfixes, and no updates to resolve any security vulnerabilities that may be discovered", and "if you are not already using ingress-nginx, you should not be deploying it"; its announced successor `kubernetes-sigs/ingate` is archived too. It would have terminated TLS for every production request, which makes CLAUDE.md's "install anything but the latest stable" prohibition and its "no unresolved high/critical advisories" rule both unsatisfiable at once. P36 installs **`nginx/kubernetes-ingress`** v5.6.1 (NGINX Inc., Apache-2.0, maintained), which keeps PDD §16's sentence literally true and keeps the `Ingress` resource so P38/P39/P41 are untouched. **Still open:** whether the platform should move to Gateway API — the `Ingress` resource is no longer being extended upstream and this controller supports both — and who translates the annotation names in the charts P38 writes (the table is in ADR-043; `nginx.org/websocket-services` is **required** where `ingress-nginx` needed nothing). | `infra/k8s/bootstrap/values/nginx-ingress.values.yaml` + ADR-043 |
| 185 | **"VPS UFW: only 80/443 open" cannot include SSH, so SSH is open to an administrator CIDR and nothing else.** Read literally the rule closes 22, and a k3s node nobody can reach is a node nobody can operate — the first `kubectl` needs the kubeconfig off the host. `01-harden-vps.sh` therefore demands `ADMIN_SSH_CIDR` and refuses to run without it rather than quietly opening 22 to the internet; `0.0.0.0/0` is possible, asks first, and says what it costs. The rule as implemented is "only 80/443 are open **to the internet**". Four further ports (6443, 10250, 8472/udp, 2379–2380) are open on the private network only, which the sentence also does not mention. **Still open:** whether CLAUDE.md's wording should be amended to what is actually enforced, and whether Contabo hosts that are only reachable through the provider console need a documented exception. | `infra/k8s/bootstrap/evidence/ufw-status.redacted.txt` + ADR-043 |
| 186 | **The data stores get two namespaces PDD §16 does not name.** §16 lists `prod` and `staging`; CLAUDE.md separately requires that "only api/worker/game pods reach data stores", and a NetworkPolicy can express that cheaply only if the stores sit somewhere with its own default-deny. P36 adds `prod-data` and `staging-data`, denied in both directions and reachable only from pods labelled `jeiger.app/data-client: "true"` in the app namespace carrying the same `jeiger.app/env` — so no rule names `prod` or `staging` and a cross-environment reach is structurally impossible. **ANSWERED for the observability half by TASK-040:** it is a namespace of its OWN, `observability`, carrying `jeiger.app/tier: platform` like `cert-manager` and `keda` and deliberately no `jeiger.app/env`. Every metric and every span already carries `k8s.namespace.name`, so one Prometheus separates the two environments with a label and a query can compare them - which is the point of the one component on this cluster whose job is correlation, and a second copy would double its cost to make that impossible. It is also the name `infra/helm/jeiger/values.yaml` has assumed since P38. The consequence is that `01-install.sh` takes an environment argument only to choose a sizing file and to render that environment's store scrapes, so the namespace carries a `jeiger.app/observability-sizing` label and the script refuses to shrink a production stack to staging's numbers. **Still open:** the `*-data` and `*-restore` names themselves. | `infra/k8s/bootstrap/manifests/00-namespaces.yaml` + ADR-043 + ADR-047 §1 |
| 187 | **One namespace cannot enforce Pod Security Standards `restricted`, and the reason is a limitation of PSS rather than of the workload.** The ingress controller binds the nodes' `:80`/`:443` with hostPorts, which is how the client's real IP reaches NGINX on a fleet with no cloud load balancer — and the platform needs it, because the per-IP throttle buckets and `auth.otp_max_per_ip_per_hour` collapse into one shared bucket otherwise, and that limit fails *closed*. `hostPort` is rejected at `baseline` as well as at `restricted` (measured — `evidence/pss-hostport.txt`) and PSS cannot exempt a single control, so `nginx-ingress` enforces `privileged` with the pod restricted-compliant in every other respect and `audit`/`warn` left at `baseline` so the deviation keeps announcing itself. **Still open:** whether the four data-store namespaces can keep `restricted` once P37 puts PostgreSQL, Cassandra, Redis and OpenSearch in them — it was not pre-weakened on a guess — and whether a validating policy engine (Kyverno, or a Gatekeeper constraint) should express "restricted except hostPort" properly instead. | `infra/k8s/bootstrap/manifests/00-namespaces.yaml` + ADR-043 |
| 188 | **The ResourceQuotas are an assumption, because no document sizes the fleet.** PDD §16 sizes the cluster by naming StatefulSets and gives no node count, and question 182 is the same gap seen from the load test. P36's quotas are apportioned prod-heavy for roughly 40 vCPU / 150 GiB across five Contabo hosts and are written down so a later change is an amendment rather than a surprise. The two *count* quotas are not assumptions and should not be relaxed: `services.loadbalancers: "0"` and `services.nodeports: "0"` in every namespace are what make "no data store is ever internet-exposed" a property the API server enforces, closing the path a NetworkPolicy cannot see. **Still open:** the real host count and sizes, and therefore the numbers — which P38 needs anyway for its HPA targets. | `infra/k8s/bootstrap/manifests/10-quotas.yaml` + ADR-043 |

| 189 | **PDD §20 asks for "strict TTLs on logs" and four earlier answers in this section say there are none, so P37 built the rest of that mitigation and left the TTLs alone.** §20's Cassandra risk is mitigated by "3 nodes, strict TTLs on logs, roll older analytics into Postgres aggregates". P37 delivers three nodes at `NetworkTopologyStrategy` RF=3, a weekly `nodetool repair -pr -full` — which is the one that is genuinely not optional, because a replica that misses a delete and is not repaired inside `gc_grace_seconds` *resurrects the deleted row* — and nightly snapshots with rotation. It delivers no TTLs, because questions 16, 61, 68 and 85 each record, with reasons, that `notification_log`, `product_action_log`, `user_audit_trail`, `analytics_events` and the two message tables carry `default_time_to_live = 0` and that **P89 owns retention**. A number invented in an infrastructure prompt would silently expire evidence of what the platform sent and what an administrator did. **Still open:** the periods themselves, which P89 owes anyway — and whether PDD §20's sentence should be amended to name the repair, which is the mitigation that actually matters at this data size. | `infra/k8s/data/base/cassandra/` + ADR-044 §7, and questions 16, 61, 68, 85 |
| 190 | **`apps/api` cannot talk to Redis Sentinel, so an HAProxy stands in front of it.** PDD §16 specifies "Redis (sentinel)" and Sentinel is what performs the failover — but a client has to be told about it, and `RedisRegistry` constructs `new Redis(REDIS_URL)` from a single URL while ioredis's Sentinel support is a different constructor shape (`{sentinels, name}`) with no URL form. P37 therefore routes the `redis` Service through two HAProxy replicas whose `tcp-check` asks each node `INFO replication` and accepts only `role:master`; Sentinel decides, HAProxy follows, and no application changes. **Still open:** whether `RedisRegistry` should learn about Sentinel instead, which deletes a component from the path of every session read at the cost of a second connection shape to build and test. That is an `apps/api` change and was out of scope for an infrastructure prompt. | `infra/k8s/data/base/redis/haproxy.cfg.template`; `apps/api/src/infra/redis/redis.registry.ts` + ADR-044 §6 |
| 191 | **The backups live on the cluster they back up, and will until Contabo Object Storage credentials exist.** MinIO runs in `<env>-data` on the same `local-path` volumes as the databases. That is a real backup against a bad migration, a `DELETE` without a `WHERE` or a corrupted page — and it is not a disaster-recovery plan: a fire or an account suspension takes the database and its archive together. Pointing the `ObjectStore` straight at Contabo instead was rejected for a concrete reason: WAL archiving runs in a sidecar *inside every PostgreSQL pod*, so an external endpoint would mean every database pod needed internet egress, where today exactly one pod (MinIO) carries `jeiger.app/egress-internet`. The replication commands are written down and unrun. **Still open:** the credentials, and therefore whether P41 can call staging done — the same prerequisite list as the DNS and the VPS access P36 deferred. | `infra/k8s/data/docs/RUNBOOK.md` § "What this backup is not" + ADR-044 §4 |
| 192 | **JEIGER now maintains a PostgreSQL container image, because no current PostGIS operand image exists.** `ghcr.io/cloudnative-pg/postgis:17-3.5` was built 2025-08-14, ships PostgreSQL 17.5 and is Debian *bullseye* — the distribution CloudNativePG's own container project discontinued in August 2025 — so shipping it would break CLAUDE.md's "latest stable" rule and its "no unresolved advisories" rule at once, on the container holding every row of transactional truth. `infra/k8s/data/images/postgis.Dockerfile` is a thin layer over the `standard` image upstream rebuilds weekly, pinned to **PostgreSQL 16** to match `infra/local` — every migration and every Testcontainers run in this repository has executed against a 16. **Still open:** who rebuilds it and how often (P39 owns the release pipeline and does not build it yet), and when the coordinated 16 → 18 bump across `infra/local`, the Testcontainers pins and this image happens. | `infra/k8s/data/images/postgis.Dockerfile` + ADR-044 §3 |
| 193 | **The data namespaces may reach the Kubernetes API server on two ports across all three private ranges, which is wider than it should have to be.** The private-range exclusion that stops a compromised pod sweeping the Contabo network also stops CloudNativePG's instance manager watching its own `Cluster`, so one rule has to allow it back. The rule matches the destination the CNI sees — the node's address *after* DNAT — and that address is whatever the host network gives it: naming only `10.0.0.0/8` produced `dial tcp 10.43.0.1:443: connect: connection refused` on a cluster whose node was `172.17.0.2`. The portable form names all three ranges on 6443 and 443 only, neither of which any data store listens on. **Still open:** replacing them with the server addresses as `/32`s once the fleet is fixed, weighed against a PostgreSQL cluster that stops reconciling the day a node is replaced. | `infra/k8s/bootstrap/manifests/20-network-policies.yaml` (`allow-egress-apiserver`) + ADR-044 §8 |
| 194 | **Versioning on the media buckets means an AUTH-6 erasure leaves recoverable bytes behind for up to a day.** PDD §16 asks for "object-store versioning" and `infra/local` already enables it on `media-private` and `media-public`; with versioning on, deleting an object writes a delete marker and keeps the previous version. So "delete my account" removes a profile photo from every listing and not from the disk. P37 bounds it with a lifecycle rule expiring non-current versions after **one day** — the shortest window that still protects against an accidental overwrite — and expiring the delete markers behind them. The archive bucket uses 35 days instead, five beyond the `retentionPolicy: 30d` recovery window. **Still open:** whether a day is acceptable to counsel, or whether the media buckets should not be versioned at all. | `infra/k8s/data/base/minio/provision.sh` + ADR-044 §4, and question 46 |
| 195 | **P36's quotas were sized before the stores existed and would have rejected them, so P37 amended two of them.** The `limits.cpu` ceilings were the worst of it: a database is given a generous CPU limit and a modest request, so the *sum of limits* in a namespace full of databases is several times the hardware — which is fine, because limits are not reservations, and is exactly what a `limits.cpu` quota counts. `staging-data` moves to 4 / 16 GiB requested and 16 / 24 GiB limits; `prod-data` to 8 / 48 GiB and 28 / 64 GiB. The arithmetic behind each number is written into `10-quotas.yaml` beside it. This is the amendment question 188 anticipated, not a new assumption. **Still open:** the real host count and sizes, which P38 needs for its HPA targets anyway. | `infra/k8s/bootstrap/manifests/10-quotas.yaml` + ADR-044 §9, and question 188 |

| 196 | **`NEXT_PUBLIC_*` are build-time arguments, so one web image cannot serve two environments' browsers.** `infra/docker/web.Dockerfile` takes `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_COLYSEUS_URL` and `NEXT_PUBLIC_CDN_URL` as build arguments and Next.js inlines them into the client bundle, so what `infra/helm/jeiger` sets governs only the server half of each app. A tag promoted from staging to production therefore ships a browser bundle pointing at staging. *(Raised by TASK-038. Working answer in ADR-045: the chart sets them anyway, because the server reads them too, and P39 must build the three web images **per environment** rather than promote one artefact. **Still open:** whether they should move to runtime instead — a `/config` route or a script-injected global — which costs one request on first paint and buys one image per release. That is an `apps/web` change and was out of scope for an infrastructure prompt.)* **Implemented by TASK-039** as the working answer said: `deploy.yml` builds the three web images once per environment and tags them `<version>-staging` / `<version>-prod`, the chart's `jeiger.image` appends the same suffix for a `kind: web` deployable, and `dockerfiles.test.ts` derives the `perEnvironment` flag from the Dockerfile in both directions. **Still open:** whether the four values move to runtime instead. | `infra/docker/web.Dockerfile`; `infra/helm/jeiger/values-staging.yaml`; `infra/release/image-refs.sh`; ADR-045; ADR-046 §1 |

| 197 | **Public media has no public route, so `CDN_BASE_URL` names a host nothing serves.** PDD §16 and CLAUDE.md both say "private S3-compatible buckets + CDN with signed URLs". The `media-public` bucket lives in `<env>-data`, which no Ingress may reach, and `provision.sh` sets `anonymous none` on it precisely because the design is a CDN that authenticates to MinIO — but no CDN is provisioned and no document names one. *(Raised by TASK-038. Working answer in ADR-045: `hosts.cdn` is set to `cdn.jeiger.app` / `cdn.staging.jeiger.app` so that `StorageService.publicUrl` mints the name the CDN will have and nothing has to be re-sealed later, and the chart creates neither an Ingress nor a NetworkPolicy hole for it. **Still open:** which CDN, and whether the origin is an Ingress in front of MinIO — which would put a data-namespace pod behind the public edge — or an off-cluster bucket replica, which pairs naturally with question 191's off-site backup. P41 cannot call a staging release complete while user media 404s.)* | `infra/k8s/data/base/minio/provision.sh`; `infra/helm/jeiger/values-prod.yaml`; ADR-045 |

| 198 | **`www.jeiger.app` is served rather than redirected, because the redirect has nowhere to live.** `infra/k8s/bootstrap/docs/DNS.md` records it as a "redirect to the apex" and names P38 as the prompt that would add it. A 301 on this controller needs an `nginx.org/server-snippets` annotation, and snippets are off by deliberate choice — a snippet is arbitrary configuration injected into the process terminating all production TLS. *(Raised by TASK-038. Working answer in ADR-045: `www.` is an extra host on the consumer Ingress, so its certificate covers it and it serves the same pages as the apex. **Still open:** the 301, which is one `redirects()` entry in `apps/web/next.config.ts` with a `has: [{type:'host'}]` condition — the right place for it, and not an infrastructure prompt's to write. Until then the apex and `www.` are duplicate content.)* | `infra/k8s/bootstrap/docs/DNS.md`; `infra/helm/jeiger/values-prod.yaml`; `apps/web/next.config.ts` |

| 199 | **The `indexer` process cannot start without the PII encryption key and the Ed25519 signing pair, and it should not need either.** `IndexerModule` imports `IdentityModule` — it has to, because `ProfileModule` and `BusinessModule` resolve services that reach it and a `@Global()` module absent from one composition root is what `test/composition-roots.test.ts` exists to catch — and `IdentityModule` constructs `KeyMaterial` at boot, which reads both. So `indexerEnvSchema` gained `authEnv` and the deployment mounts `jeiger-key-material` into a search worker that authenticates nobody. *(Raised by TASK-038, which found it by giving each pod exactly its declared environment; `docker-compose.apps.yml` had always handed the indexer these paths, so the cost was real and invisible. Working answer in ADR-045: grant it, because the alternative is a CrashLoopBackOff rather than a smaller blast radius, and record it here. **Still open:** making `KeyMaterial` lazy, or `IdentityModule.forRoot` not constructing it when nothing in the graph consumes it. `pnpm --filter api env:probe` is the check that would confirm a fix.)* | `packages/config/src/env.schema.ts`; `apps/api/src/indexer.module.ts`; `infra/helm/jeiger/values.yaml`; ADR-045 |

| 200 | **The replica counts and autoscaler maxima are an assumption, and production's ceiling deliberately exceeds its own quota.** No document gives JEIGER an expected request rate — the same gap questions 182 and 188 record from the load test and the quotas. The maxima in `values-prod.yaml` sum to 15.7 CPU of requests against a `requests.cpu` quota of 12, so the last scale-ups of a full-fleet spike fail admission with `FailedCreate`. *(Raised by TASK-038. Working answer in ADR-045: that is intended — the ResourceQuota is the fleet's backstop rather than the HPA being the only thing between a spike and an over-committed node, the maxima are set so any ONE tier can reach its ceiling while the others sit near their floors, and the acceptance run observed exactly this event. **Still open:** the numbers, which P41 is the first prompt with real traffic to replace them with, and the P40 alert on `FailedCreate` that makes the backstop visible rather than silent.)* | `infra/helm/jeiger/values-prod.yaml`; `infra/k8s/bootstrap/manifests/10-quotas.yaml`; ADR-045 |

| 201 | **The Kubernetes API server is exposed to the internet, which amends "VPS UFW: only 80/443 open".** GitHub-hosted runners have no stable egress addresses — `api.github.com/meta` lists 6 980 CIDRs under `actions` and rewrites them regularly — so an IP allow-list on 6443 is a nightly job maintaining seven thousand firewall rules, and a lagging one fails releases with a timeout that reads like a broken cluster. TLS passthrough on 443 through the existing ingress was the alternative and was rejected: enabling it moves all HTTPS through the stream module, and the client IP the API then sees depends on an internal PROXY-protocol hop nothing can test before P41 — JEIGER's rate limits and audit trail both key on that address. The endpoint is defended by anonymous auth off, an authenticator admitting one repository's `deploy.yml`, namespace-scoped RBAC and a pinned k3s. **Still open:** a self-hosted runner inside the cluster, or a WireGuard path from the runner, removes the exposure entirely; both bring an operational surface of their own. *(Raised by TASK-039; P109 owns the choice.)* | `infra/k8s/bootstrap/07-ci-access.sh`; CLAUDE.md (Kubernetes); ADR-046 §3 |

| 202 | **Nothing verifies that a real GitHub OIDC token is accepted, because no Actions run has happened.** `07-ci-access.sh --verify` proves the authorisation half exactly — twenty SubjectAccessReviews against the two environment identities — and the authenticator is proven to be live and to fail closed: anonymous, a garbage bearer token and a correctly shaped but unsigned GitHub token are all refused 401. What is unproven is the positive path, which needs GitHub to mint a token: the audience, the JWKS fetch from the API server, and whether `job_workflow_ref` carries the value the rule expects. **Still open** until the first real run. *(Raised by TASK-039; closes in P41.)* | `infra/k8s/bootstrap/manifests/41-authentication-config.yaml.tmpl`; `infra/release/kubeconfig.sh` |

| 203 | **The GHCR pull secret is a long-lived token in every namespace, and its expiry is discovered by a node reboot rather than by a release.** `global.imagePullSecrets: [ghcr-pull]` names a `dockerconfigjson` Secret holding a classic PAT with `read:packages`. The kubelet reads it at pull time, so a rotated or expired token breaks nothing until the next pod starts — which means a broken credential surfaces at 04:00 on a node restart, not during a deploy. A GitHub App installation token would be short-lived but needs something in-cluster to refresh it. **Still open:** whether to run that refresher, or to make the packages public (they contain proprietary code, so probably not). *(Raised by TASK-039.)* | `infra/helm/jeiger/docs/SECRETS.md`; `infra/helm/jeiger/values-prod.yaml` |

| 204 | ~~**The smoke suite's positive path needs two seeded accounts per environment and nobody owns creating them.**~~ **Answered for staging by TASK-041a.** `STAGING_ACCOUNTS` names the two keys (`consumer-primary`, `role-super_admin`) so the gate and the seed cannot disagree about which accounts they are; `db:seed:staging` creates them; their passwords are `HKDF(STAGING_SEED_SECRET, key)` so a rerun reproduces the values already held as environment secrets. The second-factor problem is real and was fixed the blunt way — `security.mfa_required_for_internal_roles` is written `false` in staging, because with it on the Super Admin's login answers a challenge and the gate reports a working login as broken (see question 211 for the better answer). The gate's positive path executed: `POST /auth/login` -> 200 with a session, `GET /me/can` -> 200 authenticated, `GET /admin/flags` -> 200. **Still open for production:** nothing here runs there — `db:seed:staging` refuses `JEIGER_ENV=prod` with no override and the chart renders no seed hook — so who creates production's two accounts, how they are rotated, and whether a production account that only a pipeline uses is itself a risk worth a different design are all unanswered. *(Raised by TASK-039; staging half closed by TASK-041a.)* | `packages/contracts/src/staging-accounts.ts`; `infra/release/smoke.sh`; `docs/RELEASE.md`; ADR-048 |


| 205 | **Grafana, Prometheus and Alertmanager have no Ingress, because publishing Grafana needs an authentication decision no document makes.** Access is `kubectl port-forward`, so access is a kubeconfig. Prometheus is the stronger case for keeping it that way: its UI has no authentication at all and its `/api/v1` answers every query about the platform to anyone who can reach it. Grafana is the one somebody will want published, and the options are not equivalent — OIDC against JEIGER's own identity provider makes an internal role a Grafana role and couples the console to the platform it watches (so a broken `identity` module locks the operator out of the dashboards showing why), while a separate directory is a second user store to manage. `services.loadbalancers: "0"` and `services.nodeports: "0"` on the namespace mean the exposure cannot happen by accident in the meantime. **Still open:** which, and whether Alertmanager's silence UI needs the same treatment (it is the one surface an on-call engineer needs at 3am from a phone). *(Raised by TASK-040; ADR-047 §6. P109 owns it.)* | `infra/observability/values/kube-prometheus-stack.values.yaml`; ADR-047 §6 |

| 206 | **The disk alert needed a second `privileged` namespace, and the first design that avoided one was measured and failed.** P40 shipped `prometheus-node-exporter` disabled: it needs `hostPID`, `hostNetwork` and a hostPath mount of `/`, all rejected at `baseline` let alone `restricted`, so running it means a `privileged` namespace — the exemption only the ingress controller had earned, and there hostPorts are how a client IP reaches NGINX and the per-IP throttle buckets are a security control. PDD 17's "disk" alert was built on `kubelet_volume_stats_available_bytes` instead, on the argument that with `local-path` storage a PersistentVolume IS a directory on the node. **That argument is false.** `02-verify.sh --disk` was written to check it rather than assert it and found no `kubelet_volume_stats_*` series at all: of thirteen pods the kubelet reports volume statistics for twelve and not one volume carries a `pvcRef`, because local-path provisions `hostPath` volumes whose plugin implements no metrics provider. The alert could never have fired. So node-exporter now runs in `observability-node`, holding that one DaemonSet, with `observability` itself still `restricted` and `02-verify.sh` asserting that nothing else is scheduled alongside it. **Still open:** whether the exemption should be given back once a CSI driver replaces local-path and PVC statistics start working — at which point the original design becomes correct — and whether the four node signals this also bought (load, per-device I/O, network saturation, a node with no JEIGER PVC on it) would justify keeping it anyway. *(Raised by TASK-040; ADR-047 §4.)* | `infra/observability/values/kube-prometheus-stack.values.yaml`; `infra/k8s/bootstrap/manifests/00-namespaces.yaml`; ADR-047 §4 |

| 207 | **Loki and Tempo store on local filesystem volumes with no off-site copy — the sibling of question 191.** Both run single-binary on a `jeiger-data` PVC, which is a directory on one node with `reclaimPolicy: Retain` and no expansion. So losing that node loses the platform's logs and traces, exactly as question 191 records for the PostgreSQL backup bucket, and for the same reason: the in-cluster MinIO is the only object store there is. Putting them on it was considered and rejected — a burst of logs could then fill the bucket a database restore depends on, which trades a recoverable loss for an unrecoverable one. The retentions bound the damage (7 days of logs, 3 of traces) and neither is a system of record: `notification_log`, `admin_audit` and `user_audit_trail` are, and they are in PostgreSQL and Cassandra. **Still open:** an off-site object store, which answers this and 191 together. *(Raised by TASK-040.)* | `infra/observability/values/{loki,tempo}.values.yaml`; PRD §12 q191 |

| 208 | **`jeiger.event_id` and `jeiger.game_id` are searchable and nothing sets them.** PDD §17 asks that traces carry `eventId`, `gameId` and a hashed `userId`; `apps/api/src/telemetry/span-attributes.ts` has exported the three setters since P04 and P40 found that **nothing called any of them**, so no trace had ever carried a user. P40 fixed the one it could: `RequestTelemetryInterceptor` sets `jeiger.user_hash` on every authenticated request, which is the attribute whose call site is "everywhere" and therefore belonged to no feature. The other two cannot have call sites yet — an `events` row first exists in P43 and a game in P58/P59 — and the pipeline is proven for them regardless: `02-verify.sh --trace` pushes a span carrying `jeiger.event_id` through the real collector and searches it back out of Tempo by TraceQL. **Still open:** nothing to decide, but it is recorded because a helper with no call site is how this gap survived four prompts, and the two dashboards' placeholder panels name the call sites P43 and P59 have to add. *(Raised by TASK-040.)* | `apps/api/src/telemetry/span-attributes.ts`; `infra/observability/docs/OBSERVABILITY.md` |

| 209 | **The OpenSearch query-latency signal is a mean, not the p95 PRD §8 sets its objective against.** PRD §8 asks for "search p95 < 500 ms". `elasticsearch_exporter` publishes a cumulative query-time total and a query count, so `rate(time)/rate(count)` — a mean — is the only latency derivable from it, and `JeigerOpenSearchQueryLatencyHigh` therefore fires at 250 ms on the argument that a 250 ms mean is roughly where a 500 ms p95 sits. That is a proxy, and it is the one number in `infra/observability` that does not measure what its requirement states. A real p95 needs the SEARCH PATH to record its own histogram — `modules/search` timing its own queries, which would also capture the time OpenSearch does not see (serialisation, the `can()` gate, the result projection) and is therefore the more useful measurement anyway. **Still open:** whether P83, which reworks ranking and adds semantic search, is the right prompt to add it. *(Raised by TASK-040.)* | `infra/observability/alerts/datastores.rules.yaml`; PRD §8 |
| 210 | **A secret in a query string was reaching the log aggregator, and `REDACT_PATHS` could not have stopped it.** `redaction.ts` masks `req.query.password`, `req.query.token` and twenty-odd more, and it does — but pino-http also logs `req.url`, which is one string (`/api/v1/search?q=x&password=hunter2`), and no pino path expression can reach half of a string. So every line carried the query string in clear beside a parsed copy reading `[redacted]`, which is indistinguishable from working redaction and had been true since P04. It was found the first time a known value was sent through a real api-core and Loki was searched for it (`02-verify.sh --redaction`), not by reading the list. Fixed with `redactUrl`, driven by the same `SENSITIVE_KEYS` so the two halves of a request cannot disagree. **Still open:** the same shape exists wherever a URL is logged or stored and JEIGER does not own the serialiser — `res.headers.location` on an OAuth redirect (now covered by the same helper), an `outbound_webhook` row, an OpenSearch slow-query log, a browser's own network panel — and the general defence is not to put a secret in a query string, which `AUTH-*`/`CS-4` already avoid but no rule states. *(Raised by TASK-040; ADR-047 §8.)* | `apps/api/src/logging/redaction.ts`; `apps/api/src/logging/logging.module.ts`; `apps/api/test/redaction.test.ts`; `infra/observability/02-verify.sh` |

| 211 | **Staging turns off the second-factor requirement for internal roles, and the better answer is computable rather than off.** `security.mfa_required_for_internal_roles` ships **on** (ADR-014: "the admin surface reaches every user record"), and with it on `POST /auth/login` answers the seeded Super Admin with an `MfaChallengeResponse` and no tokens — which the deploy gate and the Playwright admin suite both report as a failed login, because neither can tell it from one. TASK-041a's config contributor writes `false` in staging. The better answer exists: enrol a TOTP secret derived from `STAGING_SEED_SECRET` and have the gate compute the code, which would exercise the 2FA path rather than disabling it. It needs a TOTP implementation in `smoke.sh` (bash, so `oathtool`) and in the Playwright fixtures. **Still open:** whether P41b adds it, and whether a staging admin surface that does not rehearse 2FA is acceptable in the meantime given every account there has a derivable password anyway. *(Raised by TASK-041a; ADR-048.)* | `apps/api/src/modules/config/staging-seed.contributor.ts`; ADR-048 |

| 212 | **A pilot region had to be chosen and no design document names one.** PDD §19 step 2 says "a pilot region" and PRD §10 names none, so `GeoStagingSeedContributor` seeds `CA` — the only country code any document in the repository states (feature map §2's "Opening Moves … mandatory in CA", resolved as Canada in question 42) — as one country, one province and three cities under an `external_ref` namespaced `staging-seed:`, and **skips itself entirely** once a real GeoNames import has run. Choosing the one country the requirements already mention is a derivation; choosing another would be an invention. **Still open:** which region actually launches, and therefore whether the GeoNames import should run in staging as a release step rather than a fixture standing in for it — the import downloads several megabytes from `download.geonames.org`, which a release hook should probably not depend on. *(Raised by TASK-041a.)* | `apps/api/src/modules/geo/staging-seed.contributor.ts`; `docs/geo/LOCATION_DATASET.md` |

| 213 | **Seven category names and six topic names are invented copy, in one environment.** `db:seed` seeds the eleven `TAX-3` attribute *families* and stops, with the reason written out: "'Amenities' is a requirement, 'Outdoor seating' is copy". That argument is about the **shipped** catalogue and still holds — nothing here reaches production, because `db:seed:staging` refuses `JEIGER_ENV=prod` with no override, demands `STAGING_SEED_ALLOW`, and is not rendered by `values-prod.yaml`. But the alternative was a staging where no business can be listed at all, since `businesses.category_id` has nothing to point at. The names are requirement-anchored (Restaurants is `RST-*`, Venues is `EVT-4`'s `venue.book`, Retail is what `BIZ-5` products hang off) rather than imaginative. **Still open:** the real launch taxonomy, which should replace these rather than inherit them — and who owns writing it. *(Raised by TASK-041a.)* | `apps/api/src/modules/taxonomy/staging-seed.contributor.ts`; ADR-048 |

| 214 | **The seed hook is `post-install`, so on a first install the gate can run before the accounts exist.** `helm --wait` waits for the Deployments and for `pre-install` hooks; it does not wait for a `post-install` one. `deploy.sh` then runs `smoke.sh`, which on the very first install of an environment may reach `POST /auth/login` before `db:seed:staging` has finished creating `SMOKE_USER_*`. From the second release onward the accounts are there, so this is a one-time race on a brand-new environment — covered today by `SMOKE_ALLOW_ANONYMOUS` for exactly that install. Making the seed a `pre-install` gate was rejected: it would block a deploy on a fixture, and `db:seed:staging` builds the whole `AppModule` graph, which needs the schema the migration hook applies. **Still open:** whether `deploy.sh` should wait for `job/jeiger-seed` when it exists, which is a three-line `kubectl wait` and makes the first install behave like every other one. *(Raised by TASK-041a.)* | `infra/helm/jeiger/templates/seed-job.yaml`; `infra/release/deploy.sh` |

| 215 | **`rollout 100` is not `enabled`, and for the home feed the difference is the whole page.** `evaluateFlag` resolves a `rollout` flag as `context.userId !== undefined && isInRollout(...)`, so an **anonymous** caller is refused at every percentage including a hundred — there is no identity to bucket, and `flags.controller.ts` states it. PDD §19 step 1 says "masonry behind `masonry_home_v2` at 10% → 100%" and names no third step, so a rollout driven literally to 100% leaves `GET /feed/masonry` a `403 {reason:'flag'}` for **every signed-out visitor** while every signed-in check reports the rollout complete — and the masonry feed is the landing page for signed-out visitors, which is the stated reason `/flags/evaluate` is `@Public()` at all. P41b found it because the business e2e suite reads the public feed anonymously. `infra/release/flag-rollout.sh` now carries `--enable` and warns at `--to 100`. **Still open:** whether PDD §19 step 1 should say "10% → 100% → enabled" outright, and whether a `rollout` at 100 should simply resolve true for an anonymous caller — which would make the percentage mean "of signed-in users" and needs a decision rather than an implementation. *(Raised by TASK-041b.)* | `apps/api/src/modules/flags/flag-evaluator.ts`; `infra/release/flag-rollout.sh`; PDD §19 |

| 216 | **A feature key whose audience omits `business` can gate a business route, and then nothing can ever pass it.** `EntitlementMatrixService.activePlanIds` resolves a principal's plans by their `userType`, and every plan carries exactly one `audience` — so a business account can only ever be granted keys whose `FEATURE_KEY_META.audience` includes `business`. `@Requires('venue.book')` gates `PUT /businesses/:businessId/venue`, a business marking its **own** listing venue-capable (`BIZ-4`, feature map §7), while the key was `['consumer', 'organizer']`. `can()` therefore denied with reason `plan` regardless of what an administrator put in the matrix, and the dashboard showed only "You do not have access to this capability". Live since P33 wired the route and invisible until P41b ran the suite. Fixed by adding `business` to that key, and a static sweep in `staging-seed.test.ts` now fails any business-scoped route gated by a key no business plan can carry. **Still open:** the same class exists for `group` and `network` scopes once P42 and P27 add scoped routes, and the sweep covers neither because neither exists yet. *(Raised by TASK-041b.)* | `packages/contracts/src/feature-keys.ts`; `apps/api/test/infra/staging-seed.test.ts` |

| 217 | **A seeded environment breaks tests that read ambient state as their precondition, and that is worth knowing before P42 adds more fixtures.** Three admin specs asserted that a capability denies with reason `plan` before an administrator grants it — true on a migrated database, where `entitlements` ships empty (q33), and false the moment P41a seeds a matrix. One business spec busted the masonry order cache once before a poll five times shorter than `feed.order_cache_seconds`, which worked only while the catalogue was empty and there was nothing for a stale ordering to contain. Both were fixed in the tests rather than by weakening the seed, because a test that passes because of where it ran is not a test — but the pattern will recur with every fixture a later prompt adds. **Still open:** whether the suites should run against a dedicated database that the seed never touches, which would remove the class entirely at the cost of not exercising the environment anybody actually uses. *(Raised by TASK-041b.)* | `apps/admin/e2e/support/fixtures.ts`; `apps/business/e2e/claim-to-masonry.spec.ts` |

| 218 | **Grafana has no image renderer, so "commit a screenshot" is not a thing this pipeline can do unattended.** P41's acceptance names "Grafana screenshot paths". The `grafana-image-renderer` plugin is not installed, so `/render` is unavailable, and the only other route is a browser session — which needs a sign-in. P41b committed a panel-by-panel reading instead (`docs/ops/evidence/dashboards-after-rollout.txt`): every panel of all seven dashboards, its expression run against Prometheus with the Grafana variables interpolated, and the series count. That is arguably better evidence — a screenshot shows a chart, this shows whether the expression selects anything, which is the failure P40 shipped once. **Still open:** whether to install the renderer (it is a second container and a headless Chromium in the observability namespace) or to treat the panel reading as the standard, in which case the acceptance wording should change. *(Raised by TASK-041b.)* | `docs/ops/evidence/dashboards-after-rollout.txt`; `infra/observability/values/kube-prometheus-stack.values.yaml` |

Superseding one of these is a config write plus an amendment to the ADR that records it — the question stays in this section with its resolution.

## 13. Glossary
| Term | Meaning |
|---|---|
| **Meetup Event** | JEIGER event type for groups of participants with configurable cost sharing |
| **Date Event** | Two-person JEIGER event, optionally decided by RPS Challenge |
| **Theme** | One or more registered products attached to an event |
| **Venue** | A venue-capable registered business selected as event location |
| **Cost-share scheme** | Rule determining how event cost is apportioned among participants |
| **Counter-proposal** | Participant's alternative %, date or venue submitted from the invitation form |
| **RPS Challenge** | Best-of-3 Rock-Paper-Scissors game whose loser pays the full event cost |
| **Entitlement** | A data-driven grant of a capability or quota tied to a plan |
| **fee_schedule** | Table holding every monetizable fee keyed by stream, region, plan, partner and effective date |
