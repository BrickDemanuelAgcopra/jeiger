# `profile` module

**PRD areas:** `PROF-*`, `AUTH-5` · **Implemented by:** P11 · TASK-011 (Date Mode), P16 · TASK-016 (the field catalogue), P18 · TASK-018 (the profile proper) · **Source of truth:** PDD §4, §5.2 `profiles`, `profile_fields` · **Decisions:** [ADR-018](../../../../../docs/adr/ADR-018-phone-oidc-and-modes.md), [ADR-023](../../../../../docs/adr/ADR-023-taxonomy-and-catalogs.md)

Unified profile, dating extension, field catalog, media library, privacy,
completion %, badges.

## Status: two slices — Date Mode, and the field catalogue

P11 opened this module with `AUTH-5` alone — the `profiles.dating_enabled`
toggle, the `AUTH-2` precondition on it, and the hook it registers into the
PDD §6 `can()` pipeline. **P16 added `PROF-3`'s field catalogue**, `profile_fields`.
**P18 · TASK-018 owns everything else** and extends this module and this table
with display name, bio, `profile_field_values`, media, privacy and
completion %.

The catalogue is here rather than in `modules/taxonomy` because PDD §4 gives the
`profile` row "field catalog" in words, and because P18's `profile_field_values`
validates against it — a table two modules read is the thing the module rule
exists to prevent.

It arrived here rather than in `identity` for one reason: PDD §5.2 puts
`dating_enabled` on `profiles`, and a table two modules write is exactly what
CLAUDE.md's module rule forbids. Putting the toggle in `identity` would have made
`profiles` that table the moment P18 landed.

## What is here

```
entities/profile.entity.ts        `profiles`, with P11's columns only
entities/profile-field.entity.ts  `profile_fields`, PROF-3's catalogue (P16)
dating-mode.service.ts            the toggle, the precondition, the off-effects
me-dating-mode.controller.ts      GET/PUT /me/mode/dating
mode/dating-mode.hook.ts          the capabilities Date Mode gates, and the registration
fields/profile-field.service.ts   the catalogue, and `forCountry()` (P16)
fields/profile-fields.controller.ts       GET /profile-fields — what a form renders from
fields/admin-profile-fields.controller.ts /admin/profile-fields — read and edit, never create
seed/profile-field-defaults.ts    the thirty rows feature map §2 names
```

## Six rules

**The precondition is read from the principal, never from `users`.**
`Principal.phoneVerified` is what `JwtAuthGuard` already established from the row
it already loaded. Reading `users` from here would be the boundary violation
CLAUDE.md names outright; re-asking identity for it would be a second query for a
fact the request is already carrying.

**Turning the mode off is never blocked.** The precondition guards _enabling_
only. A user whose number stopped being verified — a support action, an erasure —
must still be able to leave, and a toggle that can be entered but not left is not
a toggle.

**The profile row is created lazily**, on the first write, with
`INSERT … ON CONFLICT DO NOTHING`. Registration does not create one, because that
would mean `identity` writing this table. Two concurrent first toggles both
insert; the primary key on `user_id` decides.

**The change is announced, not enacted.** `user.mode_changed` goes on the bus;
candidate generation (P65), match timers (P67) and the search indexer (P21) react
to it. A toggle that called each of them would grow a dependency every time the
product added an effect — and the effects are precisely what
`dating.mode_off_effects` says can change without a deploy.

**The field catalogue is edited, never created through.** `key` and `type` fix
what a stored `profile_field_values.value_json` _means_, so there is no
`POST /admin/profile-fields` and no `DELETE`: adding a field is a
`PROFILE_FIELDS` entry and a review, exactly as adding a config key or a
notification template is, and `status: 'disabled'` is how a field stops being
offered without orphaning the answers already given.

**A field the caller's region hides is omitted, not flagged.** The country comes
from `request.geo` — never a query parameter, because a caller who could name
their own could ask for the field set of a jurisdiction that offers more. Both
unknowns fail closed and they fail closed _differently_:
`resolveProfileFieldForCountry` hides an allow-listed field from a caller with
no country, and still _requires_ a `requiredIn` field of one. The reasoning is
in that function and in ADR-023 §7.

## Why `/me/mode/dating` carries no `@Requires()`

It is the one mutation that cannot. `@Requires('dating.*')` runs the `mode` step,
which asks whether Date Mode is on — so gating the toggle on the mode it sets
would make the mode impossible to turn on. `FEATURE_KEYS` has no key for "may
change your own settings" either, and inventing one would be inventing a
requirement. The gate this route _does_ apply is `AUTH-2`'s verified phone, which
is the rule the documents actually state.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder: `profile.module.ts`, controllers, services, DTOs, entities, repositories.
- Other modules reach this one through an exported **service interface** or a **domain event** on Redis
  Streams. They never import this module's repository and never read its tables.
- Every mutating endpoint carries `@Requires('<feature.key>')` (PDD §6) and emits a domain event —
  with the one documented exception above.
- Product rules belong in the `config` table (PDD §21), never as constants here.
