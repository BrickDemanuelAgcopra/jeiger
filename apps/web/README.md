# @jeiger/web

The consumer web app — `web-consumer` in PDD §16. Next.js 16 App Router,
Turbopack, React Compiler, typed routes.

**Implemented by:** P28 · TASK-028 · **ADR-035**

## Running it

```bash
pnpm infra:up                                  # Postgres, Redis, Cassandra, OpenSearch, MinIO
pnpm --filter api db:migrate && pnpm --filter api db:seed
pnpm --filter api start                        # the API this app talks to
cp apps/web/.env.example apps/web/.env
pnpm --filter @jeiger/web dev                  # http://localhost:3000
```

| Script        | What it does                                                                     |
| ------------- | -------------------------------------------------------------------------------- |
| `dev`         | `next dev` on port 3000                                                          |
| `build`       | `next build` — emits `.next/standalone`, which the Dockerfile copies             |
| `start`       | `next start`. For the **deployed** shape use `node scripts/serve-standalone.mjs` |
| `lint`        | oxlint over `src` and `e2e` (ADR-008)                                            |
| `typecheck`   | `tsc --noEmit`                                                                   |
| `test`        | Vitest, jsdom — the pure logic and the components                                |
| `test:bundle` | Greps the **built** chunks for server-only values. Needs `build` first           |
| `test:e2e`    | Playwright. Builds, serves the standalone output, runs Chromium + WebKit         |

## How a request flows

```
browser → proxy.ts ─ nonce, CSP, security headers, CSRF mint, auth redirect
        → page (Server Component)   reads the session, calls can(), renders
        → Server Action / BFF route CSRF → zod → auth check → apps/api
        → apps/api                  @Requires() re-runs the whole can() pipeline
```

Authorisation happens **twice** and neither time is in the proxy: the proxy
decides _routing_ on whether a session cookie exists, and the API decides
_access_. A forged cookie therefore buys a rendered page frame whose every
request 401s.

## The five rules worth knowing before editing

1. **The browser never holds a token.** The access token is an `HttpOnly`
   cookie; `lib/server/*` is the only code that reads it, and every module there
   starts with `import 'server-only'` so a Client Component importing one fails
   the build. `Viewer` is the shape that may cross the boundary, and it carries
   no token, no email and no phone.
2. **Every mutation is CSRF-checked twice** — a signed double-submit token and
   an `Origin` check. The token is minted in `proxy.ts`, because a page render
   may not set a cookie.
3. **Gate on `can()`, never on a plan name.** `<Gate feature="…">` on the
   client, `can()`/`gateAll()` on the server; both run the SDK from
   `@jeiger/contracts` against the same resolver `@Requires()` uses. Resolve
   server-side and pass `initial` so the control is right on first paint.
4. **No design values here.** `globals.css` imports Tailwind, the preset and
   `@jeiger/ui/styles.css`, in that order (ADR-012). A colour in this app's
   source is a bug.
5. **Only `NEXT_PUBLIC_*` reaches the browser**, and `test:bundle` proves it
   against the built chunks rather than the source.

## Two consequences of the CSP that will surprise you

**Every route is dynamically rendered.** The root layout reads the nonce from
`headers()`, and `instant = false` is declared there for the whole tree. A
nonce-based CSP and a prerendered static shell are mutually exclusive: the shell
is built with no request, so its scripts would carry no nonce.

**`"use cache"` caches data, not pages.** `lib/server/cached.ts` holds the
anonymous reads (OAuth providers, public flags) with `cacheTag` + `cacheLife`;
Server Actions invalidate with `updateTag`. A `"use cache"` scope **cannot**
read `cookies()` or `headers()` — that fails at runtime, not at build time, so
anything per-account must be passed in as an argument.

There is no `app/loading.tsx`: Next 16.3.4 emits the loading boundary's chunk
without a nonce. Use `<Suspense fallback={<PageSkeleton />}>` inside a page
instead. ADR-035.

## Dating (P72 · TASK-072, ADR-080)

`/dating/*` is the consumer half of feature map §15, over P65–P71's API:

| Route                    | Reads                                                    | Writes (`actions/dating.actions.ts`)                              |
| ------------------------ | -------------------------------------------------------- | ----------------------------------------------------------------- |
| `/dating`                | candidates, swipes (quota, Backtrack), wallet, spotlight | swipe, SuperSwipe, Note, Backtrack, Spotlight                     |
| `/dating/discover`       | discover                                                 | the same per-person actions                                       |
| `/dating/liked-you`      | liked-you (full or blurred)                              | like back                                                         |
| `/dating/matches`        | matches, `snooze_statuses`, report reasons               | extend, rematch, unmatch (+report), ask to verify, Suggest a Date |
| `/dating/filters`        | filters                                                  | basic, advanced                                                   |
| `/dating/settings`       | travel, travel cities, visibility                        | travel, snooze/wake, incognito                                    |
| `/dating/safety`         | verification                                             | — (links only, PRD §12 q431)                                      |
| `/settings/verification` | `/me/verification`                                       | selfie via `/api/media` then photo; ID session                    |

`lib/server/dating.ts` parses every answer with the contracts schema; a refusal comes back as `Refused` with
its `can()` step, which a page turns into `RefusedSection`/`UpgradeNotice`. The match chat
(`/messages/:id` for a `match` conversation) reads the match and shows its lock; the composer's GIF, voice and
Question Game extras appear only where `myFlagsOf()` says their flag is on. The Playwright journey is
`e2e/dating.spec.ts` (needs api-core; the match appears once the event bus delivers `dating.swiped`, about a
tenth of a second — q432).

## Paying a cost share (P77 · TASK-077b, ADR-085)

| Route               | Who                         | Reads                                 |
| ------------------- | --------------------------- | ------------------------------------- |
| `/pay/:chargeId?t=` | anyone holding the link     | `GET /pay/:chargeId` — **no session** |
| `/settlements`      | the signed-in account       | `GET /me/settlements`                 |
| `/settlements/:id`  | the payer (push/inbox link) | `GET /me/settlements/charges/:id`     |
| `/events/:id/money` | organizer, or a payer       | `GET /events/:id/settlement`          |

`/pay` is a public prefix (`lib/routes.ts`); the page is `noindex` + `referrer: no-referrer`, and the token goes
back **in the form body** to `openSharePayment` (`actions/settlement.actions.ts`), never in a query string the
action builds. Every refusal is a sentence, and a link replaced by a newer reminder reads "not valid". Both
doors confirm with Stripe Elements (`redirect: 'if_required'`); without
`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` the page says card payments are not available here (q476). The e2e is
`e2e/settlements.spec.ts` plus step 7 of `e2e/date-journey.spec.ts`.

## The CMS (P90b · TASK-090b, ADR-116)

| Route / piece                         | Who             | Reads                                                          |
| ------------------------------------- | --------------- | -------------------------------------------------------------- |
| `/p/:slug`                            | anyone          | `GET /cms/pages/:slug` — `"use cache"`, `cms:page:<slug>`      |
| `/legal/:kind[/versions/:v]`          | anyone          | `GET /cms/legal/:kind[/versions/:v]` — cached, `cms:legal:<k>` |
| header / footer (`(consumer)/layout`) | everybody       | `GET /cms/navigation/web`, `…/footer`                          |
| announcements, consent prompt         | everybody / own | `GET /cms/announcements`, `GET /me/legal` — per request        |
| `POST /api/revalidate`                | `api-worker`    | nothing — verifies the signed push and expires the tags        |

The reads are `lib/server/cms.ts`. **Cached** reads (pages, legal, SEO, a signed-out menu keyed on the edge's
country) are tagged with `cmsCacheTag.*` — the tags `cmsCacheTagsFor` makes the API push — and **per-viewer**
reads (a signed-in menu, announcements, `/me/legal`) are never cached. A menu that was never published draws
the built-in links. The receiver refuses every push without `CMS_REVALIDATE_SECRET` (503), and expires each tag
with `{ expire: 0 }`. Locally, point `apps/api`'s `CMS_REVALIDATE_URL` at `http://127.0.0.1:3000/api/revalidate`
(the standalone server binds IPv4, and the worker posts to every address a name resolves to) and run
`api-worker`; `e2e/cms.spec.ts` skips with those instructions when the receiver is not configured.

## Ad slots and the plan screen (P94a · TASK-094a, ADR-128)

- **`<AdSlot placement=… />`** is a Server Component: it asks `GET /ads/serve` (edge headers, session, the page's
  own subject excluded) and renders units, a one-line "ad-free" note, or nothing. **It never fails a page** —
  every error is an empty slot. It sits on the event page, the group page and `/biz/:slug/products`
  (`product_feed`, PRD §12 q837); search and the masonry are labelled inline by their own cards.
- **Every sponsored click is `reportAdClick(impressionId)`** (`lib/client/ad-click.ts`): a `sendBeacon` to
  `POST /api/ads/clicks`, which forwards to the API with the edge headers. Nothing waits for it.
- A unit's `destination` is used as-is: `/businesses/:id` and `/products/:id` are redirect routes (q839).
- **`/plans`** is public and is where every upgrade prompt goes (`plansPath` from contracts). Which control a
  card draws is `planControlOf` in `lib/plan-view.ts` — never a plan name. `?promptId=` from a "Remove ads"
  link rides every checkout form as `adPromptId`.
- Locally nothing is served or sold until you turn it on: `ads` is off, `ads.inventory` closed, and every paid
  consumer plan is `draft`. `e2e/ads-and-plans.spec.ts` shows the rows to plant.

## Wallet, organizer verification and deletion (TASK-094b)

- **`/settings/wallet`** reads `GET /me/wallet` (through `lib/server/dating.ts`'s `wallet()`), the packs priced for
  the request (`GET /me/wallet/skus`) and the saved cards. A pack is bought with a saved card (charged at once) or
  "a new card" (Stripe Elements confirms the client secret; the credits follow the webhook, `?done=pending`). The
  idempotency key belongs to the pack-and-card decision. No pack is on sale locally until one is planted
  (`plantConsumableSku` in the e2e fixtures).
- **`/settings/verification/organizer`** (linked from `/settings/verification`) uploads each scan through
  `/api/media` as the account's own `verification` media, then `POST /me/verification/organizer` with their ids;
  a pending request hides the form. Images only (PRD §12 q842).
- **`/settings/danger`** asks `storesStillBilling` over `GET /me/subscriptions` before the deletion and tells an App
  Store or Google Play subscriber to cancel there (q498). `e2e/wallet-and-organizer.spec.ts` walks all three.

## Request a Quote and appointments (TASK-094c)

- **`/biz/:slug/quote`** starts a request for that business (`/projects/new?business=&category=`) or sends a draft
  or open request already written to it. **`/projects/new`** is two steps: the kind of job (a suggestion from
  `POST /services/suggest`, or the picker), then the category's own questions from `GET /services/questionnaire`;
  a refusal's `answers.<key>` errors are drawn on their questions. The place is a supported city with a centroid
  (PRD §12 q844).
- **`/projects/:id`** (the path the quote email links to) carries the draft's photos (uploaded through `/api/media`
  as `service_project` media, then `PUT` with the new ids), Send (refusals beside each business, via `?refused=`),
  the ranked comparison and Hire, updates, and Close/Withdraw — each drawn from `serviceProjectActions` /
  `canHireServiceLead` in `@jeiger/contracts`. **`/projects`** lists them.
- **`/biz/:slug/book`** answers the business's own link, or its open slots by its local day (`?lead=` from a quote);
  **`/appointments`** and **`/appointments/:id`** (over `GET /me/appointments/:id`) show and cancel them.
- Locally nothing takes a request until the `services` flag, the owner's `raq` cell and the listing's switches exist —
  `allowServices` in the e2e fixtures plants them, and `e2e/services.spec.ts` walks the whole flow.

## Testing

`test` and `test:bundle` are separate Vitest projects because the second reads
build output and cannot run on a clean checkout — CI runs it after the build.

`test:e2e` needs the API for `auth.spec.ts`; that spec **skips with instructions**
rather than mocking, because what it exists to prove is that the cookies this app
sets are the ones the API issued. `csp.spec.ts` and `a11y.spec.ts` need nothing
but the web app.

One axe rule, `color-contrast`, is tracked by a `test.fail()` test rather than
blocking: the JEIGER brand orange is 4.15:1 on the primary button against AA's
4.5:1. That is a palette defect P28 found and did not invent a fix for — PRD §12
carries it, and the test flips to an _unexpected pass_ when somebody does.
