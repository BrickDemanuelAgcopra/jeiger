/**
 * Feature map §33's "AI event planner (suggest venue/products/cost split)"
 * (P84a · `AI-1`; ADR-096).
 *
 * ## It suggests; it never writes
 *
 * The answer is three sections an organizer applies themselves —
 * `PATCH /events/:id` for the venue and the Theme, `PUT /events/:id/cost-share`
 * for the split — each of which keeps its own row lock, its own `can()` check
 * and its own refusal. A planner that wrote would be a second path into three
 * modules' rules, and the first thing to go wrong would be a venue bound with
 * no `assertMayBookVenue` behind it.
 *
 * ## The model picks from a list, by tag
 *
 * Venues come from `VENUE_INDEX` (the same search `EVT-4` runs) hydrated
 * through `VenueService`, so a suggestion is always a listing that is bookable
 * *now*; products come from `PRODUCT_FEED.candidates`, the masonry's own pool,
 * so the planner cannot suggest something the platform would not show. Each is
 * rendered as `V1`…/`P1`… and `parseEventPlan` resolves the answer against
 * exactly what was offered — see `@jeiger/contracts`'s `event-ai.ts` for why
 * an invented venue is the failure worth designing against.
 *
 * `event.ai_plan_candidates` bounds both lists, and zero for either drops that
 * section from the prompt entirely. That is the cost lever — what a plan costs
 * is mostly what was shown — and it is also how a deployment offers a venue
 * suggestion without sending its product catalogue to a vendor.
 *
 * **Neither list is narrowed by the event's category, and that is deliberate.**
 * `TAX-1` puts businesses, groups, events and products in **one table with a
 * `kind` discriminator**, and a child cannot change kind — so an event's
 * `category_id` is a `kind: 'event'` row, while `VenueIndexQuery.categoryId`
 * reads `business_index.categoryIds` and `FeedCandidateQuery.categoryId` reads
 * `products.category_id`. Passing one as the other does not narrow the list; it
 * matches **nothing**, silently, and the section would simply never appear.
 * Nothing in the taxonomy bridges the three kinds, and guessing a bridge is
 * what P83c refused to do for the `interest` term (q573). The event's own words
 * and the organizer's sentence are what the model has to go on.
 *
 * ## Nothing about a person goes to the model
 *
 * The parties are `organizer`, `G1`, `G2`… and a count. Not a name, not an
 * address, not a status. A split is arithmetic over a party size, and the
 * model needs the size; who they are is the organizer's business and the
 * contact vault's.
 *
 * ## Gates, and why this throws
 *
 * The route carries `@Requires('event.ai_generate')` — no new feature key,
 * because §29's matrix sells "AI events" and a key it does not sell would
 * refuse *every* account at `can()`'s `plan` step rather than gate anything.
 * So the engine call passes `{ consume: false }`: the route holds the receipt.
 *
 * And because that key is a **quota**, every refusal here **throws**, exactly
 * as `AiEventDrafter`'s does. `EntitlementInterceptor` hands the spent
 * generation back only when the handler throws, and a 200 saying "no plan
 * available" would quietly charge an organizer a generation for nothing. That
 * is the whole reason this does not take `QaRagService`'s `available: false`
 * shape — a Q&A answer costs the reader nothing to be refused, and this costs
 * a unit of an allowance somebody is paying for. Gift suggestions, whose gate
 * `gift.send` is a boolean, *do* take that shape.
 *
 * `ai_event_planner` gates nothing in the pipeline (§29 sells no planner tier
 * of its own), so it is asked here with `isOn()` — P82b's rule. It ships off.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  ORGANIZER_PARTY,
  parseEventPlan,
  partyTag,
  productTag,
  venueTag,
  type AiCandidate,
  type ConfigContext,
  type CostShareParty,
  type EventPlanSuggestion,
} from '@jeiger/contracts';

import { AI_ENGINE, type AiCallContext, type AiEnginePort } from '../../ai/ai.port.js';
import { PRODUCT_FEED, type ProductFeedPort } from '../../business/products/product-feed.port.js';
import { VenueService } from '../../business/venue/venue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { LocationService } from '../../geo/locations/location.service.js';
import { VENUE_INDEX, type VenueIndexPort } from '../../search/query/venue-index.port.js';
import { EventAccess } from '../access/event-access.service.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventRejectedError } from '../event-errors.js';
import { EventStore } from '../event.store.js';
import { EventConfigContext } from '../lifecycle/event-config-context.js';

/** How far around the event a venue and a product are looked for. */
const VENUE_RADIUS_KM = 25;

/** A place the candidates are gathered around, or nothing. */
type Centre = { readonly latitude: number; readonly longitude: number } | null;

/**
 * What the organizer is told whichever way it failed. See the header.
 *
 * It does not say "try again", because one of the cases is the flag being off
 * and a sentence that tells somebody to retry what will never work is worse
 * than a sentence that does not. What it says instead is the thing that is
 * true of every case: the planner only ever suggested, so choosing is still
 * open.
 */
function unavailable(): EventRejectedError {
  return new EventRejectedError(
    'ai_unavailable',
    'No plan could be suggested. You can still choose a venue, products and a split yourself.',
  );
}

@Injectable()
export class EventPlannerService {
  private readonly logger = new Logger(EventPlannerService.name);

  constructor(
    private readonly access: EventAccess,
    private readonly store: EventStore,
    private readonly config: ConfigStore,
    private readonly scope: EventConfigContext,
    private readonly flags: FlagsService,
    private readonly venues: VenueService,
    private readonly locations: LocationService,
    /*
     * All three optional for `QaRagService`'s reason: `EventModule` is also in
     * `indexer.module.ts`, which has neither `AiModule` nor any reason to
     * query a venue index. An absent dependency is a refusal, not a
     * composition root that will not start — `composition-roots.test.ts`
     * proves it.
     */
    @Optional() @Inject(AI_ENGINE) private readonly ai: AiEnginePort | null = null,
    @Optional() @Inject(VENUE_INDEX) private readonly venueIndex: VenueIndexPort | null = null,
    @Optional() @Inject(PRODUCT_FEED) private readonly products: ProductFeedPort | null = null,
  ) {}

  /**
   * A plan for one of this organizer's events.
   *
   * `loadEditable` is the access check and its refusals are its own — a 404
   * for an event this person may not change is not "no plan available".
   * Everything after it throws `ai_unavailable`.
   */
  async plan(userId: string, eventId: string, prompt: string): Promise<EventPlanSuggestion> {
    const event = await this.access.loadEditable(userId, eventId);
    const context = await this.scope.forLocation(event.locationId);

    const on = await this.flags.isOn('ai_event_planner', {
      userId,
      ...(context.region === undefined ? {} : { country: context.region }),
    });
    if (!on) throw unavailable();
    if (this.ai === null || !(await this.ai.isEnabled())) throw unavailable();

    const [promptKey, timeoutMs, sizes, pctSteps] = await Promise.all([
      this.config.get('event.ai_plan_prompt_key', context),
      this.config.get('event.ai_plan_timeout_ms', context),
      this.config.get('event.ai_plan_candidates', context),
      this.config.get('costshare.pct_steps', context),
    ]);

    const candidates = await this.gather(event, sizes);
    /*
     * Nothing to pick from is nothing to ground on, and a model handed an
     * empty list invents entries — `QaRagService`'s rule, and the reason to
     * refuse *before* spending the call rather than after.
     */
    if (candidates.venues.length === 0 && candidates.products.length === 0) throw unavailable();

    const completion = await this.run(
      promptKey,
      {
        prompt,
        title: event.title ?? '',
        venues: renderCandidates(candidates.venues),
        products: renderCandidates(candidates.products),
        parties: candidates.parties.map((party) => party.tag).join(', '),
        partyCount: String(candidates.parties.length),
        pctSteps: pctSteps.join(', '),
      },
      this.aiContextFor(userId, context),
      timeoutMs,
    );
    if (completion === null) throw unavailable();

    const plan = parseEventPlan(completion, candidates, pctSteps);
    if (plan === null) {
      // Never the completion itself — ADR-034 §9. That an answer was unusable
      // is a fact about the prompt; what it said is the organizer's.
      this.logger.debug(`The event planner answered "${promptKey}" unusably`);
      throw unavailable();
    }
    return plan;
  }

  /**
   * Who is asking, for `can()`.
   *
   * **No `categoryIds`**, for the same reason neither candidate query filters
   * by one: that field is `TAX-4`'s, and `TAX-4` is about the categories a
   * *business* is in. Handing it an event's category would be handing it an id
   * from a vocabulary it does not read.
   */
  private aiContextFor(userId: string, context: ConfigContext): AiCallContext {
    return {
      userId,
      audience: 'organizer',
      ...(context.region === undefined ? {} : { country: context.region }),
    };
  }

  /* ----------------------------------------------------------- candidates */

  private async gather(
    event: EventRow,
    sizes: { venues: number; products: number },
  ): Promise<{
    venues: AiCandidate<Named>[];
    products: AiCandidate<Named>[];
    parties: AiCandidate<CostShareParty>[];
  }> {
    const centre = await this.centreOf(event);
    const [venues, products, parties] = await Promise.all([
      this.venueCandidates(centre, sizes.venues),
      this.productCandidates(centre, sizes.products),
      this.partyCandidates(event),
    ]);
    return { venues, products, parties };
  }

  /**
   * Bookable venues near the event, as `V1`…
   *
   * Ids from `VENUE_INDEX`, names and bookability from `VenueService` — the
   * second is re-asked per listing because the index is a copy, and a listing
   * that stopped being a venue between the last reindex and now must not be
   * suggested. A failing index costs the venue section and not the plan: one
   * with products and a split is still a plan.
   */
  private async venueCandidates(centre: Centre, limit: number): Promise<AiCandidate<Named>[]> {
    if (limit === 0 || this.venueIndex === null) return [];
    try {
      const ids = await this.venueIndex.find({
        ...(centre === null ? {} : { center: centre, radiusKm: VENUE_RADIUS_KM }),
        limit,
      });
      const profiles = await Promise.all(
        ids.map(async (id) => {
          const profile = await this.venues.bookingProfile(id).catch(() => undefined);
          return profile?.bookable === true ? { id, name: profile.name } : null;
        }),
      );
      return tagged(
        profiles.filter((venue): venue is Named => venue !== null),
        venueTag,
      );
    } catch (error) {
      this.logger.warn(`Could not read venue candidates: ${messageOf(error)}`);
      return [];
    }
  }

  /**
   * Products the platform would already show near the event, as `P1`…
   *
   * `PRODUCT_FEED.candidates` is the masonry's own pool, so a suggestion is
   * always something a visitor could have seen; `cards` turns the signals into
   * names. An event with no place gets the platform-wide pool, which is
   * `FeedCandidateQuery.anchor: null`'s documented meaning rather than an
   * empty answer.
   */
  private async productCandidates(centre: Centre, limit: number): Promise<AiCandidate<Named>[]> {
    if (limit === 0 || this.products === null) return [];
    try {
      const rows = await this.products.candidates({
        anchor: centre === null ? null : { ...centre, radiusKm: VENUE_RADIUS_KM },
        limit,
      });
      const cards = await this.products.cards(rows.map((row) => row.productId));
      const named: Named[] = [];
      for (const row of rows) {
        const card = cards.get(row.productId);
        if (card !== undefined) named.push({ id: card.productId, name: card.name });
      }
      return tagged(named, productTag);
    } catch (error) {
      this.logger.warn(`Could not read product candidates: ${messageOf(error)}`);
      return [];
    }
  }

  /**
   * The parties, as `organizer` plus `G1`…
   *
   * **A tag and nothing else goes to the model.** A participant's name is in
   * the contact vault or is somebody's account, and neither belongs in a
   * prompt whose only question is how to divide a bill between N people.
   */
  private async partyCandidates(event: EventRow): Promise<AiCandidate<CostShareParty>[]> {
    const participants = await this.store.participantsFor(event.id);
    return [
      { tag: ORGANIZER_PARTY, value: ORGANIZER_PARTY as CostShareParty },
      ...participants.map((participant, index) => ({
        tag: partyTag(index),
        value: participant.id as CostShareParty,
      })),
    ];
  }

  /** The event's place, or `null`. Fails soft, like `EventConfigContext`. */
  private async centreOf(event: EventRow): Promise<Centre> {
    if (event.locationId === null) return null;
    try {
      const location = await this.locations.get(event.locationId);
      return location.centroid ?? null;
    } catch {
      return null;
    }
  }

  /* ---------------------------------------------------------------- model */

  /** The `AiEventDrafter` idiom; see its header for why the bound is twice. */
  private async run(
    promptKey: string,
    variables: Readonly<Record<string, string>>,
    context: AiCallContext,
    timeoutMs: number,
  ): Promise<string | null> {
    if (this.ai === null) return null;
    let timer: NodeJS.Timeout | undefined;
    const bound = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
    });

    const run = this.ai.run(promptKey, variables, context, { timeoutMs, consume: false });
    run.catch(() => undefined);

    try {
      return await Promise.race([run.then((answer) => answer.text).catch(() => null), bound]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}

interface Named {
  readonly id: string;
  readonly name: string;
}

function tagged(values: readonly Named[], tag: (index: number) => string): AiCandidate<Named>[] {
  return values.map((value, index) => ({ tag: tag(index), value }));
}

/** `V1: The Ivy` — one per line, the tag first so a model can copy it. */
function renderCandidates(candidates: readonly AiCandidate<Named>[]): string {
  return candidates.map((candidate) => `${candidate.tag}: ${candidate.value.name}`).join('\n');
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}
