# @jeiger/contracts

The shapes every JEIGER deployable agrees on: `apps/api` validates requests with them, the four
clients validate the same payloads before sending, and `apps/game` reads the same feature keys.
A change here is a change to the wire contract.

**Scope:** schemas, keys and pure helpers. No HTTP client, no database access, no environment reads.

## What is in here

| Module            | Contents                                                                                       | Source                             |
| ----------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------- |
| `primitives`      | `IdSchema`, `IsoDateTimeSchema`, `MinorUnitsSchema`, `MoneySchema`, currency and country codes | PDD §5.2; CLAUDE.md (Money)        |
| `errors`          | `ErrorEnvelopeSchema {code, message, fieldErrors[]}`, `fieldErrorsFromZod`                     | PDD §8.3                           |
| `pagination`      | `PageQuerySchema`, `pageOf(item)`, opaque base64url `encodeCursor` / `decodeCursor`            | PDD §7.3                           |
| `feature-keys`    | `FEATURE_KEYS` (53), `FeatureKeySchema`, `FEATURE_KEY_META`, `featureKeysFor`                  | PDD §6; feature map §29            |
| `entitlement`     | `DecisionSchema`, `DENY_REASONS`, `allow`/`deny`, `CanQuerySchema`, `CanResponseSchema`        | PDD §6 (`PLAN-2`)                  |
| `domain-events`   | `DOMAIN_EVENT_NAMES`, `DomainEventEnvelopeSchema`, `domainEvent(name, payload)`                | PDD §8–§11                         |
| `config-keys`     | `CONFIG_KEYS` catalogue, `configKey`, `parseConfigValue`, `CONFIG_KEYS_WITHOUT_DEFAULT`        | PDD §21; feature map §38 (`CFG-1`) |
| `standard-schema` | `StandardSchemaV1` re-export, `parseStandard`, `assertStandard`, `StandardSchemaError`         | CLAUDE.md (Validation)             |

## Three rules this package keeps

1. **Every object schema is `.strict()`.** An unrecognised field is a rejection, never a silent strip —
   the same posture as the API's `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })`.
2. **`FEATURE_KEYS` is the closed set of gated capabilities.** `@Requires(key)`, the `entitlements`
   rows and the client gate all derive from it, which is what makes `PLAN-2`'s matrix data rather than
   `if (plan === …)` branches. Adding a capability starts here.
3. **`CONFIG_KEYS` invents nothing.** Every key and default cites PDD §21 or feature map §38 in its
   `source`. A key the documents give no value for carries `default: undefined` and appears in
   `CONFIG_KEYS_WITHOUT_DEFAULT`, so the config module must have an administrator supply one rather
   than a guess shipping as behaviour. Currently: `match.extend_limit` (P67 refuses extends while it is
   unset), `match.expiring_notice_hours` (P67 sends no notice while it is unset), `dating.daily_like_quota`
   (PRD §12 question 7; P66 refuses likes while it is unset rather than read a number). `dating.weights` left the list at P65: PDD §10 states the ordering its
   default encodes, the `feed.masonry_weights` argument (ADR-073). `match.first_move_rules` ships with
   no rule (either party may move first) because the gender and orientation option lists it is written
   against ship empty (q370, q381).

## Scripts

| Script                                      | What it does                                                |
| ------------------------------------------- | ----------------------------------------------------------- |
| `pnpm --filter @jeiger/contracts build`     | `tsc` → `dist` with declarations                            |
| `pnpm --filter @jeiger/contracts lint`      | oxlint over `src` and `test` (ADR-008)                      |
| `pnpm --filter @jeiger/contracts typecheck` | `tsc --noEmit` over source _and_ tests                      |
| `pnpm --filter @jeiger/contracts test`      | Vitest — 63 tests, including the FeatureKey duplicate check |

## Usage

```ts
import { FeatureKeySchema, DecisionSchema, assertStandard } from '@jeiger/contracts';

const key = FeatureKeySchema.parse('event.create.date');
const decision = DecisionSchema.parse(await api.can(key));
if (!decision.allowed && decision.reason === 'plan') showUpgradePrompt(decision.upgradePath);
```
