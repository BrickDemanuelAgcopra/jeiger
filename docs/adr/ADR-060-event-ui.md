# ADR-060 — The event UI is a server-backed draft form: create first, then sections that save themselves, schemes and limits read from the API, row errors placed by party, and navigation made by the action

- **Status:** Accepted
- **Date:** 2026-09-15
- **Task:** P52 · TASK-052
- **Refs:** PRD `EVT-1`..`EVT-9`, `CS-1`, `CS-2`, `CS-3`, `CS-7`, `HOME-4`, `BIZ-5` · PRD §7.1 steps 1–4, §7.2 steps 1–2 ·
  feature map §11, §12 · PDD §6, §7 step 5, §8.1, §8.3 · ADR-051 (events), ADR-052 (venues), ADR-053 (cost share),
  ADR-054 (invitations), ADR-057 (recurrence, online, calendar), ADR-058 (content) · PRD §12 questions 305–311

## Context

P43–P50 built the event engine, cost share, invitations, RSVP, recurrence, online access, calendar and community
content, and `apps/web` still had P29's placeholder at `/events/new`. The form P52 builds has three properties that
decide its shape:

1. **The scheme list is per event.** `GET /events/:eventId/cost-share/schemes` is already filtered by the
   administrator's catalogue and by `can()` (the RPS Challenge only for `rps.challenge`). TASK-055's acceptance —
   "scheme edit changes what `/events/new` offers" — rules out rendering `COST_SHARE_SCHEME_DEFAULTS`.
2. **The table is over participant rows.** `PUT …/cost-share` apportions over the event's parties, so participants
   exist before terms do, and a refusal names a `party` (PDD §8.3's structured errors).
3. **The limits are configuration.** Topics, Theme products, participants and text lengths are `config` rows, and no
   response carried them.

## Decision

### 1. Two steps, and sections that save themselves

`/events/new` takes the kind and a title and creates the draft event — converting a product-card draft with
`draftId`, which is what makes the product its Theme (`HOME-4`), or preselecting a listing (`BIZ-5`). The rest of the
form is `/events/:eventId/edit`: Details, Venue, Theme, Participants, Cost sharing, Send. Each section is its own
Server Action over its own route, so a refusal lands beside its cause and a saved section stays saved. Once
`state !== 'Draft'` the venue, Theme, participants and cost inputs are read-only and Send is gone (PDD §8.1).

### 2. What the form shows comes from the API

- **Kinds** — `gateAll(['event.create.meetup', 'event.create.date'])`: allowed is a choice, `upgrade` a note, else
  nothing.
- **Online, hybrid, repeating, AI description** — drawn only where their key allows; all ship behind flags seeded off.
  A cost-share kind is never offered repeating (the API refuses it).
- **Schemes** — the per-event list, verbatim.
- **Limits** — `GET /events/form-rules`, a narrow read on the owning module (the P51 pattern), and
  `CostShareView.pctSteps` for the steps.

### 3. The cost-share section

`schemeInputs()` is the one rule for what a scheme shows: the RPS Challenge hides the estimate, the override and the
table (`CS-2`); every other scheme shows the estimate with an editable total and the table; only CUSTOM takes
percentages. The action sends only what the scheme takes. A 400's `details.errors` become field errors at
`shares.<party>` (a row) or the error's own field (the table), and the form renders each **inside its row**, tied to
the input with `aria-describedby`. Before the round trip `previewCustomShareErrors` marks rows as the engine will; the
wording is shared (`notInStepsMessage`) and `allocateMinor` moved to contracts so the live amounts match the server's
to the cent. The percentage inputs take `step=1` so the browser never silently refuses a value the form explains.

### 4. Navigation is the action's

Send, create, copy and delete end with `redirect()` inside the Server Action. Found in the acceptance run: the send's
revalidation re-renders the edit page in `Sent`, which unmounts the Send section before a client effect could
navigate, so the organizer stayed on a form with nothing left to send. The cost-share form is keyed on its parties,
not its scheme, so a saved scheme keeps the form (and its "saved" answer) while a changed participant list is a new
table.

### 5. The event page, My events and the calendar

The event page is public (`/events/<uuid>` is the one pattern `routes.ts` adds; `/events`, `/new`, `/calendar` and
`/edit` stay signed-in) and renders per viewer: the state badge from the organizer view or the cost-share view, the
online bundle as `EventOnlineAccess` sent it, RSVP only where settings exist, the review composer by
`reviewComposer`, upload by `album.canContribute`. `.ics` is relayed so a private event's file is per viewer; Google is
the template link (q308). My events is the four P49 lists as URLs; the calendar is attending ∪ hosting on a month grid
placed by each event's own zone, with the feed URL (shown once) and Google sync.

### 6. Every response is parsed

`EventSchema`, `OrganizerEventSchema` (`EventViewSchema` tries the superset first), `EventPageSchema`,
`EventParticipantSchema` and the calendar/integration shapes are written against the DTO mappers and parsed in
`lib/server/events.ts`.

## Consequences

- A consumer can take a product to a sent Date Event or Meetup Event entirely in the web app; P53 builds the
  invitee's side, P61 the RPS lifecycle behind the challenge.
- Two narrow API additions (`/events/form-rules`, `pctSteps`) and one moved function; no new write.
- Form limits are stated at the global scope while some are enforced per region (q309).
- The Playwright suite targets visible elements: Next keeps the previous route mounted and hidden, so a badge can
  exist twice in the DOM after a redirect.

## References

`apps/web/src/app/(consumer)/events/**`, `apps/web/src/components/events/*`, `apps/web/src/actions/event.actions.ts`,
`apps/web/src/lib/event-form.ts`, `apps/web/src/lib/server/events.ts`, `apps/web/e2e/events.spec.ts`,
`apps/api/src/modules/event/form-rules.controller.ts`, `packages/contracts/src/event-wire.ts`,
`packages/contracts/src/cost-share.ts`.
