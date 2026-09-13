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

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, QueryFailedError } from 'typeorm';
import type { EventDraft, EventDraftType } from '@jeiger/contracts';

import { ProductRejectedError, ProductService } from '../../business/products/product.service.js';
import { VenueService } from '../../business/venue/venue.service.js';
import { EventDraftStore } from './event-draft.store.js';
import type { EventDraftRow } from '../entities/event-draft.entity.js';

/** A refusal the caller can act on. Mapped to a 404 by the controller. */
export class EventDraftRejectedError extends Error {
  constructor(
    readonly reason: 'not_found' | 'not_supported' | 'venue_ineligible',
    message: string,
  ) {
    super(message);
    this.name = 'EventDraftRejectedError';
  }
}

/** What `POST /events/drafts` may add beside the product and the type (P43). */
export interface DraftOptions {
  readonly venueBusinessId?: string | undefined;
  readonly matchId?: string | undefined;
}

/** PostgreSQL's unique-violation code. */
const UNIQUE_VIOLATION = '23505';

@Injectable()
export class EventDraftService {
  private readonly logger = new Logger(EventDraftService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: EventDraftStore,
    private readonly products: ProductService,
    private readonly venues: VenueService,
  ) {}

  /**
   * Seed a draft from a product card, or return the open one that already
   * exists for this person, product and type.
   */
  async createFromProduct(
    userId: string,
    fromProductId: string,
    type: EventDraftType,
    options: DraftOptions = {},
  ): Promise<EventDraft> {
    /*
     * P43. `matchId` is reserved for P69's *Suggest a Date* (`DATE-6`): the
     * schema accepts it so the wire contract does not move when P69 lands, and
     * the service refuses it until a match can actually be checked. Silently
     * dropping it would let a client believe a date was tied to a match.
     */
    if (options.matchId !== undefined) {
      throw new EventDraftRejectedError(
        'not_supported',
        'Suggesting a date from a match is not available yet.',
      );
    }

    const product = await this.readProduct(fromProductId);

    /*
     * P43. A preselected venue (*Create Event here* from a business page) is
     * checked exactly as the derived one is. A caller may *choose* a venue; it
     * may not assert that a listing is bookable, which is `VenueService`'s
     * answer to give. Booking it is P44's.
     */
    const preselected = options.venueBusinessId;
    if (preselected !== undefined && !(await this.venues.isEligibleVenue(preselected))) {
      throw new EventDraftRejectedError(
        'venue_ineligible',
        'That business is not a bookable venue.',
      );
    }

    const existing = await this.store.findOpen(userId, fromProductId, type);
    if (existing !== undefined) {
      if (preselected !== undefined && existing.venueBusinessId !== preselected) {
        await this.store.setVenue(existing.id, preselected);
        return toEventDraft({ ...existing, venueBusinessId: preselected } as EventDraftRow);
      }
      return toEventDraft(existing);
    }

    const venueBusinessId =
      preselected ??
      ((await this.venues.isEligibleVenue(product.businessId)) ? product.businessId : null);

    try {
      return toEventDraft(
        await this.store.insert({
          createdBy: userId,
          type,
          fromProductId,
          themeProductIds: [fromProductId],
          venueBusinessId,
          categoryId: product.categoryId,
          currency: product.currency,
        }),
      );
    } catch (error) {
      /*
       * Two taps raced. The index is the authority — the `findOpen` above is an
       * optimisation, not the rule — so the loser reads the winner's row and
       * answers with it. Anything else is rethrown untouched.
       */
      if (!isUniqueViolation(error)) throw error;

      const won = await this.store.findOpen(userId, fromProductId, type);
      if (won === undefined) throw error;

      this.logger.debug?.(`event draft race on product ${fromProductId}; reusing ${won.id}`);
      return toEventDraft(won);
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
    return toEventDraft(row);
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
    return (await this.store.listForUser(userId, limit)).map(toEventDraft);
  }

  /* ---------------------------------------------------------------- private */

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
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof QueryFailedError &&
    (error.driverError as { code?: string }).code === UNIQUE_VIOLATION
  );
}

/** The row as the wire shape. */
export function toEventDraft(row: EventDraftRow): EventDraft {
  return {
    id: row.id,
    type: row.type,
    fromProductId: row.fromProductId,
    themeProductIds: row.themeProductIds,
    venueBusinessId: row.venueBusinessId,
    categoryId: row.categoryId,
    currency: row.currency,
    createdAt: row.createdAt.toISOString(),
  };
}
