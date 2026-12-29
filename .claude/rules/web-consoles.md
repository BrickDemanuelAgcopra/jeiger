---
paths:
  - 'apps/web/**'
  - 'apps/business/**'
  - 'apps/admin/**'
  - 'packages/ui/**'
---

# Next.js surfaces: consumer web, business dashboard, admin

Patterns learned while building these areas, moved verbatim from the root CLAUDE.md.
Loaded only when Claude works with files matching the paths above.

- **Consoles over a scoped role family (`apps/business` groups, TASK-051).** A dashboard scoped to one subject reads a
  **`GET /me/<subjects>`** route that resolves permissions **at each subject** (`/me/businesses`, `/me/groups`),
  draws its navigation from nodes naming **permissions, never roles** (`lib/group-nav.ts`, tested against the
  catalogue), and re-reads that list in every Server Action (`authoriseGroup`) before writing. A UI read that
  the API cannot answer is **added as a narrow read on the owning module** (`members/me`, the group events list in
  `modules/event`), never inferred client-side. Responses are **parsed with the contracts wire schema** — a schema
  nothing parses with drifts silently (`GroupSchema` described the row until P51). A privacy decision the API made
  (`hiddenForViewer`, `memberCount: null`) is **rendered as a notice**, never as an empty section. A spec that
  spans two apps runs each person in their own browser context against `WEB_E2E_BASE_URL` and skips with the
  commands when the second app is not serving. An entitlement cell is its kind's shape — a `limit` is
  `{ "limit": n }`, and a bare number is ignored with a log line.
- **Server-backed forms over per-entity rules (`apps/web` events, TASK-052).** When a form's options are answered
  **per entity** (the schemes a `can()`-filtered catalogue allows for _this_ event) or its rows are **children of the
  entity** (participants under a cost share), create the draft first and make each section **its own Server Action
  that saves itself**, locking by the entity's state. Render the option list the API sent, never a contracts default;
  read limits from a narrow read on the owner (`GET /events/form-rules`) or the view (`pctSteps`). A structured 400
  keeps its row: map `{field, party}` to `shares.<party>` and render the message **inside that row** with
  `aria-describedby`; share the wording and money arithmetic with the server through contracts
  (`notInStepsMessage`, `allocateMinor`). **An action whose success changes what the current page renders navigates
  with `redirect()` itself** — a client effect waiting for the answer is unmounted by the re-render the answer causes.
  Key a form on what makes it a different form (its parties), not on a value its own save changes. Playwright targets
  `.filter({ visible: true })`: Next keeps the previous route mounted and hidden after a redirect.
- **Two consoles over one record, and a read model's arithmetic (`apps/business` bookings, TASK-054).**
  When **two permissions answer two different questions about one row**, build **two entry points named after
  the permission each one's API routes ask for** - never one screen that hides half its controls
  (`permission.reservation.manage` decides a venue booking, `permission.inbox.manage` sees its thread), share
  one card component between them, and for a viewer holding only the weaker one **replace the buttons with a
  sentence naming the permission** rather than drawing a control that 403s. Assert the split as a property of
  the shipped RBAC catalogue in a unit test, so nothing ever names a role. A **figure a screen computes about
  rows it already read** (occupancy) is a **pure function in contracts** restating the owner's SQL predicate and
  swept against a naive reference - added only when the list's filter already guarantees the rows are present
  (an overlap-shaped `from`/`to`), never a per-row route; it is a **view**, and the refusal stays the API's
  under its lock. Dates that belong to a **place** are local dates in that place's IANA zone, resolved with the
  hours engine's own `localDateOf`/`instantOfZoned` - no second date implementation, `now` a parameter, DST
  weeks tested. A **rule another surface owns** is **explained, not edited**: resolve every figure through
  `ConfigStore` and `RbacService` so the panel cannot drift, and record the "should this be editable here?"
  question rather than inventing the editor. A **literal route beside a parameterised one** (`/routing` next to
  `/:bookingId`) is declared first **and a test asserts the order**.
- **A console over rows five modules own (`apps/admin` community, TASK-055).** When one console reads several
  modules' tables, **split the read permission from the decision** and give the reads a **non-mutating**
  catalogue entry (`permission.community.read` beside `permission.community.manage`) — that is what makes the
  Read-only Auditor, derived as every non-mutating internal permission, able to see a console at all, and it
  is one key for the whole subject rather than one per module. A nav node's permission must be **what its
  routes actually ask**: a group- or business-scoped key on an internal section is invisible to every operator
  and nothing catches it, because a nav permission only decides what to offer. Build the console **read-only
  wherever no document names a decision** — an event, a negotiation round, a venue booking and an RSVP each
  have an owner with a lock and an audit trail, and a console that acted for them would be a transition with
  no honest actor — and say so on the screen. Several §40 screens that differ only by a filter are **one
  route, one query builder and one preset table** read by both the page and its test; a list carries **both**
  state columns when a row has two (`status` vs PDD §8.1's `state`) and **never** a value with its own
  decision service (the online bundle). A screen §40 gives no node goes on a **page that already exists** —
  the nav catalogue is compared to the document by a test, and an invented child breaks the only thing keeping
  it honest. A child whose _feature_ is a later task **names that task** instead of rendering an empty table.
  Cross-module lists keep the module rule: the **owner filters and pages its own table** through a narrow port
  (`EVENT_NEGOTIATION.listNegotiations`) and the caller decorates the page from its own, one batch each. Two
  facts bite on the first real run: a repeated query parameter arrives as a **string** when there is one of it,
  so an array DTO field needs the `@Transform` that wraps a scalar; and a new permission reaches the guard
  only after **`db:seed`**, which upserts the RBAC catalogue.

- **Pages opened by a mailed single-use link (`apps/web` invitations, TASK-053).** The link is the identity: the page
  reads the token route **without the session** (a signed-in visitor following a forwarded link is not the
  recipient), and a session that _is_ the recipient is redirected to the in-app page first, leaving the link unspent.
  Reading never spends; the answer does. The token goes back **in the form body** (CSRF + same-origin, no session
  required), and success `redirect()`s to a page that **reads nothing and carries no token**, with its query values
  checked against closed lists. The page is `noindex` + `referrer: no-referrer`, and each refusal (not found, spent,
  expired) is a sentence rather than `notFound()`. One form component serves link and app (`mode` picks the action and
  the hidden binding) and draws its actions and fields from the server's form description. A countdown first paints
  from a server-supplied `now` (identical hydration) and is not a live region. The e2e stands in for the mailbox by
  planting a token of the minted shape on the row (`plantInvitationLink`).
- **A real-time client over a view, and a package two runtimes import (`apps/web` play, TASK-062).**
  A **browser-consumed package exports no node builtin from its barrel**: `@jeiger/contracts` pulled
  `node:crypto` into every route's shared chunk through `rpsCommitHash`, and Next's polyfill for it
  `eval`s — the node-only helpers are a subpath (`@jeiger/contracts/crypto`) and the browser twin
  (`lib/game/commitment.ts`) is tested **both ways** against it. A **client that shows a server's truth
  decides nothing**: the room's absolute state is parsed (`RpsRoomStateSnapshotSchema`, `''` → `null`)
  and projected for one seat by a pure function (`toViewState`, using `cycleResultFor` on the room's
  `winner`), and `test/unit/rps-purity.test.ts` greps the client for `beats|resolveCycle|matchWinner…`.
  A move is **API first, room second**: `compose` posts to a named BFF route and returns the message only
  on success (a refusal is the panel's alert and the seal is forgotten), `onMessage` nudges the room with
  `{ cycleNo }`; and a commit that completes a cycle is followed by reveals, a resolution and the next
  window inside two seconds, so nothing assumes the cycle it committed to is the cycle on screen.
  **"Reveal on request"** is the phase flipping to `reveal`, answered once per cycle when this tab holds
  the seal, with the button as the hand-driven path. The seal waits in memory mirrored to
  `sessionStorage` (`nonce-store.ts`, PRD §12 q352), never `localStorage`. A **3D scene in a React tree
  without R3F** (its stable release refuses this React, PRD §12 q351) keeps R3F's shape — a pure
  `poseFor(state)` table-tested without WebGL, a hook that only applies a pose — and composes the **same
  DOM controls as the 2D arena** (`RpsPickPanel`), so keyboard, screen reader and Playwright do not
  depend on `rps.render_mode`; the e2e picks a tile by focus + Space, because the painted face sits over
  the radio. The 2D fallback is the config row, reduced motion, a `null` WebGL 2 context or a remembered
  preference — never `deviceMemory` (q353); preferences and mute are `useSyncExternalStore` stores over
  `localStorage` so both sides hydrate alike. The SDK's room JWT goes on `client.http.authToken`, never
  through its `signIn…` helpers (they write `localStorage`), every request carries `?game=`, and the hook
  reads its callbacks through a ref so a caller's inline function cannot re-join the room. `connect-src`
  admits the socket host's **HTTP twin** (the SDK match-makes over HTTP first; schemes do not cross).
  A **client rule is a read on the owner** (`GET /games/:gameId` `rules`), and the e2e that needs a
  second deployable skips with its commands and CI starts it beside `api-core`.
- **A consumer surface over a dozen gated routes (`apps/web` dating, TASK-072).** Reads live in one
  `lib/server/<area>.ts` whose `read()` **parses with the contracts wire schema** and answers `T`, `null`
  (404/400: a missing section) or a `Refused` that **keeps the pipeline's step** (403/409/503) — so a page draws
  "turn Date Mode on" for `mode` and `UpgradeNotice` (worded by the step, never by a plan; a denial's
  `upgradePath` is a plan id, not a page) for the rest. Actions return the step as `code` and scalar facts in
  `ActionFailure.details` (a quota's `resetsAt`). **An outcome that must survive the re-render that removes its
  card** ("It's a match") is published to a provider in the section's **layout**, which revalidation does not
  remount. **A signed-in control gated by a flag** reads `myFlagsOf()` (`lib/server/flags.ts`: session + edge
  headers, per request) — `cachedPublicFlags()` is the anonymous answer and resolves a country-targeted or beta
  flag off. **A conversation whose rules another module owns** shows that module's decision as a lock sentence
  instead of a composer that would 403; extras go through the **one** send action as ids and keys, and a
  review warning's "send anyway" resends **the same attempt** (words and `clientToken`). An assertion after a
  send checks the message **after a reload** — an optimistic bubble is on screen whether or not it was stored
  (P72 found a missing CQL migration that way). `pnpm --filter api db:migrate:cql` is a separate step from
  `db:migrate`.
- **Consoles over rules other surfaces own (`apps/admin` Dating, Verification, TASK-074).** A console for a
  feature whose every figure is a config row, a flag or a plan cell is **explained, then edited through the
  editor that already owns it**: the page reads the owner's explained view (`/admin/dating/*`), shows the same
  keys through `SettingsScreen` (`keys` for an exact list), the flags read-only with targeting, and the grants
  by name — all from **one typed table** (`lib/dating-consoles.ts`, `satisfies` the catalogues, swept with one
  home per key). A queue filter that must survive a decision (**under-age escalations**) is a **query, not a
  status** (`?underage=true`, every status unless narrowed). A decision that stops its own form rendering
  **redirects** with a closed-list outcome (`?decided=<status>`), the P52 rule. An admin e2e that seeds
  accounts with `freshAccount(prefix)` needs an **email-safe prefix** (`p74dating-alice`, never a space).
- **Two surfaces over one module, and the routes a notification already names (`apps/business`
  Reservations, `apps/web` Reserve, TASK-081b).** When the API's **seeded copy already links** to a
  path, that path is a contract between things that never import each other — the copy, the web's
  routes and the phone's deep links — so it moves into `@jeiger/contracts` as a helper, the announcer
  builds from it, and a test holds the seed to it (q541 was exactly a link that silently pointed
  nowhere). A screen draws a control **only where the owning service would accept it**: the action
  tables are derived from the same transition tables and the same `noShowAllowed` the service asks
  under its row lock, and the unit test sweeps every status against both — a hand-written list agrees
  today and drifts on the next transition. **Taking on new work is gated and clearing what you already
  have is not**, so a lapsed plan still lets a business finish tonight; a form whose `can()` step needs
  context the API puts on the _write_ alone is drawn unconditionally and the write answers. A rule the
  surface may not edit is **explained** through a narrow read on the owner, resolved for _this_ row's
  region, never copied into the app. A **device is not a person**: its own route group, public to the
  proxy, the token in an `HttpOnly` path-scoped cookie (never `localStorage`) and carried to the API by
  a **named** `ApiRequest` field rather than an arbitrary header bag; its actions skip the membership
  guard but still check CSRF and same-origin, because the browser attaches that cookie to a cross-site
  POST. A secret the API stores only as a hash is rendered **once, from the action's own result** — a
  revalidation re-reads a route that no longer has it. Four traps the gates caught: a **function prop**
  does not cross the server/client boundary; a `'use client'` file cannot declare a server action
  inline (share one `useActionState` across many small forms); a design-system utility that exists in
  one app may not exist in another (each app's real-Tailwind test is why); and **`fill()` focuses
  before it sets**, so a grid filled with `Promise.all` races and lands empty. Above all: **run the
  flow in a browser** — the console looked complete and saved nothing, because no account is ever
  promoted to the `business` audience (q543), which is the account half of q216 and applies equally to
  `venue.book`, `raq` and the rest of the dashboard.
- **Surfaces over an API nothing had called yet (`apps/business` Posts, Portfolio, group Branding and
  Sponsors, TASK-082b).** Building the first caller is what finds out whether an API works, and four
  things were wrong in ways no unit test could see. **Two controllers can shadow each other**: Nest
  matches in declaration order and does not fall through, so a dashboard `GET /x/:ownerId/posts`
  registered after a `@Public()` `GET /x/:idOrSlug/posts` is answered by the _visitor's_ route — 200,
  wrong projection, `?status=` refused as a property that should not exist. That is P54's rule across
  **controllers**, and `test/route-shadowing.e2e.test.ts` now holds every method+pattern pair in the
  shipped router to a list with its reason. **A flag with an empty `gates` list has nobody to ask it**:
  a route carrying no `@Requires()` is a route the guard never runs, so the flag must be asked in the
  service (`flagOn`, the `AdServerService` precedent) or the capability ships on. **A CHECK that reads
  "a tombstone has no body" is an implication, never an equivalence** — the reverse refuses a title-only
  row — and it takes its own migration, because a CHECK is created once and every test database is
  fresh. **A contract stated on a shared DTO binds every route that takes it**: "an instant already past
  publishes now" was true of `create` and not of `update`, and the fix is to call the same `settle` the
  delayed job calls rather than to write a second path. On the surfaces themselves: a **`.strict()`
  schema nothing parses with has already drifted** (P51 again — two fields and a whole missing post
  schema); a **rule the console may not edit is read from the owner** (`…/page/portfolio/rules`) rather
  than restated; a **control that offers nothing must say why**, and where the only way to get something
  is an upload the screen has to carry one (a group has no gallery screen, so its Branding screen owns
  the uploader); a **row's "edit" link is labelled Edit**, not the same words as the form's submit, or a
  spec — and a person — clicks the wrong one; and **`fill()` before a client navigation lands types into
  the screen being replaced**, so the save that follows submits the unchanged row and every message says
  success (P81b's rule, second sighting). Above all: **run the flow in a browser**, and when something
  fails, prove whose it is — stash the branch and re-run against the committed build before calling a
  failure pre-existing.
- **Building the first caller of an API (`apps/web`/`business`/`admin` Q&A, search, discovery,
  TASK-083d).** Four defects shipped past typecheck, lint and the unit suites, and each had a **green
  assertion over it** — so the rule is the old one with teeth: **run the flow in a browser, and assert
  the thing the server stored rather than the text on screen**. `getByText(<answer>)` matched the
  composer's own textarea while the page still said "No answers yet"; the assertion is the answer
  **card**, and a console decision is checked in the **row**. **`revalidatePath` refreshes nothing on a
  dynamic, uncached page** — there is no cache entry and the router keeps its payload — so a Server
  Action whose write the page must show calls `redirect()` (P52). Its sibling: **a form whose success
  removes it cannot report that success**, and the three instances have three different right answers —
  redirect to the page (the form survives), a **closed-list outcome in the URL** the _page_ renders (the
  form unmounts with the row it decided), or **nothing at all** (the thing itself arrives, and a
  "Saved." that never renders is copy to delete). **A capability the header denies fails silently**:
  `Permissions-Policy` still said `microphone=()`/`geolocation=()` under a comment promising a grant
  "when those features ship", so `getUserMedia` rejected and `getCurrentPosition` took the error path,
  for ever, with nothing in any log — grant `(self)` (the browser still asks) and assert in the CSP spec
  both the grants **and** that the rest stay closed. **`Number(null)` is `0`**: presence and finiteness
  are different questions, and a coordinate read without asking the first put every reader on Null
  Island. A new band, shelf or panel is **added to** the page it lives on, never substituted for it —
  replacing `/search`'s results with browse took the filter panel and the result count with them. A
  client component using **`useSearchParams` needs a `<Suspense>` boundary this repo does not have** (a
  `loading.tsx` chunk ships without the CSP nonce), and without it the section simply does not render:
  take the address bar as a prop. `getByRole`'s `name` is a **substring** match, so two controls whose
  names contain one another are one problem for the spec and for a screen reader — rename, do not
  `.first()`. A **rule two surfaces apply** is a pure function in the module that owns the vocabulary
  (`pinInterpretation` in `lib/search-params.ts`, where **explicit wins over inferred**), mutation-checked.
  A **rule a composer may not set** is read from the owner (`…/qa/rules`), because a `.strict()` list
  response cannot answer "may I write?" and a config limit far below the wire ceiling turns a form built
  from the ceiling into a 400. A nav node names **what its routes actually ask** — Q&A asks no
  permission, so its node names none and the test says why three nodes are ungated. And two suite-level
  costs: `THROTTLE_BUCKETS.auth` is **twenty logins a minute**, so a spec signs in once per file and a
  suite already at the ceiling breaks a _different_ spec with a 429 that looks like a navigation
  timeout; and a failure blamed on your branch is **proved** by checking out the earlier source and
  running it (the reindex script fails identically on both).
- **Consoles over features that ship switched off, and the refresh nobody had measured (`apps/admin`,
  TASK-085e).** A **`PlannedPanel` naming a task is read as a promise, and nobody checks it** against
  the open tasks (`docs/tasks/pending/`): two of P84d's three were wrong a prompt later, so a panel now names a task **or an open
  question** (`PlannedPanel`'s `question`), because sending an operator to read a task that does not own a
  feature is worse than naming nothing. A console over a feature whose deciding numbers ship **unset** must say
  **"nothing is being asked"** rather than show an empty table — "the platform is quiet" and "no threshold
  exists" have different remedies — and must render an unmeasured rate as **blank, never zero**, which is the
  most misleading number such a screen can show. A screen that **reads several modules' rows and decides
  nothing** draws none of the owning desk's verbs and links to it instead (asserted by sweeping the page for
  them), and its **pure vocabulary** — labels, the readers that narrow a hand-edited query to "no filter", the
  href a redirect lands on — goes in a non-`server-only` module so a test can hold it to the shipped catalogue
  in **both** directions. A config **prefix cannot be half-owned**: rows edited under one (`trust.`, `review.`)
  stay with that screen and are _explained_ elsewhere through `ELSEWHERE`, whose test reads the owning page and
  asserts the prefix is really there. A console **built inside an unbuilt section** is the established pattern
  (Money has five, Enterprise one), pinned by its own `nav.test.ts` assertion so nobody tidies it away. **A UI
  read the API cannot answer is a narrow read on the owner** — `/admin/badges` and `…/:badgeKey/holders`
  existed as a sentence in a controller header since P18 and as a `plannedIn` since P31 — and a list about
  people answers **numbers and a display name**, never an address. And two things only a browser found.
  **`revalidatePath` and `redirect` each do nothing alone** on a dynamic page whose action returns to the URL
  it is already on: the first has no cache entry to expire, the second is a navigation the router serves from
  its cached segment — so an action whose write the current page must show does **both** (P83d's rule,
  sharpened; where the destination differs, the navigation alone suffices). And **a `.strict()` response schema
  nobody parses with has already drifted**, for the fifth time: P85c's widened `GET /admin/reviews` had been
  failing this console's parse since the day it shipped, rendering "could not be read" where the queue should
  be, because a read that degrades to a notice never throws (q630).
- **A cover that is a cover, a link that is the identity, and a screen with no verb on it (`apps/web`,
  `apps/business`, TASK-085f).** A **cover over a picture is not a blur over it**: blurring the real `<img>`
  downloads it, decodes it and leaves it one devtools toggle away, so the covered state renders the ladder's
  **narrowest** rung and the real picture is **not in the document** until somebody asks — the assertion an
  e2e can make, and the one "it looks blurred" cannot. The server's decision (`media.sensitive`) rides on the
  one type every surface draws a photograph through (`ResolvedImage`), required so a caller that drops it
  cannot compile, and **absent reads as covered**: this reader does not parse, and a safety control fails
  towards covering. Each of the row's other three affordances is drawn **only where it is true** — report
  everywhere (the `media` reason catalogue, not the review one), **block** only where the owner is an account
  (`ownerType: 'profile'`), **delete** only where the surface knows the viewer may, because the wire does not
  say (P54 again) — and a surface with nowhere to put any of them (a card, a cover, a search thumbnail)
  **drops** the item rather than drawing it unasked (q633). A cover's controls render in **both** states:
  somebody who does not want to look is the person most likely to want to report. A covered tile is **not**
  the button that opens the lightbox — a button inside a button is invalid HTML, and opening the viewer on a
  picture nobody asked to see is the thing the cover exists to prevent. Reveal state is held by the **gallery**
  so the grid and the viewer agree, and written down nowhere (q634).
  A **mailed link with no signed-in twin** (a party of four has one reservation and four opinions) is read
  signed out, `noindex` + `referrer: no-referrer`, its three ends three sentences and never `notFound()`; its
  form is built from the **row's frozen template** and the action re-reads that template **from the API**
  rather than trusting one the browser sent — reading never spends the token, so the extra round trip is
  free. One module owns the control names, the `FormData` reader and the API's own `field` paths
  (`ratings.<aspect>`, `nps`, `answers.<id>`), because a form and a reader that disagree lose an answer
  silently; it is proved against `validateSurveyAnswer` rather than against string literals. An **empty
  control is no answer, never a zero.**
  A dashboard §16 gives the Business column **"View dashboard"** and nothing else is a screen with **no verb
  on it** — asserted by sweeping the page for `button` and `form` — and every unmeasured figure is a dash and
  a sentence, never `0.0`. Two reasons for an absent paragraph get two sentences: "not enough answers yet" is
  something waiting fixes, "nothing is being produced" is a configuration decision, and saying the first for
  the second invites a venue to wait for something that is never coming.
  And the one only a live API could show: **a route that "answers `null`" answers an empty body.** Nest
  serialises a `null` return as `200` with zero bytes, `readJson` turns that into `undefined`, and a reader
  testing `=== null` falls through to its schema parse and error-boundaries the landing page (q632). Ask the
  running API what a route actually sends — `curl -w 'status=%{http_code} len=%{size_download}'` — before
  believing a handler's return type.
- **The first caller of an API, and three ways a route can be unreachable (`apps/web` RSVPs,
  `apps/mobile`, `apps/admin`, TASK-086c).** An **organizer console belongs where the API
  authorises it**: `EventAccess.canEdit` is the organizer _or_ `permission.event.edit` at the
  event's **group**, and an event need not have a group — so the queue, the door and the ticket
  catalogue live in `apps/web` beside `/responses` and `/money`, because a `/g/:groupId` console
  could not reach a Date Event or a standalone one. A **`@Public()` route may not carry
  `@CurrentUser()`**: the parameter decorator runs before the handler and throws, so the guard
  admits a visitor the parameter then refuses — take `@Req() request: RequestWithPrincipal` and
  read `request.user?.id ?? null`. A **query parameter is a string**, so a numeric DTO field
  without `@Type(() => Number)` answers 400 to every caller that pages and 200 to one that does
  not. All three shipped, and no unit test, contract digest or route sweep models "what does a
  request with no `Authorization` header get" — `public-routes.e2e.test.ts` and
  `query-dtos.test.ts` do now. Above all: **a feature nobody can turn on is a feature nobody
  has.** `RSVP-1`..`RSVP-4` were unreachable from any browser for three independent reasons —
  no surface could create a kind that takes RSVPs (`/events/new` was built from the _draft_
  keys, and `eventTypeTakesRsvps` excludes exactly those two), nothing could publish a kind with
  no cost share (`SendPanel` publishes as half of _Send invitations_), and `PUT …/rsvp-settings`
  had **no caller at all**, so `waitlist_enabled` could only be turned on with `psql`. Each half
  was correct alone. A form whose read is a 404 until the write happens must **be the write**,
  and what decides whether to draw it is the contract (`eventTypeTakesRsvps`), not the 404.
  A control is drawn from the **transition table** the service asks, and a **held place is
  judged by the instant, not the status** — an offer and a checkout hold expire by being read,
  so the server's `now` is rendered and passed down rather than taken from a browser. A bearer
  credential in a QR is the **bare token**, never a URL, and the scanner is a **typed field with
  a camera beside it**; a capability the header denies (`camera=()`) fails silently, so
  `Permissions-Policy` is granted and asserted in both directions. A **native payment SDK is not
  done until it has run on a device**, so the phone prices a ticket and opens the web checkout.
  And **run `test:integration` at a gate that does not need it** (P57's rule, third sighting): a
  suite that builds its schema from a **hand-listed subset of migrations** drifts the moment
  another module touches a table it borrows — P86b made `RsvpStore.headcount` read
  `event_ticket_orders` and added the migration to its own integration file and not to the one
  whose every capacity assertion now needs it, where the symptom was a **deadlock** and a pair of
  errors rather than "relation does not exist".
- **A screen over a service-asked flag, an entity whose primary key is not unique, and a 503 that
  is indistinguishable from a crash (`apps/web` Boost and Recommend, `apps/admin` Advertising,
  TASK-087e).** A capability gated **in the service** (P82b) leaves its read routes ungated, so a
  screen that only read the catalogue would draw a whole purchase form and refuse the submit: it
  asks `GET /flags/evaluate` for itself (`myFlagsOf`, session **and** edge headers, because a
  country-targeted flag resolves off for a request from nowhere), requires **every** flag the
  service requires, and lets the flag decide what to _draw_ while the write decides what _happens_
  — the two disagree for the cache's lifetime and the panel words that window. A rule a second
  surface will apply moves to contracts **before** the second copy exists, and one that restates an
  owner's SQL must be **the owner's predicate, not a plausible paraphrase**: `liveBoostCount` counts
  four statuses and "not terminal" is a fifth and a sixth (`rejected`, `suspended`) — the first
  draft was wrong that way. A refusal carrying a **number the app cannot read**
  (`ads.organizer_boosts_max`) is left **unworded** so the API's own sentence shows; a **5xx**,
  conversely, arrives with no message and no reason at all — `AllExceptionsFilter` strips both on
  purpose, so a module's deliberate `ServiceUnavailableException` reads as "an unexpected error
  occurred" and is logged as unhandled (q680) — and the honest thing a surface can do is word the
  **status** ("nothing was charged"). Three things only a live `api-core` and a real browser found.
  **An entity whose `@PrimaryColumn` is not unique in its table is silently deduplicated by
  TypeORM's identity map**: `ad_package_prices` keys on `(package_id, country)` with a nullable
  `country`, so a package priced in two markets answered **one** price and the buyer's own market
  was charged the global one — money, shipped at P79, invisible because every test priced a package
  once (q681; read raw rows through `manager.query` and construct the two-price state in a test).
  A **key added to a catalogue is not added to the console that explains it** unless somebody does
  it (`ads.organizer_boosts_max` was missing from `EXPLAINED_KEYS`). And a **bearer link whose route
  needs a session** is the one that is _not_ public: the proxy carries the recipient through sign-in
  and back with the link unspent (reading never spends it), a **401 is the session rather than the
  link** and gets its own sentence, and the token now rides `/login?next=` — so that page sets
  `referrer: no-referrer` (q683). When a pending line names a surface an earlier decision has
  already refused — a group editor may not spend the organizer's money (q660) and the group console
  has no per-event screen (q657) — **build nothing and record why** (q682) rather than inventing a
  console no document names. A console for a catalogue that **ships empty** goes in even inside an
  unbuilt section (the Money precedent, pinned by `nav.test.ts`'s `builtOrphans`), because a feature
  nobody can turn on is a feature nobody has; it asks the **read** permission its routes ask, draws
  its forms on the **mutating** one, and reuses the sibling console's price-line parser rather than
  a second copy of one format.
- **A composer over a throttled, service-flagged send, and two things only two browsers found (`apps/web`
  and `apps/business` broadcasts, TASK-088d).** A composer is built from **a rules read on the owner**
  (`GET /broadcasts/rules`: the flag as `open`, the configured lengths, both windows), never from the
  contracts' wire ceilings — 120 characters configured under a 300 ceiling is P83d's trap waiting. A
  module's structured refusal rides in the envelope's **`details`**, not its top-level `fieldErrors`,
  so the reader that maps `details.fieldErrors` (`field` → `path`) and the 429's `resetsAt` lives in
  contracts beside the throttle (`broadcastFieldErrorsOf`, `broadcastThrottleOf`), and a wait is
  **worded by units that are not zero** (`broadcastWaitUnits`: "24 hours", never "24 hours 0
  minutes"). An audience of **0** disables Send with a sentence instead of offering a 422. The
  idempotency key belongs to the **message**: reused on a retry of the same words, replaced when the
  audience or the copy changes. Two facts a browser run found: under `cacheComponents` a page's
  `notFound()` **arrives after a streamed 200**, so a spec asserts the "Page not found" heading, never
  the status; and **WebKit can leave a controlled input empty after `fill()`**, so a spec that sends
  what it typed fills through `expect(...).toPass()` and reads the value back first.
- **A composer that must survive its own refusal, and a same-page write (`apps/web` Talk, TASK-088e).**
  **React 19 resets a `<form action>` once the action settles — a refusal included** — so the answer that asks
  somebody to try again empties what they wrote: the e2e saw a thread refused for the daily allowance come back
  with a blank title, and once the title was held in state, with its **category** back on "Choose…", because a
  reset `<select>` is not restored from React state. A form whose refusal is expected (an allowance, a flag, a 422) dispatches from **`onSubmit` in a transition** (`useKeptForm` in `components/forms/kept-form.ts`, née `useForumForm`: `preventDefault`, `new FormData`,
  `startTransition(() => dispatch(data))`), keeps `action` for a browser with no JavaScript, holds its fields in
  state, and takes `pending` from `useActionState` — `useFormStatus` only sees a submission React dispatched. A
  write the **current** page shows (an edit, a withdrawn reply) calls **`refresh()`** from `next/cache` rather
  than rebuilding the URL to `redirect()` to (its `?offset=`, a `#reply-…` anchor); a write whose result is
  **elsewhere** still `redirect()`s. Where the rules are **per place** (the flag and region-scoped lengths),
  the composer page asks for the place first and reads the rules for it, rather than drawing a form bounded by
  lengths from nowhere. A refusal is named by **one contracts function over status and `details.reason`**
  (`forumRefusalOf`), which never guesses a 403 it does not recognise to be the flag; a module's 422 field
  errors are read by the generalised `detailFieldErrorsOf`. Two things the API decided that a surface must not
  paraphrase: a withdrawn **reply is deleted** (flat replies have nothing hanging off them), while a withdrawn
  **thread** stays a tombstone if **any** reply row exists — so "has replies" is the replies read's `total`,
  never the thread's published-only `replyCount`. And the old WebKit rule held a third time: a `fill()` on a
  **required** field WebKit then empties blocks the submit silently — every spec fill reads its value back.
- **A console over rows the platform owns, and a name frozen at send (`apps/admin` official events and Talk,
  `apps/web`, TASK-088f).** P55 built the Events consoles read-only because every event had an owner; an
  **official** event's owner is the community team, so its console **writes** — and draws each lifecycle control
  from the transition table plus the service's own extra guards, over the server's `now`
  (`officialEventActions`: archive only once ended, delete only a draft), swept for every status. Two reads for
  two viewers: the summary from the admin row (the Read-only Auditor sees the page, no control), the edit form
  from the entity's **own** organizer view parsed with the organizer schema alone — a public body would be a
  form that writes blanks over fields it was never shown. A moderation screen for **one row in any status** needs
  a narrow admin read on the owner (`GET /admin/forum/threads/:threadId`): the public read answers `published`
  only, and the thread an appeal is about is the removed one. **A name frozen on a row at send cannot be hidden
  by a page**: `sender_name` rides the push and the inbox copy too, so "present the platform, not the staff
  member" is decided **at the send**, through an optional hook on the registry the sender already asks
  (`BroadcastSubjectDescription.sentAs`), while `sender_user_id` keeps who pressed Send. When a kind becomes
  staff-only, **every consumer list built from the catalogue must shrink with it** — `/events/new` kept
  offering `community` (and `template`) from `EVENT_TYPES` after P88c refused both, so the list is now a
  contracts constant (`CONSUMER_CREATABLE_EVENT_TYPES`) and the organizer controls drop Publish and Copy for
  the kind. A column that "confers nothing" still opens **every door keyed on it**: an Event Boost is bought by
  `organizerUserId` alone, so the staff member who created an official event could promote the platform's event
  on their own card until `assertOrganizerOwned` refused the kind — grep for every check on the column, not
  only the ones the earlier task changed. Admin forms whose refusal is expected dispatch from `onSubmit` (P88e's rule holds in every app);
  and after a same-page redirect the previous render stays mounted and hidden, so every e2e locator on a
  decided row is `.filter({ visible: true })`. A panel that explains rules through another console's permission
  tells a moderator "you do not hold the permission" — honest, and worth a question (q708) when the people
  it hides the switch from are the ones who run the feature.
- **A read model drawn on two consoles, and a beacon whose only effect is a row (`apps/business` Analytics,
  `apps/web`/`apps/mobile` beacons, TASK-089b).** What every surface must agree about in a dashboard — the range
  ("N UTC days ending **yesterday**", the API's own default), how a rate or money is written, which sources a gap
  names — is `@jeiger/contracts`' `analytics-presentation.ts`, and the one component that draws the response is
  shared by the business and group consoles. **Unmeasured is drawn, not zero**: a `null` total is a dash and a
  sentence, an uncomputed day a dashed tick (`BarChart`), a ratio nothing can divide a dash and why. A capability a
  download is behind (`analytics.pro`) is asked with `can()` **before drawing the link** — a 403 on a download
  lands somebody on plain text — and the refusal is worded by the step. A cell on the **shared default plan** is
  every account's, so an e2e sets it for the one test that needs it and restores what it found. A beacon is **one
  pure queue in contracts** (`AnalyticsBeaconQueue`: a view once per visit, every click, bounded, refused shapes
  dropped) flushed at the platform's page hide (`visibilitychange`/`pagehide` + `sendBeacon` through a same-origin
  BFF that forwards the edge headers; `AppState` background and screen blur on the phone), a visit forgotten **a
  tick after** its effect's cleanup so React's double mount is one visit, and the platform travels as a **named**
  client field (`platform`), never a header bag. Its only observable effect is a Cassandra row, so the e2e reads
  the row (`cqlsh` in `jeiger-local-cassandra`) and is mutation-checked by removing the flush. Where a visit came
  from rides the link (`?via=`, `withTrafficSource`), and nothing about a referrer beyond "was it this origin".
  Three things only a device and a live stack found: the phone parsed `GET /businesses/:slug` with the **stored-row**
  schema, so every listing failed on the phone (P51's drift, sixth sighting — a narrow `ListingSchema` of the
  public projection, pinned by a test holding a real response); Detox **must disable synchronization** around a tap
  that hands off to another app, or it waits for a backgrounded app to go idle; and a Python patch that inserts
  non-ASCII text must open files with `encoding='utf-8'` — the default on this machine is cp1252, and Turbopack
  then refuses the file as invalid UTF-8.
- **A console for a read model that names nobody (`apps/admin` Analytics, TASK-089c).** When nine screens differ
  only by which row of a catalogue they draw, they are **one table** (`lib/analytics-consoles.ts`: label,
  dashboard, description, whether it narrows to a subject, its "who led" lists) swept against the nav
  children and the dashboard catalogue in both directions, and each route file is the table's row named. A
  dashboard §40 gives no node is drawn **below** the page that already owns the subject (masonry on Card
  Actions), never as an invented child. A ranking that answers ids only is named from the **owners' public
  reads** — what a visitor sees — and an id no owner publishes says so rather than borrowing privilege to
  find a name. Every label a screen shows for a catalogue key (sections, sources) is a table the test holds
  to the catalogue, or a new key ships as a bare slug. A page that reads the clock (`new Date()` for "ending
  yesterday") before anything dynamic fails `next build` prerendering — `await connection()` first, or read
  `searchParams` before the clock. And when a pending line promises a feature the new module **must not**
  provide (a cohort is a list of people; analytics names nobody), re-point the placeholder at an open
  question rather than build it or leave the wrong task named.
- **An editor over a typed document tree, and a console that uploads (`apps/admin` CMS, TASK-090c).** When §40
  names more screens than the API has types, **one pure table maps nodes to (type, kinds)** (`lib/cms-consoles.ts`)
  and every node draws the same list/new/document screens with its row; a test holds the kind splits to the
  contracts vocabularies in **both** directions, and the owner gains the **narrow read** that lets each node page
  its own rows (`?kind=`, `draft_json->>'kind'`) rather than filtering someone else's page. A body that is a tree
  (locales × blocks × items × visibility) is **React state posted whole as one JSON field**, parsed by the action
  with the same contracts schema the API applies; the API's field names (`draft.items.2.labels` from a save,
  `items.2.labels` from a publish) are **reduced to body paths** and drawn on the control or row that holds them,
  with a list above the buttons for errors on a closed language tab — never lost. The pressed button travels as
  the submitter (`new FormData(form, submitter)`), and the editor is keyed on `updatedAt` so a redirect remounts
  it while an upload's `router.refresh()` does not. A draft that no longer parses opens as **JSON with the
  reasons**, not a crash. A console that must upload gets **one BFF bound to one owner type** (`cms`), bytes
  forwarded untouched (`rawBody`), CSRF by header — and the picker offers the document's **own gallery**, so a
  picture is always uploaded against a row that exists. Three things only a browser found: `getByLabel` matches
  **`aria-label`s too** (a row's "Move block 1 (Question and answer) up" button made `getByLabel('Question')`
  ambiguous — use `exact`); **zod's union error is "Invalid input"**, useless under a link field, so a union an
  editor fills carries its own `error`; and a link check cannot grep a page for the not-found text, because every
  RSC payload embeds it and an unknown route answers **200** — render each link and read its `h1`. `Date`
  parses nearly anything (`"not a date:00Z"` is a date in V8): a `datetime-local` value is checked against its
  exact shape before it is converted.
- **A composer over a mass send, and a consent screen that stops promising (`apps/admin` Campaigns, `apps/web` and
  `apps/mobile` settings, TASK-090e).** A composer whose place is chosen **inside** the form asks its live count
  through a **read-only Server Action** (the route's own read permission), because a navigation to re-read it takes
  the words with it; a search that must navigate (the city search) goes **above** the form and says "search first".
  **Send is offered only from a preview** that re-reads the count, never at 0, and the Idempotency-Key is minted
  **in the submit handler** (a ref read during render is a lint error) and kept while a fingerprint of words,
  channels and place is unchanged. A module refusal gets **one contracts reader over status and
  `details.reason`** (`marketingCampaignRefusalOf`), and a throttle whose scope no earlier reader knows
  (`place`) gets **its own schema** rather than widening the broadcast one. Each refusal says whether anything
  was sent. A settings row stops drawing a switch that **decides nothing** (the six families' `marketingOptIn`)
  and a channel **no template in the family uses** (`notificationFamilyChannels`, derived from the catalogue),
  but **submits the stored value back unchanged**, so saving one row never rewrites a column its owner cannot
  see. Prove that with `new FormData(form)` in the unit test and mutation-check it. Two browser facts: a
  `<label>` that wraps its hint makes the hint part of the **accessible name** (`getByLabel(…, {exact})` fails,
  and so does a screen reader) — label by `htmlFor`, hint outside. A `DataTable`'s **sr-only caption** repeats
  its panel title, so `getByText(title, {exact})` is a strict-mode violation — assert the heading by role. And
  a spec whose proof is a worker's write (the inbox) is **mutation-checked by stopping that worker**, with a
  test timeout longer than its poll.
- **A floor drawn to scale, a state derived for one instant, and a device screen in the guest's language
  (`apps/business` Floor and kiosk, TASK-097c).** A **drawing of stored geometry is an SVG whose `viewBox`
  is the stored extent** — rooms and tables are integers in the owner's own units, so nothing is scaled
  in code and `vector-effect: non-scaling-stroke` keeps a line readable at any size. Choosing a thing on
  the drawing is a **navigation, not a state** (`<a href="?table=">` inside the SVG), so it works with no
  script, each shape is a tab stop whose name says everything its colour does, and a text list under it
  says the same for a screen reader and a phone. A status that depends on **time** ("reserved") is never
  a stored field the screen trusts: it is a pure contracts function over rows the page already read
  (`tableBookingsAt`, half-open like the owner's fit, swept against a naive reference) evaluated at the
  **API's** `now` (`FloorState.now`), never the tablet's. Every control is the service's own table
  (`tableHostActionsFor`, `isSeatable`, `seatableBookings`, `assignableBookings`), swept per status in
  the unit test. A form field the surface cannot offer honestly (a section's server: the only people-read
  asks a permission a host lacks and answers no names) is **carried back unchanged in a hidden field**,
  so a save never clears a choice made elsewhere, and the gap is a question (q877). A **device screen's
  language is the device's, then the guest's tap** — `getTranslations({ locale })` for that one render,
  never the shared locale cookie the next guest would inherit — and **`getRequestConfig` must honour the
  `locale` next-intl passes it**, or the messages are the cookie's while the formatter claims the other
  language. Offer only languages the app has a catalogue for (q876); a key-valued vocabulary an operator
  can extend (requests, courses) is labelled through `t.has(key)` with a readable fallback
  (`keyLabel`), never by comparing against `getMessageFallback`'s output, whose `key` is
  namespace-relative. A device screen that shows one guest's result **gives itself back**: a join
  navigates to the party's own screen, which polls while active and returns to the start on a timer or
  "Done". And a **`'use server'` module is a pinned list** (`server-boundary.test.ts`) — a new actions
  file is an edit there too.
- **A back office over an add-on, a grid that gains a row, and a thread that is not a person (`apps/business`
  Guest Manager, `apps/admin` Restaurants, TASK-097d).** A form bounded by rules the **write** enforces gets a
  narrow read that resolves them **exactly as the write does** (`GET …/floor/settings/rules`: the same
  `config.get` call, `PosRegistry.available()` rather than the config row), and its unit test writes the bounds
  back — the earliest minute accepted, one sooner refused, every offered option accepted. A **grid saved whole
  with uncontrolled fields** keys each **row** on the entity it holds (`shift?.id ?? empty-<i>`), never the form:
  keying the form on the list wipes its result line on the first save (a browser found it), and keying on the
  index leaves a Radix box ticked by an empty row's default over a copy that is meant to be off — the next save
  would switch it on. An action that adds a row to such a grid is offered only while the grid has a free row, or
  the next save deletes what did not fit. A **thread keyed on a row** (a booking, a party, an order) has no inbox
  to page: the tab offers today's rows that carry what the write needs (a number), and a reply nobody is told
  about is a question (q880), not an unread badge invented client-side. The composer and any form whose refusal
  is expected are P88e's `onSubmit` dispatch, and the e2e asserts the words **survive** the refusal. An admin
  node over an add-on whose rows are people (a guestbook) **explains the grant and edits its config rows only**,
  and records that no admin read exists (q879) rather than borrowing one.
- **A cache another deployable invalidates (`apps/web` CMS, `infra/helm`, TASK-090b).** Everything that decides
  whether a read is shared goes in one file (`lib/server/cms.ts`): a **cached** read is anonymous, tagged with the
  tags the sender computes from one contracts function (`cmsCacheTagsFor` ↔ `cmsCacheTag`), and keyed on every
  fact its answer depends on — a signed-out menu can be country-gated, so the edge's `cf-ipcountry` is read
  **outside** the `"use cache"` scope, passed in as an argument and forwarded as that header; a **per-viewer**
  read (a signed-in menu, announcements, `/me/legal`) is React `cache` and never `"use cache"`. A 404 is cached as
  `null`; any other failure **throws out of the scope** so nothing is cached, and the caller picks the fallback
  (a never-published menu draws the built-in one). The receiver is a route handler that **refuses when its secret
  is unset** (503, so the sender's job retries visibly), verifies the **raw bytes**, admits only its own tag
  prefix and calls `revalidateTag(tag, { expire: 0 })` — `updateTag` exists only in Server Actions, and `'max'`
  would serve the replaced text once more. `export const runtime` **fails `next build` under
  `cacheComponents`** although the docs page for it says nothing (Node is the default). A per-pod cache needs a
  **headless** Service (`headless: true` → `<name>-pods`, `clusterIP: None`) or the push reaches one pod; check
  the NetworkPolicy you think you need against what already admits the path (`allow-intra-namespace` did) and
  pin that in a test instead of adding a no-op policy. Locally, name `127.0.0.1`: the worker posts to every
  address a name resolves to and the standalone server binds IPv4 only. The e2e drives the API routes the
  console will call (never `psql`, which skips the queue job under test), **unpublishes shared singletons in
  `afterAll`** (a live `web` menu replaces every other spec's header), restores a flag to the state it read,
  and is mutation-checked by stopping `api-worker`: the second revision must then never arrive.
- **A manager over a tree priced in its own currency, a draft reviewed as rows, and a click WebKit never
  finished (`apps/business` Menus, TASK-098b).** A price box belongs to a **currency the API owns**: the
  action re-reads the menu (or the import) and reads the box in _its_ exponent, never a hidden `currency`
  field a hand-edited form could change; read it with the **same parser the server reads printed prices
  with** (`parsePrintedPrice`), empty as "no price" and unreadable as a field error on that box — never a
  silent `null`. Sweep it **both ways** in a two-, zero- and three-decimal currency: the round trip found
  that the parser's seven whole digits could not re-read a stored ₫12,000,000 dish, so the shared parser
  was widened (the typo bound stayed). A **reviewed draft whose rows the reviewer adds and removes** keeps
  the structure in state (stable keys) and the values in uncontrolled inputs named by index and renumbered
  each render, with **explicit counts** as hidden fields so the reader never guesses where a list ends;
  the unit test **renders the editor** and parses `new FormData(form)` before and after a remove and an
  add (mutation-checked by renaming one input). Errors on a long draft are listed **by place** ("Section
  2, dish 1") above the button. A work queue the API cannot list (drafts somebody walked away from) is a
  **narrow read on the owner** (`GET …/menu-imports`), not a lost row. A control whose route asks a
  permission the viewer lacks (the gallery upload asks `permission.business.edit`) is replaced by a
  sentence **naming that permission** (q889). A 5xx whose message the filter strips is worded **by its
  status** in the action ("nothing was stored"). And the one only a browser found: in **WebKit**, a
  `<Link>` to a never-visited route, clicked right after a Server Action's `redirect()`, fetched its RSC
  payload (200) and **never committed the navigation** — thirty seconds, no error; the same click from a
  fresh load worked, Chromium never showed it, and a link to an already-visited route still worked.
  `prefetch={false}` on the links a manager reaches after a redirect fixed it (four failing runs, then
  green on both engines). Run every new spec on WebKit before calling a flow done.
- **A button that hands the guest to somebody else's checkout, a read that must never fail the page, and a
  console over a registry (`apps/web`/`apps/mobile` menu and Order, `apps/admin` Menus/Ordering, TASK-098c).**
  A button whose tap **opens a link** is keyed on the link existing (a `listing` fact in
  `resolveBusinessActions`, like Call's phone), never on a taxonomy attribute that says the business "does"
  it — an attribute with nothing behind it is a button that opens nothing (q887). A tap that records a
  **surface, never a person** sends **no session** on either client (a Server Action with CSRF and
  same-origin but no bearer; `fetchJson` on the phone), and the unit test asserts the session was never
  even read. A URL the API answers for the browser to follow is **parsed with the contracts schema
  (`https:` only)** before `window.location.assign`/`Linking.openURL` — never `window.open` after an
  `await` (a blocked popup) — and the hand-off lives in a one-line module (`lib/leave-for.ts`) because
  jsdom's `location.assign` is unforgeable and cannot be spied on. A public read the listing's **layout**
  asks on every page (does this place have a menu?) is `React.cache`d and turns every failure into
  "nothing to show", so a menu outage never takes the address and phone number down with it; the tab is
  offered only when the read has something. A **contracts rule the phone reaches** is written without
  ES2023 copy methods (`filter` then `sort`, q856) and gets a Jest case that deletes them for the call —
  here the throw would have been swallowed by the read's `catch` and every dish silently unlabelled. An
  admin page over a **registry** reads what the registry answers a business (`catalogue()`: configured ∩
  registered), not the config row, and its e2e saves a key no adapter implements and asserts it is shown
  as offered to nobody, then restores it through the same editor. In a Playwright spec that follows the
  hand-off, answer the provider's origin with `page.route` so nothing leaves the machine; in Detox, turn
  synchronization off around the tap and prove the hand-off from `dumpsys activity`.
- **A console over a switch with two gates, and an e2e that rings a signed webhook (`apps/business` AI
  Receptionist, TASK-099c).** When turning a thing on and turning it off are **different routes with different
  gates** (`PUT` carries `@Requires`, `POST …/disable` carries nothing), the form **never edits the switch**:
  its Save keeps the value the action **re-reads from the API**, a second submit button ("Save and switch on",
  sent as the submitter) sets it, and "off" is its own form over the ungated route — so a lapsed add-on can
  still stop the calls, and a hand-edited `enabled` field decides nothing (unit-tested). A stored field **the
  owner's machine never reads** (a greeting in a non-main language) is not drawn; the action carries it back
  unchanged and drops only what the write would refuse (P90e), and the gap is a question. `@Requires`
  answers every step with one generic sentence, so the action words a 403 **by `details.reason`** through a
  pure function (`receptionistRefusalOf`), never by a plan name. A form's options come from a **narrow read
  resolving the catalogue as the write does** (`GET …/catalogue`: voices by the locales they speak, never
  provider ids; `numbersAvailable` from the registry the purchase asks — say why instead of drawing a
  button that always 503s). The first real data for a log is best made by **the real inbound path**: the
  spec signs provider callbacks with a key **the test chose** (since TASK-111 an Ed25519 pair made up per
  run, only its public half given to `api-core`), beside a made-up API key and an `.invalid` webhook base — no real credential is
  read, a REST call would fail auth rather than buy, and the rows are sealed and blind-indexed by the API
  itself (a fixture must never compute a seal). Plant only what is a purchase (the number). Mutation-check
  the acceptance's **never gated** half by routing it through the gated route.
- **A console over a feature whose readiness is environment, and tables that are the call's own resolutions
  (`apps/admin` AI ▸ Receptionist/Host, TASK-099d).** When the rows an operator edits cannot say whether the
  feature can run at all (a provider's credentials and public webhook base are env values), add **one narrow
  admin read on the owner** that answers exactly that — per adapter: listed, implemented, the two readiness
  halves apart (`TelephonyAdapter.readiness()`, because they have different remedies), and what the purchase
  would pick **from the registry's own `available()`**, never a restatement of its rule — plus **counts only**,
  never a business id (q904). A table explaining a catalogue row is drawn through the **same contracts
  function the live path calls** (`receptionistVoiceIdFor`, `phraseBookTagOf` — moved out of the service so
  both import it), and the unit test proves it against the write's own validator (a voice "speaks" a language
  exactly when `receptionistSettingsProblem` accepts the pair). A figure the §40 analytics console already
  draws is **sliced from that dashboard's response** (`receptionistFiguresOf`) and drawn with the same
  component, never a second read; its permission may differ from the page's, so it degrades to a notice.
  "Credentials present" is worded as **present, not valid** when nothing probes the vendor (q905). The e2e
  edits a row **through the config editor**, asserts the stored row and then the page's resolution of it (a
  language no voice speaks, a phrase falling back to English), and restores the row exactly as it was found.
- **A console over a parent subject, and a join both owners consent to (`apps/business` Pro Networks,
  TASK-100f).** A new scoped subject gets the group console's whole shape, copied rather than generalised:
  `GET /me/<subjects>` as the first read (`myNetworks`, `cache()`d), a nav table naming permissions (all of
  them may be one key today — still name it), a gate and an `authorise<Subject>` guard that re-reads the list.
  **Which forms a status allows is derived from the contracts transition table** (editable ⇔ not terminal) and
  unit-tested against it, so a new status cannot leave a form the API refuses. A join that needs **both
  owners** is drawn on both consoles: the parent's list shows a waiting row with only "withdraw", and the
  child's owner answers in **their own** console behind the one permission only they hold — and when that
  owner has no read saying where their child is now, add the **narrow read on the owner**
  (`GET /groups/:groupId/network`) rather than inferring it from an invitation list. A form field that names a
  subject by its **address** resolves it through the public read **as the actor**, so the owner's visibility
  rule decides and a hidden subject is "no such group" (q938). Revoked-then-granted capability tests read the
  sentence at each `can()` step (flag, then plan), with React's post-action form reset handled by refilling
  inside `toPass`. A same-page write calls `revalidatePath` **and** `refresh()` (P85e).
- **A second owner for an existing console section (`apps/business` network broadcasts, sponsors, analytics,
  developer — TASK-100i).** When the API gives an existing section a second owner (a network's sponsors,
  applications, broadcasts), **generalise the section, don't copy it**: an owner value `{ type, id }`
  (`DeveloperOwner`, `SponsorOwner`, `ConsoleBroadcastSubject`), paths and API bases built from it, the page
  body moved into a shared server view (`components/developer/*-view.tsx`) and each console's route reduced to
  its own gate plus that view. **The owner's id rides in a hidden field named after its type** (`businessId`,
  `groupId`, `networkId`) and the action reads it with an **exactly-one** rule (`developerOwnerOf`,
  `sponsorOwnerOf`): both or neither names nobody, and the unit test pins that no guard and no fetch ran. Each
  owner is authorised by **its own guard and the key its route asks there**, kept as a per-owner table
  (`DEVELOPER_STANDING_PERMISSION`, `SPONSOR_PERMISSION`) — a network's keys are not the business's or the
  group's, even where the role carries both (`permission.group.edit` vs `permission.network.manage`). A tab one
  owner lacks is an **empty permission list for that owner** (`anyOf.network: []` for Webhooks), tested against
  the network's directory having no such page. Copy that names whose plan or whose listing (`access.*`) gets a
  per-owner namespace (`networkAccess.*`, `networks.broadcasts`), swept in both languages. What one owner can
  never hold is narrowed **on screen with the contracts rule** (`apiScopesForOwner` → no `leads:read` box), not
  left to a 422. A visibility decision made on another person's plan (the founder's sponsors) is **derived from
  its effect** in a read the console has (approved rows missing from the network's public strip), never by
  guessing that person's plan. Relays (`/api/*/export`) take the owner the same way and answer both-or-neither
  with the one 404.
- **A builder over typed rows, and a sub-form two forms send (`apps/web` registration form, `apps/mobile`, TASK-100j).**
  A builder **edits boxes and saves typed rows**: hold a draft per row (every box as typed, `DraftField`) and
  build the row with one `fieldOf`, leaving out what the kind does not use. A row the server **exempts while
  unchanged** (ADR-139's saved-question rule) is sent back as **the object it was read as** until edited — a
  rebuilt copy differs by an `integer: false` the boxes cannot show, and is judged as new. Draw the builder from
  **a rules read on the owner** (`GET …/form-rules`, the region folded in) and validate with the **contracts'**
  function before offering the save; the save still judges, and its `details.problems` come back on
  `fieldErrors` at `<list>.<id>` beside the same row, cleared by the next edit. A flag that narrows what may be
  said draws **only the kinds it allows** and keeps a saved row it can no longer edit **locked**, movable and
  removable. **Do not key a form on what its own save changes**: the remount after `router.refresh()` dropped
  the "saved" sentence and any edit in the sibling form; re-seed the drafts from the save's answer once per
  answer (state adjusted while rendering). And a refresh is not optional where a **sibling form round-trips the
  same list in a hidden field** — the limits form sends the questions back on every save, so a stale copy there
  deletes the new form. **Answers two forms send** (Going and a waitlist claim are one `PUT`) live **outside
  both** in one provider, each form carrying them as a hidden JSON field — which also keeps them out of React's
  post-action reset. What is asked and what is sent are the contracts' (`visibleFieldIds`,
  `registrationAnswersOf`: a hidden question's typed value stays on screen and is never sent, because the API
  refuses rather than drops it); a refusal is read by **one contracts reader** (`answerRefusalOf`) into the
  row's path with its problem **code**, and each surface words the code itself. The phone mirrors it with the
  screen holding the draft. A Radix checkbox measures itself: jsdom tests need a `ResizeObserver` stub.
- **A builder whose count is the server's, over a positional rule list (`apps/business` Segments, TASK-100k).**
  A **live count** the API computes is a Server Action called from an effect with `new FormData(formRef.current)`
  — the form already carries the CSRF field and the subject's id field, so the count passes the same guard as
  the save — asked only once the draft **parses by the contracts' schema** (a fingerprint of the built rules is
  the effect's one dependency), ~600 ms after the boxes stop, with a ticket so an answer to an older draft is
  dropped; announce it in an `<output aria-live="polite">`. When the wire names rules **by position**
  (`rules.1.groupIds`) and the form draws them **by kind**, build the list in the contracts' kind order and map
  each refusal back (`fieldErrorsByKind`) so it lands beside its fieldset. A saved value the choice list no
  longer offers (a retired interest, an event past the list) is **drawn ticked and kept** on a resave, never
  silently dropped. A section whose reads are not behind the flag (list, read, delete) draws them with it off and
  replaces only the builder with a sentence; a write that names an existing row **reads it first and refuses one
  that is not the form's subject's**, because the API authorises at the row's own subject and the redirect would
  be the wrong console. A composer audience that needs a second flag gets its own refusal wording.
- **A §40 node over another surface's owner, and a column with no node (`apps/admin` Pro Networks, Segments, TASK-100g).**
  When the owner's own routes ask a key **at the subject** (`permission.network.manage` at the network) no operator
  holds, the console's page needs **narrow admin reads on the owner** beside the existing queue route, under the
  queue's **read** key (`GET /admin/networks/:id/groups`, `…/admins`, `GET /admin/broadcast-segments`) — never the
  owner's verbs: the console decides only what a document gives the platform (the approval) and reads the rest.
  Both nodes then name **that read key**, not the section's `.manage`. Decision buttons are **derived from the
  contracts' source table** (`networkDecisionsFrom` over `NETWORK_DECISION_SOURCES`), checked again in the action
  so a stale page says "moved on", and the redirect lands on the subject's own page with the **status it landed
  in**, read back through a closed list (`decidedOf`). A keyset API is drawn as **First page / Next page** — there
  is no "previous". A list of rules (segments) shows **kinds and bounds, never the ids a rule picks**. A Super Admin
  column §40 gives no node (the form builder's rows) goes on **the page that lists what those rows govern**
  (RSVPs), and a test sweeps the catalogue so every row of that §27 row has a home (`network-consoles.test.ts`).
- **A console over a subject whose `/me` read named roles only, and a form whose success removes it
  (`apps/business` organizations, TASK-101e).** When the `/me/<subjects>` read a new console stands on answers
  **roles but no permissions**, add the permissions to the API read (`permissionsForGrants` over the grants
  **at that subject**, modules narrowed) rather than deriving them in the app — a role table copied into a
  dashboard drifts from the guard. An account whose grants sit **below** the subject (a location group) gets
  an empty list and the console's read-only sections, which is exactly what the API's "any grant reads" routes
  allow. A form that adds a thing the API authorises **at both ends** (a listing joining an organization asks
  `permission.team.manage` at each) offers only what the viewer can vouch for on the other end too. A file
  upload never reads a `File` larger than the largest payload the schema would accept. In a spec, use
  `getByLabel(…, { exact: true })` everywhere: a form's own `aria-label` ("Add a listing") is a substring match
  for its field ("Listing"). And when a write **removes the form that made it** (a listing leaving shows "in no
  organization" instead), assert the page's new sentence and delete the success copy that can never render.
- **A §40 section built around children that shipped early, and a picker that is a GET form (`apps/admin`
  Enterprise & Networks, TASK-101f).** Building a section whose children shipped ahead of it (Sponsors, Pro
  Networks, Segments) means adding its task to `BUILT_TASKS`, a `SectionPage` at the section path, the
  section in `nav.test.ts`'s built list, and **emptying its `builtOrphans` entries** — the early children keep
  their own tasks. Children whose routes ask the section's **read** key name it explicitly (`{ label,
permission: '…read' }`), or they inherit the section's `.manage` and hide from the Auditor. A console that
  must show one subject's rows when no cross-subject read exists is a **GET form picker** over the list read
  (`?organizationId=`, validated as a uuid on the page) — no client state, works without script. Label its
  `<select>` with `htmlFor`: a `<label>` wrapping the select folds the chosen option into the accessible name,
  and `getByLabel(…, { exact: true })` then never resolves (it timed out, it did not fail).
- **A third owner for a shared section, a builder over an ordered rule list, and two defects only the first
  real caller found (`apps/business` organization routing, feeds, analytics, surveys, TASK-101h).** When a
  section that already has an owner value gains one whose **set of tabs differs** (an organization has
  webhooks but no applications or billing), give that half its **own** owner value
  (`lib/webhook-owner.ts`: `{ type, id }`, the hidden field named after the type, exactly-one,
  `WEBHOOK_PERMISSION` per type) rather than widening the portal's — the page bodies move into shared views
  (`components/developer/webhooks-view.tsx`) that take the console's own header as a slot and the
  registration decision as a prop. A `@Requires` capability's form is drawn from `can()` through **one pure
  step function** (`capabilityStepOf`: flag, plan/quota → plan, everything else → "not here"; a second
  service-asked flag reads as the flag), swept over `DENY_REASONS`, and the reads beside it are drawn with it
  off. A builder over **ordered rules each holding conditions by kind** keeps a draft per rule, builds the
  wire in the contracts' kind order, **carries a second same-kind condition untouched** (`extra`), keeps a
  saved id the lists no longer offer ticked and labelled, maps a positional refusal back to its box through
  the body it sent (`routingErrorKeyOf`), and re-seeds from the save's answer once per answer. Read a
  module's `details.fieldErrors` with **`path` as well as `field`** — `detailFieldErrorsOf` reads `field`
  only and would drop the routing service's problems. Two defects shipped green since P93c/P91c because
  nothing had drawn a row: **`Intl.DateTimeFormat` throws when `dateStyle`/`timeStyle` sit beside
  `timeZoneName`** (every page drawing a delivery or an application crashed — use explicit fields and
  unit-test the formatter), and **a bare `UPDATE … RETURNING` through TypeORM's `query()` answers
  `[rows, count]`** (every webhook edit and rotation 500ed — wrap it in a CTE and prove it against a real
  database; the one left, `recordMessage`, was fixed at TASK-101m, q1007). A spec that needs a row only a worker writes (a routed lead, a failed
  delivery) plants exactly that row and says so in its header.
- **An organization's advertising: shared verbs over an owner, its own verbs in its own file (`apps/business`
  `/o/:id/ads`, TASK-101i).** When a second owner shares only **some** verbs of a section (an organization's
  campaigns pause, resume, cancel and pay exactly as a listing's, but are priced by a contract, not a bid),
  put the shared verbs over an owner value (`lib/ads-owner.ts`: `moveCampaign`, `payAdInvoice`,
  `CampaignActions`, `InvoicePay` take `owner`) and the owner-only ones (accepting a contract, a
  contract-priced campaign form) in **their own** actions file, pinned in `server-boundary.test.ts`; move a
  shared failure reader out of the `'use server'` file into `lib/server/` first. Extend a shared action table
  for the new kind by **the new service's own extra guard** (`submit` from a draft only) and sweep it. A form
  priced by a document offers **only what the document sells** (`campaignProductsOf` the active contract) and,
  for each, only what the catalogue lets it promote (`subjectTypesOf`), and says why there is no form when there
  is no accepted contract instead of drawing one every submit of which is refused. A write whose route asks a
  different key from the read beside it (accept is billing, the contract read marketing) is drawn under the read
  and gated again under the write, with a sentence naming the second key. When a spec's rows have an
  **append-only child with `RESTRICT`** (a campaign's transitions), cleanup **ends or cancels** them rather than
  deleting, and deletes only the rows nothing references.
- **A §40 contract manager with a line editor, and a schema for a response nobody had parsed (`apps/admin`
  Advertising ▸ Enterprise Ads, Audiences, Attribution, TASK-101j).** When a console is the **first reader** of
  an admin list, check the contracts has a schema for its exact shape before drawing it — `GET
/admin/ads/contracts` answers `{ items, total }` and only the organization's strict `{ items }` existed — and
  add the narrow one (`AdContractPageSchema`, `AdTrackingNumberListSchema`) with an API **wire-shape test**
  parsing the mapper's output, in the same task. A line editor over a document holds rows in state and posts
  them as one JSON field of **boxes as typed**; the action converts amounts in the **document's own currency
  exponent** (`minorUnitsOf`, `amountText` round-tripped in a zero-, two- and three-decimal currency) and month
  boxes to whole-month dates, then parses with the contracts' write schema, so a refusal lands on its row
  (`lines.N.priceMinor`, a `superRefine` code at `lines.N` worded by a table). An option list that differs by
  runtime (`Intl.supportedValuesOf`) is read on the **server** and passed in, so both renders draw the same
  options. Edit-in-place exists only where the service allows it (an offer), ending is the transition table's,
  and both re-check a hidden `from` status. A config row a new console explains goes into the **existing**
  one-home-per-key table (`AD_CONSOLES`), never a second list. Rows another surface owns (an organization's
  audiences) are drawn by **kind and bounds**, with a test that the summary never contains the ids.
- **A second actor's queue over one table, a partner named by address, and two traps a real stack found
  (`apps/business` attribution, audiences, creatives, co-branding, TASK-101k/101l).** When one row has two
  actors (the organization and its co-brand partner), each console draws **its own actor's slice of the same
  transition table** (`variantMovesFor` as `advertiser`, `partnerDecisionsFor` as `partner`), swept over every
  status and kind, and the partner's answers live in **their own** actions file on **their own** console,
  authorised at their listing. A subject another owner holds is named by its **address** and resolved through
  the public read as the actor; an edit that leaves the box empty keeps the subject it already names (a hidden
  current id), so nobody has to retype it. Never plant a provider-shaped reference a fixture's later action
  will hand to a real adapter (a real vendor's number id would have sent a request off the machine): plant a provider **no
  adapter implements**, which the service releases locally. And in **WebKit**, `fill()` on a controlled input
  can set the value without React's onChange seeing it — the next re-render empties the box — so a spec types
  controlled boxes with `pressSequentially` and fills the one a later click re-renders **last**.
- **Handing a server's token on through an in-app hop, and drawing a unit's extras on cards it does not own
  (`apps/web`, `apps/mobile`, `packages/ui*`, TASK-101n).** When a third party needs an id the server minted
  (a unit's impression id for the Conversion API) but every link stays on JEIGER, the id **rides the in-app
  link as a named query parameter**, decided by **one contracts function** about who may receive it
  (`handoffUnitOf`: only an organization's unit — read from `owner` on a served unit and from `creative` on a
  card, the field only that owner's card carries), and every redirect route **forwards it** (a redirect
  that rebuilds its target drops the query). The landing page **remembers it per subject** (web
  `sessionStorage` keyed by the listing; the phone an in-memory map), because its tabs are real links that
  drop the query, and adds it to the outbound links **marked with a data attribute** at mount and again in a
  capture-phase click listener — so a server-component header needs no client conversion and a link React
  draws later still carries it; it reads `window.location`, never `useSearchParams` (no `<Suspense>` here,
  P83d). The outbound rewrite is **string work in contracts** (`websiteWithAdUnit`, `http(s)` only, query and
  fragment kept) because the phone's runtime has no `URLSearchParams#set`; a property test over random URLs
  holds it. A **unit's extras on a card shape another module owns** (a creative's words, a co-brand line, a
  call-tracking number) go through one pure reading (`adCardPromotionOf`) into an **optional field of the
  presentational shape** (`BusinessSummary.promotion`, `feedProductSchema.promotion`/`callHref`), with the
  partner line **worded by the surface** because the shared shape carries no locale; a call button is a
  second link **above the stretched card link** (`z-10`, or an overlay action on the masonry tile). An e2e of
  a masonry Spotlight must remember that the masonry never shows a sponsored product already on the
  visitor's organic page: on a local database of a dozen products, shrink `feed.page_size` for the run and
  retry over fresh visitors. **A feed can hold the same product twice** (a sponsored copy on each loaded page, or organic and
  sponsored), so a card's handler finds the pressed card **by the object the grid drew**, never by product
  id, and keys a sponsored copy by its impression (TASK-101o: by id, a rotating creative's click reported
  another copy's impression or none, and only a live run showed it). **A second outbound action on a
  sponsored card** (TASK-101p: the masonry's Visit) reports the card's click too — the beacon dedupes per
  impression — and rewrites its URL with the same contracts helper. A client component that **draws from the
  remembered id** (the counter code) reads it with `useSyncExternalStore` (a no-op subscribe, a pure read,
  `undefined` on the server), never `setState` in an effect — oxlint's `set-state-in-effect` refuses that.
- **A shop two clients draw, and a catalogue a scene must draw without (`apps/web`/`apps/mobile` RPS economy,
  TASK-102c).** What an item **is** to a viewer — owned (a row, or a free default), equipped (the slot names it,
  or the arena slot is empty and this is the default, because that is what the room shows), buyable/affordable/
  giftable — is one contracts function (`shopEntryOf`), never a page's arithmetic. A **SKU becomes a colour
  through the catalogue parsed by kind** (`cosmeticsLookup`), so an item whose assets changed shape is "unknown"
  and drawn as the default rather than a broken scene; and a surface that must draw **whatever the read
  answered** (the arena, for a viewer the flag or the age gate shuts out) falls back to the rows the migration
  seeds — written once in contracts (`SEEDED_DEFAULT_COSMETICS`) and **held equal to the seed by the API's
  integration suite**, because a second copy of seed data drifts silently. The page passes the client only
  what it draws by (SKU, kind, name, assets), never the whole economy read. A **projection grows by resolver**,
  not by a client re-deriving the room: `glowOf`/`badgeOf` sit beside `arenaSkinOf`, and the view state carries
  each seat's look so the HUD (a design-layer component) can draw a badge it never looked up. Decoration a
  winner equipped (`RpsVictoryBurst`) is `aria-hidden`, `pointer-events-none` and **absent** under reduced
  motion — the result sheet already says who won. A **reason the API refuses with is worded by reason**
  (`virtualGoods.refusal.*`, a sweep over `VIRTUAL_GOODS_REFUSALS` in both languages), `can()`'s `flag` step is
  "not open here", a 5xx is "nothing was spent", and anything else is the API's own sentence (`card_declined`).
  A gift form's key is keyed by **item and recipient**: choosing another friend is another decision. Two harness
  facts: a test written after the last `tsc` is first type-checked by Playwright's `next build` (which fails the
  whole web server, not the spec), and the envelope `code` is a closed enum — a fixture `ApiError` with
  `'unprocessable_entity'` does not compile; use `'conflict'`.
- **A console split by the keys its routes ask, a guard shown twice, and a legal document mirrored
  (`apps/admin` Monetization ▸ Virtual Goods and the Games landing's asset and skin manager,
  TASK-102d).** When one feature's admin routes ask **two families of keys held by different roles**
  (`games.*` for items, `plan.*` for coin packs), give each half its own page, each under the node
  whose permission is what its routes ask — and when §40 has no node for one half, it is a **panel on
  the section landing** that already names it, never an invented child (`nav.test.ts` holds §40).
  A **guard the API runs twice** (at the write and again at the till) is shown twice: a write's 422
  `details.violations` worded **per reason** from a table swept against the contracts list, every
  reason listed (not the first) under one field path; and the same pure contracts guard run over
  **every stored row** at render, so a hand-edited row is named before a buyer is refused. Per-kind
  boxes come from a table held equal to the kind's `.strict()` schema, and a typed unit (a percentage)
  is stored at the **column's own precision** — an edit form that rounds re-saves every row it touches.
  A page that mirrors a **document** (a legal checklist) keeps a typed copy whose unit test reads the
  document and fails on any difference; a flag it explains is never edited there, and a state that
  contradicts the document is a sentence. A value the viewer cannot read **names the key it needs**;
  an unset rule reads as its consequence ("earns nothing"), never a zero. Mutation-check an e2e that
  went green first time — this one did, and both mutations went red.
- **A payment a press makes at once, three ways it ends, and a label that is a claim (`apps/web`/`apps/mobile`
  dues and giving, TASK-103c).** When a press **charges immediately** (joining dues without a trial charges the
  saved card on-session), the total — fee included — must be on the button **before** the press, so the read
  that draws it must carry the price for **this caller**, resolved exactly as the charge resolves it
  (`GroupDuesView.price` through the same `price()` the subscribe path calls, `null` when it cannot be priced,
  and no button then); a client task may add that narrow field to the owner's read rather than draw a button
  whose cost it cannot state. A saved-card on-session charge ends **three ways** and each gets its own step: at
  once (say so, refresh), **3-D Secure** — `stripe.handleNextAction({ clientSecret })` on the card already on the
  intent, never a `PaymentElement` that asks for a card again — and **no saved card**, where the API's refusal
  (`dues_no_saved_method`) opens the SetupIntent step and the same press follows with a **new** key after
  `payment-methods/sync`. Key the challenge on the **status** (`pending`), never on the client secret's
  presence: the API answers the secret on every on-session charge, success included, and a panel that asked the
  secret alone drew a challenge over a paid charge (mutation-checked). Do **not** refresh before a challenge
  finishes — the refresh removes the very control (Join) the challenge lives under. What a person may do is one
  contracts function from the transition tables (`memberDuesActions`, `fundraisingDonorActions` over the
  server's `now`), and a typed amount is minor units through **one contracts parser** in the currency's own
  decimals, round-tripped by property test (`parseGiftAmount`/`giftAmountText`). A **label that states a choice
  is said only when it was made**: "Anonymous" when `anonymous` is true, "A supporter" for a name the lookup did
  not find (a fresh account has no `profiles` row, q678) — the first run drew a named donor as "Anonymous". A
  **deliberate 503 arrives reasonless** (q680), so a money action words 503 as "nothing was charged" and any
  other 5xx as "refresh to see", never promising a 500 charged nothing. Feature specs disable axe's
  `color-contrast` (tracked in `a11y.spec.ts`; the header's brand links are 4.15:1). Observed on Next 16.3.8: a
  Server Action's `revalidatePath` of the **current** dynamic route re-rendered it — an e2e with the client
  `router.refresh()` removed still passed — so that refresh is belt and braces here; mutation-check a different
  line when an e2e survives its first mutation.
- **The organizer's half of a money feature, and the precondition nobody could meet (`apps/business` Dues,
  `apps/web` Money ▸ donations, `apps/admin` Tickets/Dues/Donations, TASK-103d).** Put each console **where the
  API authorises it**: a group-scoped key held by one role (`permission.group.dues`, the Primary Organizer) is a
  node on the group console; an event's editors are the web's `/events/:id/money` (an event need not have a
  group). When a write narrows the wire schema by config **and has a precondition** (a payable account), add a
  **rules read on the owner resolved by the same calls** (`…/dues/manage/rules` with `payoutsReady`) and unit-test
  it against the write: every offered value accepted, one past each refused, the precondition false exactly when
  the write refuses. Before drawing a form whose write needs some other row to exist, **grep for a caller of the
  route that creates that row** — `/me/payouts/onboarding` had none since P68, so no organizer could ever be paid;
  offer the step **where it blocks** (in place of the form it unblocks) and record the missing home (q1050). When
  the owner's manage read is a **404 both to a stranger and before the first write**, decide from a read that can
  tell them apart (the event view's type and `isOrganizerEvent`) and draw the start form. A wall-clock field is
  read in the **subject's own zone re-read from the API**, never a zone the form sent. A console page with several
  filtered lists gives each form the **other lists' filters as hidden fields**, so narrowing one does not reset
  the rest. An analytics fact whose row lacks the subject the dashboard needs asks the owning module's port
  **once per distinct id per day**, never per row.
- **A real-time overlay owned by the layout, a third origin framed, and a key nobody had checked (`apps/web` calls,
  TASK-104b).** Something that must reach a person **on any page and survive navigation** (a ring, a call in
  progress) is a client provider in the **route group's layout**, mounted only where the capability is open (one
  `cache()`d availability read, shared with the page on a full load), so the closed state costs no stream at all.
  Its events go through the **existing SSE relay with a scope** (`?scope=calls`: one namespace, only its events)
  rather than a second relay; when the relay enriches a frame asynchronously (the caller's name), frames are
  written through **one promise chain** so a cancel never overtakes its ring — and a unit test holds the name
  read open to prove it. A tab's state is a **pure reducer** that follows only what happened in that tab
  (`call:updated` reaches every socket of both people) — and **a tab's own act reaches it twice**: the stream
  can deliver the update an action caused **before the action returns**, which a naive reducer reads as "another
  device did it" (the e2e saw a callee's sheet drop the call it was answering). Mark the press in flight
  (`answering`), hold every update until the action answers, and after dispatching the answer replay the newest
  update the stream already delivered for that record. A timer that fires when the stream may have died
  **reads** (`GET /api/calls/:id`), never presses — pressing end to learn the state hangs up a call answered a
  second earlier. A refusal's 409 that carries the record (`details.call`) moves the state to it. A third-party
  embed loaded from a **runtime domain** needs the domain in two **headers** a proxy writes before any config read
  (`frame-src`, and a `Permissions-Policy` delegation — without it the frame's `allow` is void and camera and
  microphone fail silently), so it is a server env beside the config row (q1069); its script needs no
  `script-src` entry under `'strict-dynamic'`. **Verify every vendor key against the vendor's source**, not its
  docs' prose: Jitsi has no `startAudioOnly` — TASK-104a's URL carried it and a voice call would have opened
  with the camera on (found in `configWhitelist.ts`). An e2e over a vendor that is not deployed **serves the
  vendor's origin itself** (`context.route` on `https://meet.jeiger.invalid/**`: a stand-in `external_api.js`
  recording what it was built with) and says plainly that media is not proven. A typography class must be a
  real token (`type-label`, not an invented `type-body-strong`) — `design-tokens.test.ts` compiles every class
  through Tailwind and catches it. **Any Radix dialog injects an un-nonced `<style>`** (its scroll lock's
  `react-style-singleton`) unless `window.__webpack_nonce__` is set — the root layout's theme script now sets it from
  its own `document.currentScript.nonce`; an e2e that opens a dialog should collect CSP violations, because
  `csp.spec.ts` walks signed-out pages and never opens one. **On WebKit (Playwright's Windows build), opening a thread by its URL and sending at once never completes**
  — the POST answers 200 and the page never finishes it — while the same send after reaching the thread from
  `/messages` works; it is not calls (it fails with calls off, q1070). A spec that needs a reply reaches the thread
  from the list. **Before blaming a harness piece, run the probe twice**: a single red run blamed the CSP collector,
  and two green reruns cleared it. The country header in a two-browser spec
  goes on `extraHTTPHeaders` when no cross-origin server is involved.
- **A console over a feature with people on both ends, and a figure that does not add (`apps/admin` Social ▸ Calls,
  TASK-104c).** When a record belongs to two people, the console is **rules, readiness and window figures** with
  nobody on any row, and the one person-bearing read is **a single record by id under the permission its case is
  read with** (`permission.case.read`), reached from the case page's Subject link and from a GET lookup that
  redirects on a valid id — a unit test greps the server module's paths so a list read cannot creep in. A feature
  that works only when several switches agree gets **one readiness sentence naming the first missing piece in fix
  order**, and when a required value lives where no API can read it (the web's `CALLS_JITSI_ORIGIN`) the console
  **states the value it must be**. A daily analytics figure is counted **on the day of its own act** (placed,
  answered, ended), proved by an all-migrations integration case across midnight and mutation-checked; a
  **percentile is never a daily fact** — it does not sum — so quality stays a window read (q1071). A Playwright
  role name with an apostrophe in a regex breaks the selector parser — match on a phrase without one.
- **An experiment arm drawn by a page, and a pilot whose read is its own exposure (`apps/web` Bee, Liked You,
  Suggest a Date, TASK-105c).** A page reads its arm once per request (`myArmOf`: session and edge headers, every
  failure `null` for every surface) and renders it through a **table keyed by the catalogue's variants**
  (`satisfies Record<ArmOf<'surface'>, …>`), so a variant with no rendering fails the typecheck and an arm
  string this build does not know draws the control; an arm **never widens its flag** (`flag && table[arm]`).
  The exposure is a **browser effect after paint** (`ExposureBeacon` → a guarded BFF route that forwards the
  session and the edge's country and sends no arm), never a Server Component side effect, which a prefetch also
  runs — and it is rendered **only beside the arm and only when something is drawn in it** (an empty Liked You
  shows no layout, a match list with no active match has no Suggest a Date to hide). A read that records its
  own exposure (`GET /me/dating/bee`) is asked only on the page where both arms render, and **caught to
  `null` there** so the pilot's outage never takes the deck down. A proposal card's buttons are swept against
  the API's own decision table (`beeProposalStepOf` ⇔ `beeRespondDecision` takes both answers, every status ×
  decision pair). A questionnaire whose refusal names `answers.N` is re-keyed to question keys **in the
  action**, which knows the list it sent; picks are state, dispatched from `onSubmit` (P88e). The e2e proves
  each arm on the **stored exposure row**, the negative too (Ben's empty page wrote none), was mutation-checked
  by removing the beacon and by showing the invitation to everybody, and its fixture deletes the run's
  experiments **and the hourly `experiments:v1:seen:*` guards**, or a re-run inside the hour writes nothing.
- **A manager over a state machine whose `PUT` replaces everything, and a list edited as lines (`apps/admin`
  System ▸ Experiments, Dating ▸ Bee/Experiments, TASK-105d).** Draw each control from the contracts'
  transition function (`experimentTransition`, `beeQuestionTransition`). Sweep it over every state × action
  in both directions. When a full-replace `PUT` freezes some fields once a row has started (arms and goal),
  draw them read-only and **send them back unchanged in hidden fields**. The service compares them, so a
  value rebuilt from boxes would be refused as a change; the unit test renders the real form for a running
  row and holds the sent body to the stored row. **Key an editor on its row's state, never on
  `updatedAt`**: its own save changes `updatedAt`, the remount drops the "Saved." line, and only a browser
  showed it (P100j's rule, second sighting). Percent boxes become **whole basis points**, and a box that is
  not one is named rather than rounded. A new split puts the remainder on the control so the defaults always
  add up. A list edited as **one line per item** (`key | English | Spanish`) maps a positional refusal
  (`options.2.labels.en`) to its textarea as "Line 3 (labels.en): …". Languages with no box ride through in
  a hidden field so a save deletes nothing (q1092). A readiness sentence that depends on a read the viewer
  may lack (`permission.flag.read`) **says it could not tell** rather than guessing. In a spec that means to
  prove the **service's** refusal, satisfy the client schema first (keep two options and drop a stored one),
  or it proves only the schema. With `workers: 1`, a failure restarts the worker and **re-runs
  `beforeAll`**, so a later test must not rely on rows an earlier test made.
- **A console over a machine with a second precondition, and a guard that lived in the service
  (`apps/admin` Monetization ▸ Certified Partner Program, TASK-106f).** When the machine allows a
  move the service still refuses on another fact (certify from `under_review` needs the **latest**
  audit to have passed — `audit_required`), draw the button only when **both** hold and put a
  sentence where it would be (`decisionsToDraw` → `certifyWaits`), swept in both directions. A
  precondition the service kept as a **literal list** (the auditable states) moves into contracts
  first (`certificationAuditable`), and the service asks it too, so the form and the guard cannot
  drift. Which decisions need a reason is **read from the write schema** (`safeParse({ action,
reason: null })`), not restated. A full-replace `PUT` whose frozen field is a list of labelled
  rows sends it back as **stored JSON in a hidden field**, never re-parsed from text: a label holding
  the line separator would come back different and be refused as a change. A line editor whose lines
  carry amounts converts each in **its own line's currency** and names the line it cannot read.
  When a spec's rows have **append-only children** (audits, commission entries, statement lines),
  plant them under a run prefix, say so in the header, and let them stay like `admin_audit`; make
  every later test plant its own subject (`workers: 1` re-runs `beforeAll`). An e2e mutation must
  still **compile** — `next build` type-checks, and `if (false && …)` failed the webServer rather
  than the test; rename the field it reads instead.
- **A member's half of a program an administrator decides, and a section named by a notice (`apps/business`
  Certified Partner, TASK-106g).** When a seeded notice **names a section in words and links nowhere** ("the
  Certified Partner section of your business dashboard"), the node's label is a contract with that copy:
  name it exactly so and hold the label to the seed file in a unit test, the way a linked path is held
  (q1135). A refusal list and a status check the **service** kept as literals (`PARTNER_REJECTIONS`,
  `status !== 'failed'`) move to contracts first and the service imports them, so the dashboard's wording
  table and its Pay button are swept against the same list. Apply is drawn where **no live place** is held
  (the unique index behind `conflict`), and a form whose first write fixes a field (the job's currency)
  draws it read-only afterwards while the action **re-reads the record** and reads the box in its
  exponent. Replace zod's field messages with a sentence per box before they reach a form — a browser
  showed "Too small: expected string to have >=1 characters" under an empty reason. A press the e2e
  machine cannot make (no Stripe publishable key, so Pay is disabled) is pinned by an **action test with
  the guard and `apiFetch` stubbed** — what it sends, the idempotency key, a reasonless 503 — and the
  spec asserts the disabled button and its sentence.
- **A badge answered per request on a page and on a card, and a range read for the right country
  (`apps/web` Certified Partner badge and fair-price estimate, TASK-106o).** A badge whose truth changes
  without the listing changing (a suspension, a failed statement) is **never indexed**: search applies it
  after the page is built through the owner's port, one batch per page, beside `decorateWithDigests`
  (`decorateWithCertifications`), and the decorator also **strips** the key from an older document so a
  card cannot disagree with itself — the indexed `badges` filter then cannot find it, which is a question
  (q1138), not a reindex. When the owner gives a badge its own words, the read carries them
  (`certifiedPrograms`) and both the header and the card map the key to them, keeping the generic word
  only for a response without them. A **per-country public read** is asked for the country the owner's
  rules resolve at — the API's `region` from the listing's location, the same one a commission is
  priced in — never the free-text address. A search spec narrows to `types=business`: a listing's
  products are cards carrying its name too (strict-mode violation).
- **A program whose routes ask two permissions, and a tracking id kept until sign-in (`apps/business`
  Affiliate program and Affiliate links, `apps/web` `/a/:code`, TASK-106p).** When one API's
  dashboard routes ask **two** permissions (applying and earnings on billing, links and standing on
  marketing — q1114), draw **two nodes named after what each one's routes ask**, never one node
  hiding half its panels, and hold each node to its routes by reading the **controller's own source**
  in the unit test (`@Post('affiliate')…@RequiresPermission(BILLING`). A read the viewer's section
  lacks (the standing) is a sentence naming the permission, and a fact it still needs ("is this
  business a partner?") is read from a route it does hold (the earnings list's 404). A **shared
  address** whose origin is a config row is answered by the API on the record (`url`, the booking
  link's rule) from a contracts path helper the web route also uses (`affiliateLinkPath`), so the
  copy and the route cannot drift. A **picker over ids no page shows** reads the public routes a
  visitor reads from an address they can copy (`/biz/<slug>` → the listing and its products), as a
  GET form, and shows the business's own targets with a sentence instead of a button. A **tracking
  id that must survive until sign-in** goes in an `HttpOnly` cookie written by a route handler
  (a page cannot set one), keeps **several** entries each with its own expiry when the rule that
  consumes them picks by coverage rather than recency, and is claimed in the **one function every
  session write passes through** (`writeSession`, refresh included) — never in each sign-in path,
  and never in a way that can fail the sign-in. A GET that records something is the shape of every
  affiliate redirect; it forwards the client (`forwardedFrom`) because the fraud rule keys on the
  network, and every failure lands on one sentence so a code cannot be probed.
- **A dashboard over two streams a service gates per campaign, and a form no read can pre-judge
  (`apps/business` network reach, Ads ▸ Email, TASK-106q).** When the service's eligibility rule is a
  **private set** (`CLOSED_CAMPAIGN_STATUSES`), move it to contracts as a predicate
  (`campaignCanSyndicate`) and make **both** services ask it before the dashboard draws from it; then
  the one control is a pure function of that predicate, the read's own switch (`available`) and the
  gate (`reachControlOf`), swept over every kind × status × switch × gate, with the stop verb
  (Withdraw, Cancel) **never** gated. When the switch and the price are resolved **per campaign at
  write time** and no read answers them, draw the form, word the refusal
  (`email_ads_unavailable`), show the price on the record once it exists, and record the missing
  quote read as a question rather than inventing a route. A record that names a child only by id
  while the list read drops closed children (a booking's slot) names it from the list and says
  "no longer taking bookings" otherwise. Hold each section to its routes by reading the controller
  source for **both** the permission and `@Requires` (buying gated, stopping not). An axe
  `definition-list` failure means a bare text `<div>` inside a `<dl>` — put footnotes after it.
  Never mutate source for a mutation check while Playwright's `webServer` is building: the build
  reads the mutated file and the run proves nothing.
- **One record two permissions act on, a read that is a download, and a switch drawn as its effect
  (`apps/business` Data licensing, `apps/web` consent, TASK-106r).** When a module's routes read on one
  key and commit on another **over the same record** (a licence is requested, accepted and released on
  billing, but only the analytics read can show it), draw **one node on the read** and each write only
  where the member **also** holds the write key, with a sentence naming it — two nodes would give the
  write-only role (Billing Only) buttons over ids it cannot see; record that gap as a question rather
  than inventing a read. Hold the node to the controller source by sweeping **every** route
  (`GET` ⇒ read key, else write key) and asserting no `@Requires` at **line start** (a header comment
  saying "No `@Requires()`" matches a bare regex). A read the API **records as a download** (a
  release's table) is called only from the page that shows it: the write that makes it lands on the
  parent, the list reads metadata only, and the CSV goes through a dashboard route handler that
  re-checks membership and passes the API's file through — the e2e asserts the download rows (none
  after listing, one per read after). A refusal the module raises as a deliberate **503** reaches the
  client reasonless (q680), so word the status. A consent switch is drawn **checked exactly when the
  API says the person is counted** (`included`), with a sentence saying whether that is their own
  answer or the rule for silence, and stores the switch's state as their answer; a refusal remounts
  it (`key`) back to the stored state. A form's name and its confirm tick must not share words —
  `getByLabelText` found two, and so would a screen reader.
- **A registry console whose reason rule lived in the service, and a node that only reads
  (`apps/admin` Monetization ▸ Partnerships/Affiliates and ▸ Commissions & Rev-Share, TASK-106l).**
  The service's "suspend or terminate needs a reason" literal moved to contracts
  (`partnerActionNeedsReason`) and the service asks it; the console draws **one** reason box in the
  standing form exactly when an offered move needs it, and the action refuses before any request.
  A control with **several preconditions the service checks in order** (Make a link: a linking kind,
  then `active`, then a contract in force at `now`) is one pure verdict with the reason for the first
  one missing (`linkMaking`), swept over kind × state × contract shapes against the service's rule.
  A §40 node whose document asks for an "engine" that is in fact **rows priced elsewhere** is drawn
  **read-only**: each stream, who pays, what its rows' `partner_id` names (linked to that console),
  and where it is reconciled — and an unbuilt reconciliation is **said**, never an empty table. Hold
  a node to its controller by sweeping **every** route decorator (`GET` ⇒ read key, else write key)
  and asserting the count matched the decorators, so a route the regex missed fails the test.
  `@jeiger/ui`'s `Select` is a **native `<select>`** (`onChange(value)`): specs use
  `selectOption`, never a combobox click; a GET filter's "any" option uses a native select labelled
  by `htmlFor` (`FilterSelect`). A `maxLength` on a box changes what a refusal test types — `Canada`
  in a two-character country box arrives as `Ca`, which upper-cases to a valid `CA`.
- **A console whose preview fails reasonless, and two lists paging on one page (`apps/admin`
  Monetization ▸ Data Licensing, TASK-106m).** When a read's refusals are deliberate **503s** (the
  filter strips their reason, q680), word the status from **facts the page already read** — a
  config row with no global value, a source missing from the registry list — in fix order, and only
  then a generic "could not just now"; keep a 4xx's own sentence. A definition over a registry
  (a dataset over a source's columns) is drawn as **ticked boxes of the chosen source**, so a column
  the source lacks cannot be picked, while a saved column the source no longer offers stays ticked
  (the save then fails loudly rather than dropping it). A page holding **two keyset lists** gives
  each its own cursor parameter and keeps the other's on its links (`KeysetPager` `cursorName`), and
  each pager its own landmark name (`label`). The machine's actor table filters the moves a console
  offers (`dataLicenceAdminMoves`, the admin twin of the licensee's). `outcome('Published.')` is a
  case-insensitive **substring** — it matched "…until it is published." on the page before — so an
  e2e outcome matcher names the full sentence.
- **Consoles §40 gives no node, a machine with an install precondition, and planted rows that
  collide across runs (`apps/admin` Advertising ▸ Placements ▸ Syndication and ▸ Email,
  TASK-106n).** A console whose feature §40 does not name goes on the **page that already owns the
  subject** (Placements is §26's inventory manager) as sub-pages linked from it, under that node's
  permission — never an invented child, which `nav.test.ts` would refuse. A move the machine allows
  but the service refuses on **what is installed in this process** (Activate without the adapter,
  `no_adapter`) is drawn only when the read says it is (`adapterRegistered`), with the sentence in
  its place (`networkMovesToDraw` → `activateWaits`). A route that **writes any status it is sent**
  (a slot) gets a small console table of the moves a document names, and the gap is a question. When
  the console is the **first reader of an admin list**, add its schema to contracts, type the
  controller's return with it, and parse the service's output in the integration suite. An e2e that
  plants rows a **unique constraint** shares across runs (one slot per template and position) works
  on the one that exists — creating it once through the API if absent — and puts it back as found;
  a value the page prints in a sentence (an adapter name) is **unique per run**, or an aborted run's
  draft makes the text appear twice (a strict-mode violation, found by a regression run after the
  mutation checks). A report window from the address bar is two UTC days, ordered, at most the
  route's maximum, and a fallback is **said**; a rate over zero considered is a dash.
- **A bill drawn beside the thing it gates, and a provider's success delivered by a second api-core
  (`apps/business` and `apps/admin` data licence invoices, TASK-106t).** When a read of the record and
  a read of its money ask **different keys** (a licence on analytics, its invoices on billing), the
  page asks the money read **only when the member holds its key** and otherwise draws a sentence
  naming it — never a refused read rendered as "could not be read". Say the bill **beside the control
  it stops** (`past_due`, a charge in flight) with one pure function over the record's standing and
  the rows already read (`billingNoticeOf`), and keep the control: the write's refusal is worded too.
  A control whose eligibility the read cannot fully answer (Take over the bill: the business read
  names no payer) is drawn on what it can — active, priced, the key, a saved card, else a link to
  Billing — and the gap is a question. A table two console pages draw is **one component** with a
  flag for the columns only the cross-record list needs (`InvoiceTable showLicence`). An e2e whose
  proof is a **provider's signed success** starts a **second** api-core on its own port
  (`PORT=3011`, a `whsec_` made up for the run) and posts the event there, so the dashboard's
  :3001 is never touched; plant only what the provider's absence prevents (the attempt and its
  `pending` ledger row on an intent id that exists nowhere), and let the API's own webhook, ledger
  and event bus do the rest.
- **Closing a parent task means grepping for what it promised elsewhere (TASK-106u).** Before closing a
  split parent (its `git mv` into `completed/`), search the apps for every **route its parts built** (`grep -rln "<route>" apps/*/src`) and
  for **copy that says a part is unbuilt** ("not built", "not available yet", "TASK-<n>i and"): TASK-106
  had twenty parts done while two API-only features (affiliate payouts, ordering statements) had no
  screen and no open task — PRD q1157 named "a later task" that did not exist — and the console and
  dashboard still told people payouts were not built. A form over **many typed rows** that a document
  supplies (a provider's statement) is **one line per row** with a stated format, read by a pure function
  in the row's own currency exponent that names each bad line by number before any request
  (`statementLinesOf`); and a filter box beside a form must not share the form box's label
  (`getByLabel('Provider')` found both — so would a screen reader).
- **A move gated on another table's row, a box read by its key's own schema, and the last §40 node
  (`apps/admin` Monetization ▸ White-label Brands, TASK-107e).** When the service refuses a move on a
  **row another module owns** (activate/reinstate need the operator partner `active`, checked before
  the brand's lock), read that row on the page and draw the move only when it allows it, the reason
  said in its place (`brandMovesToDraw`); when the row **cannot be read**, draw every move the machine
  allows and let the service judge — never withhold on an unreadable precondition. Hold the console's
  list of gated moves to the **service source** by a string test, so a new gated move fails it. A config
  value the console writes (`site.*` at `brand:<slug>`) is read from its box into what **the key's own
  catalogue schema** (`configKey(key).schema`) accepts — never a restated schema — with a textual form
  for structured values (`token = #rrggbb` lines) and its inverse for the stored value, round-trip
  tested. A box per catalogue entry (every flag) puts the entry's key **directly inside the
  `<label>`** — oxlint's `label-has-associated-control` does not see text nested in spans — and its
  description through `aria-describedby`. The controller sweep's regex must match a **bare `@Get()`**
  (`\((?:'[^']*')?\)`), or the count assertion fails rather than a route going unread. Building the last
  unbuilt §40 node turned `nav.test.ts`'s "something is still unbuilt" floor into `toEqual([])`.
  Console specs disable axe's `color-contrast` (the shell's tokens, tracked in `a11y.spec.ts`); a
  Playwright bump needs `pnpm exec playwright install chromium webkit` before the first run, or every
  spec fails at launch.
- **A console §40 gives no node, beside the node whose keys it shares, and a task line that names a verb
  the API refused (`apps/admin` API Plans & Metering ▸ SDK licences, TASK-107j).** A manager whose admin
  routes ask **the same keys as an existing node** (`permission.api.read`/`.manage`) is a sub-page of that
  node (`…/api-plans-metering/sdk-licences`) linked from a panel on it, and the unit test asserts no nav
  node starts with its path — never a new child. When the pending line names a verb **the API deliberately
  put elsewhere** (minting a `jsk_` key is the licensee's, shown once), build what the admin routes offer,
  pin it with a test that the controller has no such route and the actions file exports nothing more, and
  record the decision (q1199) rather than adding a staff route that would put a secret in a staff browser.
  The licensee rule (`mayHoldSdkLicence`) is held to the service's literal predicates by a string test,
  like the opening-move precondition. A move named **End** beside **Suspend** needs `exact: true` in a
  spec — `name` is a substring match and "Suspend" contains "end".
- **Two consoles over one record, one parser in contracts (`apps/business` White-label brands,
  TASK-107f).** When the dashboard and the console both write the same value from a text box (a brand's
  `site.*` theme), the box's reader lives in **contracts** (`brandThemeValueOf`/`brandThemeTextOf`) and
  returns its problem **as data** (`{ kind: 'not_a_colour', line, colour }`), so each surface words it in
  its own voice and language — the console that had it first wraps it with its old messages, unchanged,
  and its tests stay green as the proof. A dashboard over a record **another actor moves** (activate,
  suspend, retire are JEIGER's) says the standing and the reason and draws no move; a test asserts the
  actions file exports exactly the writes drawn. A **GET form over a window** (`?from&to`, whole UTC
  days) is read by one pure function into what the API's query schema accepts, and a window it would
  refuse is said and never sent. In a spec, a save that lands on the **same `?done=` the URL already
  carries** passes `landed()` before the write finishes — poll the stored row instead. A mutation that
  breaks type narrowing (`read.ok || true`) fails `next build`, and a failed build leaves the **old**
  standalone server's output in place: check `build` exited 0, keep the mutation until the run ends,
  and probe `/api/health` before Playwright, or it rebuilds the restored source itself and the mutation
  "passes".
- **A licensee's console over a record JEIGER moves, and an offer list held to the owner's own function
  (`apps/business` SDK licences, TASK-107k).** When one record's routes ask a **developer** key for the
  record and its credentials and **billing** for its money, draw one node on the first and give the money
  **its own page** whose every read is asked only when the member holds billing — the read list and the
  write table come from one controller sweep that groups each route by the constant it names. A choice
  list the service judges with a function contracts already exports (the months a statement may be
  declared for, `sdkBillingMonths`) is built by a pure function **swept against that function** over every
  term shape, and where the wire lacks one input the service uses (the first activation) the gap is a
  worded refusal and a question, not a guess. A minted secret is asserted in the e2e by its **stored
  hash** (`sha256(secret)` equals `key_hash`) and by its absence from the page after the next navigation.
  zod can raise two issues on one box (length and shape): keep **one sentence per box** (`onePerBox`).
  A business app without `fast-check` gets an exhaustive or seeded sweep, never a new dependency mid-task.
  **A same-page `redirect()` does not remount a client form**, so a secret a mint form drew from its
  result survived a revoke on the same page (the first e2e run caught it): key the form on the landing
  (`?done=revoked&key=<id>`), never on the list its own `refresh()` changes, or the secret vanishes at once.
- **A storefront decided by the host the visitor typed (`apps/web` brand-aware rendering, TASK-107g).**
  The web never names a white-label brand: it forwards `Host` (normalised by contracts'
  `normalizeBrandHostname`, never `localhost` or an address) as `X-Forwarded-Host` through the **existing
  `forward` set** (`ForwardedHeaders.host`), which every per-request call already carries and
  `brand-view.test.ts` now sweeps over `src/app` and `src/components` too — a call without it is a core
  request, and a brand account's token is refused there. **Never read `headers()` implicitly inside the API
  client**: in a `"use cache"` scope Next 16.4 records `invalidDynamicUsageError` even when the throw is
  caught. A cached read whose answer depends on the storefront (`GET /brand`, public flags, sign-in
  providers) is an exported per-request wrapper calling `requestBrandHost()` and a private
  `fooOn(host: string | null)` scope forwarding `hostForward(host)` only. Operator text that becomes CSS is
  re-judged by its catalogue shape and dropped, never escaped; an operator image is drawn only from the
  CDN origin `img-src` admits. Locally, `*.localhost` names reach the standalone server with no hosts
  file; plant verified `brand_domains` rows and `DEL brands:directory:v2`, and give each run its own slug,
  because the look is cached per host for minutes.
- **An enforced CSP, a rollback that is a values change, and a report that is the harness (`apps/*/lib/security/csp.ts`,
  TASK-109a).** The browser gets `Content-Security-Policy` from `cspResponseHeader(cspReportOnly(env))`;
  the rollback is `cspReportOnly: true` on the web deployable in the chart's values, released through deploy.yml
  (the chart writes `CSP_REPORT_ONLY` only then; the prod operator has no cluster write), read per request in
  `proxy.ts`. `upgrade-insecure-requests`
  rides only an enforcing policy over an `https:` site URL (`servedOverHttps`), or a local or Playwright run rewrites
  its own API calls to an `https` nobody serves. A new origin a console draws images from goes into that app's
  `buildCsp` **and** its Helm `configKeys` (web-admin had no `NEXT_PUBLIC_CDN_URL`). **In WebKit, every
  `page.screenshot()` — including the runner's `screenshot: 'only-on-failure'` end-of-test capture — makes
  `/api/csp-report` log one `style-src-elem` inline violation** (Playwright's caret `<style>`); the DOM
  `securitypolicyviolation` collector is the evidence, the server log is not. A test that navigates to a page
  the sweep does not walk (a 404) collects violations itself, or it proves nothing about the policy.
- **A shell built from a design-system component the app must fill with server data (`apps/web` `AppHeader`, TASK-117c).**
  When a `'use client'` kit component needs app-owned pieces (a brand read per host, a CMS menu, session-dependent
  controls), give it **slots** (`brand`, `navigation`, `actions`, `account`) and keep its defaults for the kit's own
  rendering; the app's Server Component renders the async parts and hands them to a thin client frame that owns only
  the state the component needs (the theme). **A helper exported from a `'use client'` module is a client reference on
  the server and cannot be called** there — put shared class builders (`appHeaderLinkClass`) in a module without the
  directive. A theme read from `data-theme`/`prefers-color-scheme` is `useSyncExternalStore` with an `undefined` server
  snapshot, never state set in an effect. A switch whose save can be refused is **controlled by the server's answer**
  with the requested value in its own hidden input (Radix's would post the current value). A menu that holds Sign out
  is a `<details>` (works without JS) whose document-level listeners close it on a followed link, Escape, an outside
  press and `popstate` — the layout survives client navigation. In specs, `getByRole('link', { name: 'Home' })` also
  matches the brand's "JEIGER home": use `exact: true`. **The shell is in every page's accessibility tree**:
  its nav is a list and a `<details>` is a `group`, so a spec counting `getByRole('listitem')` or `getByRole('group')`
  page-wide broke (`messaging`, `bee` — CI found both); scope page assertions to `getByRole('main')`.
- **A kit card's title link over a scrim, and a contrast nobody's spec checks (`packages/ui` `EventCard`, TASK-117i).** The base layer paints every `a` with `--color-link`, so a stretched title link inside a `text-bone` overlay renders ember unless the link says `text-inherit hover:text-inherit`; the stories snapshot shows the class, not the colour, so look at a screenshot. A kit component that must speak the app's language takes **slots with the kit's English as the default** (`kindLabel`, `badge`), keeping the default path's markup byte-identical so the stories snapshot proves nothing else moved; under `exactOptionalPropertyTypes` an optional field is spread in (`...(x ? { kind: x } : {})`), never passed `undefined`. Feature specs turn axe's `color-contrast` off, so text over an image is checked **by eye on the trace's screencast frame** (the last frame between the `goto` and the passing `expect`; WebKit's frames are sparse, take the largest in that window), and a contrast the kit does not settle is a question, not a guess.
- **A refused row that wiped every box, and the forms that still do (`apps/web` participants, TASK-130).** P88e's
  rule was written for the forum and copied by three forms; the other twenty-one `<form action>` forms in
  `components/events/` still lose what was typed on a refusal — the owner's first participant on prod came
  back blank with a sentence that did not say which box was wrong. The hook is shared now
  (`useKeptForm`), and **an uncontrolled input needs nothing else**: with no React reset, the DOM keeps its
  text, and a form that should empty on success calls `form.reset()` on `result.ok` itself. Replace zod's
  messages with **one sentence per box** in a non-`'use server'` module the action imports
  (`lib/participant-form.ts`), and say a cross-field rule (an email **or** a phone) **beside every box
  that fixes it**, not only on the path the schema hung it on. A value people write with punctuation (a
  phone) is read as they write it — strip spaces, dashes, dots and brackets — but never guessed into a country. **Revised by TASK-133 (owner D1, PRD §12 q1236): the country is chosen** — a picker beside the phone box, starting on the viewer's region (`x-jeiger-country`), always shown and editable; the action parses with `libphonenumber-js/max` (server only; the option list is built in the page, so no metadata reaches the browser) into E.164 and refuses a number not valid for that country. A number typed with `+` is read as written: libphonenumber calls the UK drama range `+44 7700 900xxx` invalid, and tightening what was already accepted is a separate decision. The e2e types all three boxes, asserts the reason on the phone by accessible description and
  **every** box's value after the refusal, then adds the corrected row; mutation: main's form, red.
- **A `can()` refusal on an event form is worded by the form, with the quota's reset (`apps/web`, TASK-130b).**
  The API's 403 body is "You do not have access to this capability." whatever the step, so `FormError`
  rendering `result.message` told an organizer with a spent `events.per_month` nothing. `event.actions`'
  `fromApi` returns `denied:<reason>` and carries `resetsAt` in `details`; **`EventFormError`**
  (`components/events/event-form-error.tsx`) draws `events.denied.<reason>` — `quotaUntil` with the date
  in the region's zone (next-intl's `timeZone`, `i18n/locales.ts`) — and falls back to `FormError` for anything else. Use it, not `FormError`, on any
  event form whose action sits behind `@Requires`. The card's Upgrade press does the same from
  `cardQuotaResets(page.actions)`: `gateOutcome` folds `quota` into `upgrade`, so a component that must
  tell the two apart needs the decision's reason passed beside the outcome, never re-derived.
- **Every typed event form is a kept form; success still resets (`apps/web`, TASK-130a).** The last fifteen
  `<form action>`s in `components/events/` with a typed box moved to
  `useKeptForm(action, { resetOnSuccess: true })`: the hook remembers the form it submitted and calls
  `form.reset()` on `result.ok`, which is what React's own reset did, so **only a refusal behaves
  differently**. Pass the option on any form that relied on emptying after success (a composer, a new row);
  leave it off where the box should show the saved value. The hook builds `new FormData(form, submitter)`:
  without the submitter the RSVP form's Going / Maybe / Not going (three submit buttons carrying
  `response`) sent no answer at all. A zod refusal behind a box goes through **`fromZodWorded(error,
message, sentences)`** with a map in `lib/event-form-sentences.ts` keyed by the `errorFor` path; a
  refinement's own sentence is kept. The test that every map key is a path its schema reports is what
  catches a renamed field. A table-driven component test (`event-forms-kept.test.tsx`) finds each form by a
  box's `name`; mock `useRouter` with **one** object for the file — a fresh router per render made the
  door console's `onScanned` effect loop until the worker aborted (exit 134).
- **Floating glass over existing markup (`apps/web` `glassPanel`, TASK-117u, ADR-012 §6).** A page's own panel
  becomes glass through `glassPanel(...)` (`lib/glass.ts`): the kit's `cardVariants({ variant: 'glass' })` with the
  Card's `flex flex-col` dropped, because the panels are existing `<section>`/`<li>`/`<p>` elements and a flex column
  stretches their buttons and splits a sentence around its link. Inputs stay solid, a panel inside glass stays solid
  or outline, and a menu that opens **inside** a `backdrop-filter` element (the header) keeps a solid fill — the
  parent is its backdrop root, so its blur sees nothing. `cn` is plain `twMerge`: it does **not** know the preset's
  custom scale values, so `shadow-float` does not replace `shadow-lg` — pass a class it can resolve, or none. Glass
  needs a backdrop: the `(consumer)` layout's fixed `data-slot="glass-backdrop"` layer.
- **One glass recipe, and every button on it (`packages/ui` `glassSurface`/`glassControl`, TASK-117u2, ADR-012 §6
  Glass v2).** A glass surface is `glassSurface` (or `cardVariants({ variant: 'glass' })`, which is it plus
  `shadow-lg`); a control is `glassControl` with the variant's own fill and outline colour. Never restate the
  classes: an app's button is `Button`/`buttonVariants`/`iconButtonVariants` (on the existing element, `cn` for
  layout, the toggled state's classes after it), so a look change is one edit in the kit. A control's sheen is
  `bg-size-[100%_50%]` so it ends above the label; a contrast claim about a translucent plate is computed over
  the **on-screen** glow peak (`docs/evidence/task-117u-glass-final/contrast.mjs`), not the gradient's first stop.
  A nested panel that drops glass also drops the sheen (`bg-none`). For a capture through
  `context.route(...).continue({ headers })`, spread `await request.allHeaders()` — `headers()` leaves out the
  cookie and every form post is refused; and a standalone server needs `NEXT_PUBLIC_SITE_URL` at run time
  too, since its copied `.env` otherwise answers same-origin checks with the build machine's `:3000`.
- **Liquid glass is light, never lensing (`packages/ui` `jg-glass`, TASK-117u3, ADR-012 §6 Liquid glass v3).**
  The rim is the kit stylesheet's `.jg-glass::before` (a masked 1px ring in `@layer components`, so a caller's
  `sticky`/`fixed` beats its `relative`); a variant picks a rim with `glassRim.*` (`--glass-rim`), never a new
  gradient in an app. Never put a `filter`, an SVG `url(...)` filter or a hover scale on anything holding text
  (tests in `button.test.tsx`/`tokens.test.ts`). A lens or inner light must end above the label: size its box
  (`bg-size-*`) so it is gone where the glyphs start, and recompute with
  `docs/evidence/task-117u-glass-final/contrast.mjs`, which evaluates every layer at the text's position. A nested
  panel that drops glass also hides the rim (`before:hidden`). A glass card is `rounded-glass`; `cn` does not
  know custom radius names, so the radius lives in each `cardVariants` variant, not the base.
- **A pill a reader picks from is the kit's glass chip (`packages/ui` `chipVariants`/`sidebarLinkVariants`,
  TASK-117u4, ADR-012 §6).** A list switcher, a sort row or a page's section tabs is `chipVariants({ size,
selected })` on the existing `Link` (resting: the neutral glass plate; selected: the inverted solid pill),
  keeping `aria-current` as it was; an underline tab strip becomes a `flex flex-wrap gap-2` chip row. A console
  sidebar row is `sidebarLinkVariants({ current })`: only the current row is a glass pill, so a long tree paints
  one blur. `Tag` and the segmented `TabsList` use the same plate; a removable `Tag` keeps the solid material
  (its × shares the border run). Both helpers live in a module without `'use client'`, so a page can call them.
  Underline text-link filters stay links. A new plate's label is added to
  `docs/evidence/task-117u-glass-final/contrast.mjs` before it ships.
- **Backdrop blur is chrome only (TASK-117u4, ADR-012 §6).** An in-flow glass surface or control takes
  `glassSurface`/`glassControl`/`Card variant="glass"`, none of which has a `backdrop-filter`; only a surface
  content scrolls under (sticky/fixed bar, toast) takes `glassChrome`/`Card variant="chrome"`
  (business `glassChrome()`). A page of in-flow backdrop layers made CI's Linux WebKit stop producing frames,
  so its clicks never saw an element "stable". Never hand-roll `backdrop-blur-*` on an in-flow element.
- **Glass panels draw a baked frame (TASK-117u4).** `Card variant="glass"` paints its inner light, drop and
  rim from `jg-glass-frame` (a 9-slice `border-image`, hairline as an outline), never a runtime `box-shadow`
  or masked rim. A box of another proportion adds its own frame from `glassFrames` (`tall` sidebar, `bar`
  sticky bar, `strip` tab bar or notice, `float` lifted panel; business `glassAs()`, web `glassNotice`); a
  panel nested in glass turns the frame off with `[border-image-source:none] outline-none` — never
  `[border-image:none]`, which the CSS minifier empties to `border-image:` and drops. The frames and the
  `jg-glow` canvas raster are re-rendered in Linux WebKit from the tokens whenever a shadow, rim or glow
  token changes (the glows: `docs/evidence/task-117v/bake-glow.mjs`, which reads the preset).
- **AA on glass is a gated computation, and less glass is one stylesheet block (`@jeiger/config`
  `glass-contrast.ts`, `packages/ui` `tokens.css`, TASK-117v, ADR-012 §6).** Every neutral text token and
  every glass label must pass 4.5:1 over every glow **and the three glows' peaks stacked**, page, panel,
  nested panel and solid fallback, web and phone; `test/glass-contrast.test.ts` (config, ui-native) fails CI
  otherwise, so a new plate, label or text token is added to `WEB_PLATES`/`nativeContrastRows` first. The
  status colours are computed and reported, not gated (q1234). `foreground-subtle` shares `muted`'s step —
  no darker neutral passes. The reduced-transparency / more-contrast / forced-colours fallback is the
  unlayered block in `tokens.css` keyed on `.jg-glass`, the `glassRim` tone markers (`jg-glass-brand`…),
  the baked frames (`jg-glass-frame*`, `border-image-source: none`) and glows (`jg-glow`, `jg-glow-fixed`);
  a new glass accent, frame kind or glow class needs a line there. Chromium's UA keeps `backdrop-filter` under forced colours, and
  Playwright's `emulateMedia` has no `reducedTransparency` — emulate it through CDP
  `Emulation.setEmulatedMedia` and assert `matchMedia` first (`apps/web/e2e/glass-fallback.spec.ts`).
- **An action on a big page answers with its row instead of revalidating (`apps/admin` Global Settings,
  TASK-161).** A Server Action that calls `revalidatePath` answers with the **whole current page** re-rendered,
  and the client re-reconciles every row: on a ~600-row page one save cost 16 s on a hosted runner while the API
  answered in 0.5 s. Where a page draws a form per row, the action returns what it changed (`ConfigWriteResult`:
  the `PUT`'s own rows, or the scope a 204 removed), a pure `rowsAfter` in a non-`server-only` module applies
  it from a wrapper around the action passed to `useActionState`, and the row holds the list in state (a newer
  page read replaces it). A **smaller** screen that shows what the value decides still asks for `refresh()`
  (`refresh=1` in the form; the answer then carries `x-action-revalidated: 2`). And **a row's forms mount only
  from its disclosure** — a `<button>` named "Edit <key>" with `aria-expanded` and `aria-controls` — so the page
  is not ~1,170 live forms; closing unmounts them, so a reopened editor shows no earlier answer. The spec
  asserts the **stored row** after each save, never the "Saved" sentence a second save finds already on screen,
  and the axe sweep checks one row opened by keyboard.
- **Never read the refresh cookie from a Server Action (TASK-199, `AUTH-3`).** All three apps path-scope the
  refresh cookie to `/api/auth` (`REFRESH_COOKIE_PATH`), and a Server Action posts to the page it was rendered
  on, so `refreshToken()` inside one is **always `undefined`**: the old Sign out actions never called
  `/auth/logout`, and every sign-out left its refresh-token family alive on the API. Anything that needs the
  refresh token (sign-out, refresh, restoring a session) is a **route handler under `/api/auth/*`**, which
  `proxy.ts`'s matcher also excludes, so an expired access cookie cannot turn it into a bare redirect.
  Sign out is a native `<form method="post" action="/api/auth/logout">` with the CSRF field: it always
  clears every session cookie (the API failing and a failed CSRF check included; a refused check only skips
  the API call), logs the failure without the token, and answers 303 → `/login`. The e2e proof is that
  the refresh token taken before sign-out is **refused (401) by `POST /api/v1/auth/refresh`** afterwards,
  not only that the cookies are gone.
- **One silent refresh per app, and only a refusal signs out (TASK-199b, `AUTH-3`).** Every console that
  writes an `*_at_exp` cookie mounts a `SessionRefresher` once per signed-in shell, and it alone calls
  `POST /api/auth/refresh`: a refresh token presented twice revokes its family (ADR-017), so a second caller
  signs the real user out — and two **tabs** are two callers, so the POST runs under
  `navigator.locks.request('jeiger-session-refresh', …)` and is skipped when, inside the lock, `*_at_exp` has
  already moved past the expiry the tick was scheduled from (`lib/client/cross-tab-refresh.ts`, all three
  apps). It refreshes a minute before expiry, again at once when a hidden tab becomes visible
  (timers stall in background tabs and on sleep), and shares one in-flight request. In business and admin
  (`lib/refresh-status.ts`) a **4xx other than 408/429** from the route clears the cookies and goes to
  `/login`; a 5xx, a 408/429 or no answer keeps the cookies and retries in 30 s, because the API never looked
  at the token. Web still clears on both. In admin, while `jga_imp` is set (`adoptImpersonation`), the
  refresh route answers **409 and touches no cookie**, and the refresher stops quietly. Rotating there would
  swap the operator back in without `DELETE /me/impersonation`. Ending an impersonation is
  `POST /api/auth/end-impersonation`, a route handler, for the same reason as sign-out. The e2e proof
  shortens `security.access_token_ttl_minutes` to 2 and navigates after the first token has died.
- **A form whose refusal must keep what was typed submits from `onSubmit`, not `<form action>` (TASK-195b,
  `BIZ-2`).** React 19 resets a `<form action={…}>` after every submission, the refused ones included, so a
  long form that fails validation comes back empty. `onSubmit` → `preventDefault()` →
  `startTransition(() => action(new FormData(form)))` keeps the fields and still drives `useActionState`. And
  **bind every `fieldErrors` path to its control**: the shared zod paths (`address.line1`, `coordinates`,
  `categoryIds.0`, and the API's `payload.`-prefixed ones) map onto flat control names
  (`controlFor` in `apps/business/src/lib/add-business-form.ts`), and each control shows a sentence written for
  it — a generic "could not be submitted" with no field marked is what made Add a business unusable on prod.
  Convert what people type (a local phone, a bare domain, a pasted maps link) before the strict schema sees it;
  never loosen the shared schema to accept it.
- **A value carried out of a submitted form is read from the `FormData`, not from `onChange` state
  (TASK-198c, `AUTH-1`).** A field typed or autofilled before hydration reaches the form data but fires no change
  handler, so state tracked by `onChange` stays empty while the submit sends the value. Linux WebKit under CI load
  did exactly that to `/signup`'s inline sign-in. Take what the next screen needs from `new FormData(form)` in the
  `onSubmit` handler; the unit test sets the control's `value` with no event and submits.
- **A form drawn from a contracts schema, and a snapshot proved on two reads (`apps/admin` Events ▸ Tournament
  Rulesets, TASK-244f).** When the rows an operator edits are validated by a **per-variant strict zod schema**
  (a sport's ruleset settings), do not write a form per variant: read the variant's branch through zod's own
  `z.toJSONSchema` and map each property to a control (`settingsFieldsOf`: `const` → fixed, `enum`/`anyOf` of
  consts → choice, `integer`/`number` with its bounds, an array of an enum → ordered positions, `{type:'null'}`
  → nullable, anything else → JSON), with only the **words** in a table. Read the boxes back with the same
  field list (`settingsFromForm`: empty nullable → `null`, unreadable number → `NaN` for the schema to name),
  and prove it by rendering the form and parsing `new FormData(form)` back to the preset. A refusal lands on
  `settings.<field>` from the schema's issue path or the API's settings-relative `details.path`, worded per
  field except a refinement's own sentence. The action re-reads the row for the variant rather than trusting a
  hidden field. An e2e about a frozen copy uses a **run-unique key** and retires every version it published,
  so the shared pool (the sport's "newest published") never holds a test row for longer than the test.
- **Another deployable's origin a Server Component links to is a server env, not `NEXT_PUBLIC_` (`apps/web`
  `/for-business`, TASK-252).** A link drawn on the server (the dashboard's sign-up) reads the origin at
  request time (`businessSiteUrl()` through `consumerEnvSchema`'s own optional field), so no build argument,
  Dockerfile `ARG` or per-environment rebuild is involved: the chart derives it (`BUSINESS_SITE_URL` from
  `hosts.business` in `jeiger.envSources`, listed in the deployable's `configKeys`, snapshots updated) and
  Playwright's `webServer.env` sets it for the serve. Unset, the page leaves the link out rather than pointing
  at a guessed host. The phone needs no copy of it: it opens the consumer page, which links on. The mirror is
  `CONSUMER_SITE_URL` on `web-business` (`consumerSiteUrl()`, TASK-336), for the organization console's
  link to the public brand page.
- **Browser autocomplete is opt-in (`packages/ui` `Input`, TASK-277).** The kit's `Input` renders
  `autocomplete="off"` unless the caller names a WHATWG token. Chrome keeps every value typed into a field of a given
  `name` and offers it in any later form with that name, so a mistyped product name came back as a suggestion and
  replaced what the owner meant to type (owner, 2026-12-07: "this happened already before"). A field the browser
  should fill names its token (`email`, `current-password`, `new-password`, `one-time-code`, `tel`, `address-line1`,
  `postal-code`…); never pass `autoComplete="on"` to a field holding a business's own content.
- **A character drawn every frame, and measuring it (`packages/ui` `RpsRig`, `apps/web` face-off, TASK-298).** Motion
  that must start from the live pose is an imperative spring rig writing to `data-part`s; React renders the drawing
  once and never touches it again (`key` the still and moving versions apart). Anything redrawn every frame gets its
  **own layer** (`will-change: transform`) and is **sized by width, not `scale()`**, or the promoted layer blurs. Cap
  the redraw (`FRAME_GAP_MS`; a resting character draws half as often): a 165 Hz screen otherwise asks an integrated
  GPU for more frames than it can raster, and the site's glass re-blurs under each one. Resizing a canvas empties it,
  so repaint in the resize. Time it in real Chrome with the GPU on, back to back with a reference: headless Chromium
  renders in software (three times slower), and one machine's readings drift between runs.
