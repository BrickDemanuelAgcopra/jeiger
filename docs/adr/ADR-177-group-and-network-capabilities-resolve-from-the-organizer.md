# ADR-177 — Group and network capabilities resolve from the organizer who holds the plan

- **Status:** Accepted (prod operator, 2026-10-31: "build it now"; product scope P1 and P2 the owner's OK),
  built in TASK-217 behind `organizer_plan_holder`, default off
- **Date:** 2026-10-29
- **Task:** TASK-217 (ADR-176 open question 3)
- **Refs:** ADR-176 · PRD §12 q543, q868, q917 · PDD §6 ·
  `apps/api/src/modules/entitlement/can/{entitlement-context.ts, entitlement-resolver.service.ts, requires.guard.ts, me-can.controller.ts, business-subject.ts}` ·
  `apps/api/src/modules/group/sponsors/group-upgrades.service.ts` ·
  `apps/api/src/modules/monetization/public-api/access/api-access.service.ts`

## Context

ADR-176 gave `can()` a **plan holder**: on a business or organization route, a business-audience key reads
the subject owner's plans with the `business` audience. Groups and networks have the same split, with the
`organizer` audience:

- The **services** already ask the organizer. `GroupUpgradesService.allows` resolves `branding` and
  `sponsors` against `groups.primary_organizer_id` with `audience: 'organizer'`; a network's sponsor strip
  and `api.access` (`ApiAccessService.decideForNetwork`) ask `networks.owner_user_id`, the founder.
- The **route gates** ask the caller. A co-organizer who edits the group's branding, a Network Admin who adds
  a sponsor, an analyst who exports the group's analytics: each is asked whether **their own** plans include
  the key, while the Primary Organizer or the founder is the one who bought it.

### Where the organizer-audience gates sit

Inventory of every `@Requires` whose key's audience includes `organizer` (2026-10-29):

| Subject                                                    | Routes | Keys                                                                                                                                                                              | Scoped permission on the route                     |
| ---------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| **A. `:groupId` / `:networkId` route parameter**           | 11     | `analytics.pro`, `branding`, `sponsors`, `group.dues`                                                                                                                             | yes, every one                                     |
| **B. No subject** (the caller's own act)                   | 8      | `groups.max`, `network.create`, `event.create.template`, the draft gate, `canva.design`, `event.ai_generate`                                                                      | none needed                                        |
| **C. A group or network named in the body**                | 3      | `POST /events` (the create gate), `POST /events/:eventId/copy`, `POST /me/event-templates/:templateId/apply`                                                                      | none; the service checks `permission.event.create` |
| **D. An `:eventId` that may belong to a group or network** | ~22    | `events.per_month`, `event.ai_generate`, `canva.design`, `event.cohosts`, `event.recurring`, `attendees.max`, `event.ticketing`, `event.create.fundraising`, the cost-share gates | none; the service checks the editor                |

Group A in full:

| Route                                                                                                                                                                       | Key           | Scoped permission                                          |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ---------------------------------------------------------- |
| `PATCH groups/:groupId/branding`                                                                                                                                            | branding      | `permission.group.edit` @ groupId                          |
| `POST groups/:groupId/sponsors` · `PUT groups/:groupId/sponsors/:sponsorId`                                                                                                 | sponsors      | `permission.group.edit` @ groupId                          |
| `GET groups/:groupId/analytics/export`                                                                                                                                      | analytics.pro | `permission.group.analytics` @ groupId                     |
| `PUT …/dues/manage/plan` · `DELETE …/dues/manage/plan` · `POST …/dues/manage/members/:duesId/waive` · `POST …/dues/manage/charges/:chargeId/refund` (all `groups/:groupId`) | group.dues    | `permission.group.dues` @ groupId (Primary Organizer only) |
| `POST networks/:networkId/sponsors` · `PUT networks/:networkId/sponsors/:sponsorId`                                                                                         | sponsors      | `permission.network.manage` @ networkId                    |
| `GET networks/:networkId/analytics/export`                                                                                                                                  | analytics.pro | `permission.group.analytics` @ networkId                   |

Group D's keys are also asked **in the services** with the caller's context (`EventCapabilities.assertAttributes`
for `event.online` / `event.hybrid` / `event.ticketing`, `assertEventKind`, `assertVenueBooking`,
`RsvpSettingsService` for `registration.forms`, the AI planner for `event.ai_generate`). Those are the same
question as the route gate and move with it.

## Product scope — needs the owner's OK, not the operator's

Marked because it changes **who can use what was bought**, not only how the gate is computed:

- **P1 (this task). A group's purchases reach its organizing team on the group's routes.** Today a
  Co-organizer editing the group's branding or sponsors, or anyone with `permission.group.analytics` exporting
  its analytics, needs `branding` / `sponsors` / `analytics.pro` on **their own** plan. With the holder, the
  **Primary Organizer's** plan answers for every member holding the route's scoped permission. The page
  already renders branding and sponsors from the Primary Organizer's plan (`GroupUpgradesService`), so this
  aligns the edit with the display, but it is still a change in what a co-organizer can do without paying.
- **P2 (this task). A network's purchases reach its Network Admins on the network's routes.** Network
  sponsors and the network analytics export answer from the **founder's** plan for every Network Admin.
- **P3 (TASK-217b, not built). An event team spends the group's allowance and features.** Whose
  `events.per_month` a co-organizer spends and whether event roles get the Primary Organizer's
  `event.online` / `event.ticketing`.

The rest (the guards, the resolver, the sweep, `/me/can`, the flag) is mechanism, the operator's to approve.
If the owner declines P1/P2, nothing here ships: the route gates stay the caller's, and the follow-up is to
make the **display** agree with the gate instead.

## Decision

### 1. This task: group A, the route-parameter subjects

The holder learns an audience: `planHolder?: { userId: string | null; audience: FeatureAudience }`.

- The business and organization guards (ADR-176) write `audience: 'business'`. No change in behaviour.
- **A group subject guard**, `@WithGroupContext()`, reads `groups.primary_organizer_id` for `:groupId` and
  writes `{ userId, audience: 'organizer' }`. A group whose organizer's account was erased is
  `{ userId: null }` and refuses at `plan`, as `GroupUpgradesService` already does.
- **A network subject guard**, `@WithNetworkContext()`, reads `networks.owner_user_id` (the founder, q917)
  for `:networkId` and writes `{ userId, audience: 'organizer' }`. An erased founder is `{ userId: null }`.
- Both are class-level, never refuse, read once, and leave the field absent when the store cannot answer.
  This is ADR-176's posture.
- **The resolver:** the holder applies to a key whose catalogue audience includes **the holder's
  audience**. Steps 4 and 6 then read `(holder.userId, holder.audience)`. A key outside that audience keeps
  the caller. Steps 1–3 and 5 stay the caller's, and `RequiresGuard` runs the scoped `RolesGuard` check
  first whenever the holder applies, exactly as ADR-176 built it.
- **Behind a flag of its own, `organizer_plan_holder`, default off.** It is separate from
  `business_plan_holder` so the two roll out and roll back independently.
- **The sweep** (`plan-holder-sweep.e2e.test.ts`) gains `:groupId` and `:networkId`. Every organizer-audience
  route about a group or network carries its subject guard and a scoped permission on that parameter.
- **`GET /me/can` takes `groupId` or `networkId`**, as it takes `businessId`. A key is honoured only for a
  caller holding, at that subject, the permission the key's group or network routes require. The table is
  `ORGANIZER_KEY_PERMISSIONS`, and the sweep holds it equal to the router. The organizer dashboard
  (`/g/:groupId`, `/n/:networkId`) nests a `CanProvider` for the subject.

`group.dues` changes nothing in practice: only the Primary Organizer holds `permission.group.dues`, so the
caller already is the holder. It is still covered, so the sweep has no exceptions.

### 2. Not this task: groups C and D (events)

An event inside a group is the subject for 25 routes. The holder there would be the event's group's (or
network's) organizer. This raises product questions that are the owner's, not a refactor:

- **Whose `events.per_month` a co-organizer spends.** Today it is their own. With a holder it is the Primary
  Organizer's, and one busy co-organizer could exhaust the group's month.
- **Whose `event.online` / `event.ticketing` an Event Organizer gets.** Today it is their own plan. A holder
  would give every event-role member of a group the Primary Organizer's purchases, which is what a group plan
  is for, but it is a pricing decision.
- **Body and event subjects need a guard that reads the body or the event row** before `RequiresGuard`, and
  none of these routes has a scoped `@RequiresPermission`. The editor check is in the service. Adopting the
  holder there means adding the scoped permission to each route first, because the holder must never reach
  a route that does not check the caller.

Proposed as **TASK-217b**, design only, after the owner answers the pricing questions (open question 2).

### 3. What does not change

- `users.user_type` is never promoted. `groups.max`, `network.create` and the other group B keys stay the
  caller's: they are the caller's own act.
- The matrix cache key, quota keys, and the "an entry records its audience" rule are unchanged (ADR-176 §4).
- No migration.

### 4. Rollout and backward compatibility

The same argument as ADR-176 §5:

- With the flag off, N and N-1 answer identically.
- With it on, the difference only runs toward the answer the services already give.
- Cache entries carry their audience, and the flag row is ignored by N-1.
- `helm rollback` restores the caller-based gate.

### 5. Tests (the implementing PR's acceptance)

- **Unit:**
  - the resolver, with a holder audience of `organizer` against `branding` (business + organizer), `sponsors`
    (organizer) and `gift.send` (consumer);
  - a `business` holder against an organizer-only key (keeps the caller);
  - flag off, and a null holder;
  - both guards: one read, unknown → null, store error → absent, second attachment;
  - `/me/can?groupId=` and `?networkId=`: a member honoured; a stranger and a member of another group get
    their own answer.
- **App boot:** the sweep, extended.
- **e2e (business, organizer console):**
  - a Co-organizer with no plan of their own saves the group's branding on the Primary Organizer's plan;
  - a Network Admin adds a network sponsor on the founder's plan;
  - a signed-in stranger gets `RolesGuard`'s 403;
  - with the flag off, the old `plan` refusal returns.
  - No `user_type` promotion. The group and network specs' own organizer fixtures stay as they are.

## Consequences

- The organizer console's gates agree with what the services render (the sponsor strip, the branding).
- A group's purchase reaches its whole organizing team on the group's routes, not only the person who paid.
- 11 routes gain a subject guard; each gated request does one primary-key read.

## Open questions (for the prod operator)

**Answered at acceptance (TASK-217 built the recommendations):** 0 = P1 and P2 approved; 1 = a flag of its own,
`organizer_plan_holder`; 2 = TASK-217b is **not** filed yet, it waits for the owner's pricing answers; 3 = no, a
group route's holder is the group's; 4 = `api.access` stays the service's.

0. **Product scope P1 and P2 are the owner's call** (above). The operator's approval covers the mechanism only.
1. **One flag or two.** Recommended: `organizer_plan_holder`, separate from `business_plan_holder`.
2. **Events (groups C and D).** File TASK-217b now as design only, or wait until the owner answers whose
   `events.per_month` and `event.online` / `event.ticketing` a group's event team uses?
3. **A network's group.** A group inside an approved network is still its Primary Organizer's for group
   routes. Should a Network Admin acting on a member group (they reach it through the scope parents) get the
   founder's plans instead? Recommended: no. The route's subject is the group, so its holder is the group's.
4. **`api.access` for networks** stays the service's (`decideForNetwork`, founder). It has no `@Requires`, as
   in ADR-176 open question 2.
