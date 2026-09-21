# JEIGER — Consolidated Feature Map
### Yelp + Meetup + Bumble + JEIGER Add-ons, in one web & mobile platform

**Purpose:** the single feature inventory for **JEIGER** — the web app (Next.js / Tailwind / shadcn / React Three Fiber) and mobile apps (React Native, iOS + Android) that integrate all Yelp, Meetup and Bumble features, backed by NestJS / PostgreSQL / Cassandra / Redis / Colyseus, with one JEIGER Business Dashboard and one JEIGER Super Admin. Deployed via Docker / Kubernetes on a Contabo VPS with Grafana observability.

**How to read this document**
- Every table has five columns: **Feature** · **Consumer (Web/App)** · **Business / Organizer Dashboard** · **Super Admin** · **Src**.
- **Src** shows which source platform(s) the feature came from: **Y** = Yelp, **M** = Meetup, **B** = Bumble, **N** = JEIGER add-on. Features common to two or three platforms are written **once** with all source letters (e.g. `Y M B`).
- "—" means the layer has no role for that feature.
- Naming rule when platforms conflict: the most intuitive / optimizable pattern wins (noted where relevant).

## 0. Unified Architecture

| Layer | Serves | Merges |
|---|---|---|
| **JEIGER Consumer app** (web + iOS + Android) | Everyday users | Yelp consumer · Meetup member · Bumble dater · Pinterest-style product feed · Event/Date creator · RPS player |
| **JEIGER Business / Organizer Dashboard** | Merchants, restaurants, service pros, group organizers, Pro networks, advertisers | Yelp for Business · Meetup Organizer/Pro · Bumble has no merchant layer (dating features are consumer-only) |
| **JEIGER Super Admin** | Internal staff | All three inferred admin panels → one configuration-driven admin |

**Core design rule (all three sources agree):** nothing is hard-coded. Every capability resolves through
`feature flag → geo eligibility → category/mode eligibility → subscription entitlement → role permission → quota`
and the client asks `can(user, "event.create.date")` rather than `if (plan === "premium")`.

**Unified primary entities:** User · Profile (with Dating extension) · Business · Product · Group · Network · Event (types: Community / Meetup / Date / Online / Hybrid / Network) · RSVP/Invitation · Match · Conversation · Review · Collection/Wishlist · Gift · CostShareProposal · RPSGame · Transaction · Plan/Entitlement · Content · Report/Case.

---

## 1. Authentication, Accounts & Sessions

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Registration (email / phone) | Register | Business/organizer registration | Enable/disable registration by country & platform; registration config | Y M B |
| Social login: Google, Apple, Facebook | OAuth sign-in | Same | OAuth provider config (keys, enable/disable) | Y M B |
| Phone number required for dating mode | Add/change phone | — | Phone-auth rules, OTP length/expiry/retries/resend limits, voice-call fallback | B |
| Email verification | Verify | Verify business email | Verification rules & templates | Y M B |
| Login / logout / session revoke | Login, log out all devices | Same | Session & device administration, auth config | Y M B |
| Password reset | Reset | Reset | Password/security policies | Y M B |
| Passkeys / biometric | Enable | — | Enable passkey providers | Y |
| CAPTCHA | Bot check | — | CAPTCHA provider/settings | M |
| Two-factor authentication | Optional 2FA | Optional/required 2FA | Enable/enforce 2FA | M |
| Modes: Date Mode on/off | Toggle dating; effect on matches/chats | — | Mode lifecycle rules | B |
| Account deletion & recovery window | Delete; 28-day restore; immediate erasure request | Business account closure | Deletion queue, retention config, erasure console | Y M B |
| Data download / export (GDPR/CCPA) | Request data | Business data export | Subject-access-request manager | Y M B |
| Suspension / ban / block | — | — | Suspend, ban, unban, reinstate, enforcement console | Y M B |
| Country restrictions & age eligibility | — | — | Geo availability manager; age & eligibility rules engine | B |
| Support impersonation | — | — | Secure admin impersonation with audit | M |
| Activity / audit trail | Activity history | Business activity | Full user audit logs, login/device/location history (where lawful) | Y M B |
| Account recovery via support | Request | Request | Support recovery console | B |

## 2. User Profiles (unified profile + dating extension)

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Public profile, display name, bio | Edit | Owner/rep profile | Profile field manager, naming/bio rules, view/edit/suspend | Y M B |
| Profile photo & media library (up to N photos/videos, reorder) | Upload, reorder, reuse library | Rep photo | Media limits (count/format/size), ordering config, moderation | Y M B |
| Video profile content | Upload | — | Video upload settings | B |
| Best Photo / AI Photo Feedback / AI Profile Guidance | Get suggestions — **P84c: `POST /me/profile/ai-guidance` names an *area* of the profile (a completion element key) and carries the platform's own label for it; `POST /me/profile/ai-photo-insights` ranks your own photographs and answers `best` plus a note each. Neither **writes**: reordering the gallery stays your own act, and there is no primary-photo column for a suggestion to set. The model is shown your bio, your completion elements and which fields are answered — never an answer's value, a name, a birthdate or a location — and, for the photographs, a downscaled EXIF-stripped variant through `MEDIA_PIXELS`, never the original** | — | Photo ranking model, AI feedback flags, guidance prompts, cohorts — **P84c: `profile.guidance_*` and `profile.photo_insights_*` (prompt keys named and unregistered; `photo_insights_max` is the cost lever and zero offers guidance without photo feedback), plus `ai.max_images_per_call` over it. The flag is `ai_photo_feedback`, the **only** AI flag that gates a feature key (`photo.insights`), so `@Requires` asks it and no service does — and **cohorts are its `beta` state plus `targeting.cohort`**, which needed no code. The console is **AI ▸ Models/Prompts** and the generation panel on the AI landing (P84d)** | B |
| Primary/home location | Set | Business locations | Geo config | Y M B |
| Language preference | Set | Dashboard language | Supported languages | Y M |
| Structured attributes: birthdate, gender, pronouns, relationship status, life phase, job area, education, occupation, height, languages | Fill | — | Catalog managers for each field (options, visibility, required/optional, region availability) | M B |
| Lifestyle: drinking, smoking, exercise, star sign, children, religion, political views | Fill | — | Lifestyle option catalogs | B |
| Sexual orientation / who I want to date / dating intentions (max 2) | Fill | — | Orientation & preference manager, selection limits | B |
| Interests, favorite interest, qualities admired, causes & communities, "Looking to" | Select | — | Interest/quality/cause taxonomy; "looking-to" CRUD | M B |
| Ethnicity (show/hide) | Optional | — | Ethnicity catalog + regional availability, field privacy | B |
| Profile prompts (max 3) & photo prompts | Answer | — | Prompt CMS, prompt limit, response moderation | B |
| Spotify artists (max 10) | Connect | — | Third-party integration, display limits | B |
| Opening Moves (max 3, text/photo, mandatory in CA) | Configure | — | Opening Move CMS, limits, geo-regulatory rules, default assignment | B |
| Profile completion % / preview | View | — | Completion rules engine, rendering config | B |
| Privacy settings (hide groups/interests, DM controls, field privacy) | Set | Business visibility | Privacy defaults & rule config | Y M B |
| Member-since, RSVP count, review count, stats | Display | — | Visibility of activity stats | Y M |
| Recommend profile to a friend (app-only deep link) | Share | — | Sharing flag, deep-link security, referral analytics | B |
| Elite / Meetup+ / verification badges on profile | Display | — | Badge manager | Y M B |

## 3. Taxonomy: Categories, Topics, Interests & Attributes

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Category / subcategory hierarchy (businesses, groups, events, products) | Browse | Select categories | Category CRUD, hierarchy, icons/images, SEO slugs, search synonyms | Y M |
| Topics (event max 5, group topics), trending/popular topics, merge, disable | Select interests | Tag events/groups | Topic CRUD, limits, merge tool, trending config | M |
| Business attributes: amenities, services, payment methods, accessibility, parking, Wi-Fi, pet, tipping, ambience, dietary, price level | Filter/view | Configure | `categories → attribute_groups → attributes → options` manager; filter mapping | Y |
| Dating profile field catalog (filterable / premium / region / required / rec-signal) | — | — | Profile field catalog manager | B |
| Category feature eligibility (RAQ, reservation, portfolio, receptionist…) | — | — | Eligibility rules per category | Y |

## 4. Location & Geography

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Country → state → county → city → neighborhood → postcode | Select | Business/group location | Geo database CRUD, neighborhood polygons, featured cities, unsupported locations, overrides | Y M B |
| GPS / IP / saved location | Permit | — | Geolocation & IP provider settings | M B |
| Geocoding, reverse geocoding, map pins | Map view | Adjust pin, venue geocoding | Geocoder/map provider config | Y M |
| Search radius & distance | Set | Service areas | Radius values, distance algorithm | Y M B |
| Timezones, currency, language per region | — | Group currency | Timezone/currency/language config | Y M |
| Travel Mode (virtual dating location) | Change city (premium) | — | Virtual location manager, city catalog, rules, spoof detection — **P70 built the API** (ADR-078): `/me/dating/travel` behind `geo.travel_mode`, geo's `travel_cities` catalogue at `/admin/geo/travel-cities`, and `POST /me/location/fixes` checking GPS vs IP vs velocity into a Trust & Safety case (`trust.location_spoof_rules`); a traveller appears at the destination while every regional rule stays home's; no duration yet (PRD §12 q414) | B |
| Country-specific feature availability | — | — | Geo feature flags — **P57 uses these for PDD §19 step 2's pilot region** (`docs/ops/PILOT-REGION.md`): one `allowed: true` row makes the key an allow-list, so enabling a pilot restricts the capability everywhere else | Y M B |

## 5. Search & Discovery (businesses, products, groups, events, people)

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Global keyword / category / location / near-me / map search | Search | Optimize listing info | Search engine settings, geo-index, map provider, full-text rules, synonyms, typo tolerance | Y M |
| Search suggestions, trending searches | Use — **P83b: `GET /search/suggest` (popular phrases, categories, names) and `GET /search/trending`. P83d: the field asks `/search/suggest` as you type (debounced, single-flight, through a BFF route with no token) and `/search/trending` fills the panel before anything is typed; this browser's recent searches stay in `localStorage` and still do not sync to the account (q127)** | — | Suggestion & trending algorithms — **P83b: `search.suggestions`; a phrase is published only above a k-anonymity floor *and* only if the PII scrubber leaves it unchanged** | Y M |
| Natural-language, voice & AI semantic search | Use — **P83b: `?nl=true` returns the filters the phrase was understood as; `POST /search/voice` transcribes and stores no audio. P83d: the switch is a **link**, so the mode is in the URL; `interpreted` renders as chips that come **off** (`pinInterpretation` writes the rest into the address bar and drops `nl`, turning the guess into an ordinary search the filter panel owns); voice builds its destination from the interpretation the transcription already answered rather than paying for a second model call, and is hidden — not disabled — without a session (q570). `Permissions-Policy` had to grant `microphone=(self)` (q582)** | — | Search LLM, speech provider, embeddings/vector search — **P83b: `search.nl` names an `ai_prompts` key, `search.voice`, and `search.hybrid` is the blend (`search.vector` is the mapping and needs a rebuild)** | Y |
| Filters — business: open now, price, rating, distance, reservation, waitlist, RAQ, delivery, takeout, accessibility, outdoor seating, happy hour, dog-friendly, Wi-Fi, parking | Apply | Set attributes/hours | Filter definitions mapped to attributes | Y |
| Filters — events/groups: date, online/in-person, distance, category, time of day | Apply | — | Filter config | M |
| Personalized results, Recommended, Hot & New, Popular, "People also search for", suggested events/groups/interests, "Near you" | Browse — **P83c: `/search` is ranked by `ranking.weights` when an administrator has set them. P83e: `GET /discovery` draws the six card shelves, `GET /discovery/interests` the topics and `GET /discovery/related` the phrases; a shelf is a **pool** its name promises plus an order, and with no `recommendation.weights` row it is that pool in a stable daily shuffle (`seedDay`). "People also search for" is result-set overlap, **not** co-occurrence — no search is attributed to an account or a session anywhere (PRD §12 q67, q574). Shelves do not paginate (q577). **P83d: `/search` with nothing asked *adds* the bands above the results and keeps the filter panel — browse and search are two states of one screen, and "see all" deep-links back into `/search` (q585). `near_you` with no point renders an invitation rather than an empty band; "People also search for" is headed "searches that find similar things", because the relation is result-set overlap and nothing here attributes a search to anybody (q574)** | — | Ranking/recommendation models & weights (location, interest, date, popularity, engagement, quality, sponsorship) — **P83c: `ranking.weights` + `ranking.scales` on `/admin/search/settings`, six terms not seven (`engagement` has no document signal, PRD §12 q572), unset means relevance alone; `interest` reads `ViewerAffinityRegistry`, which answers in taxonomy topics today and not categories (q573). **P83e: `recommendation.weights` is now catalogued with no default, `region`-scoped and the *same six terms and same schema* as `ranking.weights` (§5 names one vocabulary for both); the shelf pools are measured against `ranking.scales` rather than a second set of numbers; `popular` omits `event`, which carries no count to clear a floor (q575); `recommendation.related` bounds the nightly build. Edited at `/admin/config` until Discovery ▸ Recommendations, which is TASK-095's** | Y M |
| Sponsored / featured results | See — **P79: auction results pinned after the editorial slots on the first page, `sponsored: true` + `ad.impressionId`** | Buy ads / promotion — **P79: `/businesses/:id/ads`** | Ad-ranking engine, editorial featured results — **P79: `SPONSORED_UNITS` (`rank = eCPM × quality × relevance`, `ads.weights`)** | Y M |
| Infinite scroll, videos & AI review highlights in results | Browse — **P84b: the highlights live on `business_ai_digests` and each names the review it was taken from, so a reader can be shown what it came from; the card renders the summary as its snippet** | Upload media | Pagination, media ranking, AI summarization — **P84b: `business.ai_digest_grounding` (how many reviews, how long each excerpt) and `business.ai_digest_refresh` (the cost lever)** | Y |
| Search visibility toggles (group/event/private) | — | Set | Index rules | M |
| Search analytics | — | — | Query analytics dashboard | Y M |

## 6. Home / Landing Page — Pinterest-style Product Masonry (NEW)

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Masonry grid of product picture cards, ordered featured → random across businesses | Browse, infinite scroll — **P79: sponsored product cards interleaved per page (never first), `sponsored: true`** | Upload products/photos; buy Featured placement — **P79: also a Featured-masonry *promotion* (`ad_packages`), a sponsored card rather than `HOME-1`'s `featured` ordering (PRD §12 q502)** | Feed ranking (featured weight, randomization seed, freshness, geo), column/breakpoint config, CMS hero & sections | N Y |
| Card content: product image, business name, price | View | Product CRUD (name, images, price, description, category, tags, stock/availability) | Product catalog moderation, image policies | N |
| Card icon: **Share** | Share via link/social/DM | — | Sharing config, deep links | N Y M B |
| Card icon: **Visit Site** | Open business website / detail page | Configure website URL | URL moderation, click tracking | N Y |
| Card meatball menu: **Like** | Like product | View likes analytics | Like CRUD, visualization, limits | N |
| Meatball: **Wishlist** | Add to wishlist collection | View wishlist analytics | Wishlist CRUD, visualization, default collection | N Y |
| Meatball: **Rate** | Rate/review product (1–5 + text + media) | Reply to product ratings | Rating CRUD, moderation, visualization | N Y M |
| Meatball: **Gift this** | Send product as gift to another user/email/phone; pay via Stripe/app stores — **P76: `POST /gifts` (`gift.send`, `gift_this`), gift fee from `fee_schedule`, redeem code by email/SMS or "Show code" in the app** | Fulfil/redeem gift — **P76: `permission.gift.redeem`, redeem → Connect transfer minus commission** | Gift CRUD, gift policies, redemption, refund, visualization — **P76: `gift.*` config (limits, refund rules, breakage), `/admin/gifts` (list, GMV/breakage, refund, retry payout); **P76b:** web Gift this → `/gifts/new` (Stripe Elements), `/gifts/sent` (cancel/refund) and `/gifts/received/:id` (Show code); the phone opens the web checkout; business **Gifts** (redeem at the counter, list with payout); admin **Money ▸ Gifts** (totals, refund, retry payout) | N |
| Meatball: **Create Event** (dropdown: Meetup Event / Date Event) | Opens event form pre-filled with product as Theme | Venue businesses receive event bookings | Event CRUD, visualization (see §13–17) | N |
| Admin visualization for all card actions | — | Per-business charts | Global dashboards: likes/wishlists/ratings/gifts/events per product, business, category, region, time | N |

## 7. Business Listing Management

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Business name, slug/URL, description, specialties, history, meet-the-owner | View | Edit / request change | Approve name changes, slug management, moderation | Y |
| Address, map pin, service area, phone, website, email | View | Edit | Address/phone verification, URL moderation, visibility rules | Y |
| Regular, special/holiday hours; temporary/permanent closure; reopening | View open/closed | Manage; request closure/reopen | Hours engine, holiday templates, approve closure/reopen | Y |
| Price range, years in business, amenities, services (unlimited), payment methods, accessibility, parking, Wi-Fi, pet, tipping, outdoor seating etc. | View | Configure | Taxonomy & validation | Y |
| Claimed/unclaimed, claim, ownership transfer | — | Claim; transfer/relinquish | Approve/revoke claims, ownership review | Y |
| Verification badge, Verified License | See | Submit | Verification workflows, license validation | Y |
| Hot & New, status badges, Business Highlights, response-quality badge | See | Select highlights | Badge engine, highlight definitions, AI scoring | Y |
| Venue-capable flag (hotel, restaurant, bar…) for events | Search venues in event forms | Mark "available as venue", capacity, venue pricing, event-booking availability | Venue eligibility per category | N |
| Products catalog (feeds masonry & Theme search) | Browse | Product CRUD, featured products | Product moderation, limits | N |
| Public Places-style API exposure | — | — | API field config | Y |

## 8. Add-a-Business, Verification & Listing Changes

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Add new business, detect existing, map pin, category, email verify | Submit | Submit listing | Submission queue, duplicate-detection engine, coordinate validation | Y |
| Claim existing, ownership transfer | — | Submit | Claim approval, ownership review | Y |
| Duplicate report, suggested edits, fraudulent listing report | Report/suggest | — | Merge/remove duplicates, edit-review queue, investigation queue | Y |
| Major change, rebranding, relocation | — | Submit | New-listing vs existing decision, rebrand/relocation workflows | Y |

## 9. Business Detail Page, Result Cards & Action Buttons

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Result card: image, name, rating, review count, price, categories, distance, open/closed, sponsored label, highlights, badges, AI snippet, popular offerings, media | View — **P84b: the AI snippet **replaces** the matched fragments in `snippet` wherever the listing has a digest (what `SearchResultCardSchema` has said since P21), and `business.popularOfferings` carries the product names. Both are decorated onto a page of cards in **one batched read** through `BUSINESS_DIGESTS`, never indexed and never one read per card (PRD §12 q589)** | Upload media, configure | Rating algorithm, media ranking, ad rules, AI config — **P84b: `ai_business_digest` + `business.ai_digest_*`** | Y |
| Detail header: name, rating, count, category, price, claimed/license badges, photos, logo (upgrade), open/closed, address, phone, website | View | Edit | Moderate, subscription eligibility for logo | Y |
| Action buttons: Call, Directions, Website, Message, Request Quote, Book appointment, Reserve, Join Waitlist, Order food, Save, Share, Check-in | Tap | Enable each | Enable/eligibility per feature | Y |
| NEW buttons: **Create Event here** (use as venue), **View products** | Tap | Enable venue booking | Eligibility | N |

## 10. Groups & Communities (Meetup)

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Create group: name, custom URL, description, cover, location, topics, category, currency, social links, albums | Join, browse — **web `/groups` (P51) and mobile `app/groups` (P56); the directory is `GET /search?types=group` on both, never a second listing endpoint** | Create/edit; transfer; close | Enable creation, validation, slug rules, approval queue, force transfer, close/restore/delete, allowed domains — **the console is §40 Groups (P55): All / Pending Approval / Private read with `permission.community.read`, the three decisions with `permission.community.manage`; the four rule families are `config` rows** | M |
| Group approval workflow (pending → approved/rejected, policy scan, duplicate detection, flagged keywords, reviewer notes) | — | Submit | Group approval queue | M |
| Public vs private groups (hide member list/descriptions/locations/discussions/albums; permanent privacy change) | See — **`hiddenForViewer` is rendered as a notice on both surfaces (P51, P56), never as an empty section** | Set | Privacy config, indexing rules, override | M |
| Membership: join/leave, open vs approval, pending queue, photo requirement, up to 5 membership questions, member directory, remove/ban/reinstate, custom titles, member activity | Join, answer — **web and mobile; `joinStateOf` in `@jeiger/contracts` picks the control on both (P56)** | Manage | Membership rules, question limits, global ban, activity reporting | M |
| Roles: Primary Organizer, Co-Organizer, Assistant Organizer, Event Organizer, Event Host, Network Admin | — | Assign | RBAC permission matrix (`permission.group.edit`, `permission.event.cancel`…) — **§40 Groups ▸ Roles shows the ladder from the catalogue and offers no grant (P55); who holds what at one group is on that group's page, and the recovery path is the force transfer** | M |
| Group statistics | — | View | Platform analytics | M |
| Group discussions: create, reply, like, follow, delete, lock, report | Participate — **web `/groups/:slug/discussions` (P50) and mobile `app/groups/[slug]/discussions` (P56)** | Moderate | Enable, sorting, moderation queue, notifications — **§40 Groups ▸ Discussions is the `group.discussion_*` config rows plus where a report goes; the queue is Trust & Safety's, and there is deliberately no platform-wide list of posts (P55, PRD §12 q323)** | M |
| Group quality / organizer reputation: Super Organizer badge, verification, quality score, Featured Organizer | See | Earn | Scoring algorithm, thresholds, badge criteria, revocation | M |

## 11. Unified Event Engine

Merges Yelp Community/Elite events, Meetup events, Bumble IRL events, and the new **Meetup Event** and **Date Event**. Events may belong to a group (Meetup pattern) **or** be standalone (required for Date Events and product-card events).

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Event types: in-person, online, hybrid, repeating, network/multi-group, paid, free, fundraising, template-based, community (official), Elite-only, **Meetup Event**, **Date Event** | Choose | Create | Enable each type, entitlement per type — **the §40 Events landing pairs each kind's capability with its flag, resolved globally (P55, PRD §12 q322); the switches themselves are System ▸ Feature Flags and Subscriptions ▸ Entitlements** | Y M N |
| Create: title, rich description, photo, date, start, duration, timezone, topics (max 5), speakers, hosts, venue, address, map, "how to find us", publish announcement, draft, copy, AI generation | Create — **web `/events/new` → `/events/:id/edit` (P52) and mobile `app/events/new` → `app/events/[eventId]/edit` (P56), both creating the draft first and saving each section against it; the mobile start uses native date/time pickers driven in the event's own IANA zone** | Create/edit/cancel/delete | Character limits, editor rules, file limits, scheduling limits, max topics, host permissions, AI config, cancellation rules, restore/archive — **stated on the §40 Events landing from the same helper the consumer form reads (P55); all are `config` rows, and no administrative cancel exists (PRD §12 q321)** | M |
| Recurring: daily/weekly/monthly/custom; edit one vs series; cancel occurrence/series; max repeats | — | Configure | Recurrence engine, limits | M |
| Online/hybrid: meeting URL, Zoom integration, password, instructions, hide link until RSVP, provider whitelist | Join | Configure | Allowed providers, Zoom OAuth, privacy rule | M |
| Event venue = registered business (search box over venue-capable business profiles) | Search & pick — **`GET /businesses/venues` on web and mobile (P52, P56)** | Business receives booking request, confirms availability | Venue matching rules | N |
| Event theme = registered products (search box + "+" to add more) | Search & add — **the cap is `GET /events/form-rules`, never a client default (P52, P56)** | Business sees product used as theme | Theme rules, max products | N |
| Participant list: number, names, emails, phone numbers (invite non-members) | Enter — **web and mobile (P52, P56)** | — | Max participants, contact validation, invite anti-spam | N M |
| Cost-sharing scheme (see §12) | Select | — | Scheme catalog — **the editor is on §40 Events ▸ Cost-Share Proposals, above the negotiations it governs (P55, PRD §12 q324), under `permission.config.edit`** | N |
| Event photos, reviews, comments, chat | Post | Moderate | Content moderation, chat retention | Y M |
| Save event, personal calendar (attending/hosting/saved/past), .ics, Google Calendar | Use — **web `/events/calendar` (P52) and mobile `app/events` (P56); `eventsByDay` buckets by the event's own zone on both. `.ics` and Google Calendar are web-only** | — | Calendar config, integration mgmt | M |
| Event promotion / Boost | — | Boost with budget, geo & interest targeting | Promotion product, limits, approval, featured override | M |
| Event templates (Pro) | — | Create/apply | Template versioning, availability | M |
| Instant Match at events via QR | Scan | Host event | QR identity service, event access rules | B |

## 12. Cost Sharing, Invitations & Proposal / Counter-Proposal Workflow (NEW)

| Feature | Consumer (Organizer) | Consumer (Participant) | Super Admin | Src |
|---|---|---|---|---|
| Scheme options — **Meetup Event**: (1) Organizer covers all, free for participants; (2) Equal % split by number of participants; (3) Custom % per participant (10–100% steps) | Select in dropdown | See in invitation | Scheme catalog CRUD, % step list, validation (sum = 100%) — **the editor is §40 Events ▸ Cost-Share Proposals (P55): enabled, label, position, region list and capability per row; `costshare.pct_steps` is a `config` row** | N |
| Scheme options — **Date Event** (2 persons): (1) **RPS Challenge** — winner free, loser pays (hides other cost inputs); (2) Organizer covers all; (3) 50-50; (4) Custom % (10–100%) | Select | Accept/reject | Same + RPS toggle per region/plan | N |
| Estimated cost source (venue/product prices → total → apportionment table) | Auto-computed, editable | View | Pricing rules | N |
| On Submit: email + SMS to each participant with event details (and product pictures for Date Events) | Trigger | Receive | Email/SMS templates, provider config, throttle | N |
| Invitation is a **form**: Approve / Reject / **Counter-propose** (new %, date, venue) | — | Fill in via secure link or in-app — **web `/i/:eventId` and `/events/:id/invitation` (P53); mobile `app/i/[eventId]` and `app/events/[eventId]/invitation` (P56), where the universal link resolves in the app rather than the browser (PDD §12). Neither surface sends the session on the link read** | Form builder, link expiry, signing | N |
| Organizer notified of each response; Approve / Reject counter-proposal; renegotiation loop | Respond (response console: status, rounds vs max, expiry countdown, re-send a link) — **web `/events/:id/responses` (P53) and mobile `app/events/[eventId]/responses` (P56)** | Notified | Max rounds, auto-expiry, notification templates | N |
| Event state machine: Draft → Sent → Partially accepted → Confirmed / Cancelled / Expired | View status | View status | State config, timeouts | N |
| Settlement: charge agreed shares (Stripe / app-store), payouts to venue business | Pay — **P77 (API): a share is charged at `event.charge_at` to a saved card off-session, else through a pay link (`/pay/:chargeId?t=`, reminders, a retried card, then unpaid); `GET /me/settlements`, `GET /events/:id/settlement` (the organizer's Money view: every party's line by name, never a contact)** | Pay — **P77: the same link or the in-app `POST /me/settlements/charges/:id/intent`; the RPS loser pays 100%** | Fee engine, split payments, refunds, disputes — **P77: `commission_costshare` / `commission_rps` on each share, `commission_venue_booking` on the venue payout (after the event, for an accepted booking only), the deposit kept on a late cancellation, a dispute holds the settlement and files a T&S case (ADR-009 q2); `/admin/settlements` (release, retry payout, refund, cancel — audited); `settlement.*` config rows; PRD §12 q477–q488; **P77b:** web `/pay/:chargeId?t=` (signed out, noindex/no-referrer, Stripe Elements), `/settlements` and `/settlements/:id` (pay in the app), the event's **Money** page; the phone's `jeiger://settlements/:id` opens the web page to pay; admin **Money ▸ Cost-Share Settlements** (totals, detail, release/retry payout/refund/cancel), **▸ Refunds**, **▸ Payouts**, **▸ Disputes** (`GET /admin/finance/transactions`, `/admin/finance/disputes`)** | N M |
| Admin visualization | — | — | Events by type, acceptance rate, counter-proposal rate, revenue, RPS outcomes | N |

## 13. Rock-Paper-Scissors Multiplayer Game (NEW — React Three Fiber + Colyseus)

| Feature | Consumer | Super Admin | Src |
|---|---|---|---|
| Challenge issued from Date Event form; invitee accepts/rejects via email/SMS form; reject → organizer notified & event cancelled | Accept/reject — **P61: under the RPS Challenge the invitation *is* `new.rps_challenge` (details, product pictures, the single-use form link; q347); accepting creates the game through `RpsChallengeListener` on `event.participant.responded` and both players get Play links; declining cancels the negotiation and the organizer gets `new.rps_declined`. A challenge goes only to an account (q348), and a Date Event invitee must be a match while `date_event.require_match` is on, which refuses everyone until P67 registers the check (q346)** | Challenge templates, expiry — **P60 ships the copy; P61 fires both and replaces the challenge copy in rows no administrator has saved. Expiry is the invitation's `event.invite_expiry_hours` until the challenge is accepted, after which the game's own windows decide (ADR-069 §2). `date_event.require_match` is a config row** | N |
| Accept → both notified (email/SMS) with **Play** button deep-linking to 3D game room | Tap | Deep-link config — **P60: accepting opens the first pick window at once (PRD §12 q341) and sends `new.rps_accepted` to both players on email, SMS, push and inbox; every live message links `/play/{gameId}` (`https://jeiger.app/play/…`, `jeiger://play/…`). P63: the phone routes that link — from a push's `data.deepLink`, a universal link or a cold start — to `app/play/[gameId].tsx`; a signed-out phone signs in and comes back through `next`** | N |
| Colyseus room per game; matchmaking by event ID; reconnect; spectator off | Play | Server config, room limits, region — **P58 ships the room's credentials and its API: a short-TTL Ed25519 room JWT (`security.room_token_ttl_minutes`) the server can verify but not mint, and `@ServiceToken()` internal endpoints that refuse every call while `GAME_SERVICE_TOKEN` is unset. P59 ships `apps/game`: `RpsRoom` per game (`maxClients = 2`, one session per seat, join by game id only, no lobby), a view rebuilt from `GET /internal/game/rooms/:gameId/state`, `allowReconnection` for `COLYSEUS_RECONNECT_SECONDS` (300), an ingress hashing on `?game=` so both players reach one pod, a heartbeat for the outage clock, and 1,000 concurrent rooms measured on one pod (`apps/game/load/RESULTS.md`, ADR-067). P62 ships the web client: `/play/{gameId}` joins the room with the room JWT (`?game=` on every request, reconnection by the SDK, a fresh token through `GET /api/games/:id/room-token` after a closed room), moves on `POST /api/games/:id/commit|reveal` and nudges the room, reveals when the room asks, and two Playwright browsers finish a best-of-three (`e2e/play.spec.ts`; ADR-070). P63 ships the mobile client: the same join, nudge and re-join through `@colyseus/sdk` on React Native (`ws` resolved to an empty module on device), moves on the API routes directly with the keychain's session, and a Detox spec that signs in, is handed the challenge push and commits a pick (`e2e/play.test.ts`, written and unrun; ADR-071)** | N |
| Best-of-3; each cycle has a 30-minute pick window; no pick → forfeit that game/match to opponent | Pick R/P/S — **the domain ships at P58 (`POST /games/:id/commit`, `/reveal`); P59's room is a view — a client moves on those routes, then nudges the room, which never holds a pick (PRD §12 q336); the 3D clients are P62/P63** | `rps.cycle_minutes = 30`, `rps.best_of = 3`, forfeit rules — **all `config` rows; `closes_at` lives in `rps_cycles` with a Redis TTL mirror and a BullMQ delayed job, so a window resolves with no client connected (PDD §9.2)** | N |
| Timer notifications: at challenge acceptance and at the start of every cycle (email/SMS + push) | Receive — **P60: `new.rps_cycle_opened` for cycle 2 onward with each player's own score (cycle 1 is the acceptance message, q342); `new.rps_countdown` at each `rps.reminders` offset to the player who has not picked** | Reminder templates, schedule (e.g., T-10, T-1) — **templates are editable under Notifications; the schedule is the `rps.reminders` row. Reminders are delayed jobs per player, removed when that player commits and re-checked under the game lock when due (ADR-068); the Grafana Game dashboard shows scheduled, cancelled, sent and skipped** | N |
| Result: winner gets free treat; loser's share set to 100%; event confirmed; both notified | View | Result → cost-share binding rule — **P58: `RPS_BINDING` is cost share's port, so the game supplies only who lost; the scheme stays `RPS_CHALLENGE`. A game-server outage past `rps.outage_grace_minutes` falls back to `FIFTY_FIFTY` and notifies `new.rps_fallback` (PRD §12 q335), so confirmation never blocks. P60: `new.rps_result` tells each player separately whether they won or pay** | N |
| 3D scene, animations, sound, theme skins | Play — **P62 (web): a `three` scene (floor, glow ring bound to the server's `closesAt`, two primitive hands, sealed cubes, the winner lit and raised) behind the same `RpsPickPanel` the 2D arena uses; synthesised Web Audio cues with a remembered mute; emotes are ids from the catalogue stub and render as a glyph; reduced motion, missing WebGL 2, `rps.render_mode = '2d'` or the viewer's toggle draw `RpsArena2D` (PRD §12 q351, q353). P63 (phone): React Three Fiber on `expo-gl` drawing the same `ScenePose` from the contracts' `poseFor`; native `RpsPickPanel` shared by the GL and 2D arenas; seven rendered WAV cues and `expo-haptics`; skins name theme tokens (q355, q357)** | Asset/skin manager — **P62 ships `virtual-goods-stub.ts` (three arena palettes, four emote ids) for P102 to replace with the catalogue; the room's `arenaSkin` is resolved against it and an unknown id is the default** | N |
| Anti-cheat (server-authoritative picks, commit-reveal), audit | — | Cheat detection, game logs — **P58: `sha256(pick‖nonce)` verified server-side with `timingSafeEqual`; every commit, every reveal *including a refused one*, and every resolution is appended to Cassandra `rps_game_log`, append-only by the absence of any code path that could rewrite it (ADR-066). P64: the nightly scan reads that log and files a mismatched reveal or a timing anomaly (`rps.cheat_rules`) as a Trust & Safety case through `TRUST_DETECTIONS` — `reporter_id NULL`, never an action — and Games ▸ Cheat Reports lists the feed beside each case (q361)** | N |
| Game history, stats, badges, leaderboard | View — **P64: `/games` (record, RPS badges, history through `historyEntryToViewState` into the arena's own `RpsHistoryRow`) and `/games/leaderboard` (weekly or all-time, global or the viewer's country) on web and phone; the opt-out is `privacy.hideFromLeaderboard`, Incognito is P71's contributor, and a hidden viewer is told so (PRD §12 q362, q363)** | Gamification config, visualization — **P64: `rps_player_stats`, the boards and the cheat feed are recomputed from `rps_games` by the `game-standings` job (`rps.stats_cron`); the rules are `rps.leaderboard`, `rps.badge_thresholds`, `rps.cheat_rules` rows on Games ▸ Rules; Games ▸ Leaderboards shows every board as built with an audited rebuild under `permission.games.manage`; ranking is `rankStandings` in `@jeiger/contracts` (q359; ADR-072)** | N |
| Virtual-goods economy (non-gambling): cosmetic skins, hand/arena themes, victory animations, emotes, badges, non-cash engagement rewards; earn or buy with coins | Buy/earn/equip | Virtual-goods catalog, coin economy, pricing, drop rates, gifting of cosmetics, revenue reports | N |
| Future game modes (extensible) | — | Game catalog | N |

## 14. RSVP, Tickets, Waitlist & Check-in

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| RSVP Yes/Maybe/cancel, guests/plus-one, capacity, opening date, deadline, RSVP question, registration form | RSVP — **web (P52) and mobile `app/events/[eventId]` (P56); the control appears only where `GET /events/:id/rsvp-settings` answers, so a Date or Meetup Event never shows one** | Set limits, add/remove attendees, edit guest count | Statuses, max capacity, guest limits, timing rules, field limits, plan entitlement — **§40 RSVPs & Attendance ▸ RSVPs lists the answers read-only (P55); the limits are `config` rows and `attendees.max`** | Y M |
| Event waitlist: auto, capacity trigger, queue position, premium priority, auto-promotion, claim window, organizer override | Join | Reorder/promote | Waitlist toggle, ordering, subscription weighting, templates | M |
| Attendee list / "Who will be there" (full for premium, limited for free), first-timers, shared interests, age/gender insights | View | View | Entitlements, privacy/aggregation rules | M |
| QR ticket, unique attendee QR, scanner (1h before → 24h after), manual check-in, statuses (checked-in / no-show / not coming), bulk updates, attendance history | Show QR | Scan/check-in | QR service, window offsets, status mgmt, retention, reporting | M |
| Paid RSVP & tickets: price, currency, tiers, early-bird, promo codes (%/fixed, usage/per-user limit, expiry), service fee, premium fee exemption, Stripe checkout, refunds, payouts, disputes | Buy | Configure | Pricing min/max, fee engine, gateway, refund workflow, payout & dispute mgmt | M |
| Fundraising: campaign, goal, pledges, donor list, totals | Donate | Enable | Feature flag, provider integration | M |
| Membership dues: amount, frequency, trial, renewals, paid/unpaid, waive, refund, reminders, failed payments | Pay | Configure | Entitlement, min/max, intervals, retry settings | M |
| Restaurant reservation & waitlist for venues (see §21) | Book | Manage | — | Y |

## 15. Dating Discovery & Matching (Bumble)

| Feature | Consumer | Super Admin | Src |
|---|---|---|---|
| People swipe feed: like (right), pass (left), daily like quota + 24h reset, unlimited likes (paid), Backtrack (undo left only), exclude blocked/passed, pagination — built by P66: `POST /me/dating/swipes` over `dating_swipes` + Cassandra `swipe_actions`, the quota `QuotaService` under `dating.likes` from `dating.daily_like_quota` (daily boundary in `quota.reset_timezone`, unset refuses), `dating.likes.unlimited` the bypass, `POST …/backtrack` under `dating.backtrack` (a live pass only), the `'swipes'` exclusion in the P65 engine (ADR-074) | Swipe | Feed config, quota manager, reset scheduler, entitlements, interaction rules — `GET /admin/dating/feed-rules` (`permission.dating.read`) explains the quota rows, the reset schedule, the grants and the engine keys, edited at `/admin/config` and `/admin/plans`; interaction rules undefined (PRD §12 q376) | B |
| Candidate generation & ranking (location, preferences, weights, Premium+ priority, fast-track likes) — built by P65: `people_index` over `DATING_PROFILES`, `rankCandidates` on `dating.weights`, `fast_track` as the priority (ADR-073) | — | Candidate/ranking engine, weight config (`dating.weights`, `dating.candidate_pool_size`, `dating.candidate_cache_seconds`; `search.index_rules.people` as the maintenance switch) | B |
| Filters: basic (age, distance, gender, verified, languages, similar interests) + advanced/premium (height, exercise, education, religion, politics, drinking, smoking, children, intentions), ethnicity (US/CA), "show others if I run out" — built by P65: `/me/dating/filters` (basic, self-service) and `/me/dating/filters/advanced` (`filters.advanced`); the premium tier is the field catalogue's `premium` flag; ethnicity is `filters.ethnicity` confined by an `eligibility_rules` row; gender is the profile's `who_i_want_to_date` | Set | Filter catalog, regional settings, entitlements, relaxation config | B |
| Discover tab: daily refresh (09:00), 4 "Recommended for You", compatibility weights, like / not-for-me / Note / SuperSwipe — built by P68: `GET /me/dating/discover` behind the `discover` flag (seeded off), one stored `dating_discover_sets` row per Discover day (`discover.refresh_time` in `locale.default_timezone`), drawn from the feed's own pool by `discover.compatibility_weights` (inert, PRD §12 q391) and cut to `discover.recommended_count`; actions are the swipe, Note and SuperSwipe routes; the `dating-discover` job warms it (ADR-076) | Browse | Feature flag, scheduler, `discover.recommended_count`, model config — explained at `GET /admin/dating/consumable-rules` (`permission.dating.read`), edited at `/admin/config` and `/admin/flags` | B |
| Matching: mutual like → match, 24h first-move timer, first-move rules by gender/orientation/nonbinary, Opening-Move bypass, expired/extend (+72h, limit) / rematch, unmatch — built by P67: `dating.swiped {mutual}` → one `matches` row per pair (re-verified through `DATING_LIKES` and `DATING_PROFILES`) → the locked `match` conversation through `MATCH_CHATS`; the mover from `match.first_move_rules` over gender/orientation (ships empty — either moves first — until the option keys exist, PRD §12 q381), the bypass from the mover's Opening Moves under the `opening_moves` flag; `expires_at` the timer with a `dating-match` job as its mirror; `/me/dating/matches` + `…/extend` (`dating.extend`, up to `match.extend_limit`), `…/rematch` (`dating.rematch`, an expired match only), `…/unmatch` (terminal, hides the chat, optional `TRUST_REPORTS` report); Date Mode off pauses through `dating.mode_off_effects`; the `match` chat gated on every send and typing event through social's `ConversationRulesRegistry` (ADR-075) | Match, chat | Rules engine, `match.default_expiry_hours`, `match.extend_hours`, `match.extend_limit`, entitlements — `GET /admin/dating/match-rules` (`permission.dating.read`) explains the four `match.*` rows (`match.first_move_rules`, `match.expiring_notice_hours` added), the flag and the two grants; edited at `/admin/config`, `/admin/flags`, `/admin/plans` | B |
| Liked You: blurred (free) / full (premium), grid, Notes & SuperSwipes prioritized, filters, instant match — built by P68: `GET /me/dating/liked-you` behind the `liked_you` flag (seeded off); `can('dating.liked_you.full')` picks the full shape (people, Notes, the basic filters, a cursor) or the blurred one (a count and each like's signal and instant — no identifying fact, q394); Notes and SuperSwipes one tier first (q393); liking back is `POST /me/dating/swipes` and P67 matches at once | View | Feature flag, paywall display rules, ranking — `liked_you` at `/admin/flags`, the grant at `/admin/plans`, explained at `GET /admin/dating/consumable-rules` | B |
| Notes (pre-match message on photo/prompt, 150 chars, weekly quota, purchasable, Review-Before-Send) — built by P68: `POST /me/dating/notes`, a like carrying a `dating_like_signals` Note (optional photo/prompt anchor) of at most `messaging.note_max_length`, spending a Note from the wallet (the weekly `dating.note` grant first, then packs) and no daily like; `NoteReviewRegistry` is P71's Review-Before-Send hook (none registered allows, q398) | Send | Config, length, quotas, consumables, moderation — `messaging.note_max_length` at `/admin/config`, the grant at `/admin/plans`, packs at `/admin/consumables` | B |
| SuperSwipe (star, notification, priority, weekly quota, packs, expiry, regional pricing) — built by P68: `POST /me/dating/superswipes`, a like carrying a SuperSwipe signal, spending a wallet SuperSwipe and no daily like (it *is* the like, q392), `dating.superswipe_received` to the target naming nobody (q396), first in Liked You | Use | Feature manager, quotas, catalog, pricing — the grant at `/admin/plans`, packs and regional prices at `/admin/consumables` | B |
| Spotlight (visibility boost, duration, weekly credits, packs, expiry) — built by P68: `POST`/`GET /me/dating/spotlight`, one wallet credit per `dating.spotlight_minutes` window (queued behind a running one, q395) in which `rankCandidates` scores `(1 + score) × dating.spotlight_multiplier`; both keys ship unset and a Spotlight is refused 503 before a credit is spent (q390) | Use | Boost engine, multiplier, credit scheduler — the two keys at `/admin/config`, the weekly grant at `/admin/plans`, the wallet sweep `wallet.expiry_sweep_cron` | B |
| Suggest a Date (experimental) → routes into **Date Event form** (§11–12) — built by P69: `POST /events/drafts { type: 'date', matchId }` (a product may be added) behind the `suggest_a_date` flag names the other person of an active match through `DateEventMatchRegistry.counterpartOf` and seeds them as the Date Event's account participant at conversion, re-asking `date_event.require_match` (ADR-077) | Propose | Geo experiment, eligibility, rollback — the `suggest_a_date` flag's targeting and state at `/admin/flags`; `date_event.require_match` at `/admin/config`; explained at `GET /admin/dating/share-date-rules` | B N |
| Dates powered by Bee (AI assistant, questionnaire, no-swipe matching, invite-only pilot) | Use | AI assistant console, questionnaire CMS, cohort manager, geo flag | B |
| Share Date (send time/location/match to trusted contact, updatable link) — auto-populated from Date Event — built by P69: `POST`/`GET`/`DELETE /events/:eventId/share-date` for either dater of a confirmed Date Event behind the `share_date` flag; a revocable 256-bit link (hash stored) whose page `/share/date?t=` reads the live event, so a venue or time change shows at once, and expires `share_date.expiry_hours_after_end` after the date; up to `share_date.max_contacts` trusted contacts sealed and sent the link by email/SMS, then told of changes (ADR-077) | Share | Feature manager, link security, geo flag — `GET /admin/dating/share-date-rules` and `/share-dates` (`permission.dating.read`, no names or contacts), revoke under `permission.dating.manage`; the flag's `countries` at `/admin/flags`; console TASK-074 | B N |
| Snooze Mode (24h/72h/1wk/indefinite, keep chats, Away status) — built by P71: `PUT`/`DELETE /me/dating/snooze` (`GET /me/dating/visibility`) behind the `snooze_mode` flag (seeded off) for one of `snooze.durations` with an optional `snooze_statuses` Away status; hidden from candidates (index `searchable: false` plus a read-time filter on every page) and Discover, match timers paused, chats kept writable, matches shown `counterpartAway`; a timed snooze ends by itself (`snooze-end` job); waking never gated (ADR-079) | Set | Duration catalog, status CMS, exclusion rules — `snooze.durations` at `/admin/config`, the statuses at `/admin/catalogs` (`snooze_statuses`), the flag at `/admin/flags`; console TASK-074 | B |
| Incognito Mode (premium) — built by P71: `PUT /me/dating/incognito` (`@Requires('dating.incognito')`), `DELETE` never gated; visible only to people the dater liked (decided per viewer at read time), kept off the RPS leaderboards; a lapsed plan turns it off (q427, q428, ADR-079) | Set | Visibility rules, entitlement — the `dating.incognito` grant at `/admin/plans` | B |

**Consumer web (P72 · TASK-072, ADR-080):** every row above has its web surface — `/dating` (the People deck: like/pass buttons, the like quota, Backtrack or its upgrade notice, SuperSwipe/Note with wallet credits, Spotlight), `/dating/discover`, `/dating/liked-you` (full grid or the blurred count and upgrade notice), `/dating/matches` (who moves first, the countdown, Away status, extend/rematch/unmatch-and-report, ask to verify, Suggest a Date), `/dating/filters` (basic; advanced and ethnicity as controls or upgrade notices), `/dating/settings` (Travel, Snooze, Incognito), `/dating/safety` (q431); the match chat shows the rule and the lock, the other person's Opening Moves and the §19 extras; Share Date is a panel on a confirmed Date Event; verification is `/settings/verification`.

**Consumer phone (P73 · TASK-073, ADR-081):** the same routes and decisions as the web note above (`/dating`, `/dating/discover`, `/dating/liked-you`, `/dating/matches`, `/dating/filters`, `/dating/settings`, `/dating/safety`, `/settings/verification`, the match chat, the Share Date panel), plus what only a phone does: the People deck is a **swipe gesture** (right likes, left passes, the buttons send the same two actions); the photo check takes a **front-camera selfie in the app**; Share Date hands the link to the **OS share sheet**; a dating push while the app is open refreshes the screen on show (q445); the deck reports one GPS fix for spoof detection (q439); buying more credits is a placeholder until TASK-078 (q440). Detox: swipe → match → chat on Android.

**Super Admin consoles (P74 · TASK-074, ADR-082):** §40's Dating section — People Feed, Discover, Matching Rules (with the match chat's Review Before You Send and extras, q446), Liked You, Notes/SuperSwipes/Spotlights, Travel/Snooze/Incognito (the Travel Mode destination catalogue, `snooze.durations`, the `snooze_statuses` catalogue) and Share Date (rules, the link list, revoke under `permission.dating.manage`) — each reads its `/admin/dating/*` view and shows the keys the feature reads **through the one config editor**, its flags read-only and its grants by name; Bee/Experiments is TASK-105's (q448). Playwright: an edit of `match.default_expiry_hours` on Matching Rules is the next match's expiry.

## 16. Reviews, Ratings & Recognition (businesses, products, events, groups, organizers)

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| 1–5 star rating + written review + photos/videos for business, product, event, group | Post | View | Rating scale, min length, media moderation | Y M N |
| Review sorting (default/recency/highest/lowest), filters, useful/helpful votes | Sort/vote | — | Ranking algorithm, sort options, vote rules | Y M |
| Recommended vs non-recommended reviews, fake-review detection, Review of the Day | See | — | Recommendation algorithm, risk scoring, selection logic | Y |
| Public reply / private reply / edit / delete reply | — | Reply | Reply moderation, permissions | Y M |
| Report review / response | Report | Report | Moderation queue | Y M |
| Group average rating, minimum-threshold before display, "what people liked / went wrong" categories, review analytics | See | View analytics | Calculation rules, feedback taxonomy, dashboard | M |
| Reviewer recognition: Recognitions, Elite (Gold/Black), check-in badges, achievements, first-to-review; Super Organizer; Meetup+ badge; RPS badges | Earn — **P64: `rps_first_win`, `rps_hot_streak`, `rps_veteran`, set both ways by the nightly job through `EARNED_BADGES` (q360)** | Earn | Rule engine, thresholds, approve/revoke, badge config — **P64: the RPS thresholds are the `rps.badge_thresholds` row; an administrator's grant or revocation outranks the engine** | Y M N |
| Guest experience survey (food/drinks/service/staff/NPS/custom questions, SMS delivery, AI sentiment/summary) | Answer | View dashboard | Survey templates, question library, model settings | Y |

## 17. Photos, Videos & Media

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Upload photos/videos (profile, business, product, group cover, event cover, albums, review media), captions, labels/categories, before/after, reorder | Upload | Upload/manage | Moderation queue, labels, limits, file types, max size, compression, CDN/storage | Y M B |
| Gallery browse, full-screen viewer, popular photos, slideshow in results | View | Slideshow | Ranking, UI config | Y |
| Report image/video | Report | Report | Moderation | Y M B |
| AI: food/dish classification, Menu Vision, AI-stitched videos, narration/subtitles, Private Detector (nudity blur w/ view-anyway/delete/block/report), weapon/QR/celebrity-photo detection | — | — | Vision/OCR models, thresholds, false-positive feedback | Y B |

## 18. Collections, Wishlist, Saves & Lists

| Feature | Consumer | Super Admin | Src |
|---|---|---|---|
| Save business/product/event, default "Want to go" & **Wishlist** collections | Save | Enable, default collections | Y M N |
| Create/rename/describe collections, notes, public/private, share, follow, collaborative (invite/remove), notifications, report | Manage | Limits, naming rules, privacy, sharing, collaboration limits, moderation | Y |
| Featured/city collections, Explore Weekly | Browse | Editorial CMS, geo mgmt, recommendation engine | Y |
| Gift registry from Wishlist (others can "Gift this") — **P76: recipient `wishlist` (shared list + item → its owner, `new.wishlist_item_gifted`); a shared Wishlist you don't own offers "Gift this" per product** | Share | Gift rules | N |

## 19. Social: Friends, Followers, Messaging, Calls, Community

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Friends: request/accept/decline/remove, list, friends' event activity, nearby discovery, privacy, disable | Use | — | Enable, connection settings, privacy, geo config | Y M |
| Followers / follow collections & businesses | Follow | See followers | Follower limits/rules | Y |
| Direct messaging 1-to-1 & group conversations; member↔organizer; unlimited DM (premium); read state, archive, mute, leave, block, report, spam rate limits | Chat | Inbox | Messaging system, entitlements, retention, moderation, rate limits | Y M B |
| Chat extras: GIFs, voice notes, Question Game (catalog + custom), verification request, media — built by P71: `POST /conversations/:id/messages` with an `extra` (`gif` by provider id, `voice` by an `audio` media id, `question` by catalogue key or own text) stored as a `payload`; `GET /chat-extras/gifs` (GIPHY, server-proxied) and `/chat-extras/questions`; voice notes are `purpose: 'voice'` uploads transcoded to AAC; the match chat's `verification_request` line is written by "ask match to verify"; each behind its flag (`chat_gifs`, `voice_notes`, `question_game`, seeded off) (ADR-079) | Use | — | GIF provider, voice config, Question CMS, media rules — `messaging.gif_provider`/`gif_rating`/`question_max_length`, `upload.*audio*`, `media.max_voice_note_seconds` at `/admin/config`, `question_game` at `/admin/catalogs` | B |
| Voice & video calls (no number exchange), country availability, limits, abuse reporting, quality monitoring | Call | — | RTC provider, eligibility, geo flags, analytics | B |
| Review Before You Send (harmful-message ML: warn / require edit / block) — built by P71: the sender's own words (a chat body, a custom question, a Note) are scored by the `messaging.review_prompt_key` prompt before anything is written; `warn` needs `reviewAcknowledged`, `require_edit`/`block` refuse (422 `review_*`); behind `review_before_send` (seeded off), thresholds shipped unset, a model outage decided by `onUnavailable` (q420, q421, ADR-079) | Prompted | — | Safety model, thresholds, language models — `messaging.review_rules` (region) at `/admin/config`, the prompt at `/admin/ai/prompts` | B |
| Talk forum (categories/cities, threads, replies, report) | Post | — | Forum admin, taxonomy, moderation | Y |
| Event comments (replies, likes, delete, report, notifications) & event chat | Post | Moderate | Enable, threading, reactions, retention | M |
| Community Managers, official community events | Attend | — | Staff permissions, events CMS | Y |
| Block / report users | Use | — | User moderation | Y M B |

## 20. Ask the Community / Business Q&A

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Ask/answer question, multiple answers, helpful votes, follow question, new-answer notifications, report Q/A, owner indicator | Use — **P83d: `/biz/:slug/qa` and `/biz/:slug/qa/:questionId`, the path the new-answer notice already deep-linked to** | Answer — **P83d: `/b/:id/qa`, unanswered first. The node names **no** permission, because the routes ask none: any account may answer, and what marks the shop's answer is the role label derived per read** | Enable by category, permissions, limits, voting, templates, moderation, role labeling — **P83d: Content ▸ Q&A (`/content/q-a`) decides removals and *explains* the rest through `/admin/config` and `/admin/flags`** | Y |
| AI business Q&A (RAG over business data & reviews) | Ask — **P83d: a panel on the Q&A tab, pressed rather than fetched (a model call per page view is a bill nobody decided); `available: false` renders as an absent answer pointing at the human questions** | Maintain data | RAG settings — **P83d: named on Content ▸ Q&A, edited at AI ▸ Models/Prompts** | Y |

## 21. Services Marketplace / Request a Quote & Appointments

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Request a Quote: project questionnaire, description, category, location, date, budget, photos, AI photo recognition & service suggestion | Submit — **P80 API: `/me/service-projects` (draft, answers checked against the category's questionnaire and frozen on the project, photos as private `service_project` media), `POST /services/suggest` (a model via `services.suggest_prompt_key`, else names and synonyms; photos not read by a model, q526)** | Receive | Category eligibility, dynamic form builder, taxonomy, vision model, classifier — **P80: `TAX-4`'s `raq` rule refuses a closed category at draft and send; `/admin/services/questionnaires` (one per category, most specific on the path wins, audited, versioned; `permission.services.manage`)** | Y |
| Send to one / multiple businesses (Nearby Jobs), business responses, quote amount, availability, compare quotes, message providers | Use — **P80: `POST …/send` delivers to each business `can('raq')` allows on its owner's plan and that accepts leads, the rest refused with reasons; `GET …/quotes` ranks by `compareQuotes`; each lead is a `service_lead` inbox thread** | Respond — **P80: `/businesses/:id/services/leads` (quote, decline, won), `nearby-jobs` + claim; `@Requires('raq')` on taking work, never on saying no** | Matching & lead-distribution rules, comparison engine — **P80: `services.lead_rules` (q520), `planLeadDistribution`, Nearby Jobs by pin radius and category path; explained at `/admin/services/rules`** | Y |
| Project lifecycle: save, status, hire, close/cancel, broadcast updates | Manage — **P80: draft → open → hired → closed, cancelled, expired on touch; hire, close, cancel, broadcast** | Update lead status, mark won — **P80: viewed on open, quoted, declined, won (q525)** | Status taxonomy, lifecycle rules — **P80: the two transition tables in contracts** | Y |
| Response time/rate/quality metrics, Guaranteed program | See | Auto-measured, guided responses — **P80: first response from a quote, decline or thread message, recomputed metrics at `…/services/metrics`** | Calculation, AI scoring, guarantee rules — **P80: `services.metrics_rules` (q523); `services.guarantee_rules` ships unset (q524); quality score `null` (q526)** | Y |
| Appointment scheduling / booking | Book — **P80: `GET /businesses/:id/appointments/options`, `POST /businesses/:id/appointments`, `/me/appointments`** | Calendar/URL — **P80: `appointment_mode` `booking_url` or `jeiger` (weekly windows, slot length, confirm/decline)** | Provider integrations — **P80: a provider registry; no third-party calendar yet (q528)** | Y |

## 22. Restaurant Suite: Reservations, Waitlist, Guest Manager, Kiosk, Menu & Ordering

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Reservations: availability, date/time, party size, seating preference, guaranteed area, guest details, special requests, confirm/modify/cancel, reminders, booking links, Google/Apple Maps/social booking, credit-card hold, no-show tracking | Book — **P81b web: `/biz/:slug/reserve` — party and date, the day's times bucketed by the venue's clock, a hold in the URL, then the guest's details and, when the policy asks, one of their saved cards; `/reservations` and `/reservations/:id` (change, cancel); `/book/:code` resolves a booking link.** P81a API: `GET /restaurants/:id/reservations/options|availability`, `POST /restaurants/:id/reservations` (a hold for `reservation.hold_minutes`), `/me/reservations` (confirm with the guest's details and, when the policy asks, one of their saved cards; modify, cancel); a guaranteed area is refused rather than substituted** | Shifts, inventory, capacity, seating areas, policies — **P81b console: one Reservations section, seven routes (the book and its day, booking terms, shifts, seating areas, booking links, the queue, kiosks); the platform's own rules explained beside the terms they bound.** P81a: `/businesses/:id/reservations/{settings,shifts,areas,links}` behind `@Requires('reservations')`, the book and arrive/seat/complete/no-show/cancel behind none; a booking taken by phone; the guest's record here (visits, no-shows, late cancels)** | Booking engine, interval/party rules, seating types, cancellation policy, partner APIs, payment processor — **P81a: peak occupancy per area and for the room (venue bookings included, one lock); `reservation.booking_rules` (q532), reminders (q533), the no-show grace (q534); the policy fixed at confirmation and its fees recorded, never charged (q537); `reservation.partner_providers` ships empty (q538); explained at `/admin/restaurant/rules`** | Y |
| Restaurant waitlist: join remotely, party size, AI estimated wait, live status, place in line, SMS updates, table-ready, cancel, no-show timeout, kiosk check-in | Join — **P81b web: `/biz/:slug/waitlist` to join, `/waitlist/:partyId` for a signed-in party's live place, `/waitlist/status?t=` for the texted bearer link; both poll and both leave the line.** P81a: `GET|POST /restaurants/:id/waitlist`, `/me/waitlist` and, for a party with no account, a status link whose token is re-minted with every message; SMS on joining, reaching the front, the table being ready and leaving the line** | Manage queue — **P81b console: the line, a walk-in, notify-next and the four host actions, drawn from the same transition table the service asks.** P81a: `/businesses/:id/waitlist` — the line, a walk-in, notify-next by table size, notify/seat/remove/no-show; none of it gated by a plan** | Feature availability, AI wait model, realtime service, SMS templates, timeout rules — **P81a: the `restaurant` flag (off); `waitlist.estimate_prompt_key` through `AI_ENGINE` bounded by `waitlist.estimate_timeout_ms`, numbers only, heuristic otherwise (q539); live status is polled (q540); `waitlist.claim_window_minutes` times a notified party out** | Y |
| Guest Manager / front-of-house: table mgmt, floor plans, assignment, statuses, course status, server sections, party mgmt, visit notes, guest profiles/guestbook, email capture, two-way texting, to-go, shifts (copy), calendar/list views, auto-remove, usage analytics, traffic attribution, daily reports | — | Full FOH console | Entitlement (Guest Manager plan), POS integrations | Y |
| Kiosk: self check-in, language, party size, requests, AI wait, queue position, SMS alert, sync with host | Use — **P81b: the kiosk page itself, at `/kiosk` on the business origin — its own route group, public to the proxy, the device token in an `HttpOnly` cookie and never `localStorage`.** P81a basics: `GET /kiosk/session`, `POST /kiosk/waitlist`, `POST /kiosk/check-in` (a six-character confirmation code → arrived; the screen answers no name and no contact)** | Configure kiosk — **P81b: the Kiosks screen, with the device token shown once and never again.** P81a: `/businesses/:id/kiosks` behind `@Requires('kiosk')`, the device token shown once; revoking never gated** | Device entitlement, languages — **P81a: `can('kiosk')` re-asked per request; one `locale` per kiosk. The full kiosk is P97** | Y |
| Menu & ordering: menu URL, categories, items, prices, popular dishes, dish photos, Menu Vision, order online, delivery/takeout/catering, dietary attributes | Browse/order | Configure/integrate | Taxonomy, import, currency, AI extraction, ordering integration registry | Y |
| Venue event bookings from Meetup/Date events (blocks tables/rooms, pre-orders themed products) | Book via event | Bookings console: queue, week calendar, Accept / Decline / Propose time, capacity view, pre-order (`permission.reservation.manage`) | Venue booking rules | N |

## 23. AI Phone Systems (Receptionist / Host)

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| AI answers calls 24/7 / after hours, dedicated number, forwarding, custom greeting, agent name, voice, FAQ/RAG answers, project questions, lead qualification, message taking, transfer, spam filtering, recording, transcription, AI summary, SMS appointment/takeout link, call analytics, multiple languages | Call | Enable & configure | Subscription eligibility, telephony provider, voice catalog, RAG/LLM config, retention/security, analytics | Y |
| Host-specific: reservation booking/modification/cancel, waitlist add, current wait, dietary questions | Call | Configure | Guest Manager integration | Y |

## 24. Business Messaging & Lead Inbox

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Message business, quote requests, conversation history, project details, AI lead summary, SMS/email/push responses, attachments, lead status, spam report, archive, search, CRM sync | Message | Unified inbox — **P84b: the AI lead summary fills `conversations.ai_summary`, the column P24 created for it and left empty. Written by a job after the lead's thread opens (nobody is waiting on it, and the consumer must not wait on a vendor), grounded on the project **the business already sees** — no name, no account, no coordinates (PRD §12 q526) — and never shown to the consumer who wrote it** | Messaging config, retention, AI model, providers, file policies, status taxonomy, anti-spam, integrations — **P84b: `services.lead_summary_prompt_key` (named, unregistered) and `services.lead_summary_timeout_ms`, behind the `ai_lead_summaries` flag, shipped **off** and asked at both the write and the read** | Y |
| Event venue requests & theme-product requests land in same inbox | — | Subject filter and badge; venue requests answered on the thread, theme notices shown as notices; read-only routing panel | Routing rules | N |

## 25. Business Page Upgrades, Posts, Portfolio, Branding & Sponsors

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Upgrades: Business Highlights, remove competitor ads, custom CTA, logo, photo slideshow, Verified License, upgrade package | See — **P82: the public projection carries `upgrades` and renders `logoMediaId`, `cta` and `slideshowMediaIds` only while the owner holds `branding`; P82b renders them — the logo in the header, the slideshow on the overview, the custom CTA as the *first* button of the `BIZ-5` row, reworded** | Purchase/configure — **P82 API: `PATCH|DELETE /businesses/:id/page` (`permission.business.edit` + `@Requires('branding')`); highlights and the licence were P19's. P82b: the Page upgrades panel on **Listing**, drawn whether or not the plan carries `branding` and saying so — an upgrade is a rendering decision and the columns survive a lapse** | Badge creation, subscription rules, CTA templates, limits, plan mgmt — **P82: one key (`branding`) turns on the logo, the CTA and the slideshow (PRD §12 q544); a CTA is a label over `BUSINESS_ACTIONS`, never a URL (q503); "remove competitor ads" is `ads.free` — no competitor placement exists** | Y |
| Business posts (Connect): updates, promotions, seasonal, new products, photos, CTA, schedule, expiry, feed reach, email promotion | Read — **P82: `GET /businesses/:idOrSlug/posts`, published only; P82b: a Posts tab offered only when there are posts, and `/biz/:slug/posts/:postId` — the path the seeded notification copy already links to** | Create — **P82: `/businesses/:id/posts` (`permission.marketing.manage`, no `@Requires` — §29 sells no posts tier, q545); draft, schedule or publish now, with an expiry. P82b: the **Posts** console (nav node retasked from TASK-093), its buttons derived from `postActionsFrom`; the owner's reads moved to `page/posts` because the `@Public()` read shadowed them (q550)** | Moderation, scheduling, distribution, campaign engine — **P82: `/admin/business-posts` (`permission.content.moderate`), `business.post_review_mode` shipping `auto` (q547); the `business-post` queue publishes and expires under one `settle` with a bookkeeping sweep; reach is the listing's followers through `FOLLOWER_AUDIENCE` — push and inbox only until q247, no feed surface exists (q546). P82b: **Content ▸ Business Posts**, empty by design while the mode is `auto` and saying so** | Y |
| Portfolio: albums, title, description, photos, before/after, cost, timeline, CTA, AI organization | View — **P82: `GET /businesses/:idOrSlug/portfolio`, published albums only, and nothing at all when the listing no longer holds `portfolio`; P82b: a Portfolio tab, with before/after labelled as text rather than by position** | Create — **P82: `/businesses/:id/portfolio` (`permission.marketing.manage` + `@Requires('portfolio')`, which resolves the plan cell **and** TAX-4's category rule in one pass); cost is a range in integer minor units and a timeline is days, not dates. P82b: the **Portfolio** console; `GET …/page/portfolio/rules` is the narrow read that *explains* the labels, the two limits and the currency rather than restating them (P54's rule). AI organisation has no route, so the screen says so (q549)** | Category eligibility, limits, labels — **P82: `business.portfolio_max_albums`, `…_max_items_per_album`, and `business.portfolio_labels` shipping empty (the `business.highlight_keys` posture); "AI organization" is `business.portfolio_ai_prompt_key`, `null` so the model is never asked (q549)** | Y |
| Network/group branding: logo, header, name, description, website & social links | See — **P82b: the logo beside the group's name and the website as a `nofollow ugc` link, on the read the page already makes** | Configure — **P82: `PATCH|DELETE /groups/:id/branding` (`permission.group.edit` + `@Requires('branding')`) adds the logo and the website; the name, description, cover and social links were P42's and are not gated. P82b: the **Branding** screen replaces its placeholder and carries the group's **only** photo uploader — a group has no gallery screen, so without one the logo could never be chosen** | Moderation, allowed domains — **P82: the website goes through `isProductUrlAllowed` against `sponsor.url_policy`; a network has no API concept until NET-1 (TASK-101)** | M |
| Sponsors (group / network / global): logo, name, URL, description, order, remove | See — **P82: approved only, in the owner's order; P82b renders the strip on the group page from the read it already makes, with neither the status nor the administrator's note** | Add/reorder — **P82: `/groups/:id/sponsors` (`permission.group.edit` + `@Requires('sponsors')`); ships `pending`, and editing the name, logo or link returns an approved row to the queue. P82b: the **Sponsors** screen, which says both of those before the save rather than after it, and shows `decisionNote` beside a rejected row** | Approve, file validation, URL policy, visibility rules — **P82: `/admin/sponsors` (`permission.community.read`/`.manage`), `sponsor.url_policy` through `isProductUrlAllowed`, `sponsor.max_per_scope`; `network` catalogued and unreachable until NET-1. P82b: the queue at **Enterprise & Networks ▸ Sponsors** — one built child under a section `NET-1` has yet to build, on `permission.community.read` rather than the section's key, so the Read-only Auditor can open it** | M |

## 26. Advertising, Promotions & Enterprise Brand Ads

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Campaigns: create, daily/monthly budget, geo/keyword/category/interest targeting, objective, photo/text, AI optimization, search & competitor & off-platform placement, pause/cancel, click/lead/spend/conversion reports | See ads | Campaign wizard & analytics — **P79 API: `/businesses/:id/ads/campaigns` (draft → submit → review; `permission.marketing.manage` + `ads.campaigns`), pause/resume/cancel, `…/report` (impressions, clicks, invalid clicks, spend, leads, conversions), `…/suggestions` (`AD_OPTIMIZER`, `none`, q517); billing member + invoices (`permission.billing.manage`); UI is TASK-093** | Campaign mgmt, budget limits, auction/ranking, moderation, tracking, billing — **P79: `/admin/ads` (`permission.ad.read`/`.manage`): review queue, suspend/reinstate, quality, advertisers, explained rules; `ads.budget_limits` (q506), postpaid daily invoices with `past_due` (q501, q516); competitor and off-platform placement not built (q503)** | Y M |
| Placements: homepage, search, event page, group page, mobile, product feed; CPM/CPC; impression/click limits; hide ads for premium members | See — **P79: search and the masonry inline; event page, group page and product feed via `GET /ads/serve`; `ads.free` answers `adFree: true`** | — | Ad inventory manager, premium ad-free entitlement — **P79: `ads.inventory` (closed by default, q504), "mobile" as the `platforms` targeting dimension (q505), per-campaign impression/click limits, per-viewer frequency cap** | Y M |
| Event Boost, Spotlight (profile boost), Featured placement in masonry | — | Buy — **P79: `POST /businesses/:id/ads/promotions` (prepaid, `boost`)** | Promotion products, approval, ranking override — **P79: `ad_packages` (ship empty), reviewed, served ahead of bids; Spotlight stays P68's consumable; an organizer's Event Boost is P87 (q502, q514)** | M B N |
| Enterprise: Enhanced Profiles, Showcase, Spotlight, Audiences, display/video/CTV/audio, retargeting, co-branded, dynamic content ads, Conversion API, Store Visits, call tracking | — | Enterprise campaigns | Network integrations, audience rules, creative engine, offline attribution, tracking numbers | Y |

## 27. Enterprise / Multi-location & Pro Networks

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Organization / brand account, multiple businesses, location grouping, bulk updates (profile, hours, photos, CTAs, highlights), brand & location ads, user/location permissions, multi-location analytics & surveys, lead routing, CRM/API, data feeds | — | Central dashboard | Parent-child hierarchy, import engine, aggregation, routing engine, feed manager | Y |
| Pro Network: create, profile, logo, header, description, links, unlimited groups, network admins, local organizers, sponsors, network/cross-group events, cross-group messaging, member analytics/exports, API | — | Network dashboard | Approve/manage, entitlement, limits, privacy controls, keys | M |
| Pro event templates, registration form builder (text/textarea/number/email/phone/dropdown/radio/checkbox/multi/date/required/conditional/consent), member segmentation & campaigns | — | Build/use | Field types, max questions, sensitive-field restrictions, retention, export/consent permissions | M |

## 28. Payments, Wallet & Money

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Stripe (web) + Apple/Google in-app billing (mobile), receipt validation, saved payment methods, billing profiles — **P78 (ADR-086): `/me/store/products|account-token|purchases|restore`; Apple signed transactions and Server Notifications v2 verified against Apple's roots, Play RTDN pushes authenticated by their OIDC token and re-read from the Developer API; subscriptions projected (grace entitles, billing retry/on hold do not), packs credited once and revoked on refund; store-price parity on every charge (`GET /admin/finance/store-parity`, q496); phone: Settings ▸ Plans & purchases (plans at the store's price, manage in the store, Restore purchases) and the deck's buy-more packs** | Pay | Payout account (Stripe Connect) | Gateway config, receipt validation, connected accounts, country restrictions, currencies | Y M B |
| Consumables: SuperSwipes, Spotlights, Notes packs, credits, wallet/ledger, expiry — built by P68: `GET /me/wallet` (each kind's allowance, live lots in spending order, the ledger), `GET /me/wallet/skus` (priced for the caller's country), `POST /me/wallet/purchases` (Stripe PaymentIntent, credited once on `payment_intent.succeeded`); `wallet_lots` + `wallet_balances` + the append-only `wallet_ledger`, the weekly `quota` cells becoming expiring grant lots (q388); coins are P102's (q389) (ADR-076) | Buy | — | Consumables catalog, package manager, pricing, expiration — `/admin/consumables` and §40 Subscriptions ▸ Consumables (`permission.plan.read`/`.edit`, audited): packs created off sale, country-else-global prices, on/off sale; no per-account wallet or manual credit (q397) | B |
| Gifts ("Gift this"), event cost-share settlements, RPS-loser charge, venue deposits | Pay/receive — **P77: settlements and the RPS-loser charge (`modules/commerce/settlements`, ADR-085)** | Receive payouts — **P77: `GET /businesses/:id/settlements` (`permission.billing.manage`): collected, both commissions, the transfer, a kept deposit; no payer named; **P77b:** business **Money** page** | Fee engine, split payments — **P77: the deposit is `depositPct` of the total, kept for a venue that accepted when the organizer cancels (`settlement.deposit_retained_on_cancel`)** | N |
| Organizer Money page: dues, ticket sales, donations, pending, paid/unpaid, refunds, payouts | — | View — **P77: cost-share settlements (`GET /events/:id/settlement`, `GET /me/settlements` `organized`): each party's paid/unpaid/refunded line, what was collected and whether the venue was paid; dues, tickets and donations are P86/P103; **P77b:** web `/events/:id/money` and `/settlements` (Events you organize)** | — | M |
| Super Admin finance: GMV, ticket/service-fee/subscription/ad revenue, refunds, chargebacks, failures, retries, coupons, taxes, credits, invoices (PDF), MRR/ARR, payouts, reconciliation, fraud alerts, webhook logs | — | — | Finance dashboard & consoles | Y M B |

## 29. Subscriptions, Plans & Entitlements (one plan builder for all modes)

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Consumer plans: Free · Plus (Meetup+ analogue) · Boost · Premium · Premium+ | Subscribe | — | Plan builder: name, description, price, weekly/monthly/annual, geo pricing, trial, intro offers, add-ons, upgrade path, grace period, tax | M B |
| Business/organizer plans: Free page · Upgrade package · Ads · Guest Manager · AI Receptionist/Host · Starter/Standard/Pro organizer · Enterprise | — | Subscribe | Same builder; category & country eligibility | Y M |
| Entitlement matrix (data-driven): unlimited likes, SuperSwipes/wk, Spotlights/wk, Notes/wk, Extend, Rematch, Backtrack, Liked You, advanced filters, Incognito, Travel, photo insights, fast-track, ad-free, badges, custom app icons, priority waitlist, full attendee list, unlimited DM, first announcements, fee exemption, groups_max, events_per_month, attendees_max, online/hybrid/recurring events, ticketing, dues, AI events, analytics, API, networks, branding, sponsors, registration forms, RAQ, reservations, portfolio, licenses, receptionist, kiosk, highlights, ads, AI assistant, Menu Vision, **Date Event, RPS challenge, gifts, events per month** | Enjoy | Enjoy | Feature-to-plan mapping, quotas, weekly reset scheduler, credit expiry | Y M B N |
| Lifecycle: renewals, cancellation & reasons, upgrades/downgrades, refunds, failed-payment recovery, purchase history, revenue analytics, snooze keeps subscription | Manage | Manage | Subscription console | Y M B |

## 30. Verification & Identity

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Photo/selfie verification (mandatory by region), badge, auto compare + human review, retries, rejection, risk-triggered, under-age detection, ask match to verify | Verify | — | Console, geo rules, AI config, review queue, retry/enforcement — **P70 built the API** (ADR-078): `/me/verification`, the `/admin/verification` queue (`permission.verification.read`/`.review`), `photo_verification`/`photo_verification_required` flags, `verification.photo_rules` (no automatic decision until thresholds are set, q408), under-age → T&S case, ask match via `/me/dating/matches/:id/verification-request`; screens are TASK-072–074 | B |
| Government ID (passport, license, permit) + selfie, third-party provider (e.g., Veriff), country availability, ID badge | Verify | — | Identity manager, accepted docs, provider config — **P70:** `verification.id_provider` (`veriff`, secrets in the environment), `verification.id_accepted_documents` per region, the `id_verification` flag as country availability, `POST /webhooks/veriff` | B |
| Business verification, license verification, organizer verification | — | Submit | Workflows, validation — **P70:** organizers submit at `/me/verification/organizer`, decided in the existing `/admin/verifications` queue; no organizer badge is named yet (PRD §12 q416) | Y M |

**Super Admin console (P74 · TASK-074, ADR-082):** Trust & Safety ▸ Verification — the review queue (tabs per status; **under-age escalations** in every status through `GET /admin/verification/attempts?underage=true`), the **compare view** (selfie beside the profile's photos behind signed URLs, score, signals, the under-age case link), approve/reject with a rejection code and an audited reason (`permission.verification.review`), the account's history and risk-triggered re-verification; the `verification.*` and `trust.location_spoof_rules` rows through the config editor and the three flags read-only.

## 31. Trust, Safety & Moderation (unified)

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Report: user, business, group, event, message, comment, discussion, photo/video, review, response, Q&A, collection, listing, Talk post, call, product, gift | Report | Report | Report-reason CMS, unified case queue | Y M B N |
| Case model: ID, entity, reporter, reason, evidence, priority, assignee, status, actions, notes, appeal, audit | — | — | Moderation queue, routing, escalation, tiered review, appeals | Y M B |
| Actions: ignore, warn, remove content, suspend, ban, suspend/close group, cancel event, restrict messaging/event creation, freeze payments, refund attendees, revoke badges | — | — | Enforcement console | Y M B |
| Automated: spam, fake-profile & fake-review detection, scam/financial-solicitation, hate/harassment, Deception Detector (behavior/device risk scoring, model versioning), Private Detector, weapons/QR/stolen-photo detection, duplicate listings/groups, fraud flags, location spoofing | — | — | Model config, thresholds, feedback dashboards, ML admin | Y M B |
| Group approval queue & business submission queue | — | Submit | Queues with policy scan | Y M |
| Moderation audit log (immutable) | — | — | Full history | Y M B |

## 32. Notifications (unified engine — email / SMS / push / in-app inbox)

| Trigger family | Examples | Super Admin | Src |
|---|---|---|---|
| Account | registration, verification, security alert, deletion, billing failure, renewal | Template → subject → body → localization → trigger → enabled → sender → channel → delay (immediate/scheduled/batched) → audience → frequency → throttle → retry | Y M B |
| Reviews & content | new review, reply, comment, like, new photo, discussion, Q&A answer, moderation result | same | Y M |
| Business | lead, quote reply, message, reservation confirm/reminder, waitlist/table ready, ad threshold, approval | same | Y |
| Events | new event, update, cancel, reminder, RSVP confirm, waitlist promotion, join request/approval, organizer broadcast, saved-event update, event RSVP | same | Y M |
| Dating | new match, message, new like, expiring match, profile activity, SuperSwipe received | same | B |
| **New** | event invitation (form), counter-proposal, approval/rejection, RPS challenge, RPS accepted/declined, RPS cycle start + 30-min countdown reminders, RPS result, gift received/redeemed, wishlist item gifted — **P60: all seven RPS templates carry copy; accepted, cycle opened, countdown and result fire from `modules/game`** | same | N |
| User preferences | per-category email/push/SMS/inbox toggles, marketing opt-in/unsubscribe, suppression list, deep links | Category manager, compliance | Y M B |
| Organizer broadcasts | all members, attendees, RSVP yes/maybe/waitlist, custom segments, network broadcast, Mailchimp-style export | Permissions, segment builder, email provider, throttling | M |

## 33. AI Features (single AI administration)

| Feature | Consumer | Business/Organizer | Super Admin | Src |
|---|---|---|---|---|
| Assistant / business Q&A, natural-language & voice search, business summaries, review highlights & insights, Popular Offerings/dishes, Menu Vision, photo recognition, project categorization, response-quality badges, AI videos/narration, personalized discovery, smart service suggestions | Use — **P84b: the summary, the review highlights and the Popular Offerings are **one** model call per listing, written by `api-worker` into `business_ai_digests` and read back by the listing page and every result card — never computed on a read, and never indexed. An offering is picked **by tag** from the listing's own products and keeps the platform's name for it; a highlight names the review it came from; a summary that cites nothing it was shown is refused. Menu Vision, photo recognition and response-quality badges are TASK-085's and TASK-099's. **P84e draws all three: the listing page carries the summary, the quoted highlights and Popular Offerings under one heading of their own — beside `description`, never instead of it — with an attribution line that names the machine and the date it wrote; the result card's `snippet` is the summary wherever there is one (q589) and its offerings ride the same card. `ai.enabled = false` withdraws every one of them in the same breath, which is the half nobody could check while nothing rendered a digest** | Maintain data | Provider/model config, prompts, RAG, vision, speech, TTS — **P84b: `business.ai_digest_*` (prompt key named and unregistered, grounding, refresh rule, nightly sweep) and the `ai_business_digest` flag, shipped **off** and asked **twice** — by the job that writes and by the read that renders, because a paragraph a model wrote is what an operator turning AI off means to stop seeing. The prompt carries **no feature key**: §29 sells no tier of this and a nightly job has no account, so a key would refuse every rebuild at `can()`'s `plan` step** | Y |
| AI event generation & description writing | Use — **P84a: `POST /events/ai-generate` drafts a title and a description from one sentence; the limits this deployment saves are sent to the model *and* enforced, and nothing is truncated. Every failure is a 503 that hands the generation back, because `@Requires('event.ai_generate')` is a quota the guard already spent** | Use | Prompts, token & daily limits, plan entitlement, quotas — **P84a: `event.ai_draft_prompt_key` (named, unregistered), `event.ai_draft_timeout_ms`; the limits are `ai_prompts`' own `token_limit`/`daily_limit` and the quota is §29's `event.ai_generate`. The console is **AI ▸ Models/Prompts**, where the prompt is written, previewed against the scrubber and turned on, and the generation panel on the AI landing (P84d). **P84e drove both consumer routes in a browser for the first time and found the key was sold to the **organizer** audience alone — so with no organizer default plan the description button and the planner rendered for nobody who creates events here (q598, `venue.book`'s bug second time). The planner is a section of the event form that suggests a venue, Theme products and a split and **applies nothing**: each section links to the form that owns it (ADR-096 §6, q587). **P84f draws both on the phone: the description button sits beside the field it fills (the title is discarded — the organizer typed one to make the draft) and the planner is the first section of the event form, each drawn only where `can()` allows and each with the one sentence a quota-gated 503 deserves**| M |
| AI profile guidance, photo feedback, Best Photo, Bee dating assistant, Review Before Send, Deception & Private Detector | Use — **P84c: profile guidance, photo feedback and Best Photo are §2's row above, one capability (`photo.insights`) because §29 sells one cell. They are the first callers of `AiEnginePort.vision()`, which is `run()` with pixels: the same four gates, a capability the *caller* names (a row's own would let a typo send photographs to the chat vendor), and `ai.max_images_per_call` refusing rather than truncating. Review Before Send is P71's; the Bee assistant is P105's and the detectors P85's. **P84e puts both beside `/profile/preview`, where the question they answer — how does this look to somebody else? — is already the page's. Each is a **button**, never a page read: the photo one sends pixels and is billed per image, so a read would bill a vendor for every visit somebody paid to their own profile (q601). Best Photo **highlights and never reorders** (q594). **P84f puts the same two buttons at the foot of the phone's profile *editor* — the phone has no preview screen, and the fields and photographs the advice is about are there (q606). With no photographs the photo ask is not offered at all and the screen says why, because a vision call is billed per image** | — | Model deployment, guardrails, cohorts/experiments, quality dashboards — **P84c: the guardrails are `ai_prompts.guardrails_json` as ever, and **nothing about an image is scrubbed** — `scrubPii` reads text, so what a model is shown is the caller's decision. Cohorts are ADR-015's `beta` + `targeting.cohort`** | B |
| **New:** AI event planner (suggest venue/products/cost split), AI gift suggestions, RPS trash-talk bot (optional) | Use — **P84a: `POST /events/:eventId/ai-plan` suggests a bookable venue, Theme products and a legal split and **writes nothing**; `GET /gifts/suggestions` suggests presents grounded only in the recipient's public wishlist and public interests. Both pick **by tag** from candidates they were offered, so nothing invented survives. The trash-talk bot is **P84c: `rps_trash_talk`, shipped off — one generated line per resolved cycle, written by a job into `rps_cycles.banter` and shown to **both** seats. Platform copy, never a message one player composes for the other: PRD §12 q340 forbids *relaying* a player's free text, and this is published, the standing `outcomeTextFor` already has. The model is shown a scoreboard with no name in it, and a line over `rps.trash_talk_max_length` is refused rather than cut. **P84e draws it on the resolution sheet, labelled `commentary` — a sentence under a player's name would be the chat channel q340 exists to prevent. A line is written *after* the cycle it is about resolves, so the sheet takes it from the record when the announcement carried none; gift suggestions are a button on somebody else's profile and never on your own. **P84f draws all three on the phone: the banter line on `RpsResultSheet`, labelled `commentary` in the web sheet's own words; the planner as an event-form section; and gift ideas on a screen the phone did not have — `/u/:userId`, built as the minimum twin of the web's, because §33's own sentence names a surface and `apps/mobile` had none (q605). Each suggestion opens the web checkout, which is where the card form stays (q474)** | — | Prompt config, flags — **P84a: `ai_event_planner` and `ai_gift_suggestions`, both gating nothing and both shipped **off**; `event.ai_plan_*` and `gift.suggest_*` (the `*_candidates` keys are the cost lever)** | N |
| Usage/cost/errors/logs; disable AI globally | — | — | AI dashboard — **P84c: `GET /admin/ai/usage|cost` now slice by **account** as well as day, prompt and model, which is what `AI_USAGE_DIMENSIONS` had named since P27 and nothing had read. It is the only **bounded** slice: the costliest accounts by name, everything below the cut **summed** into `(other accounts)` so the column reconciles against the total, and calls with no account under `(platform)` — which on a deployment running the unattended prompts is most of the bill. The console itself is **AI ▸ Usage/Cost** (P84d), which renders the account slice with `(platform)` and `(other accounts)` marked as the summary rows they are and linked as nothing** | Y M B |

## 34. Analytics & Reporting

| Audience | Metrics | Src |
|---|---|---|
| Business dashboard | page views, impressions, ad impressions/clicks, website clicks, calls, messages, quotes, reservations, waitlist, directions, orders, leads, response rate/time/quality, spend, CPC, conversions, traffic source, day/hour, competitor insights, multi-location, **product likes/wishlists/ratings/gifts, events booked as venue, theme usage** | Y N |
| Organizer / Pro dashboard | members, growth, events, RSVPs, attendance, no-shows, waitlist, ratings, reviews, revenue, dues, ticket sales, network growth, group/event comparison, engagement, most/least active, registration data, exports | M |
| Super Admin platform | **revenue by stream (§39)**, users (total/new/DAU/WAU/MAU), businesses, groups, organizers, events, RSVPs, attendance, reviews, searches, leads, restaurants, messaging, ads, subscriptions (MRR/ARR/ARPU/churn), consumables, AI usage/cost, moderation, fraud, geography, API, system health, recommendation CTR/conversions, **event funnel (created→sent→accepted→confirmed), counter-proposal rate, RPS games/forfeits, gift GMV** | Y M B N |
| Dating funnels | likes, matches, chats, calls, Notes, SuperSwipes, Spotlights, verification rates, feature adoption, A/B results | B |

_P75 built the Dating funnel as far as its producers exist: `jeiger.dating.funnel{step}` and `analytics_events` rows (`dating_funnel.<step>`) for likes, passes, Backtracks, SuperSwipes, Notes, matches, first moves ("chats"), the match lifecycle and photo/ID verification, on the Grafana dashboard `jeiger-dating-funnel` beside the Event funnel's date rows and the RPS match endings. Calls (`SOC-3`), Spotlights as adoption, feature adoption and A/B results have no producer yet and no panel; the per-audience dashboards over `analytics_events` are TASK-089's._

## 35. CMS, Editorial & Navigation

| Feature | Super Admin | Src |
|---|---|---|
| Homepage hero, headings, sections, **masonry feed rules**, featured categories/businesses/products/events/groups/cities, Hot & New, collections, city guides, editorial stories, banners, testimonials | Editorial CMS | Y M N |
| Landing pages (organizer, Plus, Pro, pricing, advertising), FAQ, help center, about, careers, blog, contact | Page CMS | Y M |
| Legal: terms, privacy, community guidelines, safety policies; SEO metadata | Legal/SEO CMS | Y M |
| Prompts, interests, Opening Moves, Question Game, report reasons, snooze/away statuses — content catalogs | Content CMS + localization | B |
| Navigation: web/mobile/footer, logged-out/member/organizer/Pro menus, order, icons, URL, role/plan/country/flag visibility | Navigation manager | M |
| Email/push/app announcements, seasonal campaigns | Campaign manager | Y M B |

## 36. Integrations & API Administration

| Integration | Purpose | Src |
|---|---|---|
| Maps/geocoding · Elasticsearch/OpenSearch · Stripe · Apple/Google billing · Twilio (SMS/voice) · SendGrid/Brevo · FCM/APNs · LLM / vision / STT / TTS providers · POS · CRM · Zapier · Zoom · reservation & ordering providers · Mailchimp · CAPTCHA · Veriff · GIF provider · RTC (voice/video) · analytics/BI · S3/object storage · CDN · **Colyseus game server** | Keys, rate limits, provider priority, webhooks (retries, logs), error logs | Y M B N |
| Public API: applications, keys, OAuth clients/secrets, scopes, rate limits, usage, revoke, versions; Places-style, Leads, Events, Products APIs | Developer console | Y M |

## 37. Feature Flags & Experiments

| Feature | Super Admin | Src |
|---|---|---|
| Flag states: enabled / disabled / beta / % rollout; targeting by country, city, user type, business category, plan, group, network, device, platform (web/iOS/Android) | Flag manager | Y M B |
| Examples: `ai_assistant`, `menu_vision`, `friends_enabled`, `qr_checkin`, `hybrid_events`, `event_reviews`, `member_dues`, `opening_moves`, `ai_photo_feedback.US`, `travel_mode`, **`date_events`, `rps_challenge`, `gift_this`, `masonry_home_v2`** | — | Y M B N |
| A/B tests & cohorts (Bee pilot, Suggest a Date, Liked You layouts) | Experiment manager | B |

## 38. Global System Configuration, Roles & Audit

| Feature | Super Admin | Src |
|---|---|---|
| Site name, logo, favicon, brand colors, currency, date/time formats, default radius, result count, rating scale, review min length, media limits, category/service limits, quote expiry, reservation intervals, waitlist limits, messaging limits, throttling, AI models/prompts, moderation thresholds, ranking/recommendation/ad weights, tax, commission/fees, maintenance mode, API versions, cron jobs, file uploads, security | Central settings | Y M B |
| Dating rules: `match.default_expiry_hours`, `match.extend_hours`, `match.extend_limit`, daily like quota, `discover.recommended_count`, refresh time, snooze durations | Config tables | B |
| **New rules:** `rps.best_of`, `rps.cycle_minutes`, `event.max_participants`, `event.counter_proposal_max_rounds`, `event.invite_expiry_hours`, cost-share % steps, gift limits, masonry featured ratio | Config tables | N |
| Business-side RBAC: Owner → Administrator → Manager → Marketing → Customer Service → Restaurant Host → Analyst → Billing Only; organizer roles (§10); team invite/remove, location access, job title, per-module access, audit | RBAC engine | Y M |
| Internal admin roles: Super Admin, Business Verification, Content Moderator, Review Moderator, Customer Support, Advertising, Restaurant, Finance/Billing, Community Manager, AI, Analytics, Enterprise Account Manager, Developer/API, Security, Trust & Safety, Read-only Auditor | Roles & permissions | Y M B |
| Customer support console: user search (ID/phone/email), profile viewer, account/verification/subscription/entitlement status, match & conversation viewer (restricted), device/login/location history, moderation history, appeals, refunds, data requests | Support console | B |
| Immutable audit log of every admin action | Audit logs | Y M B |

## 39. Monetization & Revenue Streams (JEIGER revenue engine)

Every stream below maps to an admin component so pricing, fees and eligibility are data, not code. Streams already described elsewhere (Ads campaigns §26, page upgrades §25, subscriptions/consumables §28–29, ticket & dues fees §14, event boost §11) are referenced, not repeated.

| Revenue stream | Who pays | Consumer / Business Dashboard | Super Admin | Src |
|---|---|---|---|---|
| **Ad auction & CPC engine** (bids for high-intent local queries; sponsored placement above organic; competitor-page ads; RAQ-lead ads) | Businesses | Set bids/budget; self-service from a low daily minimum; monthly packages | Auction model (bid × quality × relevance), CPC floors/ceilings, package catalog (e.g., self-serve daily minimum, monthly bundles, Ads+Upgrade bundle), placement inventory, pacing, invalid-click filtering — **P79: `rank = eCPM × quality × relevance` (`rankAdCandidates`), floors/ceilings as the `ad_cpc`/`ad_cpm` rows' `min`/`max` (first price, q508), Redis pacing, invalid-click filtering (q509); package catalogue for promotions (`ad_packages`)** | Y |
| **Syndicated / off-platform advertising** | Businesses | Opt-in to network reach | Third-party network integrations, revenue-share with networks, syndication reporting | Y |
| **Email & newsletter advertising** (ads inside JEIGER emails to free members) | Advertisers | Buy email placements | Email ad inventory, slot manager, frequency caps, suppression for premium members, reporting | M |
| **Pay-to-remove-ads conversion** (ad-free as a paid perk) | Members / businesses | Upgrade prompt on ad slots | Ad-free entitlement rules, conversion analytics (ad impression → upgrade) — **P79: `ads.free` checked on every serve; the answer says `adFree: true`** | M B |
| **Certified Partner Program** (RepairPal-style: certified network membership + referral commission, extensible to any service vertical) | Service businesses | Apply for certification, pay monthly membership, accept referred jobs, report job value | Program builder per category (criteria, audits, badge), membership fee, referral commission engine (% of job revenue or fixed fee), fair-price estimate tool config, payout/claw-back, dispute | Y |
| **Restaurant SaaS add-ons** (Guest Manager, Guest Experience Survey, Kiosk, AI Host/Receptionist as monthly add-ons) | Restaurants / businesses | Subscribe per location | Add-on catalog, per-location pricing, bundling, trials | Y |
| **Enterprise / branded profiles & enterprise ads** | Multi-location companies | Enterprise plan | Enterprise contract manager, custom pricing, invoicing terms, account managers | Y |
| **Places-style API monetization** (tiered plans e.g., Base / Enhanced / Premium + per-call overage) | Developers / companies | Developer portal: pick plan, keys, usage & billing | API plan builder (included calls, rate limits, fields per tier), metering, overage pricing, invoicing, usage dashboards, abuse controls | Y M |
| **Data licensing** (reviews, location data, product/event/attendance insights, anonymized aggregates) | Enterprises | Request dataset / license | Dataset catalog, licensing terms, anonymization & consent rules, delivery (feed/export), license invoicing, audit | Y M |
| **Transaction commissions & partner revenue-share** (food ordering/delivery, reservations, appointments, integrated services, venue bookings from events, "Gift this", cost-share settlements, RPS-loser payments) | Integration partners / transacting users | See fees at checkout; partner dashboard for reconciliation | Commission engine per transaction type & partner (%, fixed, tiered), attribution (originating surface), partner contracts, settlement & reconciliation, revenue reports | Y N |
| **Organizer & Pro subscriptions incl. per-group Pro charges** (Starter free-for-first-time, Standard monthly/6-mo/annual, Pro per group) | Organizers / organizations | Subscribe; group count drives price | Per-seat/per-group pricing model, eligibility for free Starter, regional pricing, promotions (extends §29) | M |
| **Premium value drivers** (branding tools, analytics & data tools, mailing-list export, sponsorship management, prioritized support, early access) | Pro / Plus customers | Included in tier | Entitlement mapping, support-tier routing (priority queue SLA), early-access flags | M |
| **Subscription bundles & lifetime plans** (weekly / monthly / 3-6-12-month / lifetime one-time) | Users | Choose duration; lifetime purchase | Duration catalog, lifetime plan (non-renewing, perpetual entitlement, refund policy), store-product mapping (Apple/Google SKUs) | B |
| **Dynamic pricing engine** (price varies by location, plan length, tier, package size, platform, promotion, cohort) | Users | See localized price | Price books per country/currency/platform, price tests (A/B), promo & intro offers, store-price parity rules, price-change scheduling | B M |
| **Visibility boosts & profile promotion** (beyond weekly credits) | Users | Buy | Boost SKUs, duration/multiplier, regional pricing (extends §15/§26) | B |
| **Virtual goods & RPS economy** (cosmetics, animations, badges, coins — non-gambling; no cash prizes) | Users | Buy/earn | Virtual-goods catalog, coin wallet, sink/source balance, compliance guard (no wagering), revenue reports (see §13) | N |
| **White-label / multi-brand deployments** (Badoo-style sub-brands or regional brands on the same JEIGER core) | Brand operators | Brand admin | Brand/tenant manager (domain, theme, feature set, pricing, payment accounts), cross-brand reporting | B |
| **Third-party technology / SDK licensing** (RPS game engine, matching engine, review engine embedded in partner apps) | Third parties | Partner console | SDK license manager, keys, usage metering, revenue-share | B |
| **Partnerships & affiliates** (brand partnerships, affiliate links on products/venues, co-marketing) | Brands / partners | Affiliate link generation for businesses | Partner registry, affiliate program (commission rules, tracking codes, cookie windows), payouts, fraud checks | B Y |
| **Gift economy fees** ("Gift this" service fee, gift card float) — **P76: streams `gift_fee` (on top) and `commission_gift` (at payout), regional, fixed at purchase** | Gift buyers | See fee — **P76: `GET /gifts/quote`** | Gift fee rules, unredeemed-gift policy, breakage accounting — **P76: `gift.breakage_policy` (refund_sender default), breakage counted on Money ▸ Gifts (PRD §12 q464)** | N |
| **Revenue attribution & finance analytics** | — | Business: spend vs. results | Revenue by stream / region / plan / surface, GMV vs. net revenue split (e.g., dues processing charge vs. platform retained fee), cohort LTV, ARPU/ARPPU, take-rate dashboards, forecasting | Y M B |

**Rule:** every fee (ad CPC, commission %, service fee, API overage, referral commission, gift fee, virtual-goods price) is a row in a `fee_schedule` table keyed by `stream × region × plan × partner × effective_date`, so JEIGER can change monetization without redeploying.

---

## 40. JEIGER Super Admin Navigation

```
Dashboard
Users            ├ Consumers ├ Business Owners/Staff ├ Organizers ├ Plus/Premium ├ Elite/Recognitions ├ Verification ├ Suspended/Banned
Profiles         ├ Field Catalog ├ Interests/Topics ├ Prompts & Opening Moves ├ Media
Businesses       ├ All/Pending/Claimed ├ Verification & Licenses ├ Duplicates & Edits ├ Categories/Services/Amenities/Attributes ├ Venues ├ Products
Home Feed        ├ Masonry Rules ├ Featured Products ├ Card Actions (Likes/Wishlists/Ratings/Gifts)
Groups           ├ All ├ Pending Approval ├ Private ├ Roles ├ Discussions ├ Group Reviews
Events           ├ All ├ Meetup Events ├ Date Events ├ Community/Elite ├ Online/Hybrid/Recurring ├ Paid ├ Templates ├ Cost-Share Proposals ├ Venue Bookings
Games            ├ RPS Rooms ├ Rules ├ Results & Forfeits ├ Leaderboards ├ Cheat Reports
RSVPs & Attendance ├ RSVPs ├ Waitlists ├ Tickets ├ QR Check-ins ├ No-shows
Dating           ├ People Feed ├ Discover ├ Matching Rules ├ Liked You ├ Notes/SuperSwipes/Spotlights ├ Travel/Snooze/Incognito ├ Share Date ├ Bee/Experiments
Content          ├ Reviews ├ Photos/Videos ├ Q&A ├ Collections/Wishlists ├ Business Posts ├ Talk ├ Comments
Social           ├ Messages ├ Calls ├ Friends ├ Followers ├ Blocks
Discovery        ├ Search ├ Ranking ├ Filters ├ Trending ├ Recommendations ├ Featured
AI               ├ Assistant ├ Search ├ Summaries/Insights ├ Vision ├ Receptionist/Host ├ Profile/Photo Guidance ├ Safety Models ├ Models/Prompts ├ Usage/Cost
Services Marketplace ├ Projects ├ Quotes ├ Leads ├ Matching ├ Appointments ├ Guarantees
Restaurants      ├ Reservations ├ Waitlists ├ Guest Manager ├ Tables/Floor Plans ├ Kiosks ├ Menus/Ordering ├ Surveys
Advertising      ├ Advertisers ├ Campaigns ├ Placements ├ Boosts/Spotlights ├ Enterprise Ads ├ Audiences ├ Attribution
Enterprise & Networks ├ Brands/Organizations ├ Locations ├ Bulk ├ Pro Networks ├ Sponsors ├ Segments
Subscriptions    ├ Plans ├ Entitlements ├ Quotas ├ Consumables ├ Pricing/Geo ├ Lifetime Plans ├ Trials/Coupons ├ History
Monetization     ├ Revenue Streams ├ Ad Auction & CPC ├ Commissions & Rev-Share ├ Certified Partner Program ├ Data Licensing ├ API Plans & Metering ├ Partnerships/Affiliates ├ Dynamic Pricing ├ Virtual Goods ├ White-label Brands
Money            ├ Transactions ├ Tickets/Dues/Donations ├ Gifts ├ Cost-Share Settlements ├ Refunds ├ Payouts ├ Disputes ├ Revenue
Trust & Safety   ├ Reports ├ Moderation Queue ├ Verification ├ Spam/Fraud/Deception ├ Appeals ├ Rules ├ History
Notifications    ├ Templates ├ Email ├ SMS ├ Push ├ Inbox ├ Triggers ├ Campaigns
CMS              ├ Homepage ├ Landing Pages ├ Featured Content ├ Help/FAQ ├ Legal ├ Navigation ├ SEO ├ Localization
Analytics        ├ Platform ├ Consumer ├ Business ├ Organizer ├ Dating ├ Events & RPS ├ Revenue ├ Geographic
Locations        ├ Countries ├ States ├ Cities ├ Neighborhoods ├ Service Areas
Integrations     ├ APIs/Keys/OAuth ├ Webhooks ├ Maps ├ Payments ├ Email/SMS/Push ├ AI Providers ├ POS/CRM ├ Zoom ├ Game Server
System           ├ Feature Flags ├ Experiments ├ Global Settings ├ Roles & Permissions ├ Support Console ├ Audit Logs ├ Security ├ Cron ├ Health ├ Maintenance
```

_P74 built Dating (every child but Bee/Experiments, which is TASK-105's) and Trust & Safety ▸ Verification; Dating's node now asks `permission.dating.read`, the key its routes ask._

_P82b built Content ▸ Business Posts and Enterprise & Networks ▸ Sponsors. The sponsor child asks
`permission.community.read` rather than its section's `permission.enterprise.manage`, because that is what
`/admin/sponsors` asks — a nav permission only decides what to *offer*, so a node naming the wrong one tells
an operator who can work the queue that they cannot, and nothing else catches it._

_P83d built Content ▸ Q&A (`/content/q-a`, plus a thread page that gives the answer-level removal its only caller). It asks the section's `permission.content.moderate`, which is what `/admin/qa/*` asks. Everything §20 puts under the Super Admin except moderation is a `qa.*` config row or a flag with an audited editor already, so the page explains those and links to it — `grants` is empty and asserted so, because §29 sells no Q&A tier and a feature key invented for it would refuse every account at `can()`'s `plan` step._

_P84d built the whole **AI** section — the landing (§33's two rows that §40 gives no node: the event
description drafter, the planner, gift suggestions and the trash-talk bot) and eight of its nine children,
over `/admin/ai/*` and `/admin/ai/prompts/*`, which P27 built and nothing had ever called. **Receptionist/Host**
takes the placeholder and names TASK-099: it is the one child with no API of any kind, while Vision and Safety
Models each have half a feature and render what is real beside the task that owns the rest. Two children own no
config row at all — Assistant's `qa.*` rows belong to Content ▸ Q&A and Safety Models' `messaging.review_*` to
Dating ▸ Matching Rules, which P74 claimed *naming this node* as somebody else's future work (PRD §12 q446) — so
each names them and links there rather than offering a second editor. Where the split is invisible to a test is
recorded as q597._

_P84e built the consumer and dashboard surfaces for every P84 feature: `apps/web`'s listing digest and
result-card offerings, the event form's AI description button and planner section, gift ideas on somebody's
profile, profile guidance and photo feedback beside `/profile/preview`, the trash-talk line on the RPS
resolution sheet — and `apps/business`'s AI lead summary at the top of an inbox thread. Two rules hold across
all of them. **Stored text is withdrawn by the kill switch and says a machine wrote it**; **an ask that calls a
model is a button, never a page read**, because a read is a vendor bill per view (q601). Driving them found
that `event.ai_generate` was unreachable for every consumer (q598) and that `@Optional()` was injecting
`undefined` into seven classes that asked `=== null`, one of which had made the reindex script unbootable
since P82 (q599, answering q584)._

_P84f built the same surfaces on the phone, and the question each one raised was **where**. `apps/mobile` had
no screen for somebody else's profile at all, which is where §33 says gift ideas live — so it gained the
minimum twin of the web's `/u/:userId`, reading the same route, with the friends list opening it (q605); the
web's guidance and photo panels sit beside `/profile/preview`, which the phone does not have, so both go at the
foot of the **editor**, where the fields and the photographs are (q606); the description button sits beside the
field it fills and the planner is the event form's first section. What moved to `@jeiger/contracts` first is
the part a second copy could get wrong: which `can()` steps an AI surface words for itself (`aiDenialStep` —
`stepOf`, written verbatim twice in `apps/web`) and whether an answer is worth drawing at all (`hasGiftIdeas`,
`hasProfileGuidance`, `hasPhotoInsights`, the last because `best` and `notes` fail independently). The banter
line reached `packages/ui-native`'s result sheet in the web sheet's own word — `commentary` — because that is
q340's requirement rather than a style choice._

_P80 built the API behind Services Marketplace (`/admin/services/*`: questionnaires, projects, leads and quotes, appointments, rules, a business's metrics); its node now asks `permission.services.read`; the console is TASK-095's._

## 41. Coverage checklist (source sections → this document)

| Source | Original sections | Covered in |
|---|---|---|
| Yelp 1–44 | Auth, listings, add-business, search, cards, detail page, AI, reviews, gamification, media, collections, social, Q&A, RAQ, Receptionist, reservations, waitlist, Guest Manager, kiosk, survey, Host, menu, inbox, upgrades, Connect, portfolio, ads, enterprise ads, analytics, team, multi-location, notifications, moderation, taxonomy, eligibility, plans, billing, CMS, geography, integrations, dashboard, settings, flags, roles, nav | §1–3, 5, 7–9, 11, 14, 16–26, 28–38 |
| Meetup 1–56 | Accounts, interests, location, search, groups, privacy, membership, roles, events, types, recurring, online, RSVP, waitlist, attendees, QR, comments, discussions, DM, friends, notifications, broadcasts, media, reviews, reputation, dues, tickets, fundraising, money, plans, Meetup+, Starter/Standard/Pro, networks, templates, branding, sponsors, forms, segmentation, analytics, recommendations, calendar, ads, boost, safety, queue, approval, payments, API, AI, CMS, nav, flags, principle | §1–5, 10–11, 14, 16–19, 25–29, 31–38 |
| Bumble 1–38 | Auth, profile, Opening Moves, People, filters, Discover, matching, extend/rematch, Liked You, Notes, SuperSwipe, Spotlight, chats, calls, photo/ID verification, safety, Private Detector, Review Before Send, Deception Detector, Share Date, Snooze, Incognito, Travel, notifications, recommend, Instant Match, Boost/Premium/Premium+, consumables, subscriptions, AI guidance/photo, Bee, Suggest a Date, support, config | §1–2, 4, 11, 15, 17, 19, 26, 28–33, 37–38 |
| Monetization (Yelp/Meetup/Bumble revenue streams) | Ads CPC/auction, sponsored & competitor placement, syndicated ads, page upgrades, enterprise profiles, RepairPal-style membership & referral commission, survey add-on, Places API tiers, data licensing, food-ordering commissions, transaction fees/rev-share, organizer & Pro subscriptions, per-group charges, Meetup+, ticket fees, payment fees, ads & email ads, promotion, branding/analytics upsell, Boost/Premium/Premium+, consumables, bundles, lifetime plans, Badoo-style sub-brands, advertising, partnerships, affiliates, third-party tech revenue | §26, 28–29, **39** |
| JEIGER add-ons | Masonry home, card actions, Create Event dropdown, Meetup Event form, Date Event form, cost-sharing schemes, invitation/counter-proposal workflow, RPS best-of-3 with 30-min cycles, notifications, admin CRUD & visualization | §6, 11–13, 22, 24, 28–29, 32–35, 37–39 |
