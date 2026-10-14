# ADR-038 — The Super Admin console: its gate, its navigation and its two new reads

**Status:** Accepted · **Date:** 2026-09-11 · **Prompt:** P31 · TASK-031
**Requirements:** `CFG-1`, `CFG-2`, `FLAG-1`, `AUTH-7` · feature map §38, §40

## Context

`apps/admin` was still the TASK-001 placeholder: a `package.json`, a README and one
`export const packageName`. Every API it needs already existed and was finished — P07 built `config`
and `admin_audit`, P08 the flags, P13 the RBAC matrix, the sixteen internal roles, the support
console registry and impersonation, P25 the trust queues. What was missing was the console that
drives them.

Two things were missing from the API as well, and both are consequences of nothing having needed
them before:

- **Nothing let a client learn its own roles.** `Principal.roles` is assembled per request from
  `RbacService` and deliberately not stamped into a token, and `AuthenticatedUser` — the login
  response's user object — omits it. So a console had no way to ask "am I staff, and what may I
  do?", and the prompt's "internal-role gate via `/me/roles`" named a route that did not exist.
- **`permission.audit.read` gated nothing.** It is catalogued in `packages/contracts/src/rbac.ts`
  and granted to Super Admin, Security and the Read-only Auditor, and no route asked for it. The
  sweep in `apps/api/test/admin-routes.e2e.test.ts` checks that every route names a permission; it
  does not check the reverse, which is how a permission that gates nothing survived three prompts.

Both were confirmed with the user before being added.

## Decisions

### 1. The gate is four checks, in this order, and each fails closed

| #   | Where                | What it asks                                      | What it does not do           |
| --- | -------------------- | ------------------------------------------------- | ----------------------------- |
| 1   | `proxy.ts`           | is the forwarded address in `ADMIN_IP_ALLOWLIST`? | authorise anything            |
| 2   | `proxy.ts`           | is a session cookie _present_?                    | read a claim, or call the API |
| 3   | `(admin)/layout.tsx` | does `GET /me/roles` say `internal`?              | decide what may be done       |
| 4   | `(admin)/layout.tsx` | does `GET /me/mfa` say `setupRequired`?           | resolve the policy itself     |

**The order matters at step 3.** An impersonation is checked _before_ "are you staff", because
`/me/roles` answers `internal: false` for one — the account being acted as holds no internal role —
and running the staff check first would sign the operator out of the one state only this console
can get them out of.

**None of the four is the authorisation.** The API re-runs `@AdminOnly()` and
`@RequiresPermission()` on every call, per request, at a scope this app cannot see. The console's
gate exists so an operator is not shown a screen whose every request will 403.

**The allow-list answers 404, not 403.** A 403 confirms that a Super Admin console is running at
this hostname, which is the one fact somebody scanning for one is trying to learn. It is also
deliberately optional and empty by default: a deployment that has not configured one must not lock
itself out, and an allow-list that silently matched nothing would do exactly that. It is not an
authorisation — network position proves nothing about who is asking, and `X-Forwarded-For` is a
client-writable header: only the entry the ingress appended is believed — the last one, one trusted
hop, the API's `trust proxy` (PRD §12 q1213, TASK-108l).

**Step 4 reads one endpoint rather than re-deriving a rule.** `MfaService.policyFor` already asks
whether the account holds an internal role and, if it does, reads
`security.mfa_required_for_internal_roles` _before_ the consumer rule (ADR-020), so `GET /me/mfa`
answers with the resolution applied. Reading that config key from the console instead would need
`permission.config.read`, which not every internal role holds, and would be a second implementation
of a rule the API has already applied.

### 2. A control is drawn from a permission, never from a role

`can(session, 'permission.config.edit')` decides whether an editor renders. `rbac.ts` derives the
Read-only Auditor as **every internal permission whose `mutating` flag is false**, so a screen built
this way is already read-only for that role — and stays correct when a mutating permission is added
to the catalogue next year, with nobody revisiting this app.

A component that branched on `roles.includes('readonly_auditor')` would be the client-side
equivalent of the plan conditional CLAUDE.md forbids: it encodes today's matrix in a place the
matrix cannot reach.

`can()` also returns **false for everything during an impersonation**, whatever the grants say,
because an impersonated session reaches no gated route at all.

### 3. A refused panel is not a broken page

`lib/server/read.ts` answers a _reason_ — `unauthenticated`, `forbidden`, `not_found`,
`unavailable` — rather than throwing. Every screen reads several things and the operator reading it
holds some permissions and not others by design: a Read-only Auditor who may read config but not the
case queues should see the config and an explanation, not an error boundary.

That is the same posture the support console takes on the API side, where a panel answers
`available: false` with a reason rather than failing the whole dossier. The three reasons are three
different facts — "no module records this yet", "you may not see it", "it broke" — and a console
that merged them would have an agent telling a customer their device history is not recorded when in
fact the agent is not allowed to see it.

### 4. One navigation catalogue and one catch-all route

`src/lib/nav.ts` is the single transcription of feature map §40 — 28 sections, ~200 nodes, each
carrying the task that built it or will. The sidebar, the section indexes and
`(admin)/[...section]/page.tsx` all read it, and `test/unit/nav.test.ts` **parses §40 out of
`docs/jeiger-feature-map.md`** and compares, so the tree cannot drift from the document.

Every node is reachable. An unbuilt one renders a page naming its task rather than 404ing; a node the
catalogue does **not** know stays a 404, because a catch-all that answered "planned" for any URL
would turn every typo into a page and make a genuinely missing route impossible to spot.

Paths are derived from labels by one `slugify`, with no hand-written exceptions. That is what lets
the test compare mechanically, and it means a renamed section cannot keep a path that says the old
name. The cost is a few unlovely slugs — `card-actions-likes-wishlists-ratings-gifts` — and it is a
good trade for a tree nobody hand-maintains.

### 5. Cookie names differ from the consumer app's, and that is load-bearing

`apps/web` uses `jg_at`; this app uses `jga_at`. **Cookies are not scoped by port.** Locally both
apps are `localhost` — 3000 and 3003 — so a shared name means signing in as a consumer on one hands
the other a cookie it reads as a staff session. The proxy checks presence only, so the symptom would
be an admin shell that renders and then 401s on every fetch: a confusing failure caused by a name.

In production the two are separate hosts and the separation is automatic. Distinct names make it
true in every environment, which is the property worth having — an operator's console session and
their consumer session are genuinely different sessions, and only one of them may impersonate
anybody.

### 6. An impersonation is adopted into the console, and the token never reaches script

`POST /admin/users/:id/impersonation` mints a session with `imp`/`act` claims and **no refresh
token**. The console writes the access token straight into its own `HttpOnly` cookie and returns only
the banner; returning `ImpersonationSession` from a Server Action would put a token that acts as
somebody else into a value a Client Component receives.

The operator's own refresh cookie lives at `Path=/api/auth` and is **not** part of the impersonation,
so it survives. Ending the impersonation is `DELETE /me/impersonation` — deliberately outside
`@AdminOnly()`, because the caller holds a principal for the _subject_ — followed by an ordinary
refresh with the cookie that was never removed.

While it is running the console renders the banner and the one button that ends it, and nothing else.
That is not a limitation to work around: the session holds no administrative permission and reaches
no gated route, so a console that kept its navigation drawn would be offering twenty-eight sections
that all answer 403.

### 7. The CSP is strictly tighter than the consumer app's

`connect-src 'self'`, no CDN, no `media-src`, no frames. `apps/web` has to allow the API origin, the
Colyseus socket and the CDN because its browser code calls all three; nothing here does — every read
is a Server Component and every write is a Server Action or a route handler on this same origin,
which is what the BFF pattern buys.

`adminEnvSchema` drops `NEXT_PUBLIC_CDN_URL`, `NEXT_PUBLIC_COLYSEUS_URL` and
`NEXT_PUBLIC_MAPS_PUBLIC_KEY` for the same reason, and an unused-but-required value is how a wrong
one survives to production unnoticed.

One header is added that `apps/web` does not have: `X-Robots-Tag: noindex, nofollow, noarchive,
nosnippet`, applied to every response including the redirect to `/login`. `noarchive` matters as much
as `noindex` — a cached support dossier outliving the session that rendered it is the outcome worth
preventing — and a header covers the 307 that a `<meta>` tag cannot.

### 8. The Roles & Permissions matrix is read-only, and that is a guarantee

`roles`, `permissions` and `role_permissions` are upserted from `packages/contracts/src/rbac.ts` on
every deploy, unlike `config` and `feature_flags` whose rows are administrator decisions. That is
what makes "what the database says" and "what the API enforces" the same sentence, and a console that
could edit a cell would break it at the first save. `/admin/roles` offers no write and neither does
this app.

What _is_ editable is who holds which role, and that form lives on a person's own page — a grant form
on the matrix screen would ask an operator to paste a user id next to a role list, which is how the
wrong account becomes a Super Admin.

### 9. The dashboard reports what the platform can answer, and names what it cannot

Store health, the flag catalogue's split, the count of overridden config keys, the moderation queue
depths, the last few audit rows. There is no analytics module yet — TASK-089 builds it — so the two
tiles that would need one say so instead of showing an invented number.

The same rule shapes the §40 Users cohorts. Consumers, Business Owners/Staff, Organizers,
Plus/Premium, Elite/Recognitions, Verification and Suspended/Banned are segment queries with no
endpoint, so each renders what the cohort _is_ and the task that will list it. An empty table would
read as "there is nobody in this group", which is a different and wrong statement.

There is also no browse. `AdminUserSearchSchema` takes exactly one of `id` or `identifier` and the
identifier resolves through a keyed blind index, because email and phone are column-encrypted — a
`LIKE` over them is not slow, it is impossible. That is what stops this console being a way to
enumerate the user base, and it is a property of the data model rather than of the UI.

## The two API additions

### `GET /me/roles`

Authenticated, no `@AdminOnly()`, no `@RequiresPermission` — the posture `GET /me/profile` and
`GET /me/mfa` take, because it is about yourself. An account holding nothing gets
`{ roles: [], permissions: [], internal: false }`, which is the honest answer and the one a console
turns into "you are not staff"; a 403 would not be one.

`permissions` is **derived** by `permissionsForGrants`, so a permission added to a role definition
appears with no migration. `roles` is `z.array(z.string())` rather than the `RoleKey` union, matching
`RoleGrant.role`: a `user_roles` row can hold a key the catalogue has dropped, that grant confers
nothing, and reporting it is more useful than omitting it.

`userId` is on the payload because the Audit Logs console needs it to offer "my changes" —
`admin_audit.actor_id` is a user id, and a console that did not know its own could not filter by the
person reading it.

### `GET /admin/audit`

`@AdminOnly()` plus `@RequiresPermission('permission.audit.read')`. Keyset-paged on `(at, id)`
descending with a base64url opaque cursor, filterable by `entityType`/`entityId`, `actorId` and
`action` — the two indexes the table already carries.

**Keyset, not offset**, and this is the property that matters: `admin_audit` only grows at the head,
so an offset into it skips rows as new ones arrive, and an audit log that silently omits a row while
somebody pages through it is the one kind of log that must not.

**No write route of any kind.** The table is append-only by database trigger on UPDATE, DELETE and
TRUNCATE, and a console able to edit it would be the one thing an audit log must not have.

## Defects found in code this prompt consumes

### `GET /me/mfa` was rate-limited as a credential operation

`MeMfaController` carries `@AuthThrottle()` — 20 requests a minute per address —
because its _writes_ enrol a TOTP secret, register a passkey and spend a recovery
code. The status read inherited it, and a client that checks it before rendering
a gated surface makes that read on every page view. The console hit 429 within a
few navigations and correctly failed closed, which on screen looked like a broken
2FA gate rather than a rate limit.

Fixed with a new `@DefaultThrottle()`, deliberately a **method** decorator that
names no bucket: it can only widen one handler back to the ordinary limit, so it
cannot be used to loosen an OTP or a game route.

### `@jeiger/ui`'s base rules were unlayered, so no utility could override them

`tokens.css` set `a { color: …; text-decoration: none }` outside any cascade
layer. **Unlayered CSS beats every layer whatever the specificity**, so that rule
won against Tailwind's `.underline` in `@layer utilities` — which means
`hover:underline` on a link had never worked anywhere in this platform, and a
colour utility on an `<a>` had never applied either.

It surfaced the only way something like this does: axe reporting
`link-in-text-block` on a link whose class list said `underline` and which had no
underline on screen. The base block is now `@layer base`, which restores the
order the rest of the system assumes. `apps/web`'s own axe and CSP sweeps pass
unchanged.

### Two failures with no error anywhere, both worth the shape they left behind

A client-side `router.replace` after sign-in rendered a **blank page**: `/login`
is in the `(auth)` route group and `/` is in `(admin)`, and a transition between
two groups at the same level left the old tree hidden and the new one empty. The
action redirects now, which is the shape Next intends.

A layout that `redirect()`ed to the sign-in page when `/me/roles` could not be
read was an **infinite loop**, because `proxy.ts` routes on the cookie's presence
and bounces `/login` back to `/`. It renders a screen with a sign-out button
instead — signing out is the one thing that can clear the cookie the proxy is
routing on, and a Server Action may write cookies where a layout may not.

## Consequences

- `web-admin` is `buildable: true` in `infra/docker/images.json`, so it joins the CI image matrix
  automatically — the matrix is resolved from the manifest rather than written out in the workflow.
- `apps/api/test/infra/dockerfiles.test.ts` now expects `web-business` alone to be unbuilt; P33
  flips the last one.
- `security.mfa_required_for_internal_roles` defaults to **true**, so the e2e fixtures turn it off
  for a run and restore it. Enrolling a real TOTP factor from a fixture would mean reproducing the
  `PiiCipher` HKDF derivation outside the API, which is exactly the kind of thing a test must not
  reimplement. The gate that _is_ the acceptance criterion — the permission-derived UI — has its own
  spec.
- Three Redis caches have to be busted by any fixture that writes through SQL: `rbac:v1:<userId>`
  (60 s), `config:v1:<scope>:<key>` (300 s) and `flags:v1:<key>` (60 s). Each service's own header
  says the `DEL` _is_ the invalidation, and forgetting one is a suite that fails and then passes on a
  re-run.
- A `'use server'` module may export only async functions — every export becomes an RPC endpoint —
  and Next reports a violation as "The module has no exports at all", surfacing as a missing import
  somewhere else entirely. `MAINTENANCE_CONFIRMATION` lives in `lib/maintenance.ts` for that reason,
  `actions/guard.ts` is `server-only` rather than `'use server'` because `authorise` returns an access
  token, and `test/unit/server-boundary.test.ts` asserts both so the next occurrence is a named test
  failure rather than a confusing build error.
- The console is English-only and carries no `next-intl`. CLAUDE.md's "i18n per region" is a consumer
  requirement (feature map §35 Localization covers the public surfaces), and a console whose copy is
  translated makes every audit screenshot ambiguous about what the operator actually saw. PRD §12.

## References

- `docs/jeiger-feature-map.md` §38, §40
- ADR-014 (config and admin audit) · ADR-015 (feature flags) · ADR-020 (RBAC and impersonation)
- ADR-035 (`apps/web` shell — the CSP, CSRF and BFF shapes this app mirrors)
