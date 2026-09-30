/**
 * Host mode — the restaurant's skills on an AI receptionist call (P99b ·
 * `AIP-1`, `RST-1`, `RST-2`, `RST-3`; feature map §23 row 2; ADR-134).
 *
 * The receptionist (`modules/ai/receptionist`) answers the phone; the book,
 * the line and the menus are this module's. So this module registers **skills**
 * with `ReceptionistSkillRegistry` (ADR-133 §4): the model proposes one with an
 * input, the registry runs it, and the caller hears what it answers. Nothing
 * here reads a call, and the receptionist reads none of these tables.
 *
 * ## Every skill goes through the path a guest's own act takes
 *
 * A booking is `ReservationService.bookByPhone` — the owner's
 * `can('reservations')`, the book's rules and policy, `reservationFit` under
 * the venue lock — with the caller's number as the guest's contact; a change or
 * a cancellation needs the confirmation code **and** that number. A waitlist
 * party is `WaitlistService.join` with the source `phone` and the caller's
 * number, so its status link is texted exactly as a kiosk party's is. The wait
 * is the waitlist's own `summary` — P81's heuristic, never a model call per
 * ring. A dietary answer reads P98's menus against the `dietary` catalogue;
 * an ordering link is P98's, texted as a `phone` referral.
 *
 * ## Each asks its own capability, of the owner
 *
 * `availableFor` is what the model is offered, and it asks what the act asks:
 * the `restaurant` flag for the listing's market, and — for everything that
 * draws on the book or the line — the owner's `can('reservations')`.
 * Cancelling asks only the flag, because a guest's cancel is never gated. The
 * state of the book is **not** availability: a closed waitlist, a full room or
 * a guaranteed area that is taken is a refusal the caller **hears**, in their
 * language, with the nearest free times where there are any — never a
 * dropped turn.
 *
 * ## The model's input is untrusted
 *
 * Every input is parsed with a `.strict()` schema from `@jeiger/contracts`
 * (`host.ts`); what does not parse is "I didn't catch all the details", and a
 * refusal this file does not recognise is thrown, which the registry speaks as
 * "I can't do that by phone".
 */

import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  HOST_MODE_PHRASE,
  HOST_MAX_DISHES_SPOKEN,
  HOST_REFUSAL_PHRASE,
  HOST_SKILLS,
  HostBookInputSchema,
  HostCancelInputSchema,
  HostCurrentWaitInputSchema,
  HostDietaryInputSchema,
  HostJoinWaitlistInputSchema,
  HostModifyInputSchema,
  HostOrderLinkInputSchema,
  ReceptionistHttpsUrlSchema,
  RESERVATION_REFUSALS,
  dietaryLabelsFor,
  dishesMarked,
  findDish,
  hostInstant,
  hostPhraseFor,
  localDateOf,
  matchDietaryMark,
  matchSpokenName,
  nearestStarts,
  normaliseReservationCode,
  refusalOffersAlternatives,
  spokenCode,
  spokenList,
  spokenTime,
  spokenWhen,
  zonedPartsOf,
  type FlagContext,
  type HostPhraseKey,
  type HostPhrases,
  type ReceptionistSkillResult,
  type ReservationRefusal,
} from '@jeiger/contracts';

import type { ServiceProviderFacts } from '../../business/service-providers/service-providers.port.js';
import {
  ReceptionistSkillRegistry,
  type ReceptionistSkill,
  type ReceptionistSkillCall,
} from '../../ai/receptionist/receptionist-skill.registry.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { MenuService } from '../menus/menu.service.js';
import { OrderingService } from '../ordering/ordering.service.js';
import { RestaurantCapabilities } from '../restaurant-capabilities.service.js';
import { RestaurantRejectedError } from '../restaurant.errors.js';
import { ReservationAvailabilityService } from '../reservations/reservation-availability.service.js';
import {
  ReservationService,
  type PhoneCaller,
  type PhoneReservation,
} from '../reservations/reservation.service.js';
import { WaitlistService } from '../waitlist/waitlist.service.js';

type SkillInput = Readonly<Record<string, string | number | boolean>>;

/** What every skill of one business reads before it answers. */
interface HostAccess {
  readonly facts: ServiceProviderFacts | undefined;
  /** The listing's market, for the `restaurant` flag — a caller brings no request context. */
  readonly flags: FlagContext;
  readonly restaurantOn: boolean;
  readonly reservations: boolean;
}

/** The answer a skill gives, before the phrase book turns it into words. */
type Say = (key: HostPhraseKey, variables?: Readonly<Record<string, string>>) => string;

@Injectable()
export class HostSkills implements OnModuleInit {
  private readonly logger = new Logger(HostSkills.name);
  /** In-flight reads by business: one turn asks every skill at once, and they share one read. */
  private readonly inFlight = new Map<string, Promise<HostAccess>>();

  constructor(
    private readonly registry: ReceptionistSkillRegistry,
    private readonly reservations: ReservationService,
    private readonly availability: ReservationAvailabilityService,
    private readonly waitlist: WaitlistService,
    private readonly menus: MenuService,
    private readonly ordering: OrderingService,
    private readonly capabilities: RestaurantCapabilities,
    private readonly config: ConfigStore,
  ) {}

  onModuleInit(): void {
    for (const skill of this.skills()) this.registry.register(skill);
  }

  /** The seven Host skills, as the registry takes them. */
  skills(): ReceptionistSkill[] {
    const onTheBook = async (businessId: string) => {
      const access = await this.access(businessId);
      return access.restaurantOn && access.reservations;
    };
    const onTheListing = async (businessId: string) => (await this.access(businessId)).restaurantOn;
    return [
      {
        key: HOST_SKILLS.book,
        description:
          'Book a table. Inputs: date (YYYY-MM-DD, today, tomorrow or an English weekday), time (like 19:30 or 7:30pm), partySize, name; optional area (a seating area by name), guaranteeArea (true only when the caller will take no other area), requests. Read the details back and get a yes before booking. The confirmation is texted to the number they call from.',
        availableFor: onTheBook,
        run: (input, call) => this.book(input, call),
      },
      {
        key: HOST_SKILLS.modify,
        description:
          'Change a booking. Inputs: code (the six-character confirmation code from their text), and any of date, time, partySize, area, guaranteeArea. Only a booking made on the number they call from can be changed.',
        availableFor: onTheBook,
        run: (input, call) => this.modify(input, call),
      },
      {
        key: HOST_SKILLS.cancel,
        description:
          'Cancel a booking. Input: code (the six-character confirmation code from their text). Only a booking made on the number they call from can be cancelled.',
        availableFor: onTheListing,
        run: (input, call) => this.cancel(input, call),
      },
      {
        key: HOST_SKILLS.joinWaitlist,
        description:
          'Put the caller’s party on the waitlist for a table now. Inputs: partySize, name. Their place is texted to the number they call from.',
        availableFor: onTheBook,
        run: (input, call) => this.joinWaitlist(input, call),
      },
      {
        key: HOST_SKILLS.currentWait,
        description: 'Say how long the wait for a table is right now. No inputs.',
        availableFor: onTheBook,
        run: (input, call) => this.currentWait(input, call),
      },
      {
        key: HOST_SKILLS.dietary,
        description:
          'Answer a dietary question from the menu. Inputs: mark (a dietary word such as vegan or gluten free) and/or dish (a dish’s name).',
        availableFor: onTheListing,
        run: (input, call) => this.dietary(input, call),
      },
      {
        key: HOST_SKILLS.orderLink,
        description:
          'Text the caller the link to order online. Optional input: mode (takeout, delivery or catering; takeout when not said).',
        availableFor: async (businessId) => {
          const access = await this.access(businessId);
          if (!access.restaurantOn) return false;
          const offered = await Promise.all(
            (['takeout', 'delivery', 'catering'] as const).map((mode) =>
              this.ordering.offersByPhone(businessId, mode, access.flags),
            ),
          );
          return offered.some(Boolean);
        },
        run: (input, call) => this.orderLink(input, call),
      },
    ];
  }

  /* ------------------------------------------------------------ reservations */

  private async book(
    input: SkillInput,
    call: ReceptionistSkillCall,
  ): Promise<ReceptionistSkillResult> {
    const say = await this.voice(call.language);
    const parsed = HostBookInputSchema.safeParse(input);
    if (!parsed.success) return spoken(say('needDetails'));
    if (call.callerNumber === null) return spoken(say('needNumber'));
    const request = parsed.data;
    const access = await this.access(call.businessId);
    const timezone = access.facts?.timezone ?? null;
    if (timezone === null) return spoken(say('notAccepting'));
    const startsAt = hostInstant(timezone, request.date, request.time, call.now);
    if (startsAt === null) return spoken(say('needDetails'));

    const area = await this.areaNamed(call.businessId, request.area, access.flags);
    if (area.kind === 'unknown') {
      return spoken(
        say('unknownArea', { area: request.area ?? '', areas: area.names(call.language) }),
      );
    }
    const guaranteed = area.id !== null && request.guaranteeArea === true;
    const caller = this.caller(call, access);
    try {
      const booked = await this.reservations.bookByPhone(
        caller,
        {
          startsAt,
          partySize: request.partySize,
          guestName: request.name,
          areaId: area.id,
          guaranteeArea: guaranteed,
          specialRequests: request.requests ?? null,
        },
        call.now,
      );
      return spoken(
        say('booked', {
          ...this.described(booked, call.language, say),
          name: booked.row.guestName ?? request.name,
          code: spokenCode(booked.row.code),
        }),
      );
    } catch (error) {
      return this.refused(error, say, call, access, {
        startsAt,
        partySize: request.partySize,
        area: guaranteed ? { id: area.id, name: area.name } : null,
        timezone,
      });
    }
  }

  private async modify(
    input: SkillInput,
    call: ReceptionistSkillCall,
  ): Promise<ReceptionistSkillResult> {
    const say = await this.voice(call.language);
    const parsed = HostModifyInputSchema.safeParse(input);
    if (!parsed.success) return spoken(say('needDetails'));
    if (call.callerNumber === null) return spoken(say('needNumber'));
    const request = parsed.data;
    const access = await this.access(call.businessId);
    const caller = this.caller(call, access);

    let current: PhoneReservation;
    try {
      current = await this.reservations.findByPhone(caller, request.code);
    } catch (error) {
      if (isRefusal(error, 'not_found')) {
        return spoken(say('notFound', { code: codeSaid(request.code) }));
      }
      throw error;
    }
    const timezone = current.timezone;
    let startsAt: Date | null = null;
    if (request.date !== undefined || request.time !== undefined) {
      const local = zonedPartsOf(timezone, current.row.startsAt);
      startsAt = hostInstant(
        timezone,
        request.date ?? localDateOf(timezone, current.row.startsAt),
        request.time ?? `${local.hour}:${String(local.minute).padStart(2, '0')}`,
        call.now,
      );
      if (startsAt === null) return spoken(say('needDetails'));
    }
    const area = await this.areaNamed(call.businessId, request.area, access.flags);
    if (area.kind === 'unknown') {
      return spoken(
        say('unknownArea', { area: request.area ?? '', areas: area.names(call.language) }),
      );
    }
    const change = {
      ...(startsAt === null ? {} : { startsAt: startsAt.toISOString() }),
      ...(request.partySize === undefined ? {} : { partySize: request.partySize }),
      ...(area.id === null ? {} : { areaId: area.id }),
      ...(request.guaranteeArea === undefined ? {} : { guaranteeArea: request.guaranteeArea }),
    };
    const partySize = request.partySize ?? current.row.partySize;
    const target = startsAt ?? current.row.startsAt;
    try {
      const moved = await this.reservations.modifyByPhone(caller, request.code, change, call.now);
      return spoken(say('modified', this.described(moved, call.language, say)));
    } catch (error) {
      if (isRefusal(error, 'not_modifiable')) return spoken(say('notModifiable'));
      // Gone from under us between the read and the lock: the same answer as a wrong code.
      if (isRefusal(error, 'not_found')) {
        return spoken(say('notFound', { code: codeSaid(request.code) }));
      }
      // The area the moved booking would insist on: the one named now, else its own.
      const areaId = area.id ?? current.row.requestedAreaId;
      const insists = (request.guaranteeArea ?? current.row.areaGuaranteed) && areaId !== null;
      return this.refused(error, say, call, access, {
        startsAt: target,
        partySize,
        area: insists ? { id: areaId, name: area.name ?? current.areaName } : null,
        timezone,
      });
    }
  }

  private async cancel(
    input: SkillInput,
    call: ReceptionistSkillCall,
  ): Promise<ReceptionistSkillResult> {
    const say = await this.voice(call.language);
    const parsed = HostCancelInputSchema.safeParse(input);
    if (!parsed.success) return spoken(say('needDetails'));
    if (call.callerNumber === null) return spoken(say('needNumber'));
    const access = await this.access(call.businessId);
    try {
      const cancelled = await this.reservations.cancelByPhone(
        this.caller(call, access),
        parsed.data.code,
        call.now,
      );
      if (cancelled.already) return spoken(say('alreadyCancelled'));
      const when = spokenWhen(call.language, cancelled.timezone, cancelled.row.startsAt);
      return spoken(say(cancelled.row.lateCancel ? 'cancelledLate' : 'cancelled', { when }));
    } catch (error) {
      if (isRefusal(error, 'not_found')) {
        return spoken(say('notFound', { code: codeSaid(parsed.data.code) }));
      }
      if (isRefusal(error, 'invalid_transition')) return spoken(say('notModifiable'));
      throw error;
    }
  }

  /**
   * A refusal from the book, spoken: the rule it broke, and — when the problem
   * is the time — the nearest starts that party could have (in the guaranteed
   * area, when one was insisted on). A refusal this file does not know is
   * thrown, and the registry speaks "I can't do that by phone".
   */
  private async refused(
    error: unknown,
    say: Say,
    call: ReceptionistSkillCall,
    access: HostAccess,
    asked: {
      readonly startsAt: Date;
      readonly partySize: number;
      readonly area: { readonly id: string | null; readonly name: string | null } | null;
      readonly timezone: string;
    },
  ): Promise<ReceptionistSkillResult> {
    if (!(error instanceof RestaurantRejectedError)) throw error;
    const partySize = String(asked.partySize);
    switch (error.reason) {
      case 'slot_refused': {
        const refusal = refusalOf(error.details['slot']);
        if (refusal === null) throw error;
        const when = spokenWhen(call.language, asked.timezone, asked.startsAt);
        const sentence = say(HOST_REFUSAL_PHRASE[refusal], {
          partySize,
          when,
          area: asked.area?.name ?? '',
        });
        if (!refusalOffersAlternatives(refusal)) return spoken(sentence);
        const others = await this.otherStarts(call, access, asked);
        if (others.length === 0) return spoken(sentence);
        const times = spokenList(
          call.language,
          others.map((start) => spokenTime(call.language, asked.timezone, start)),
          'disjunction',
        );
        return spoken(`${sentence} ${say('alternatives', { times })}`);
      }
      case 'card_required':
        return spoken(say('cardRequired', { partySize }));
      case 'too_many_reservations':
        return spoken(say('tooManyBookings'));
      case 'not_modifiable':
        return spoken(say('notModifiable'));
      case 'invalid':
        return spoken(
          error.details['field'] === 'partySize'
            ? say('partyTooLarge', { partySize })
            : say('needDetails'),
        );
      case 'disabled':
      case 'not_found':
      case 'not_eligible':
      case 'not_accepting':
      case 'unconfigured':
      case 'no_timezone':
        return spoken(say('notAccepting'));
      default:
        throw error;
    }
  }

  /** The starts on the asked date nearest the asked time — the offer the Reserve page makes. */
  private async otherStarts(
    call: ReceptionistSkillCall,
    access: HostAccess,
    asked: {
      readonly startsAt: Date;
      readonly partySize: number;
      readonly area: { readonly id: string | null } | null;
      readonly timezone: string;
    },
  ): Promise<Date[]> {
    try {
      const day = await this.availability.availability(
        call.businessId,
        localDateOf(asked.timezone, asked.startsAt),
        asked.partySize,
        access.flags,
        call.now,
      );
      const areaId = asked.area?.id ?? null;
      const starts = day.slots
        .filter((slot) => areaId === null || slot.areaIds.includes(areaId))
        .map((slot) => new Date(slot.startsAt));
      return nearestStarts(starts, asked.startsAt);
    } catch (error) {
      this.logger.warn(
        `no other starts for call ${call.callId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return [];
    }
  }

  /**
   * A seating area the caller named: `null` id when none was named; `unknown`
   * (with the names there are) when the words match no active area, or match
   * two (`matchSpokenName`).
   */
  private async areaNamed(
    businessId: string,
    words: string | undefined,
    flags: FlagContext,
  ): Promise<
    | { readonly kind: 'none' | 'found'; readonly id: string | null; readonly name: string | null }
    | { readonly kind: 'unknown'; readonly names: (locale: string) => string }
  > {
    if (words === undefined) return { kind: 'none', id: null, name: null };
    const { areas } = await this.availability.options(businessId, flags);
    const match = matchSpokenName(words, areas, (area) => area.name);
    if (match !== null) return { kind: 'found', id: match.id, name: match.name };
    return {
      kind: 'unknown',
      names: (locale) =>
        spokenList(
          locale,
          areas.map((area) => area.name),
        ),
    };
  }

  /** `partySize`, `when` and `area` for a booking's sentence, in the caller's language. */
  private described(booking: PhoneReservation, language: string, say: Say): Record<string, string> {
    return {
      partySize: String(booking.row.partySize),
      when: spokenWhen(language, booking.timezone, booking.row.startsAt),
      // The space is added here, not written into the phrase: the phrase book's
      // schema trims every sentence, so a stored row never keeps a leading one
      // (P99d found `…at 7:00 PMin Patio` on a seeded database).
      area: booking.areaName === null ? '' : ` ${say('inArea', { area: booking.areaName })}`,
    };
  }

  /* ---------------------------------------------------------------- the line */

  private async joinWaitlist(
    input: SkillInput,
    call: ReceptionistSkillCall,
  ): Promise<ReceptionistSkillResult> {
    const say = await this.voice(call.language);
    const parsed = HostJoinWaitlistInputSchema.safeParse(input);
    if (!parsed.success) return spoken(say('needDetails'));
    if (call.callerNumber === null) return spoken(say('needNumber'));
    const access = await this.access(call.businessId);
    const partySize = String(parsed.data.partySize);
    try {
      const joined = await this.waitlist.join(
        {
          userId: null,
          flags: access.flags,
          source: 'phone',
          actor: { type: 'system', id: null },
          locale: call.language,
        },
        call.businessId,
        {
          partySize: parsed.data.partySize,
          guestName: parsed.data.name,
          phone: call.callerNumber,
          note: null,
          requests: [],
        },
        call.now,
      );
      const { position, estimatedWaitMinutes } = joined.party;
      const variables = { name: parsed.data.name, position: String(position ?? 1) };
      return spoken(
        estimatedWaitMinutes === null
          ? say('waitlistJoinedNoEstimate', variables)
          : say('waitlistJoined', { ...variables, minutes: String(estimatedWaitMinutes) }),
      );
    } catch (error) {
      if (!(error instanceof RestaurantRejectedError)) throw error;
      switch (error.reason) {
        case 'already_waiting':
          return spoken(say('alreadyWaiting'));
        case 'waitlist_full':
          return spoken(say('waitlistFull'));
        case 'invalid':
          return spoken(
            error.details['field'] === 'partySize'
              ? say('partyTooLarge', { partySize })
              : say('needDetails'),
          );
        case 'waitlist_closed':
        case 'disabled':
        case 'not_eligible':
        case 'not_found':
          return spoken(say('waitlistClosed'));
        default:
          throw error;
      }
    }
  }

  /** The waitlist's own summary: P81's heuristic over the line, never a model call. */
  private async currentWait(
    input: SkillInput,
    call: ReceptionistSkillCall,
  ): Promise<ReceptionistSkillResult> {
    const say = await this.voice(call.language);
    if (!HostCurrentWaitInputSchema.safeParse(input).success) return spoken(say('needDetails'));
    const access = await this.access(call.businessId);
    const summary = await this.waitlist.summary(call.businessId, access.flags, call.now);
    if (!summary.open) return spoken(say('waitlistClosed'));
    if (summary.partiesWaiting === 0) return spoken(say('noWait'));
    const parties = String(summary.partiesWaiting);
    return spoken(
      summary.estimatedWaitMinutes === null
        ? say('currentWaitNoEstimate', { parties })
        : say('currentWait', { parties, minutes: String(summary.estimatedWaitMinutes) }),
    );
  }

  /* --------------------------------------------------------------- the menus */

  /**
   * A dietary question, answered from the restaurant's own menus and the
   * platform's `dietary` catalogue — a retired mark is never read out, a dish
   * named ambiguously is "I couldn't find it", and every answer ends by asking
   * the caller to tell the staff about an allergy: a menu mark is the
   * restaurant's word about a dish, not a promise about a kitchen.
   */
  private async dietary(
    input: SkillInput,
    call: ReceptionistSkillCall,
  ): Promise<ReceptionistSkillResult> {
    const say = await this.voice(call.language);
    const parsed = HostDietaryInputSchema.safeParse(input);
    if (!parsed.success) return spoken(say('needDetails'));
    const [{ menus }, marks] = await Promise.all([
      this.menus.list(call.businessId),
      this.menus.dietaryMarks(),
    ]);
    const dishes = menus.flatMap((menu) => menu.sections.flatMap((section) => section.items));
    if (dishes.length === 0) return spoken(say('noMenu'));
    const caveat = say('allergyCaveat');

    if (parsed.data.dish !== undefined) {
      const dish = findDish(parsed.data.dish, dishes);
      if (dish === null)
        return spoken(`${say('dishUnknown', { dish: parsed.data.dish })} ${caveat}`);
      const labels = dietaryLabelsFor(dish, marks);
      const sentence =
        labels.length === 0
          ? say('dishNoMarks', { dish: dish.name })
          : say('dishMarks', { dish: dish.name, marks: spokenList(call.language, labels) });
      return spoken(`${sentence} ${caveat}`);
    }

    const mark = matchDietaryMark(parsed.data.mark ?? '', marks);
    if (mark === null) {
      if (marks.length === 0) return spoken(`${say('noMenu')} ${caveat}`);
      const all = spokenList(
        call.language,
        marks.map((entry) => entry.label),
      );
      return spoken(`${say('unknownMark', { marks: all })} ${caveat}`);
    }
    const names = dishesMarked(dishes, mark.key);
    if (names.length === 0) return spoken(`${say('dietaryNone', { mark: mark.label })} ${caveat}`);
    const listed = spokenList(call.language, names.slice(0, HOST_MAX_DISHES_SPOKEN));
    return spoken(`${say('dietaryDishes', { mark: mark.label, dishes: listed })} ${caveat}`);
  }

  /** P98's ordering link for the mode, texted as a `phone` referral. */
  private async orderLink(
    input: SkillInput,
    call: ReceptionistSkillCall,
  ): Promise<ReceptionistSkillResult> {
    const say = await this.voice(call.language);
    const parsed = HostOrderLinkInputSchema.safeParse(input);
    if (!parsed.success) return spoken(say('needDetails'));
    const mode = parsed.data.mode ?? 'takeout';
    const modeWord = say(HOST_MODE_PHRASE[mode]);
    if (call.callerNumber === null) return spoken(say('needNumber'));
    const access = await this.access(call.businessId);
    const link = await this.ordering.phoneLink(call.businessId, mode, access.flags);
    if (link === null) return spoken(say('noOrderLink', { mode: modeWord }));
    if (!ReceptionistHttpsUrlSchema.safeParse(link.url).success) {
      // Only an https page is ever texted (the receptionist's rule); a provider
      // that built anything else is refused here rather than sent.
      this.logger.warn(`call ${call.callId}: the ${mode} link is not an https URL; not texted`);
      return spoken(say('noOrderLink', { mode: modeWord }));
    }
    return {
      spoken: say('orderLinkSent', { mode: modeWord }),
      link: { key: mode, url: link.url },
    };
  }

  /* ----------------------------------------------------------------- helpers */

  /**
   * The listing, its market and its two answers. A turn asks all seven skills
   * at once, so concurrent askers share one read; it is never kept past it, so
   * a plan that lapses mid-call stops the next turn.
   */
  private access(businessId: string): Promise<HostAccess> {
    const pending = this.inFlight.get(businessId);
    if (pending !== undefined) return pending;
    const read = this.readAccess(businessId).finally(() => this.inFlight.delete(businessId));
    this.inFlight.set(businessId, read);
    return read;
  }

  private async readAccess(businessId: string): Promise<HostAccess> {
    const facts = await this.capabilities.facts(businessId);
    if (facts === undefined || !facts.published) {
      return { facts, flags: {}, restaurantOn: false, reservations: false };
    }
    const flags: FlagContext = facts.country === null ? {} : { country: facts.country };
    const [restaurantOn, reservations] = await Promise.all([
      this.capabilities.flagOn(flags),
      this.capabilities.allows(facts, 'reservations'),
    ]);
    return { facts, flags, restaurantOn, reservations };
  }

  private caller(call: ReceptionistSkillCall, access: HostAccess): PhoneCaller {
    return {
      businessId: call.businessId,
      // Every caller of this is behind a `callerNumber === null` answer.
      phone: call.callerNumber ?? '',
      flags: access.flags,
    };
  }

  private async voice(language: string): Promise<Say> {
    const book: HostPhrases = await this.config.get('receptionist.host_phrases');
    return (key, variables = {}) => hostPhraseFor(book, language, key, variables);
  }
}

function spoken(text: string): ReceptionistSkillResult {
  return { spoken: text };
}

/** A code as the caller gave it, read back one character at a time — normalised when it can be. */
function codeSaid(code: string): string {
  return spokenCode(normaliseReservationCode(code) ?? code.toUpperCase().replace(/[\s-]/gu, ''));
}

function isRefusal(error: unknown, reason: RestaurantRejectedError['reason']): boolean {
  return error instanceof RestaurantRejectedError && error.reason === reason;
}

function refusalOf(value: unknown): ReservationRefusal | null {
  return (RESERVATION_REFUSALS as readonly unknown[]).includes(value)
    ? (value as ReservationRefusal)
    : null;
}
