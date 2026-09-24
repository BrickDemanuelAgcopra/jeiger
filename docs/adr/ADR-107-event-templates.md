# ADR-107 — A template is not an event; and a version counter is only enough when something else keeps the bodies

- **Status:** Accepted
- **Date:** 2026-09-24
- **Task:** P87b · TASK-087b
- **Refs:** PRD `EVT-10` ("Pro templates"), `EVT-1`, `EVT-3`, `AUTH-6` · PDD §4
  `event`, §5.2 `events`, §6, §21 · feature map §11 row 13 ("Event templates
  (Pro) — Create/apply — Template versioning, availability"), §27 row 2, §40
  (Events ▸ Templates) · ADR-051 (the event aggregate) · ADR-034 (`ai_prompts`
  versioning) · PRD §12 questions 543, 664–667 ·
  `apps/api/src/modules/event/templates/`,
  `packages/contracts/src/event-templates.ts`,
  `apps/api/src/migrations/1789007400000-CreateEventTemplates.ts`

## Context

`EVT-10` names three features and P87 was split five ways; this is the second.
Feature map §11 row 13 gives the whole specification in eleven words —
`| Event templates (Pro) | — | Create/apply | Template versioning, availability
| M |` — and §27 row 2 adds "Pro event templates" beside a registration form
builder that is `NET-1`'s (TASK-100). PDD says nothing about them at all.

What existed was a **catalogue entry and nothing else**: `template` is in
`EVENT_TYPES`, `EVENT_TYPE_RULES` pairs it with `event.create.template` and the
`event_templates` flag, `events_type_check` admitted it and `event_type_rules`
had a seeded row. There was no table, entity, service, route or DTO anywhere.

So the work was mostly deciding what **not** to invent, and one thing the
catalogue had quietly got wrong.

## Decision

### 1. A template is not an event, and the database now says so

The catalogue made `template` look like a kind of `events` row. It is not. A
blueprint has no date, no participants, no publication status and no place in
anybody's calendar — and leaving `events.type` able to hold it was not harmless:
`eventTypeTakesRsvps` admits every kind but `date` and `meetup`, so a `template`
row would have been **an event that takes RSVPs, has a capacity, has a waitlist
and can be checked into at a door, and has no start**. Nothing would have caught
it, because nothing could create one.

`CREATABLE_EVENT_TYPES` is `EVENT_TYPES` without `template`, and it is now three
things at once: the CHECK on `event_templates.produces_type`, the re-created
`events_type_check`, and the list `RSVP_EVENT_TYPES` is derived from.

Re-creating `events_type_check` needs a migration of its own rather than a
catalogue edit, and that is P75's rule in the narrowing direction: a CHECK is
written once from whatever the catalogue held that day, and every test database
is fresh, so changing the catalogue alone would give a new database the narrow
rule and every older one the wide. `check-catalogues.test.ts` watches the plain
`col IN (${list(X)})` form, so both constraints are written that way and
`CREATABLE_EVENT_TYPES` is in the snapshot.

**`template` stays in `EVENT_TYPES`.** It is where `event.create.template` and
the `event_templates` flag are paired, which is what `/admin/events/rules`
reads and what an auditor with `psql` reads out of `event_type_rules`. It is a
capability name, and the two catalogues now say which is which.

### 2. The content is exactly what `POST /events/:id/copy` carries

`EventService.copy`'s own summary — _"Kind, format, place, themes and hosts are
copied; participants and the date are not"_ — is already this repository's
answer to "what carries over from one event to the next", decided at P43 and
unchanged since. A template is that answer, saved and named, so
`EventTemplateContentSchema` is that field set and nothing else. Nothing was
invented; nothing about what a blueprint may hold is a new decision.

Two deliberate differences from `copy`:

- **the kind is not in the content**, because the apply route has to resolve
  `event.create.<kind>` before it parses anything. It is
  `event_templates.produces_type`, a column with its own CHECK;
- **the group is not in the content**. `copy` reads a live event, so its
  `group_id` names a group that exists. A blueprint saved in March and applied
  in September would carry a group the organizer may have left, or that may have
  been removed. The group is chosen at the apply.

The body carries **no `online_url`, `online_password` or `online_instructions`**,
for the reason `copy` leaves them behind: a meeting link is per-occurrence and is
shown per viewer by `EventOnlineAccess`, so a blueprint is the wrong place to
keep one.

`eventTemplateEventFields` is the one place the content becomes create-event
input, and its job is to **drop every null** rather than pass it through:
`CreateEventInput` spells an absent field `?:` and `create` branches on
`!== undefined` to decide whether to verify a venue at all, so a `null` that
survived would ask it to look up a venue that is not there. The result is
spread straight into `EventService.create`, whose parameter is
`CreateEventInput` — so a field a template could hold and `create` would refuse
is a compile error rather than a 400 somebody meets.

### 3. Versioning is a table, because nothing else here keeps the bodies

`notification_templates` carries a `version` **counter** and no history, and its
entity states the argument plainly: `CFG-2` already writes an immutable
`admin_audit` row carrying `before` and `after` for every administrator's edit,
and _"a second table would be a copy of it that can disagree with it"_. That is
right, and it does not reach here.

An event template is edited by the **organizer**. That writes no audit row and
should not — `admin_audit` is for administrators acting on the platform, not for
somebody tidying their own quiz-night blueprint. So a counter alone would name
versions nobody could read, anywhere, ever. `ai_prompts` is the precedent that
applies, and for the same reason it gives: an edit is a new version, and the old
one stays readable.

- `event_templates` holds the identity and **`version`, the current one**;
- `event_template_versions` holds every saved body, `UNIQUE (template_id,
version)`, `CHECK (version >= 1)`, never rewritten;
- `event_template_applications` records which version produced which event.

`version` is a **sequence on the parent bumped under the lock every writer
already takes** (P58), not a count of children — counting is derivable and
therefore raceable, and two browser tabs saving at once must get 2 and 3. The
bump is an `UPDATE … RETURNING` **wrapped in a CTE**, because through
`manager.query` the bare form hands back `[rows, affected]` (P50's rule, which
P86b then broke inside its own ADR).

A write that changes **only the name** still writes the next version, carrying
the current body forward: a version is the identity of a saved state of the
blueprint, and a rename is a different saved state. A write that changes
**nothing** is refused rather than writing an identical body.

### 4. Applying asks twice

`POST /me/event-templates/:id/apply` carries `@Requires('event.create.template')`
— the capability §29 sells as "Pro templates", and through the
`event_templates` flag's `gates` the flag as well. That is _"may I use
blueprints"_ and not _"may I run a fundraiser"_, so the kind the blueprint
produces is asked a **second** time, service-side, with the pipeline's own
reason (`EventCapabilities.assertEventKind`). A template must not be a way round
the gate on the kind it produces; it is the rule this module already applies to a
format and a price, one key further out.

Both questions are asked **before** anything is locked (P60), and the `create`
that follows re-applies every substantive rule itself — the venue is verified,
the themes are live products, the topics are within the cap, the group is
approved and published-to, the text is inside the configured limits. **A
template is a set of saved answers, never a set of saved permissions**: a venue
that stopped being bookable in March refuses in September, at the act.

Applying produces a **draft**. `events.per_month` is spent on publish, which is
where it has always been spent; a blueprint does not buy an event.

### 5. No new feature key, and no new flag

§29's matrix names no separate "may author a template" tier, so authoring and
applying share the one existing key — q543's seventh sighting in the other
direction: here a key _does_ exist and _is_ what §11 means by "Pro", so
inventing a second would be the mistake. `event_templates` already gates it, so
nothing in the controller calls `FlagsService`: P82b's "ask the flag in the
service" rule is for a flag whose `gates` list is **empty** and which therefore
has nobody to ask it.

`event.max_templates` (brand scope, 50) bounds how many blueprints one account
**keeps**, counted inside the transaction that inserts so two creates at the
ceiling cannot both pass. It bounds nothing about applying.

### 6. `/me/event-templates`, and only two routes are gated

`/events/templates` would have been a literal beside `GET /events/:eventId`,
which only wins by declaration order — an arrangement this module has already had
to make twice, and which P82b found two _controllers_ silently fighting over. A
template is one person's, so it lives under `/me`, the arrangement P87a made for
`/me/ads/promotions`.

`POST` and `…/apply` are gated; `GET`, `PUT` and `DELETE` are not, and are
waived `universal`. Fixing a typo in something you already made is not sold
separately, and a plan that could withhold it would leave a lapsed organizer
unable to tidy up — the argument this module already makes for editing,
cancelling and deleting an event. Every refusal to reach somebody else's
template is a **404**, `EventAccess`' posture.

### 7. The provenance row never fails the apply

`event_template_applications` is written after `create` commits, in its own
transaction, and a failure is swallowed and logged. The event is the substantive
thing; a missing application row costs a figure on a console. It is P12's rule
for `user_audit_trail` — a record of something that has already happened must
not be able to undo it — and the `UNIQUE (event_id)` means a retry is harmless.

No column was added to `events`. A template is a blueprint, not a parent: the
event it produces is an ordinary event, and no reader of `events` needs to know
where its fields came from. It also keeps a table **twelve** integration suites
hand-list unchanged, which is q658 avoided rather than repeated.

### 8. §40's Events ▸ Templates is read-only, and is not an Events list

Its five siblings are the same list under different filters (P55). This one is
not: a blueprint has no date, no status and no participants, and putting it
through `EventScreen` would have meant a column of dashes and a filter matching
nothing.

"Template versioning" is the table and the row's own page, which is where the
bodies are. "Availability" is a flag, an entitlement and a config row, each
edited on the console that owns it — so the API resolves all three and the
console **explains** them (P54). Creating, editing and applying a blueprint are
the organizer's decisions; a console that made them from here would be writing
in somebody else's account.

"Used" counts events made from a template **that still exist**, and a template
nobody has applied shows a dash rather than a `0` beside rows with real counts
(P85e).

### 9. Erasure deletes a blueprint outright

A template is wholly one person's — unlike an event, nobody else is on it — so
there is nothing to release and nobody to strand. `event_template_versions` and
`event_template_applications` go with it by `ON DELETE CASCADE`; the **events**
it produced do not, because they are ordinary events and the module's existing
contributor already decides what happens to those.

## Consequences

- A `template` row can no longer exist in `events`, in any database, and
  `eventTypeTakesRsvps` no longer answers `true` for something that cannot be.
- An organizer's blueprint has a readable history that no `admin_audit` row
  carries, which is what makes "Template versioning" mean anything.
- Applying a template cannot be used to create a kind the caller may not create,
  and the refusal is the pipeline's own, so a client renders one upgrade prompt
  whichever door refused.
- On a fresh deployment nobody can author one: the `event_templates` flag ships
  off and `entitlements` ships empty, so `event.create.template` denies with
  reason `plan` until an administrator decides otherwise. That is the reversible
  direction.
- **A page's bodies are one query, and it is not the obvious one.**
  `EventTemplateStore.currentVersionsOf` joins against `unnest($1::uuid[],
$2::int[])` rather than writing `WHERE (template_id, version) IN (:...pairs)`:
  TypeORM expands an array of arrays into an anonymous composite type, and
  node-postgres answers `input of anonymous composite types is not
implemented`. Nothing but a real PostgreSQL says so — the targeted
  integration run was green before the method existed, and the **full**
  `test:integration` is what caught it, which is P57's rule earning its keep on
  an optimisation rather than on a feature.
- **No consumer or organizer surface exists yet.** The API and §40's console are
  here; §11's Business/Organizer column ("Create/apply") has no screen, which is
  recorded as PRD §12 q664 — building the first caller is what finds out whether
  an API works, and five consecutive prompts have found a defect no gate could.
