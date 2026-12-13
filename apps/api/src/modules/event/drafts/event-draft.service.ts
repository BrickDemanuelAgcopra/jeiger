/**
 * `HOME-4` — a masonry card's Create Event, made into a form the user does not
 * have to fill in twice (PDD §7 step 5).
 *
 * > "Create Event opens the event form pre-filled with the product as Theme."
 *
 * Four fields are derived from the product and none of them is accepted from
 * the caller, which is the whole reason this is a server operation rather than
 * a client one:
 *
 *  - **the Theme** is the product, and `event_themes` is seeded from it;
 *  - **the venue** is the product's business, *if* that listing is actually
 *    bookable — `VenueService.isEligibleVenue` checks the `venue_capable` flag
 *    **and** the `TAX-4` category rule, because a flag can outlive the rule
 *    that permitted it. A shop that sells a mug is not a place to hold a date;
 *  - **the category** is the product's, so `EVT-5`'s Theme picker opens
 *    narrowed to the kind of thing the card was;
 *  - **the currency** is the product's, which is what any `CS-*` cost share
 *    ends up expressed in.
 *
 * A client that could send those would be filling in the form the server is
 * supposed to be filling in for it — and `venueBusinessId` in particular is a
 * capability question (`venue.book`), so accepting one would be a caller
 * naming their own venue eligibility.
 *
 * ## The product is read publicly, and that matters
 *
 * `ProductService.getPublic` refuses anything that is not `active` on a
 * `published` listing, with the same 404 the card route gives. A draft seeded
 * from a product somebody cannot see would be an enumeration oracle for a
 * catalogue in preparation.
 *
 * ## Creating a draft twice is creating one draft
 *
 * The unique index is partial on `converted_event_id IS NULL`, so a second tap
 * on the same card returns the row the first one made and a *later* event from
 * the same product still gets its own. The service reads before it writes and
 * catches the unique violation as well, because two taps can race — a `SELECT`
 * cannot be the whole answer to a constraint the database is enforcing anyway.
 *
 * ## What is not here
 *
 * No state machine, no title, no start time, no participants, no cost scheme.
 * All of that is `EVT-*` and `CS-*`, all of it is P43 and P45, and a draft that
 * carried a half-decided version of any of it would be a state their machines
 * inherit without having designed it. The `README` records the handover.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, QueryFailedError } from 'typeorm';
import type { EventDraft, EventDraftType, FlagContext } from '@jeiger/contracts';

import { ProductRejectedError, ProductService } from '../../business/products/product.service.js';
import { VenueService } from '../../business/venue/venue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import { DateEventMatchRegistry } from '../participants/date-event-match.registry.js';
import { EventDraftStore } from './event-draft.store.js';
import type { EventDraftRow } from '../entities/event-draft.entity.js';

/** A refusal the caller can act on. Mapped to a status by the controller. */
export class EventDraftRejectedError extends Error {
  constructor(
    readonly reason:
      | 'not_found'
      | 'not_supported'
      | 'venue_ineligible'
      | 'flag'
      /** TASK-294: the product's option named cannot be bought. */
      | 'variant_unavailable',
    message: string,
  ) {
    super(message);
    this.name = 'EventDraftRejectedError';
  }
}

/** Who is asking: the account and the request's entitlement context (P69's flag). */
export interface DraftActor {
  readonly userId: string;
  readonly entitlement: EntitlementContext;
}

/** What `POST /events/drafts` carries (P23, P43, P69). */
export interface DraftInput {
  readonly type: EventDraftType;
  readonly fromProductId?: string | undefined;
  readonly venueBusinessId?: string | undefined;
  readonly matchId?: string | undefined;
  /** TASK-294: the combination of `fromProductId` the event is made from. */
  readonly variantId?: string | undefined;
}

/** PostgreSQL's unique-violation code. */
const UNIQUE_VIOLATION = '23505';

/** Where a draft's derived fields came from. */
interface DraftSeed {
  readonly fromProductId: string | null;
  readonly themeProductIds: readonly string[];
  readonly derivedVenue: string | null;
  readonly categoryId: string | null;
  readonly currency: string;
}

@Injectable()
export class EventDraftService {
  private readonly logger = new Logger(EventDraftService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: EventDraftStore,
    private readonly products: ProductService,
    private readonly venues: VenueService,
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    private readonly matches: DateEventMatchRegistry,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
  ) {}

  /**
   * Seed a draft from a product card, a match, or both — or return the open
   * one that already exists for this person, source and type.
   *
   * ## *Suggest a Date* (P69 · `DATE-6`)
   *
   * A `matchId` is asked three things, in this order:
   *
   * 1. **the `suggest_a_date` flag** — feature map §15's "geo experiment,
   *    eligibility, rollback" is this flag's state and targeting, so an
   *    administrator can confine it to a city or turn it off without a
   *    deploy. Off is a 403 with the pipeline's own `reason: 'flag'`, and a
   *    flag that cannot be read is off;
   * 2. **the match** — `DateEventMatchRegistry.counterpartOf` names the other
   *    person of an **active** match the caller holds a seat in. Anything
   *    else is a 404, so an id never confirms whose match it is;
   * 3. **the currency** — the product's when there is one, otherwise
   *    `locale.default_currency` at the caller's region.
   *
   * The draft stores the person it will seed (`invitee_user_id`), and
   * conversion asks `date_event.require_match` again before writing them as
   * the participant, because a match can end between the two.
   */
  async create(actor: DraftActor, input: DraftInput): Promise<EventDraft> {
    const { userId } = actor;
    if (input.fromProductId === undefined && input.matchId === undefined) {
      throw new EventDraftRejectedError(
        'not_supported',
        'A draft starts from a product or a match.',
      );
    }
    if (input.matchId !== undefined && input.type !== 'date') {
      throw new EventDraftRejectedError(
        'not_supported',
        'Only a Date Event is suggested from a match.',
      );
    }

    const inviteeUserId =
      input.matchId === undefined ? null : await this.counterpart(actor, input.matchId);
    const seed = await this.seed(actor, input.fromProductId);
    const variant = await this.variantOf(input.fromProductId, input.variantId);

    /*
     * P43. A preselected venue (*Create Event here* from a business page) is
     * checked exactly as the derived one is. A caller may *choose* a venue; it
     * may not assert that a listing is bookable, which is `VenueService`'s
     * answer to give. Booking it is P44's.
     */
    const preselected = input.venueBusinessId;
    if (preselected !== undefined && !(await this.venues.isEligibleVenue(preselected))) {
      throw new EventDraftRejectedError(
        'venue_ineligible',
        'That business is not a bookable venue.',
      );
    }

    const source = { fromProductId: seed.fromProductId, matchId: input.matchId ?? null };
    const existing = await this.store.findOpen(userId, source, input.type);
    // TASK-294: the open draft takes the combination this press named.
    if (existing !== undefined && variant !== null) {
      await this.store.setFromVariant(existing.id, variant);
    }
    if (existing !== undefined) {
      if (preselected !== undefined && existing.venueBusinessId !== preselected) {
        await this.store.setVenue(existing.id, preselected);
        return this.present({ ...existing, venueBusinessId: preselected } as EventDraftRow);
      }
      return this.present(existing);
    }

    const venueBusinessId =
      preselected ??
      (seed.derivedVenue !== null && (await this.venues.isEligibleVenue(seed.derivedVenue))
        ? seed.derivedVenue
        : null);

    try {
      const inserted = await this.store.insert({
        createdBy: userId,
        type: input.type,
        fromProductId: seed.fromProductId,
        themeProductIds: seed.themeProductIds,
        venueBusinessId,
        categoryId: seed.categoryId,
        currency: seed.currency,
        matchId: input.matchId ?? null,
        inviteeUserId,
      });
      if (variant !== null) await this.store.setFromVariant(inserted.id, variant);
      return await this.present(inserted);
    } catch (error) {
      /*
       * Two taps raced. The index is the authority — the `findOpen` above is an
       * optimisation, not the rule — so the loser reads the winner's row and
       * answers with it. Anything else is rethrown untouched.
       */
      if (!isUniqueViolation(error)) throw error;

      const won = await this.store.findOpen(userId, source, input.type);
      if (won === undefined) throw error;
      if (variant !== null) await this.store.setFromVariant(won.id, variant);

      this.logger.debug?.(`event draft race for ${userId}; reusing ${won.id}`);
      return this.present(won);
    }
  }

  /**
   * One draft, if it is this person's.
   *
   * Somebody else's draft is a 404 rather than a 403: a draft is a private
   * scratchpad and confirming one exists at an id would say who has been
   * looking at what.
   */
  async get(userId: string, draftId: string): Promise<EventDraft> {
    const row = await this.store.findById(draftId);
    if (row === undefined || row.createdBy !== userId) {
      throw new EventDraftRejectedError('not_found', 'No such draft.');
    }
    return this.present(row);
  }

  /** Discard a draft the person decided against. Idempotent. */
  async remove(userId: string, draftId: string): Promise<void> {
    const row = await this.store.findById(draftId);
    if (row === undefined || row.createdBy !== userId) {
      throw new EventDraftRejectedError('not_found', 'No such draft.');
    }
    await this.store.remove(draftId);
  }

  /**
   * P43. A draft this person may convert into an event, as the row.
   *
   * Somebody else's draft and a converted one are both a 404: the first is a
   * private scratchpad, and the second has already become the event it was for.
   */
  async openForConversion(userId: string, draftId: string): Promise<EventDraftRow> {
    const row = await this.store.findById(draftId);
    if (row === undefined || row.createdBy !== userId || row.convertedEventId !== null) {
      throw new EventDraftRejectedError('not_found', 'No such draft.');
    }
    return row;
  }

  /** Every open draft of one account, newest first — `AUTH-6`'s export reads it too. */
  async listOpen(userId: string, limit: number): Promise<EventDraft[]> {
    const rows = await this.store.listForUser(userId, limit);
    const names = await this.namesOf(rows);
    return rows.map((row) => toEventDraft(row, names));
  }

  /* ---------------------------------------------------------------- private */

  /** P69. The other person of an active match, after the experiment's flag. */
  private async counterpart(actor: DraftActor, matchId: string): Promise<string> {
    if (!(await this.suggestOn(actor))) {
      throw new EventDraftRejectedError('flag', 'Suggest a Date is not available to you.');
    }
    const other = await this.matches.counterpartOf(actor.userId, matchId);
    if (other === null) throw new EventDraftRejectedError('not_found', 'No such match.');
    return other;
  }

  private async suggestOn(actor: DraftActor): Promise<boolean> {
    try {
      return await this.flags.isOn('suggest_a_date', flagContextOf(actor));
    } catch {
      // Every flag failure resolves off (CLAUDE.md, flags).
      return false;
    }
  }

  /**
   * TASK-294 · the combination a Create Event press named, read through the
   * product port: one that cannot be bought is refused (`variant_unavailable`),
   * none is null, and an id without a product is not supported.
   */
  private async variantOf(
    fromProductId: string | undefined,
    variantId: string | undefined,
  ): Promise<{ id: string; label: string } | null> {
    if (variantId === undefined) return null;
    if (fromProductId === undefined) {
      throw new EventDraftRejectedError('not_supported', 'An option needs the product it is of.');
    }
    const answer = await this.products.saleVariant(fromProductId, variantId);
    if (answer.kind !== 'variant') {
      throw new EventDraftRejectedError('variant_unavailable', 'That option is not available.');
    }
    return { id: answer.id, label: answer.label };
  }

  /** What the draft's derived fields are: the product's, or a match-only draft's. */
  private async seed(actor: DraftActor, fromProductId: string | undefined): Promise<DraftSeed> {
    if (fromProductId !== undefined) {
      const product = await this.readProduct(fromProductId);
      return {
        fromProductId,
        themeProductIds: [fromProductId],
        derivedVenue: product.businessId,
        categoryId: product.categoryId,
        currency: product.currency,
      };
    }
    const region = actor.entitlement.country;
    return {
      fromProductId: null,
      themeProductIds: [],
      derivedVenue: null,
      categoryId: null,
      currency: await this.config.get(
        'locale.default_currency',
        region === undefined ? {} : { region },
      ),
    };
  }

  /**
   * The product, or this module's own 404.
   *
   * `ProductService`' refusal is translated rather than propagated, so a
   * `/events/drafts` caller never receives an error named after a module it did
   * not call — and so this controller's translator has one error type to know
   * about. The `dataSource` is held for the transaction P43 will need when it
   * converts a draft; nothing here writes more than one row.
   */
  private async readProduct(productId: string): Promise<{
    businessId: string;
    categoryId: string | null;
    currency: string;
  }> {
    try {
      const row = await this.products.getPublic(productId);
      return { businessId: row.businessId, categoryId: row.categoryId, currency: row.currency };
    } catch (error) {
      if (error instanceof ProductRejectedError && error.reason === 'not_found') {
        throw new EventDraftRejectedError('not_found', 'No such product.');
      }
      throw error;
    }
  }

  private async present(row: EventDraftRow): Promise<EventDraft> {
    return toEventDraft(row, await this.namesOf([row]));
  }

  /** Display names of the invitees on these drafts. A lookup failure shows none. */
  private async namesOf(rows: readonly EventDraftRow[]): Promise<ReadonlyMap<string, string>> {
    const ids = rows.flatMap((row) => (row.inviteeUserId === null ? [] : [row.inviteeUserId]));
    if (ids.length === 0) return new Map();
    try {
      return await this.names.displayNamesOf([...new Set(ids)]);
    } catch (error) {
      this.logger.warn(
        `could not name draft invitees: ${error instanceof Error ? error.message : String(error)}`,
      );
      return new Map();
    }
  }
}

function flagContextOf(actor: DraftActor): FlagContext {
  const { audience, country, city } = actor.entitlement;
  return {
    userId: actor.userId,
    ...(audience === undefined ? {} : { userType: audience }),
    ...(country === undefined ? {} : { country }),
    ...(city === undefined ? {} : { city }),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof QueryFailedError &&
    (error.driverError as { code?: string }).code === UNIQUE_VIOLATION
  );
}

/** The row as the wire shape. `names` are invitees' display names (P69). */
export function toEventDraft(
  row: EventDraftRow,
  names: ReadonlyMap<string, string> = new Map(),
): EventDraft {
  return {
    id: row.id,
    type: row.type,
    fromProductId: row.fromProductId,
    themeProductIds: row.themeProductIds,
    venueBusinessId: row.venueBusinessId,
    categoryId: row.categoryId,
    currency: row.currency,
    match:
      row.matchId === null || row.inviteeUserId === null
        ? null
        : {
            id: row.matchId,
            userId: row.inviteeUserId,
            displayName: names.get(row.inviteeUserId) ?? null,
          },
    createdAt: row.createdAt.toISOString(),
  };
}
