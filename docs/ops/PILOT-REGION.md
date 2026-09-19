# The pilot region — what is on, where, and where it is written

**P57 · TASK-057 · PDD §19 step 2** ("Enable Meetup Events and cost sharing for a
pilot region; monitor funnel dashboard") · `GEO-1`, `GEO-2`, `FLAG-1`, `PLAN-2`,
`CFG-1`.

The command is [`infra/release/pilot-region.sh`](../../infra/release/pilot-region.sh)
and its header is the reasoning. This is the **matrix**: every dial Phase 2
turns, its state, the table it lives in and who may change it — the thing
somebody needs when an organizer in the wrong country reports that a button has
disappeared.

---

## The region is `CA`, and that is a derivation rather than a decision

No design document names a pilot market. PRD §12 **question 212** records the
reasoning already used once, by P41a, and this task follows it rather than
inventing a second answer: `CA` is the only country code any requirement in the
repository states — feature map §2's "Opening Moves … mandatory in CA", resolved
as Canada in question 42 — and `GeoStagingSeedContributor` already seeds Canada,
Ontario and three cities. **Which market actually launches is still open**, and
answering it is a business decision, not a release step.

---

## The matrix

| Dial                                                                                                                                    | State in the pilot                                                     | Where it is written                                                | Who changes it                                                   |
| --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------- |
| **Meetup Events** (`event.create.meetup`)                                                                                               | **Allowed in `CA` only**                                               | `geo_feature_rules` — one row, `allowed: true`, on the Canada node | `permission.location.edit` · `PUT /admin/geo-rules`              |
| **Cost sharing on a Meetup**                                                                                                            | Same row. There is no separate dial — see below                        | as above                                                           | as above                                                         |
| **Meetup cost-share schemes** (`ORGANIZER_ALL`, `EQUAL`, `CUSTOM`)                                                                      | `enabled_regions = ['CA']`, all three enabled                          | `cost_share_schemes.enabled_regions`                               | `permission.config.edit` · `PATCH /admin/cost-share/schemes/:id` |
| **Standard events** (`event.create.standard`)                                                                                           | Unrestricted — no rule                                                 | —                                                                  | —                                                                |
| `masonry_home_v2`                                                                                                                       | `enabled` (P41b finished step 1)                                       | `feature_flags`                                                    | `permission.flag.edit` · `flag-rollout.sh`                       |
| `date_events` (`event.create.date`)                                                                                                     | **`enabled`** in `CA` × Toronto, Ottawa, Hamilton — step 3, P75        | `feature_flags.targeting_json` (`countries` AND `cities`)          | `permission.flag.edit` · `pilot-date-events.sh`                  |
| `rps_challenge` (`rps.challenge`)                                                                                                       | **`enabled`** in `CA` × the same three cities — step 3, P75            | as above                                                           | as above                                                         |
| `photo_verification`, `photo_verification_required` — "for verified users"                                                              | **`enabled`** in `CA` (country only)                                   | as above                                                           | as above                                                         |
| **Date Event cost-share schemes** (`RPS_CHALLENGE`, `FIFTY_FIFTY`, `ORGANIZER_ALL`, `CUSTOM`)                                           | `enabled_regions = ['CA']`                                             | `cost_share_schemes.enabled_regions`                               | `permission.config.edit` · `pilot-date-events.sh`                |
| `virtual_goods` (coins)                                                                                                                 | **`disabled`** — until `docs/legal/VIRTUAL-GOODS-SIGNOFF.md` is signed | `feature_flags`                                                    | both pilot scripts **fail** if it is on                          |
| `gift_this`                                                                                                                             | **`disabled`** — Phase 4, TASK-076                                     | `feature_flags`                                                    | as above                                                         |
| `event_reviews`, `hybrid_events`, `member_dues`, `network_events`, `event_templates`, `community_events`, `elite_events`, `fundraising` | **`disabled`** — each is its own later task                            | `feature_flags`                                                    | as above                                                         |
| Entitlement cells (`event.create.*`, `events.per_month`, `attendees.max`)                                                               | Per plan, unchanged by the pilot                                       | `entitlements`                                                     | `permission.plan.edit`                                           |

`pilot-region.sh --show` prints the first three rows live;
`pilot-date-events.sh --show` the step-3 rows. Both assert `virtual_goods` is
still off.

---

## Step 3 — Date Events and RPS for verified daters in pilot cities (P75)

PDD §19 step 3, as [`infra/release/pilot-date-events.sh`](../../infra/release/pilot-date-events.sh)
writes it. Unlike step 2 this **is** an enable: `date_events` and
`rps_challenge` have been off everywhere since Phase 1, so the pilot turns
them on, narrowly. Three things about it are worth knowing before the first
write:

- **"Pilot cities" is AND, not OR.** The two flags are targeted at
  `{countries: [CA], cities: [Toronto, Ottawa, Hamilton]}` — the country _and_
  one of the cities. A caller whose edge supplied no `cf-ipcity` is outside
  every pilot city, which on a deployment behind no edge is everybody. The
  cities are the staging fixture's, a derivation rather than a launch decision
  (PRD §12 q451).
- **"Verified" is a mode rule, not a flag dimension.** Flag targeting has no
  verification dimension, and does not need one: `photo_verification_required`
  on in `CA` makes `VerificationModeHook` refuse every Date Mode capability —
  `event.create.date` and `rps.challenge` among them — at `can()` step 3 for a
  dater without `photo_verified`. P75 found the deck and likes escaped that rule
  and closed it (q453).
- **Every staging release switches it off.** The seed hook resets the step-1
  flags on each release (PDD §19 step 1, q457), so `pilot-date-events.sh` runs
  **after** each release, like `flag-rollout.sh`.

The evidence is five `can()` probes as two seeded daters (`STAGING_DATER_KEYS`):
verified in Toronto → allowed; unverified in Toronto → `mode`; verified in CA
outside the cities, in the US, and with no edge headers → `flag`. The
transcript is in `infra/release/evidence/p75-staging-release.txt`.

---

## Three things about "enable for a pilot region" that are not obvious

All three are properties of `evaluateGeoFeatureRules`
(`packages/contracts/src/geo.ts`), which is what PDD §6 step 2 runs. Every one
of them has been executed against a live API by the script above.

### 1. There is nothing to enable. This is a restriction.

`event.create.meetup` has **no flag**: `EVENT_TYPE_RULES` gives `standard` and
`meetup` a `flagKey` of `null`, because a flag seeded off would switch off the
most basic thing an organizer does. Meetup Events have been on, everywhere,
since P23.

So step 2 does not turn anything on. It **narrows an already-live capability to
one market**, which is what piloting means and is not what the sentence sounds
like. Reversing it is `--off`, and the capability returns everywhere.

### 2. One `allowed: true` row is an allow-list for the whole key

Semantic 3 of the engine: _where a key has any `true` rule, it is an
allow-list._ That is what makes "launched in these five cities" five rows
instead of two hundred — and it means writing one `CA` row **removes the
capability from every other country in the same instant**.

If the pilot later runs in two markets, it is two rows, and the pilot is the
union of them. The script warns when it finds more allow rules than the one it
wrote, because at that point `--country` no longer describes the pilot.

### 3. A caller whose country cannot be established is refused

Once any rule exists for a key, an empty location path denies: "we could not
tell" is not a reason to serve a market restriction. The country comes from the
edge headers `geo.ip_headers` names (`cf-ipcountry` by default), written onto
the request by `GeoContextMiddleware`.

**So a deployment sitting behind no edge restricts the capability to nobody at
all.** On staging that is the normal case, which is why the script probes it
explicitly rather than leaving it to be discovered in production.

---

## Meetup Events and cost sharing are one dial, and cannot be separated

PDD §19 step 2 names two things. They are the same switch.

Every mutating cost-share route — `PUT …/cost-share`, `POST
…/participants/send`, and the three `…/proposals/:roundId/*` decisions — is
gated by `COST_SHARE_SEND_GATE`, which selects **`event.create.<eventType>`**
from the request body. There is no `costshare.*` feature key anywhere in
`FEATURE_KEYS`. Restricting Meetup Events restricts cost sharing on them, and
there is no way to pilot one without the other.

That is recorded as an open question rather than fixed here: inventing a
`costshare.negotiate` key would put a row in `entitlements` that every plan has
to grant, and it is a product decision whether the two should ever be sold
apart. See PRD §12.

What the cost-share catalogue _does_ have of its own is a region list per
scheme (feature map §12, "scheme catalog CRUD", "RPS toggle per region/plan"),
so the schemes are narrowed to the same country in the same run. Leaving them
offered everywhere would mean a pilot market reading a catalogue nobody had
scoped, and the two halves would drift the first time an operator edited one.

---

## Running it

```sh
export SMOKE_ADMIN_EMAIL=… SMOKE_ADMIN_PASSWORD=…     # writes the rule
export SMOKE_USER_EMAIL=…  SMOKE_USER_PASSWORD=…      # the person can() is resolved for

infra/release/pilot-region.sh --environment staging --country CA
infra/release/pilot-region.sh --environment staging --show
infra/release/pilot-region.sh --environment staging --country CA --off
```

It writes, reads back, and then asks the live API what the rows _mean_ —
`GET /me/can?keys=event.create.meetup` from inside the pilot, from outside it,
and with no country at all. A 200 from `PUT /admin/geo-rules` proves none of
that.

---

## Monitoring it — the second half of step 2

"…and monitor funnel dashboard." The dashboard is
`infra/observability/dashboards/jeiger-event-funnel.json`, fed by
`EventFunnelRecorder` (`modules/analytics`) and the `jeiger.event.funnel`
counter. Every panel's expression was run live against Prometheus for this
release; the transcript is
[`docs/ops/evidence/event-funnel-verified.txt`](evidence/event-funnel-verified.txt).

**Read the denominator, not the rate.** P40 shipped an SLO panel over no series
and it passed fifty-nine checks: a funnel with no events looks exactly like a
funnel nobody is failing.

---

## What this document cannot tell you

- **Whether the pilot is working.** It says what is switched on. Whether
  organizers in Toronto are finishing events is the funnel's answer.
- **When to widen it.** PDD §19 step 4 expands `fee_schedule` without deploys;
  widening the market is one more `geo_feature_rules` row and a line in the
  table above.
- **What happens in a market with its own law.** `eligibility_rules` (`AUTH-7`)
  is the other half of step 2 and is about _people_ — a country's rules, an age
  band — while `geo_feature_rules` is about _places_. Both deny, and neither
  knows about the other.
