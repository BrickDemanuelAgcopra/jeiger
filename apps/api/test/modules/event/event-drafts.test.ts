/**
 * `HOME-4`'s pre-filled draft (PDD §7 step 5).
 *
 * Four things about it are decisions rather than plumbing, and each is a
 * failure that would be quiet:
 *
 *  - **the route gates on the body.** A Meetup Event and a Date Event are
 *    different capabilities on different plans, and a Free user tapping *Date
 *    Event* has to get the `plan` refusal that renders as the upsell — not the
 *    Meetup gate's answer.
 *  - **nothing about the draft comes from the caller** except the product and
 *    the type. The venue in particular is a capability question, and a client
 *    that could name one would be asserting its own venue eligibility.
 *  - **a second tap is one draft**, and two racing taps are still one — the
 *    partial unique index is the authority and the read before the write is
 *    only an optimisation.
 *  - **somebody else's draft is a 404**, because a draft says which product a
 *    named person was thinking about.
 */

import { describe, expect, it, vi } from 'vitest';
import { NotFoundException } from '@nestjs/common';
import { QueryFailedError } from 'typeorm';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { EVENT_DRAFT_FEATURE_KEYS } from '@jeiger/contracts';

import { ProductRejectedError } from '../../../src/modules/business/products/product.service.js';
import { REQUIRES_KEY } from '../../../src/modules/entitlement/can/requires.guard.js';
import { CreateEventDraftDto } from '../../../src/modules/event/drafts/dto/event-draft.dto.js';
import { EventDraftDataRightsContributor } from '../../../src/modules/event/drafts/event-draft-data-rights.contributor.js';
import {
  EventDraftRejectedError,
  EventDraftService,
} from '../../../src/modules/event/drafts/event-draft.service.js';
import { EventDraftsController } from '../../../src/modules/event/drafts/event-drafts.controller.js';
import type { EventDraftRow } from '../../../src/modules/event/entities/event-draft.entity.js';

const USER = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER_USER = 'aaaaaaaa-0000-4000-8000-000000000002';
const PRODUCT = 'bbbbbbbb-0000-4000-8000-000000000001';
const BUSINESS = 'cccccccc-0000-4000-8000-000000000001';
const CATEGORY = 'dddddddd-0000-4000-8000-000000000001';
const DRAFT = 'eeeeeeee-0000-4000-8000-000000000001';

function draftRow(overrides: Partial<EventDraftRow> = {}): EventDraftRow {
  return {
    id: DRAFT,
    createdBy: USER,
    type: 'meetup',
    fromProductId: PRODUCT,
    themeProductIds: [PRODUCT],
    venueBusinessId: BUSINESS,
    categoryId: CATEGORY,
    currency: 'USD',
    matchId: null,
    inviteeUserId: null,
    convertedEventId: null,
    createdAt: new Date('2026-09-10T00:00:00.000Z'),
    updatedAt: new Date('2026-09-10T00:00:00.000Z'),
    ...overrides,
  } as EventDraftRow;
}

/** An in-memory `EventDraftStore` with the partial unique index's behaviour. */
class FakeStore {
  readonly rows = new Map<string, EventDraftRow>();
  /** Make the next `insert` lose the unique race, as the index would. */
  raceOnInsert = false;
  insertCalls = 0;
  /** TASK-294: the combination each draft was made from. */
  readonly variants = new Map<string, { id: string; label: string }>();

  async setFromVariant(draftId: string, variant: { id: string; label: string }): Promise<void> {
    this.variants.set(draftId, { id: variant.id, label: variant.label });
  }

  async findById(id: string): Promise<EventDraftRow | undefined> {
    return this.rows.get(id);
  }

  async findOpen(
    createdBy: string,
    source: { fromProductId: string | null; matchId: string | null },
    type: string,
  ): Promise<EventDraftRow | undefined> {
    // `NULLS NOT DISTINCT`, as the P69 index is.
    return [...this.rows.values()].find(
      (row) =>
        row.createdBy === createdBy &&
        row.fromProductId === source.fromProductId &&
        row.matchId === source.matchId &&
        row.type === type &&
        row.convertedEventId === null,
    );
  }

  async insert(draft: Record<string, unknown>): Promise<EventDraftRow> {
    this.insertCalls += 1;
    if (this.raceOnInsert) {
      // The winner's row, written while this caller was between its read and
      // its write — which is what actually happens under two taps.
      this.rows.set(DRAFT, draftRow(draft as Partial<EventDraftRow>));
      this.raceOnInsert = false;
      throw new QueryFailedError('insert', [], { code: '23505' } as never);
    }
    const row = draftRow({ ...(draft as Partial<EventDraftRow>), id: `draft-${this.rows.size}` });
    this.rows.set(row.id, row);
    return row;
  }

  async listForUser(createdBy: string): Promise<EventDraftRow[]> {
    return [...this.rows.values()].filter((row) => row.createdBy === createdBy);
  }

  async allForUser(createdBy: string): Promise<EventDraftRow[]> {
    return [...this.rows.values()].filter((row) => row.createdBy === createdBy);
  }

  async remove(id: string): Promise<void> {
    this.rows.delete(id);
  }

  async deleteForUser(createdBy: string): Promise<number> {
    let removed = 0;
    for (const [id, row] of this.rows) {
      if (row.createdBy === createdBy && this.rows.delete(id)) removed += 1;
    }
    return removed;
  }
}

const MATCH = 'ffffffff-0000-4000-8000-000000000001';
const ACTOR = { userId: USER, entitlement: { userId: USER, country: 'DE' } };

function service(
  overrides: {
    venueEligible?: boolean;
    product?: unknown;
    flagOn?: boolean;
    counterpart?: string | null;
    /** TASK-294: what the product port answers for a named combination. */
    saleVariant?: unknown;
  } = {},
) {
  const store = new FakeStore();
  const products = {
    getPublic: vi
      .fn()
      .mockResolvedValue(
        overrides.product ?? { businessId: BUSINESS, categoryId: CATEGORY, currency: 'USD' },
      ),
    saleVariant: vi.fn().mockResolvedValue(overrides.saleVariant ?? { kind: 'unavailable' }),
  };
  const venues = { isEligibleVenue: vi.fn().mockResolvedValue(overrides.venueEligible ?? true) };

  const flags = { isOn: vi.fn().mockResolvedValue(overrides.flagOn ?? true) };
  const config = { get: vi.fn().mockResolvedValue('EUR') };
  const matches = {
    counterpartOf: vi
      .fn()
      .mockResolvedValue(overrides.counterpart === undefined ? OTHER_USER : overrides.counterpart),
  };
  const names = { displayNamesOf: vi.fn().mockResolvedValue(new Map([[OTHER_USER, 'Sam']])) };

  return {
    subject: new EventDraftService(
      {} as never,
      store as never,
      products as never,
      venues as never,
      flags as never,
      config as never,
      matches as never,
      names as never,
    ),
    store,
    products,
    venues,
    flags,
    config,
    matches,
  };
}

describe('EventDraftService', () => {
  describe('create (from a product)', () => {
    it('seeds the theme, the venue, the category and the currency from the product', async () => {
      const { subject } = service();

      const draft = await subject.create(ACTOR, { type: 'date', fromProductId: PRODUCT });

      expect(draft.fromProductId).toBe(PRODUCT);
      expect(draft.themeProductIds).toEqual([PRODUCT]);
      expect(draft.venueBusinessId).toBe(BUSINESS);
      expect(draft.categoryId).toBe(CATEGORY);
      expect(draft.currency).toBe('USD');
      expect(draft.type).toBe('date');
    });

    it('offers no venue when the listing is not actually bookable', async () => {
      /*
       * `isEligibleVenue` checks the `venue_capable` flag *and* the `TAX-4`
       * category rule, because a flag can outlive the rule that permitted it.
       * A shop that sells a mug is not a place to hold a date.
       */
      const { subject, venues } = service({ venueEligible: false });

      const draft = await subject.create(ACTOR, { type: 'date', fromProductId: PRODUCT });

      expect(draft.venueBusinessId).toBeNull();
      expect(venues.isEligibleVenue).toHaveBeenCalledWith(BUSINESS);
    });

    it('reads the product publicly, so a catalogue in preparation cannot be enumerated', async () => {
      const { subject, products } = service();
      products.getPublic.mockRejectedValue(
        new ProductRejectedError('not_found', 'No such product.'),
      );

      await expect(
        subject.create(ACTOR, { type: 'meetup', fromProductId: PRODUCT }),
      ).rejects.toBeInstanceOf(EventDraftRejectedError);
    });

    it('translates the product module’s refusal rather than propagating it', async () => {
      // A `/events/drafts` caller should never receive an error named after a
      // module it did not call.
      const { subject, products } = service();
      products.getPublic.mockRejectedValue(new ProductRejectedError('not_found', 'x'));

      await expect(
        subject.create(ACTOR, { type: 'meetup', fromProductId: PRODUCT }),
      ).rejects.toMatchObject({
        name: 'EventDraftRejectedError',
        reason: 'not_found',
      });
    });

    it('answers a second tap with the first tap’s draft', async () => {
      const { subject, store } = service();

      const first = await subject.create(ACTOR, { type: 'meetup', fromProductId: PRODUCT });
      const second = await subject.create(ACTOR, { type: 'meetup', fromProductId: PRODUCT });

      expect(second.id).toBe(first.id);
      expect(store.insertCalls).toBe(1);
    });

    it('keeps a Meetup draft and a Date draft of the same product apart', async () => {
      const { subject } = service();

      const meetup = await subject.create(ACTOR, { type: 'meetup', fromProductId: PRODUCT });
      const date = await subject.create(ACTOR, { type: 'date', fromProductId: PRODUCT });

      expect(date.id).not.toBe(meetup.id);
    });

    it('answers with the winner’s row when two taps race', async () => {
      /*
       * The index is the authority; the read before the write is an
       * optimisation, not the rule. Without this the loser of a genuine race
       * would answer 500 on a double tap — which is the one interaction a
       * masonry card invites.
       */
      const { subject, store } = service();
      store.raceOnInsert = true;

      const draft = await subject.create(ACTOR, { type: 'meetup', fromProductId: PRODUCT });

      expect(draft.id).toBe(DRAFT);
    });

    it('rethrows a write failure that is not a unique violation', async () => {
      const { subject, store } = service();
      store.insert = async () => {
        throw new QueryFailedError('insert', [], { code: '40001' } as never);
      };

      await expect(
        subject.create(ACTOR, { type: 'meetup', fromProductId: PRODUCT }),
      ).rejects.toBeInstanceOf(QueryFailedError);
    });
  });

  describe('create (Suggest a Date, P69)', () => {
    it('seeds the other person of an active match, with no product and the region’s currency', async () => {
      const { subject, matches, config, products } = service();

      const draft = await subject.create(ACTOR, { type: 'date', matchId: MATCH });

      expect(matches.counterpartOf).toHaveBeenCalledWith(USER, MATCH);
      expect(draft.match).toEqual({ id: MATCH, userId: OTHER_USER, displayName: 'Sam' });
      expect(draft.fromProductId).toBeNull();
      expect(draft.themeProductIds).toEqual([]);
      expect(draft.venueBusinessId).toBeNull();
      expect(draft.currency).toBe('EUR');
      expect(config.get).toHaveBeenCalledWith('locale.default_currency', { region: 'DE' });
      expect(products.getPublic).not.toHaveBeenCalled();
    });

    it('takes a product too, and keeps its theme, venue and currency', async () => {
      const { subject } = service();

      const draft = await subject.create(ACTOR, {
        type: 'date',
        matchId: MATCH,
        fromProductId: PRODUCT,
      });

      expect(draft.themeProductIds).toEqual([PRODUCT]);
      expect(draft.venueBusinessId).toBe(BUSINESS);
      expect(draft.currency).toBe('USD');
      expect(draft.match?.userId).toBe(OTHER_USER);
    });

    it('is refused with the pipeline’s `flag` reason while the experiment is off', async () => {
      const { subject, matches } = service({ flagOn: false });

      await expect(subject.create(ACTOR, { type: 'date', matchId: MATCH })).rejects.toMatchObject({
        reason: 'flag',
      });
      expect(matches.counterpartOf).not.toHaveBeenCalled();
    });

    it('treats a flag that cannot be read as off', async () => {
      const { subject, flags } = service();
      flags.isOn.mockRejectedValue(new Error('redis down'));

      await expect(subject.create(ACTOR, { type: 'date', matchId: MATCH })).rejects.toMatchObject({
        reason: 'flag',
      });
    });

    it('answers 404 for a match that is not an active one of yours', async () => {
      const { subject, store } = service({ counterpart: null });

      await expect(subject.create(ACTOR, { type: 'date', matchId: MATCH })).rejects.toMatchObject({
        reason: 'not_found',
      });
      expect(store.insertCalls).toBe(0);
    });

    it('refuses a match on a Meetup draft', async () => {
      const { subject } = service();

      await expect(subject.create(ACTOR, { type: 'meetup', matchId: MATCH })).rejects.toMatchObject(
        {
          reason: 'not_supported',
        },
      );
    });

    it('answers a second Suggest a Date with the first draft, apart from the product draft', async () => {
      const { subject, store } = service();

      const first = await subject.create(ACTOR, { type: 'date', matchId: MATCH });
      const second = await subject.create(ACTOR, { type: 'date', matchId: MATCH });
      const product = await subject.create(ACTOR, { type: 'date', fromProductId: PRODUCT });

      expect(second.id).toBe(first.id);
      expect(product.id).not.toBe(first.id);
      expect(store.insertCalls).toBe(2);
    });
  });

  describe('reading and discarding', () => {
    it('answers 404 for somebody else’s draft rather than 403', async () => {
      // A 403 would confirm a draft exists at that id, which says who has been
      // looking at what.
      const { subject, store } = service();
      store.rows.set(DRAFT, draftRow({ createdBy: OTHER_USER }));

      await expect(subject.get(USER, DRAFT)).rejects.toBeInstanceOf(EventDraftRejectedError);
      await expect(subject.remove(USER, DRAFT)).rejects.toBeInstanceOf(EventDraftRejectedError);
      expect(store.rows.has(DRAFT)).toBe(true);
    });

    it('discards one of your own', async () => {
      const { subject, store } = service();
      store.rows.set(DRAFT, draftRow());

      await subject.remove(USER, DRAFT);

      expect(store.rows.has(DRAFT)).toBe(false);
    });
  });
});

/*
 * ---------------------------------------------------------------------------
 * The gate
 * ---------------------------------------------------------------------------
 */

describe('EventDraftsController', () => {
  it('gates the create route on both draft capabilities', () => {
    const gate = Reflect.getMetadata(REQUIRES_KEY, EventDraftsController.prototype.create) as {
      anyOf: string[];
      select: (request: { body?: unknown }) => string;
    };

    expect(gate.anyOf.toSorted()).toEqual(['event.create.date', 'event.create.meetup']);
  });

  it('picks the Date capability for a Date Event and the Meetup one otherwise', () => {
    // The upsell depends on this: a Free user tapping *Date Event* must get the
    // `event.create.date` refusal, not the Meetup gate's answer.
    const gate = Reflect.getMetadata(REQUIRES_KEY, EventDraftsController.prototype.create) as {
      select: (request: { body?: unknown }) => string;
    };

    expect(gate.select({ body: { type: 'date' } })).toBe(EVENT_DRAFT_FEATURE_KEYS.date);
    expect(gate.select({ body: { type: 'meetup' } })).toBe(EVENT_DRAFT_FEATURE_KEYS.meetup);
    // An unrecognised type cannot reach the guard — `@IsIn` answers first — but
    // the fallback is the narrower key, because a selector that guessed wide
    // would be a gate that guessed in the caller's favour.
    expect(gate.select({})).toBe(EVENT_DRAFT_FEATURE_KEYS.meetup);
  });

  it('leaves reading and discarding ungated', () => {
    // Reading what you already made is not creating anything, and a lapsed plan
    // must not leave drafts nobody can clear.
    for (const handler of [
      EventDraftsController.prototype.list,
      EventDraftsController.prototype.get,
      EventDraftsController.prototype.remove,
    ]) {
      expect(Reflect.getMetadata(REQUIRES_KEY, handler)).toBeUndefined();
    }
  });

  it('translates the domain refusal into a 404', async () => {
    const controller = new EventDraftsController({
      get: vi.fn().mockRejectedValue(new EventDraftRejectedError('not_found', 'No such draft.')),
    } as never);

    await expect(controller.get({ id: USER } as never, { draftId: DRAFT })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  describe('the create body', () => {
    it('accepts the two fields PDD §7 step 5 names', async () => {
      const dto = plainToInstance(CreateEventDraftDto, { fromProductId: PRODUCT, type: 'date' });

      expect(await validate(dto)).toEqual([]);
    });

    it('accepts a match in place of a product (P69), and refuses neither', async () => {
      expect(
        await validate(plainToInstance(CreateEventDraftDto, { matchId: MATCH, type: 'date' })),
      ).toEqual([]);
      expect(
        (await validate(plainToInstance(CreateEventDraftDto, { type: 'date' }))).map(
          (error) => error.property,
        ),
      ).toEqual(['fromProductId']);
    });

    it('refuses a type outside the two', async () => {
      const dto = plainToInstance(CreateEventDraftDto, { fromProductId: PRODUCT, type: 'party' });

      expect((await validate(dto)).map((error) => error.property)).toEqual(['type']);
    });

    it('declares no field the server derives', () => {
      // `whitelist` strips them at the pipe; this asserts the DTO never offered
      // them. `venueBusinessId` left this list in P43: a caller may now
      // *preselect* a venue ("Create Event here"), which the service checks with
      // `VenueService.isEligibleVenue` exactly as it checks the derived one.
      for (const derived of ['categoryId', 'currency', 'themeProductIds']) {
        expect(CreateEventDraftDto.prototype).not.toHaveProperty(derived);
      }
    });
  });
});

/*
 * ---------------------------------------------------------------------------
 * `AUTH-6`
 * ---------------------------------------------------------------------------
 */

describe('EventDraftDataRightsContributor', () => {
  function contributor() {
    const store = new FakeStore();
    const registered: { name: string }[] = [];
    // P43 widened the contributor to the whole aggregate. These cases pin the
    // draft half, so the event store has nothing in it.
    const events = {
      deleteParticipationsFor: async () => 0,
      deleteHostingsFor: async () => 0,
      organizedBy: async () => [],
      participationsOf: async () => [],
      delete: async () => undefined,
      update: async () => undefined,
    };
    const dataSource = {
      transaction: async (run: (manager: unknown) => Promise<unknown>) => run({}),
    };
    const subject = new EventDraftDataRightsContributor(
      store as never,
      {
        register: (entry: { name: string }) => registered.push(entry),
      } as never,
      events as never,
      { deleteForOwner: async () => 0, listFor: async () => ({ rows: [], total: 0 }) } as never,
      { eraseUser: async () => 0, forUser: async () => [] } as never,
      dataSource as never,
    );
    subject.onModuleInit();
    return { subject, store, registered };
  }

  it('registers under the module’s own name', () => {
    const { registered } = contributor();

    expect(registered.map((entry) => entry.name)).toEqual(['event']);
  });

  it('deletes a person’s drafts, converted ones included', async () => {
    /*
     * A converted draft's provenance is duplicated on the event itself
     * (`events.created_from_product_id`), so removing it loses nothing the
     * platform needs and removes a row that names a person.
     */
    const { store, registered } = contributor();
    store.rows.set('a', draftRow({ id: 'a' }));
    store.rows.set('b', draftRow({ id: 'b', convertedEventId: 'event-1' }));
    store.rows.set('c', draftRow({ id: 'c', createdBy: OTHER_USER }));

    const erase = (registered[0] as unknown as { erase: (id: string) => Promise<unknown> }).erase;

    expect(await erase(USER)).toEqual({
      removed: {
        event_drafts: 2,
        event_participants: 0,
        event_hosts: 0,
        event_cohosts: 0,
        // P87b · `EVT-10`. A blueprint is wholly one person's, so it goes.
        event_templates: 0,
        events: 0,
      },
      retained: { events: 0 },
    });
    expect([...store.rows.keys()]).toEqual(['c']);
  });

  it('is idempotent — a redelivered erasure job removes nothing and reports zero', async () => {
    const { registered } = contributor();
    const erase = (registered[0] as unknown as { erase: (id: string) => Promise<unknown> }).erase;

    await erase(USER);

    expect(await erase(USER)).toEqual({
      removed: {
        event_drafts: 0,
        event_participants: 0,
        event_hosts: 0,
        event_cohosts: 0,
        event_templates: 0,
        events: 0,
      },
      retained: { events: 0 },
    });
  });

  it('exports what it holds, and nothing about anybody else', async () => {
    const { store, registered } = contributor();
    store.rows.set('a', draftRow({ id: 'a' }));
    store.rows.set('c', draftRow({ id: 'c', createdBy: OTHER_USER }));

    const exportFor = (registered[0] as unknown as { exportFor: (id: string) => Promise<unknown> })
      .exportFor;

    expect(await exportFor(USER)).toEqual({
      cohostings: [],
      eventDrafts: [
        {
          id: 'a',
          type: 'meetup',
          fromProductId: PRODUCT,
          matchId: null,
          themeProductIds: [PRODUCT],
          venueBusinessId: BUSINESS,
          createdAt: '2026-09-10T00:00:00.000Z',
          convertedEventId: null,
        },
      ],
      eventTemplates: [],
      organizedEvents: [],
      participations: [],
    });
  });
});

describe('EventDraftService — a combination of the product (TASK-294)', () => {
  const NAVY_M = '29429429-4aaa-4aaa-8aaa-294294294001';
  const navyM = {
    kind: 'variant',
    id: NAVY_M,
    label: 'Navy / M',
    priceMinor: 125_000,
    stockStatus: 'in_stock',
  };

  it('stores the combination a Create Event press named on the draft', async () => {
    const { subject, store, products } = service({ saleVariant: navyM });
    const draft = await subject.create(ACTOR, {
      type: 'meetup',
      fromProductId: PRODUCT,
      variantId: NAVY_M,
    });
    expect(products.saleVariant).toHaveBeenCalledWith(PRODUCT, NAVY_M);
    expect(store.variants.get(draft.id)).toEqual({ id: NAVY_M, label: 'Navy / M' });
  });

  it('refuses one that cannot be bought, and an option with no product', async () => {
    const { subject, store } = service();
    await expect(
      subject.create(ACTOR, { type: 'meetup', fromProductId: PRODUCT, variantId: NAVY_M }),
    ).rejects.toMatchObject({ reason: 'variant_unavailable' });
    expect(store.insertCalls).toBe(0);
    await expect(
      service({ saleVariant: navyM }).subject.create(ACTOR, {
        type: 'date',
        matchId: MATCH,
        variantId: NAVY_M,
      }),
    ).rejects.toMatchObject({ reason: 'not_supported' });
  });

  it('asks nothing of the port when no combination is named', async () => {
    const { subject, store, products } = service();
    await subject.create(ACTOR, { type: 'meetup', fromProductId: PRODUCT });
    expect(products.saleVariant).not.toHaveBeenCalled();
    expect(store.variants.size).toBe(0);
  });
});
