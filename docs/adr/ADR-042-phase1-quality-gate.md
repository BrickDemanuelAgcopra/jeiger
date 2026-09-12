# ADR-042 — The Phase 1 quality gate

**Status** Accepted · 2026-09-12 · P35 · TASK-035
**References** PDD §18 · PRD §8 · CLAUDE.md (Testing & quality gates, Authorization, Absolute prohibitions)

## Context

Thirty-four prompts had each added tests for what they built. P35's job was to check that the gates
CLAUDE.md states are the gates the repository actually applies — and four of them were not.

1. **The coverage floor measured a shrinking fraction of the service.** `vitest.config.ts` excluded
   sixteen `src/modules/*` folders as "empty stubs until their own prompts". By P35, seven of them
   had been filled — `ai`, `analytics`, `commerce`, `event`, `feed`, `monetization`, `search`, about
   twenty-one thousand lines — and no prompt had removed its line. The gate was green on 80% of what
   was left.

2. **The floor was measured against the wrong suite.** `test:cov` ran the `unit` project only, where
   every TypeORM store and every thin admin controller is literally never invoked: `business.store.ts`
   showed 0 of 111 branches covered while `business.integration.test.ts` exercised it against real
   PostgreSQL. Branches sat at 70.8%.

3. **"Every mutating endpoint gets `@Requires`" was enforced by nobody**, and taken literally it is
   not satisfiable: `POST /auth/login` has no principal to resolve a capability for.

4. **The published OpenAPI schema was not a gate at all.** 105 authenticated operations documented no
   401, 145 operations taking a body documented no 400, nine authenticated routes published no bearer
   requirement, six documented no success response, and not one documented error response said what
   its body contained — while three web apps, a React Native app and, at `api.access`, third-party
   integrators all generate from it.

## Decisions

### 1. The coverage floor is measured across unit **and** integration, and an exclusion must earn itself

`test:cov` is now `vitest run --coverage` — both projects, one merged report, thresholds enforced.
The stores and the admin controllers are tested; they are tested by Testcontainers, and a measurement
that called them dead code was measuring the test layout rather than the service. CI moves the
coverage step into the job that already has Docker.

The exclude list keeps only module folders that contain **no TypeScript at all**, and
`test/coverage-exclusions.test.ts` enforces that mechanically: the prompt that fills a folder does
not have to remember to edit the config, because the moment it writes a file the test fails and says
which line to delete. Every non-module exclusion is additionally named in that test with the reason
it is not unit-testable, so the list cannot grow a line nobody argued for, and the 80/80/80/80
thresholds are asserted from the imported config so they cannot be quietly lowered to make a run
green.

**Consequence.** `pnpm test:cov` needs Docker and takes minutes rather than seconds;
`test:cov:unit` is the fast local report, with thresholds off because a unit-only number is not the
gate. The floor is now the whole service: 19 modules instead of 12.

### 2. "Every mutating endpoint is gated" replaces "every mutating endpoint has `@Requires`"

`test/requires-sweep.e2e.test.ts` walks every route Nest instantiated and asserts that each mutating
one carries `@Requires(<feature.key>)`, or `@RequiresPermission(<permission.key>)`, or appears in a
waiver list with one of five reasons: `no-principal`, `signed-callback`, `self-service`,
`acquisition`, `universal`.

The waiver is not a suppression. Each reason asserts something about the route — a `no-principal`
route must be `@Public()` and a `self-service` route must not be — each waived handler must still
genuinely carry no gate, so a route that _gains_ one fails until its waiver is removed, and the
controller's own source file must document the decision, which is the convention all thirty-three of
them already kept in their headers.

**Why not gate the other 121 routes?** Because there is no feature key to name. Feature map §29 sells
no tier of "create a collection" or "send a direct message"; a key for them would be a row in
`entitlements` that every plan has to grant, which is a gate that gates nothing while looking like
enforcement. The discrepancy with CLAUDE.md's wording is recorded as PRD §12 question 181.

**Consequence.** A new mutating route is a test failure until somebody decides which of the three it
is. That decision is now visible in one file instead of absent.

### 3. The responses produced by global infrastructure are written into the document once

`applyGlobalResponses` post-processes the OpenAPI document: a **401** on every operation carrying a
`security` requirement (the global `JwtAuthGuard` answers it), a **400** on every operation with a
request body (the global `ValidationPipe` answers it), and the `ErrorResponseDto` envelope on every
documented 4xx and 5xx that declares no body of its own.

Annotating those per handler is what had already drifted 250 times. They are not a controller's
knowledge: they are what three global providers do to every route, including routes nobody has
written yet. A handler that documents its own 400 with a better description keeps it — the transform
fills gaps and never overwrites — and an error that deliberately carries a different body
(`/health/ready`'s 503 carries the Terminus indicator map) is left alone.

"Needs a token" is read from `security` rather than from `@Public()`, which keeps the transform a
pure function of the document and therefore testable without booting an application. The contract
test holds the other half of that bargain: it asserts the `@ApiBearerAuth()` annotation and the
`@Public()` metadata agree on **every** route in the shipped router — both directions, because an
authenticated route with no bearer scheme generates a client that never sends a token, and a public
route that claims one tells a logged-out visitor to sign in to read a product image.

### 4. The contract is a committed digest, read in review

`test/contract/openapi-surface.json` is the schema reduced to what a _client_ depends on: per path
and method, the operation id, the security schemes, each parameter's name/location/requiredness, the
request body's schema and required flag, and every documented status with the schema it carries.
Summaries, descriptions and examples are deliberately absent — they change with every documentation
edit and no client breaks when they do.

**Why a digest rather than the whole document.** The value of a committed contract is that somebody
reads the diff. The full document for 421 operations is not a diff anybody reads; 194 kB of digest
is, and a test asserts it stays under 600 kB for exactly that reason. Regeneration is deliberate
(`UPDATE_OPENAPI_SNAPSHOT=1`), so a contract change is a reviewed line in a commit rather than a
silently re-recorded file.

Beside the snapshot sit the invariants a snapshot cannot state, because a snapshot only catches
_change_: an operation id on every operation and no duplicates, a success status on every operation,
a named schema for every JSON request body, a type for every property of every component schema
(an untyped one generates a client field typed `any`, which is the prohibition arriving through the
schema instead of through the source), every path under `/api/v1`, and the document matching the
shipped router one-for-one with a two-entry exclusion list for the deliberately unpublished Stripe
webhook.

### 5. `no-explicit-any` and `ban-ts-comment` are lint rules, in the workspace preset

CLAUDE.md says "no `any`, no `@ts-ignore`". Both were true of every file in the workspace and
neither was enforced, so the rule held for exactly as long as somebody remembered it. They are in
`packages/config/oxlint/base.json` rather than `nest.json` because the prohibition is the
workspace's: an `any` in a React component is the same hole in the type system. Neither rule is
reachable from the three categories the preset enables — `no-explicit-any` is `restriction` and
`ban-ts-comment` is `pedantic` — so both had to be named.

`ban-ts-comment` still allows `@ts-expect-error` _with a description_, which is the escape hatch
worth having: it names the reason and it fails the build on the day the underlying error goes away,
which `@ts-ignore` never does.

## Consequences

- **The coverage number fell and then rose.** Measuring seven more modules lowered it; closing the
  gap took sixteen new test files, mostly over controllers whose projections and error mappings
  nothing had reached. `docs/quality/phase1-coverage.txt` records the run.
- **Three sweeps now walk the shipped router** — the admin surface, the capability gates, and the
  contract — and they share `test/support/route-sweep.ts` rather than three copies of the same
  reflection. A fourth question about the router is a function call, not forty lines.
- **One high-severity advisory was fixed** rather than accepted: `@nestjs/platform-express@12.0.1`
  pins `multer@2.2.0` exactly, and three denial-of-service advisories were reachable from the one
  multipart endpoint in the service. A root override forces `2.3.0`.
- **Two security findings are accepted rather than fixed**, with the conditions under which they stop
  being acceptable written down: no breached-password check (ASVS 2.1.7, PRD §12 question 180) and
  session revocation failing open on an unreachable Redis (bounded by the access-token TTL).
- **What remains unrun is named, not implied.** `docs/quality/phase1-coverage.txt` and
  `docs/security/phase1-review.md` state which gates were executed on this machine and which were
  specified and not executed, and the open questions carry the reason for each.
