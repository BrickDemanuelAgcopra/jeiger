# Dependency exceptions

Two lists of deliberate, reviewed deviations in the dependency graph: security
advisories the audit gate is told to accept, and peer-dependency ranges pnpm is
told to allow. Both are ignores, both are configured in the root `package.json`,
and neither may exist without a row here saying why.

## Advisories

`pnpm audit --audit-level=high` is a hard gate in CI (`.github/workflows/ci.yml`, job `audit`) and
CLAUDE.md is unambiguous: **no unresolved high/critical advisories**. An advisory leaves that gate in
one of two ways — it is fixed, or it is recorded here.

Nothing is ignored silently. Every entry in `pnpm.auditConfig.ignoreGhsas` (root `package.json`) has
a row below giving the reachability analysis, why no upgrade resolves it, and what would.

The `audit` job also runs an unfiltered `pnpm audit` as an informational step before the gate, so the
ignored advisories still appear in every run's log rather than disappearing from view.

## Resolved by upgrade — not exceptions

| Advisory                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Package                                                                                         | Resolution                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [GHSA-xcpc-8h2w-3j85](https://github.com/advisories/GHSA-xcpc-8h2w-3j85) (high)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `adm-zip`                                                                                       | `cassandra-driver@4.9.0` declares `~0.5.10`, which cannot reach the patched `0.6.0`. Root `pnpm.overrides` forces `"adm-zip@<0.6.0": ">=0.6.0"`. The driver touches it only in `lib/datastax/cloud/index.js` (the DataStax Astra secure-connect-bundle path, which JEIGER does not use — ADR-002 self-hosts Cassandra), and the four calls it makes are unchanged in `0.6.0`. Verified by the Cassandra unit and Testcontainers integration suites.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| [GHSA-wc9g-mqfw-jrwm](https://github.com/advisories/GHSA-wc9g-mqfw-jrwm), [GHSA-qfvm-cv95-jqjf](https://github.com/advisories/GHSA-qfvm-cv95-jqjf), [GHSA-535w-7cp7-47q4](https://github.com/advisories/GHSA-535w-7cp7-47q4), [GHSA-q7qp-rjg7-q26m](https://github.com/advisories/GHSA-q7qp-rjg7-q26m) (all high)                                                                                                                                                                                                                                                 | `multer`                                                                                        | `@nestjs/platform-express@12.0.1` pins `multer@2.2.0` exactly, so no dependency bump reaches the patched `2.3.0`. Root `pnpm.overrides` forces `"multer@<2.3.0": "2.3.0"`. All three are denial of service on a multipart request — an unclosed stream on an aborted upload, an unhandled exception on an empty field name, and an oversized array index in a field name — and every one of them is reachable: `MED-1`'s upload route is the only multipart endpoint in the service and it is public to any signed-in account. `2.2.0 → 2.3.0` is a patch of the parser with no API change; verified by the media unit suite and by `media.integration.test.ts`, which posts real multipart bodies through `FileInterceptor`. Found by P35's audit gate. GHSA-q7qp-rjg7-q26m (2026-10-22, denial of service through a pending asynchronous file filter, `multer <2.5.0`) moved the override to `"multer@<2.5.0": "2.5.0"` (TASK-162): `@nestjs/platform-express` still pins `multer@2.4.0` at 12.2.0, its newest; verified by the media unit suites and `media.integration.test.ts` again. |
| [GHSA-jqcg-44mw-7w3h](https://github.com/advisories/GHSA-jqcg-44mw-7w3h) (critical), [GHSA-qhr7-859c-m2p7](https://github.com/advisories/GHSA-qhr7-859c-m2p7), [GHSA-6j4f-fj2g-mc7p](https://github.com/advisories/GHSA-6j4f-fj2g-mc7p), [GHSA-m9gg-hp2v-232j](https://github.com/advisories/GHSA-m9gg-hp2v-232j), [GHSA-68fv-2mgg-jv7q](https://github.com/advisories/GHSA-68fv-2mgg-jv7q), [GHSA-vc2v-76pw-4v95](https://github.com/advisories/GHSA-vc2v-76pw-4v95) (high), [GHSA-pqg4-j6r4-53mv](https://github.com/advisories/GHSA-pqg4-j6r4-53mv) (critical) | `proxy-addr`, `brace-expansion`, `@grpc/grpc-js`, `source-map-js`, `compression`, `shell-quote` | Published 2026-09-18 → 2026-10-06 and found by the Phase-5 gate (TASK-108, 2026-10-08), every one transitive and patched upstream without a parent bump reaching it, so each is a root `pnpm.overrides` entry pinned to the newest patch of the vulnerable line: `proxy-addr` 2.0.8 (**critical, and in a shipped image** — `@nestjs/platform-express` → `express` → `proxy-addr` decides `request.ip` under `trust proxy` (`bootstrap.ts`), which the throttler and the ad click counters key on; a patch of the same line), `brace-expansion` 1.1.21 / 2.1.7 / 5.0.12 (three majors, through `testcontainers`, `mjml-cli` and `detox`), `@grpc/grpc-js` 1.14.6 (`testcontainers` → `dockerode`), `source-map-js` 1.2.2 (`@tailwindcss/node`, build time), `compression` 1.8.2 (`@expo/cli`'s dev server), `shell-quote` 1.12.0 (`detox`). Verified by the full unit sweep, the API's integration suites and the Playwright runs of the same gate.                                                                                                                                        |
| [GHSA-2464-fhr4-w9xw](https://github.com/advisories/GHSA-2464-fhr4-w9xw) (critical), [GHSA-p3m5-59mp-jv5r](https://github.com/advisories/GHSA-p3m5-59mp-jv5r) (high, CVE-2026-94482)                                                                                                                                                                                                                                                                                                                                                                              | `next`                                                                                          | Published 2026-10-22 ~15:50Z against `next` `>=16.0.0 <=16.4.0`; all three Next.js apps pinned 16.4.0, so every pull request's audit gate went red (found on #133, run 39822637274). Upgraded to `next` 16.4.2, the newest release (TASK-150); nothing else in the graph moved. The critical one is an RCE in the Image Optimization API through `sharp` on glibc, and its own workaround — `sharp >= 0.35.5` — already held: the lockfile resolves Next's `sharp` to 0.35.5 on `main` and at `v0.7.4`. The high one is a CPU denial of service through Server Actions with no workaround, and every app uses Server Actions, so it was reachable in production until a release carries this. Verified by typecheck, lint, unit and `next build` for web, business and admin.                                                                                                                                                                                                                                                                                                              |
| [GHSA-cg2g-xh64-v4q7](https://github.com/advisories/GHSA-cg2g-xh64-v4q7) (critical), [GHSA-mrv2-3pqr-j5jr](https://github.com/advisories/GHSA-mrv2-3pqr-j5jr) (high)                                                                                                                                                                                                                                                                                                                                                                                              | `dompurify`                                                                                     | Published 2026-10-22 against `dompurify <=3.4.16`, reached through `apps/web` → `isomorphic-dompurify@4.5.0`, whose own range (`^3.4.16`) already admits the patched 3.4.17. Root `pnpm.overrides` forces `"dompurify@<3.4.17": "3.4.17"` (TASK-151) rather than taking `isomorphic-dompurify@4.6.0`, which also moves every package's `vitest` onto `jsdom@30.1.3` — that bump is TASK-152, and the override goes with it. Not reachable from JEIGER: `components/rich-text.tsx` uses neither `SAFE_FOR_TEMPLATES` nor `IN_PLACE`, and its one hook (`afterSanitizeAttributes`) only sets link attributes. Verified by the web unit suite (rich text) and `next build`.                                                                                                                                                                                                                                                                                                                                                                                                                   |

## Accepted — recorded exceptions

| Advisory                                                                 | Package                | Severity | Recorded   | Review                                                       |
| ------------------------------------------------------------------------ | ---------------------- | -------- | ---------- | ------------------------------------------------------------ |
| [GHSA-w3rx-r6r6-pgpr](https://github.com/advisories/GHSA-w3rx-r6r6-pgpr) | `image-size`           | high     | 2026-09-07 | next React Native bump                                       |
| [GHSA-5p2g-fcmc-qvqq](https://github.com/advisories/GHSA-5p2g-fcmc-qvqq) | `image-size`           | high     | 2026-09-07 | next React Native bump                                       |
| [GHSA-86w9-cpqp-85rv](https://github.com/advisories/GHSA-86w9-cpqp-85rv) | `node-forge`           | high     | 2026-10-08 | next Expo SDK bump                                           |
| [GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm) | `braces`               | high     | 2026-10-08 | next Detox bump                                              |
| [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) | `zod` 3.x              | high     | 2026-10-23 | next Expo SDK bump                                           |
| [GHSA-qr28-fpjm-wq7f](https://github.com/advisories/GHSA-qr28-fpjm-wq7f) | `decode-uri-component` | high     | 2026-10-29 | Expo SDK 58 (expo-router 58 drops `query-string`) — TASK-218 |

**Both are the same dependency and the same reasoning.**

- **What they are.** Denial of service through infinite loops in `image-size`'s ICNS, JXL and HEIF
  parsers when it is handed a crafted image.
- **Why not fixed.** Upstream has published no patched release: the advisory's own
  `Patched versions` field is `<0.0.0`, and the newest published `image-size` is still in the
  vulnerable range. There is no version to upgrade or override to.
- **Reachability.** One path only:
  `@jeiger/ui-native → react-native → @react-native/community-cli-plugin → metro → image-size`.
  That is the Metro bundler's development server, which resolves asset dimensions for images
  **already inside the repository** at build time. It processes no user upload and no network input.
- **Blast radius in production: none.** No deployable image contains it. The five Dockerfiles in
  `infra/docker/` install only `@jeiger/api`, `@jeiger/game` and their production dependencies —
  `packages/ui-native` and `apps/mobile` are not in any of them, and the mobile app ships through EAS
  as a native binary, not as a Metro server. The only machines that ever load this code are developer
  laptops and the CI runner, both running `pnpm --filter @jeiger/ui-native test`.
- **What would resolve it.** An `image-size` release that patches the three parsers, reaching us
  through a Metro/React Native bump — or a root `pnpm.overrides` entry once such a version exists.
  Re-check on every React Native upgrade and delete the rows above when it lands.

**`node-forge` and `braces` (TASK-108).** Neither has a patched release — each advisory's `Patched
versions` is `<0.0.0` and the newest published version (`node-forge` 1.4.0, `braces` 3.0.3) is in the
vulnerable range — so there is nothing to override to.

- **Reachability.** `node-forge`: one path, `apps/mobile → expo → @expo/cli → node-forge`, which the
  Expo CLI uses to make a self-signed certificate for its local development server. `braces`: one
  path, `apps/mobile → detox → jest-environment-emit → … → micromatch → braces`, the Detox test runner
  matching test file globs written in this repository.
- **Blast radius in production: none.** `apps/mobile` is in no image (`infra/docker/images.json`); the
  app ships as a native binary built by EAS, which carries neither the CLI nor the test runner. Both
  run only on developer machines and the CI runner, over input this repository supplies.
- **What would resolve it.** A patched release, reaching us through an Expo SDK or Detox bump, or a
  root `pnpm.overrides` entry once one exists. Re-check on every Expo or Detox upgrade.

**`zod` 3.25.76 (TASK-162).** GHSA-mrhx-c7xc-m3w5 (memory exhaustion validating oversized constrained
collections) covers `zod <4.6.6`. Our own `zod` — every direct dependency in `apps/*` and `packages/*` — is
4.6.7, past the patch, so the schemas the API and the web apps validate requests with are fixed by upgrade.
What remains is the Expo CLI's own copy: `@expo/cli` depends on `zod ^3.25.76` up to its newest release
(58.1.14, 2026-10-23), and the advisory names no patched 3.x, so there is nothing to override it to
without moving the CLI onto an API major it was not written for.

- **Reachability.** One path, `apps/mobile → expo → @expo/cli → zod` — the same CLI as `node-forge`
  above, validating its own config and command-line input on a developer machine or the CI runner.
  The lockfile's only other `zod` 3 consumer, `chromium-bidi@17.0.2` (`apps/web` → `lighthouse@13.5.0` →
  `puppeteer-core@25.10.0`, the `perf:home` gate), was lifted rather than accepted: `puppeteer-core` re-resolved
  to 25.16.0 inside lighthouse's `^25.9.0`, whose `chromium-bidi@157.0.8090-0` takes `zod ^4.6.5`.
- **Blast radius in production: none.** `apps/mobile` is in no image (`infra/docker/images.json`), and
  the app ships as a native binary built by EAS, which does not carry the CLI.
- **What would resolve it.** An `@expo/cli` on `zod >=4.6.6`, through an Expo SDK bump. Re-check on every
  Expo upgrade. While the GHSA is ignored, a direct `zod` below 4.6.6 would not fail the gate either, so a
  `zod` downgrade in any `package.json` is a review stop.

**`decode-uri-component` 0.2.2 (2026-10-29; prod operator's ruling, option (c)).** GHSA-qr28-fpjm-wq7f
(denial of service through quadratic replacement of percent-encoded runs) covers `<= 0.5.0`, first patched
`0.5.1`; published 2026-10-29T16:41:28Z, it turned every pull request's audit gate red the same day
(`main` push run 40931739840 at `d15be6c8`). The chain is `apps/mobile → expo-router 57.0.25 → query-string
7.1.3 → decode-uri-component 0.2.2`, its only copy.

- **Why not an upgrade.** Every `expo-router` 57.x (to 57.0.29, the newest) declares `query-string ^7.1.3`;
  `query-string` 7.1.3 is the last 7.x and declares `decode-uri-component ^0.2.2`. Only `expo-router` 58
  drops `query-string`, and that is an Expo SDK major — TASK-218.
- **Why not an override.** `0.5.1` is ESM-only (`"type": "module"`, a default export), and `query-string`
  7.1.3 loads it with `const decodeComponent = require('decode-uri-component')` (`index.js` line 3) and calls
  `decodeComponent(value)` (line 233). Probed under Node v22.20.0: `require()` returns `{ __esModule, default }`
  and calling it throws `TypeError: … is not a function` — the override would break expo-router's query
  parsing. Patching `query-string` to unwrap `.default` was rejected: a third-party file and a change to
  deep-link resolution, to close an on-device slowdown.
- **Reachability.** `pnpm why -r decode-uri-component` (2026-10-29):

  ```
  decode-uri-component@0.2.2
  └─┬ query-string@7.1.3
    └─┬ expo-router@57.0.25
      ├── @expo/cli@57.0.28
      ├── @expo/router-server@57.0.12 [deduped]
      └── @jeiger/mobile@0.0.0 (dependencies)
  Found 1 version of decode-uri-component
  ```

  In the app, `expo-router` parses the query string of every URL it routes. The worst case is a crafted
  `jeiger://` or `https://jeiger.com/…` link with long malformed percent-encoded runs (an invitation link sent
  by another user, say) that slows parsing on the **receiving user's own device** while it opens. No server
  parses with it, and it touches no data and no authentication.

- **Blast radius in production: none server-side.** No image contains it: the eight images in
  `infra/docker/images.json` install only `--filter "@jeiger/api..."`, `"@jeiger/game..."` or
  `"@jeiger/${APP}..."` (`api.Dockerfile` line 82, `colyseus.Dockerfile` line 56, `web.Dockerfile` line 83);
  each copies `apps/mobile/package.json` for the lockfile only. The web apps do not depend on `query-string`.
- **What would resolve it.** The Expo SDK 58 upgrade (TASK-218): `expo-router` 58, then this row and the
  `ignoreGhsas` entry are removed and `pnpm audit --audit-level=high` must still exit 0.

## Adding an exception

1. Establish that no upgrade or `pnpm.overrides` entry resolves it. If one does, take it — an
   override with a one-line note in the table above is always preferable to an ignore.
2. Trace the dependency path and establish whether the code is in any deployable image
   (`infra/docker/images.json` lists them; the Dockerfiles say what each installs).
3. Add the GHSA id to `pnpm.auditConfig.ignoreGhsas` **and** a row here with the date, the
   reachability analysis and the condition that would remove it.
4. If the code _is_ in a shipped image, an exception is not the answer. Pin, patch or replace.

## Peer-dependency allowances

`.npmrc` sets `strict-peer-dependencies=true`, so an unmet peer range fails the
install rather than producing a graph that only breaks at runtime. That is the
right default, and it is why the four entries below are named individually in
`pnpm.peerDependencyRules.allowedVersions` rather than switched off wholesale.

Every one is the same shape: a package we depend on is newer than a range its
consumer has not yet widened. None is a genuine incompatibility, and each was
confirmed by the suite that exercises it.

| Rule                                                                         | Why it is safe                                                                                                                                                                                                                                                                                                                                     | Removed when                                       |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `typeorm>ioredis: 6`                                                         | TypeORM declares `ioredis@^5.0.4` for its optional Redis query-result cache. JEIGER does not use that cache — Redis is reached through `src/infra/redis` (ADR-003), and `DataSource` is created with no `cache` option. The API's own `ioredis@6` is what every Redis path actually runs on, proved by the Redis and event-bus integration suites. | TypeORM widens the range.                          |
| `@nestjs/throttler>@nestjs/common: 12`, `@nestjs/throttler>@nestjs/core: 12` | `@nestjs/throttler@6.5.0` is the current release and predates Nest 12, so its peer range stops at `^11`. The guard is registered as an `APP_GUARD` in `app.module.ts` and its behaviour is asserted end-to-end (`x-ratelimit-*` headers on every response, and the 429 path).                                                                      | The throttler publishes a release listing Nest 12. |
| `jest-watch-typeahead>jest: 30`                                              | Reached only by `packages/ui-native` → `jest-expo` → `jest-watch-typeahead`, an interactive test-watch plugin. Not loaded by `jest --ci`, and in no deployable image.                                                                                                                                                                              | `jest-expo` updates the transitive dependency.     |

Without these four, `pnpm install` — and therefore `pnpm deploy`, which every
Dockerfile runs — fails outright. They were added in P06 · TASK-006 when the
first image build hit exactly that wall.

### Adding an allowance

Name the single `parent>peer` pair, never a bare package name and never
`strict-peer-dependencies=false`: the point of the setting is that a _new_
mismatch is still a hard failure. Then add a row above saying what was checked
and what removes it.
