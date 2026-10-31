- [x] TASK-217 · 2026-10-31 · PLAN-2 · PRD §12 q868, q917 · ADR-177 · `apps/api/src/modules/entitlement/can/{entitlement-context.ts, entitlement-resolver.service.ts, me-can.controller.ts, organizer-subject.ts (new), dto/can.dto.ts}`, `apps/api/src/modules/group/{organizer-context.guard.ts (new), organizer-subjects.provider.ts (new), group.module.ts, sponsors/group-branding.controller.ts, networks/network-sponsors.controller.ts}`, `apps/api/src/modules/analytics/analytics.controller.ts`, `apps/api/src/modules/rsvp/dues.controller.ts`, `apps/api/src/modules/business/{category-context.guard.ts, organizations/organization-context.guard.ts}`, `packages/contracts/src/{flag-keys.ts, entitlement.ts, entitlement-client.ts}`, `apps/business/src/{lib/server/can.ts, components/can/can-provider.tsx, app/api/v1/me/can/route.ts, app/(dashboard)/g/[groupId]/{layout.tsx, dues/page.tsx}, app/(dashboard)/n/[networkId]/{layout.tsx, sponsors/page.tsx}}`, `apps/business/e2e/organizer-plan-holder.spec.ts (new)`, `infra/release/phase{4,5}-flags.sh`, tests, `apps/api/test/contract/openapi-surface.json`, `docs/adr/ADR-177…`, `docs/adr/README.md`, `docs/JEIGER_PDD.md` §6, `.claude/rules/api-commerce-ads.md` · **Group and network route gates resolve from the organizer who holds the plan.** Verification: format, lint and typecheck locally; unit, app boots (the route sweep) and Playwright in the PR's CI run.

  - **Design:** ADR-177, proposed 2026-10-29 (5fc464f3; product scope marked 9f2783b8). The inventory found 11 `:groupId`/`:networkId` routes, not the 4 the task named, plus 25 event-scoped ones. Accepted by the prod operator 2026-10-31 ("build it now") with the recommendations: a flag of its own; a group route's holder is the group's; `api.access` stays the service's; TASK-217b (events) not filed until the owner answers the pricing questions.
  - **What was built:**
    - `PlanHolder` carries an `audience`. The business and organization guards and `/me/can?businessId=` write `business`, so behaviour there is unchanged.
    - The resolver reads the holder only for a key whose catalogue audience includes the holder's, and only with that audience's switch on (`PLAN_HOLDER_FLAGS`: `business_plan_holder`, `organizer_plan_holder`). An organizer holder never answers a business-only key, and a business holder never answers an organizer-only one.
    - `@WithGroupContext()` (Primary Organizer) and `@WithNetworkContext()` (founder) read the `ORGANIZER_SUBJECTS` port, which the `@Global()` `GroupModule` provides and exports. They are on the 5 controllers carrying the 11 routes: group branding and sponsors, network sponsors, group and network analytics, group dues manage.
    - `GET /me/can` takes `groupId` or `networkId` (`GROUP_KEY_PERMISSIONS`, `NETWORK_KEY_PERMISSIONS`). Naming two subjects is a 400, both in the controller and in the contracts schema.
    - The SDK takes `groupId` / `networkId`, and the BFF forwards them. `/g/:groupId` and `/n/:networkId` nest a `CanProvider`. The dues page asks `canForGroup` and the network sponsors page asks `canForNetwork`.
    - `organizer_plan_holder` is in the flag catalogue (`gates: []`, seeded off), in phase4 EARLIER and in phase5 HELD.
  - **Tests:**
    - Unit: `plan-holder.test.ts` covers the organizer holder:
      - `sponsors` (organizer) and `branding` (both audiences) read the holder; `gift.send` and `reservations` keep the caller;
      - a null holder is refused at `plan`;
      - each switch is independent, and an unreadable switch keeps the caller;
      - step 5 reads the caller's roles.
    - Unit, the rest:
      - `organizer-context.guard.test.ts` (new): one read; unknown subject or no organizer → null; store failure → absent; attached twice reads once; the holder never comes from the query or the body.
      - `me-can.controller.test.ts`: group and network members are honoured; a stranger and a member of another group get their own answer; another key's permission is not honoured; unknown → ownerless; store failure → the caller; two subjects → 400; the DTO.
      - Contracts `entitlement(-client).test.ts` and `flag-keys.test.ts`; business `me-can-route.test.ts`.
    - App boot: `plan-holder-sweep.e2e.test.ts` now covers four subjects, each with its audience, and picks a route's subject by its first subject parameter. It requires ≥ 11 organizer routes, the subject guard and a scoped permission on each, and both new tables equal to what the router declares.
    - Playwright (business): `organizer-plan-holder.spec.ts`.
      - A consumer Co-organizer passes the group's branding gate, and a Network Admin passes the network's sponsors gate, on the holder's Starter cells.
      - A stranger gets `RolesGuard`'s 403 with no reason.
      - `/me/can?groupId=` / `?networkId=` answer the members.
      - With the flag off, the Co-organizer and the Network Admin get `plan`, and the Primary Organizer still passes.
  - **Rollout:** ships off. Turning it on is its own prod DRAFT block, after the release carrying it (the one after v0.7.12). Off = the previous behaviour. No migration; `helm rollback` restores the caller-based gate.
  - **Verification:** locally only format, lint and typecheck (owner ruling 2026-10-25). Unit, app boots and Playwright: the PR's CI run.

Part: Part I
