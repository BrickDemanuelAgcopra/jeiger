/**
 * `modules/event` — the unified event engine (PDD §4, `EVT-*`).
 *
 * **P23 opens it with one slice: `HOME-4`'s pre-filled draft.** P43 builds the
 * rest — types, creation, themes, participants, recurrence, the PDD §8.1 state
 * machine and the calendar — and this module exists now because the slice
 * belongs here rather than in `modules/feed`. `event_drafts` is an event-domain
 * table, and a feed module owning it would be exactly the boundary CLAUDE.md
 * draws: *"never import another module's repository or read its tables"*.
 *
 * `IdentityModule`'s team slice at P13 and `BusinessModule`'s at the same
 * prompt are the same shape — a module opened by whichever prompt first needs a
 * corner of it, with the corner drawn so the owning prompt inherits rather than
 * unpicks.
 *
 * ## What P43 inherits, and what it must not have to undo
 *
 * The draft holds a *pre-fill* and nothing else: a theme, a candidate venue, a
 * category and a currency. It carries no state, no title, no start time and no
 * cost scheme, so PDD §8.1's machine begins where P43 writes it rather than
 * with a state this prompt invented. Converting a draft is P43's:
 * `EventDraftStore` already takes an `EntityManager` per call so the conversion
 * can write `events`, `event_themes` and the `converted_event_id` stamp in one
 * transaction.
 *
 * ## Not `@Global()`, and exporting nothing
 *
 * Nothing else in the graph injects anything from here. `modules/feed` does not
 * — a card's Create Event is a client navigating to `POST /events/drafts` over
 * HTTP, which is the direction CLAUDE.md asks for, and it is why the feed and
 * the draft never meet in the container.
 *
 * ## What it reaches for, and how
 *
 * | Dependency | Why | Reached through |
 * | --- | --- | --- |
 * | `ProductService` | "does this product exist and is it live" | `@Global()` `BusinessModule` |
 * | `VenueService` | "is this listing actually bookable" (`TAX-4`) | `@Global()` `BusinessModule` |
 * | `EntitlementResolver` | `@Requires` on the create route | `@Global()` `EntitlementModule` |
 * | `DataRightsRegistry` | `AUTH-6` erasure and export | `@Global()` `infra` |
 *
 * ## Why it is in `api-worker.module.ts` as well as `AppModule`
 *
 * `EventDraftDataRightsContributor`. CLAUDE.md: *"a module absent from
 * `api-worker.module.ts` is a module whose rows survive an erasure, silently"*
 * — the registry is built from whatever the process instantiated, and the
 * erasure job runs in the worker. There are no processors here, so unlike
 * `BusinessModule` and `ContentModule` this needs no `forRoot({ processors })`
 * split: the same module is imported by both.
 */

import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { EventDraftDataRightsContributor } from './drafts/event-draft-data-rights.contributor.js';
import { EventDraftService } from './drafts/event-draft.service.js';
import { EventDraftStore } from './drafts/event-draft.store.js';
import { EventDraftsController } from './drafts/event-drafts.controller.js';
import { EventDraftRow } from './entities/event-draft.entity.js';

@Module({
  imports: [TypeOrmModule.forFeature([EventDraftRow])],
  controllers: [EventDraftsController],
  providers: [
    EventDraftStore,
    EventDraftService,
    // Injected by nothing; registers into `DataRightsRegistry` in its own
    // `onModuleInit`, the pattern every contributor in this codebase uses.
    EventDraftDataRightsContributor,
  ],
})
export class EventModule {}
