# ADR-141 — Enterprise organizations: the business ladder at a parent scope, and an import engine that writes through the listing services

- **Status:** Accepted
- **Date:** 2026-10-01
- **Task:** P101a · TASK-101a
- **Refs:** PRD `ADS-3` · feature map §27 row 1, §26 row 4, §38 (business ladder), §40 Enterprise & Networks ·
  PDD §4 (`business`), §5.2, §6, §21 · ADR-020 (RBAC), ADR-135 (scope parents) · PRD §12 q955–q963

## Context

Feature map §27 row 1 reads: "Organization / brand account, multiple businesses, location grouping, bulk
updates (profile, hours, photos, CTAs, highlights), brand & location ads, user/location permissions,
multi-location analytics & surveys, lead routing, CRM/API, data feeds". Its Super Admin column is
"Parent-child hierarchy, import engine, aggregation, routing engine, feed manager". §26 row 4 adds the
enterprise ad suite. TASK-101 carried all of it, plus a central dashboard and two consoles. That is the
P97–P100 overflow, so the line was split six ways:

| Part | Scope                                                                                                                |
| ---- | -------------------------------------------------------------------------------------------------------------------- |
| 101a | API core: organizations, locations, location groups, location permissions, the import engine, `/admin/organizations` |
| 101b | lead routing, data feeds, multi-location analytics and surveys                                                       |
| 101c | enterprise ads                                                                                                       |
| 101d | offline attribution                                                                                                  |
| 101e | the dashboard (split: 101h routing/feeds/analytics/surveys, 101i advertising, q1000)                                 |
| 101f | the consoles                                                                                                         |

Four things were already in place and unreachable:

- the `enterprise` plan ("Multi-location brands, bulk tools and enterprise ads");
- `permission.enterprise.read` and `permission.enterprise.manage`;
- the `enterprise_account_manager` role;
- ADR-135's `RbacScopeParentRegistry`. Its consequences section says "a business hierarchy (TASK-101) could
  register one more contributor rather than inventing a second mechanism".

`businesses` has no parent column. A team member is a `user_roles` row. Its `location_ids` column has been
stored and never enforced since P13. `apps/api` has no CSV parser.

## Decision

### 1. "User/location permissions" are §38's business ladder granted at an organization or a location group

`PARENT_ROLE_SCOPES` gains `business`. A business-ladder grant has always named a listing. It may now name
two other scopes:

- **an organization**: the grant reaches every active location;
- **a location group**: the grant reaches that group's locations.

`OrganizationScopeParents` registers `parentsOf(businessId)`. It answers with the listing's organization and
the groups that hold it. It answers only while the listing is an **active** location and the organization
is **active**. Without the scope-parent hook, `RbacService.can` would never find these grants.

The ladder carries over unchanged:

- its roles, from Owner to Billing Only;
- its module narrowing (`modules`);
- every route that asks `permission.business.edit` (or any other business verb) at a listing. None was
  edited.

A suspension, a close, a removal or a group edit takes the reach away on the next request. No grant is
touched (the ADR-135 §2 shape). Deleting a group revokes the grants made at it, so no row outlives its
scope.

What it costs and what it does not:

- **The cost.** `grantsReachingChildren` now selects business grants too. An account with a business role
  whose exact check fails at a scope pays one indexed parent query. A grant at listing A never reaches
  listing B: the parent ids are organizations and groups, never listings.
- **`/me/businesses` is unchanged.** It already skips scope ids that are not listings. The listings an
  organization grant reaches are found through `GET /me/organizations` (q962).

Two alternatives were rejected:

- **A fifth role scope (`organization`) with its own roles.** It would mean a second ladder to keep in step
  with §38, a `roles_scope_check` migration, and new counts. Nothing in §27 asks for roles §38 does not
  already name.
- **Enforcing `user_roles.location_ids`.** It is a per-grant list that every join and every leave would have
  to rewrite. That is the copy-the-grant design ADR-135 §1 refused.

### 2. An organization and its locations

`business_organizations` is created `active` (q955). §27 names a hierarchy, not an approval queue. The plan
cell (`enterprise.organizations`) and the flag (`enterprise_organizations`, seeded off) decide who may found
one. An administrator suspends and reinstates (`permission.enterprise.manage`, audited). The owners close
it, which lets every location go.

A listing joins with **both sides' consent** (q956). The caller needs `permission.team.manage` at the
organization (the route) and at the listing (the service). Joining hands the organization's team every verb
its roles carry at the listing, so only someone who could already give away that listing's team may say
yes. There is no invitation flow. A listing's team may leave on its own (`POST
/businesses/:id/organization/leave`).

Integrity rules:

- `organization_locations` keeps one row per membership, with its history.
- A partial unique index enforces that a listing is **active in one organization** (q957). A second index
  makes a `store_code` (the "store number" the import engine finds a location by) unique per organization,
  case-blind.
- A group membership whose location ended is ignored at read time and deleted when the location ends, so a
  later return starts clean.

### 3. The import engine: a dry run, then an apply through the listing services

Bulk updates are two acts:

1. **Validate.** `POST …/imports`, under `@Requires('enterprise.bulk')` and `permission.business.edit` at the
   organization, writes nothing to any listing. It runs two halves:
   - **The pure half** is `parseOrganizationImport` in contracts. It parses RFC 4180 CSV
     (`parseCsv`, property-tested against `toCsv`). It checks the header against the closed column
     catalogue: an unknown column refuses the whole file. It checks every cell against the schema its
     service applies, the both-or-neither pairs and the row cap (`enterprise.import_max_rows`).
   - **The server's half** asks, per row:
     - Is the location an **active** location of this organization?
     - May the importer edit **that listing**? This is `RbacService.can`, so a location-group manager's
       file is refused at the other locations, and a narrowed grant is refused too.
     - Does the importer's `can()` allow `highlights` / `branding` for that listing's categories? That is
       the question the single routes' `@Requires` asks.
   - Every refusal is stored by record and column. The rows that pass are stored to be applied.
2. **Apply.** `POST …/imports/:id/apply` (the same gates) runs under the import's row lock, so it applies
   once. It re-checks each row and writes **through the listing's own services**:
   - `BusinessService.update`;
   - `HoursService.setWeeklyHours` and `putSpecialHours`;
   - `BusinessService.setHighlights`;
   - `PageBrandingService.set`.

   It writes one section at a time. Every rule a dashboard edit obeys still holds: lengths and the highlight
   vocabulary from configuration, the audit row, `business.updated` for the indexer. A section the service
   refuses is recorded in its words, and the rest carry on. An empty cell leaves a field as it is (q959).

Three fixed choices:

- **Photos are not a column** (q960). A photo enters through `MED-*`'s upload pipeline, and a URL column
  would make the server fetch what a spreadsheet names.
- **Apply runs in the request** (q958), bounded by the row cap. Each listing write commits on its own, so a
  crash part-way leaves the import `validated`. Applying it again rewrites the same values: every section is
  a set, not an increment.
- **The CSV travels as a JSON string.** Its size bound (`ORGANIZATION_IMPORT_MAX_CHARS`, 200,000) is a
  constant under the 256 kB body limit, the way a throttle bucket is a security bound rather than a product
  rule.

## Consequences

- **An organization grant at Owner reaches billing at every location** (q961). It is §38's Owner, and the
  listing's own team agreed when it joined. A brand that wants less grants Administrator.
- **A listing's team routes answer only for a listing.** A business role at an organization id holds
  `permission.team.manage` there through the exact match, so `/businesses/:id/team` named with an
  organization's or a group's id would have granted and revoked around the organization's own rules (its
  last Owner, its groups). `BusinessTeamController` now answers 404 for an id that is not a listing.
- **Organization reads are 404 to strangers.** Anybody holding a grant at the organization or one of its
  groups may read it, its locations and its groups. Editing asks `.business.edit` at the organization, and
  running its structure asks `.team.manage`.
- **Imports are organization-level.** A location-group manager may not start one (the route asks
  `.business.edit` **at the organization**), although the engine would refuse their file row by row anyway
  (q963).
- **Deferred:** TASK-101b–f, as split above.

## References

- Implementation:
  - `packages/contracts/src/organizations.ts`;
  - `packages/contracts/src/rbac.ts` (`PARENT_ROLE_SCOPES`);
  - `apps/api/src/modules/business/organizations/`;
  - `apps/api/src/migrations/1789009900000-CreateEnterpriseOrganizations.ts`.
- Tests:
  - `apps/api/test/modules/business/organization-import.test.ts` (the acceptance);
  - `organization-reach.test.ts`;
  - `organization.service.test.ts`;
  - `apps/api/test/integration/organizations.integration.test.ts`;
  - `packages/contracts/test/organizations.test.ts`.
