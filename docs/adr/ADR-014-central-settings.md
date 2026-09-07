# ADR-014 — Central Settings: key names, working defaults, and where security controls live

- **Status:** Accepted
- **Date:** 2026-09-07
- **Task:** P07 · TASK-007
- **Refs:** PRD `CFG-1` · PDD §5.2 (`config`), §21 · Feature map §38 · ADR-009 (working-defaults precedent) · CLAUDE.md (Backend, Money, Testing)

## Context

Feature map §38's first row lists the Super Admin's Central Settings as twenty-six items **by description
only**:

> Site name, logo, favicon, brand colors, currency, date/time formats, default radius, result count, rating
> scale, review min length, media limits, category/service limits, quote expiry, reservation intervals,
> waitlist limits, messaging limits, throttling, AI models/prompts, moderation thresholds,
> ranking/recommendation/ad weights, tax, commission/fees, maintenance mode, API versions, cron jobs, file
> uploads, security

No key names. For most of them, no values either — PDD §21 covers sixteen unrelated product rules, and
feature map §15 happens to state four numbers used by the dating settings. `CFG-1` nonetheless requires
central settings and config tables, and P07 requires "typed accessors for … global settings" and a "seed
migration with all defaults".

`packages/contracts/src/config-keys.ts` was written in TASK-003 with two rules: nothing unsourced, and no
default where the documents state none. Applied literally to §38 that would leave roughly fifty keys with no
default, an almost-empty seed migration, and a Central Settings screen in P31 that renders nothing an
administrator can use.

A second tension: TASK-004 recorded the opposite of §38 for one of its items. `THROTTLE_BUCKETS`
(`apps/api/src/security/throttle-buckets.ts`) says rate limits "are a security control, not a product rule,
so they are reviewed constants rather than PDD §21 `config` rows — an operator tightening a limit under
attack should not need a deploy, but nor should loosening one be a config write."

## Decision

### 1. Key names are derived; working defaults are given, and their provenance is recorded

Every §38 item gets a key in `CONFIG_KEYS`, named `<namespace>.<setting>` in the snake_case style PDD §21
already uses. Each carries a **`source`** string naming where its name and its number came from. This follows
the ADR-009 precedent exactly: an interim answer so implementation is not blocked, held as _configuration_
so product or legal can reverse it without a deploy.

Where this repository has already reviewed a number, the catalogue **imports or mirrors it** rather than
restating it, so the two cannot disagree:

| Key                                                       | Default                     | Where it comes from                                                                               |
| --------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------- |
| `search.default_result_count` / `search.max_result_count` | 20 / 100                    | imported from `DEFAULT_PAGE_SIZE` / `MAX_PAGE_SIZE` (`packages/contracts/src/pagination.ts`)      |
| `throttle.buckets`                                        | the five buckets            | mirrors `THROTTLE_BUCKETS`; held by a unit test (see §3)                                          |
| `site.brand_colors`                                       | `{}`                        | the `--jeiger-*` override layer built in TASK-004b for exactly this purpose (ADR-012)             |
| `site.logo_url` / `site.favicon_url`                      | `null`                      | `null` renders the built-in `Wordmark` / shipped icon (`packages/ui`)                             |
| `commerce.fee_schedule_ref`                               | `{table, resolution_order}` | the order is CLAUDE.md (Money): "partner > plan > region > global"                                |
| `api.supported_versions`                                  | `["1"]`                     | PDD §14 URI versioning (`/api/v1`)                                                                |
| `review.rating_scale_max`                                 | 5                           | feature map §16, "1–5 star rating"                                                                |
| `messaging.note_max_length`                               | 150                         | feature map §15, "Notes … 150 chars"                                                              |
| `discover.refresh_time`                                   | `"09:00"`                   | feature map §15, "Discover tab: daily refresh (09:00)"                                            |
| `snooze.durations`                                        | `[24, 72, 168, null]`       | feature map §15, "24h/72h/1wk/indefinite" (`null` is indefinite)                                  |
| `upload.max_image_pixels`                                 | 100 000 000                 | CLAUDE.md (Media & upload safety), `sharp`'s `limitInputPixels`; tighter than sharp's own ~268 MP |

The remainder are ADR-014 working defaults and say so in their `source`:
`site.name` · `locale.default_currency` · `locale.date_format` · `locale.time_format` ·
`search.default_radius_km` · `search.max_radius_km` · `review.min_length` · `media.*` ·
`upload.max_image_bytes` · `upload.max_video_bytes` · `upload.allowed_*_mime_types` · `catalog.*` ·
`quote.expiry_days` · `reservation.*` · `waitlist.*` · `messaging.max_message_length` ·
`messaging.max_attachments_per_message` · `ai.prompt_pack_version` · `tax.prices_include_tax` ·
`maintenance.*` · `api.deprecated_versions` · `cron.schedules` · `security.*`.

### 2. A value that is a product or legal decision still gets no default

Rule 2 of the catalogue is unchanged, and this is the line it now draws. These keys stay in
`CONFIG_KEYS_WITHOUT_DEFAULT`, and `ConfigStore.get` throws `ConfigValueUnavailableError` until an
administrator supplies a value:

| Key                                                                          | Why no default                                                                   |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `tax.default_rate_bps`                                                       | a tax rate is a legal determination per jurisdiction                             |
| `ranking.weights`, `recommendation.weights`, `ads.weights`, `dating.weights` | ranking weights are the product; a guess would ship an unmeasured ordering       |
| `moderation.thresholds`                                                      | a detector threshold is a safety decision, and P85 owns the detectors it keys on |
| `ai.models`                                                                  | PDD names no provider and no model; choosing one is a purchasing decision        |
| `dating.daily_like_quota`                                                    | feature map §15 says "daily like quota" with no number (PRD §12 q7)              |
| `match.extend_limit`                                                         | feature map §15 says "extend (+72h, limit)" with no number (PRD §12 q7)          |

### 3. §38's "throttling" and "security" become config rows, with the code constant as a floor

`throttle.buckets` and four `security.*` keys are catalogued, seeded from the values TASK-004 and PDD §15
already established. TASK-004's reasoning is preserved as a **floor**, not as an exclusion:

- The catalogue default equals `THROTTLE_BUCKETS` exactly, asserted by
  `apps/api/test/modules/config/config-catalogue.test.ts` — the numbers exist in two packages that cannot
  import one another, so a test is the only thing that can hold them together.
- **A config row may only tighten a security control.** The prompt that makes a control read its value
  (P04's throttler, P10's password policy, P12's token lifetimes) must clamp the configured value against the
  code constant, so a bad or malicious row cannot weaken a reviewed baseline. Recorded here because that
  clamp is those prompts' work, not P07's.
- `security.password_min_length`'s _schema_ enforces the floor directly (`z.int().min(8)`, NIST SP 800-63B
  §5.1.1.2), which is the strongest form of this: the row cannot be written weak in the first place.

### 4. `config.scope` is one column, resolved brand > plan > region > global

PDD §5.2 gives `config` a single `scope` column. It holds `global`, `region:<ISO-3166-1 alpha-2>`,
`plan:<uuid>` or `brand:<slug>`, which makes `(key, scope)` the natural primary key — "one value per key per
audience" is then a database constraint rather than a convention, and the write path is a single-statement
upsert instead of a read-then-write race. `packages/contracts/src/config-scope.ts` owns the vocabulary so
`apps/api` and the P31 admin console build the same chain from the same code.

### 5. The cache is Redis, not process memory

`ConfigStore` caches per **(key, scope)** row, never per resolved value. A write therefore invalidates
exactly one entry, and because the cache is shared, that single `DEL` is the cross-pod invalidation — no
`config.updated` domain event is needed, and none is invented (`DOMAIN_EVENT_NAMES` is a closed set taken
from the design documents). Absence is cached as a tombstone, so a key with no overrides costs one query
rather than one per scope per read.

## Consequences

- P31's Central Settings screen has a complete, self-describing catalogue to render: every key carries its
  description, its `source` and a `requiresAdministratorValue` flag, so an administrator can see _why_ a
  default is what it is without opening the repository.
- The nine undefaulted keys are visible as work: they surface in `/admin/config` marked as needing a value,
  and any feature reading one fails loudly rather than silently using a zero.
- Every working default above is reversible by a config write plus an amendment to this ADR. Superseding one
  does not require a deploy.
- The security-floor rule in §3 is a **debt on later prompts**. P04's throttler currently reads the
  constants and ignores `throttle.buckets`; P10/P12 do not yet exist. Each must adopt its key and clamp it.
- Numbers now live in two places for `throttle.buckets`. The drift test is what makes that safe; deleting it
  would quietly re-open the gap.

## References

- Feature map §38 (Global System Configuration, Roles & Audit), §15 (dating rules), §16 (rating scale), §17 (media limits)
- PDD §5.2 `config` / `admin_audit`, §14 (API versioning), §15 (security), §21 (configuration keys)
- ADR-009 — working defaults for the PRD §12 open questions, the precedent this follows
- ADR-012 — the `--jeiger-*` brand override layer `site.brand_colors` writes to
- PRD §12 questions 7 and 10
