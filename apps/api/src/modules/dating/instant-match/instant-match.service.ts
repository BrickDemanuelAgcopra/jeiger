/**
 * Instant Match at an event — the rules applied (P87c · `EVT-10`; feature map
 * §11 row 14; ADR-108).
 *
 * ## Two acts, and what each one asks
 *
 * **Minting** a code is the holder saying "I am here and open to meeting
 * somebody". It asks the `instant_match` flag, their own Date Mode *with the
 * request's place* (so a region that requires a photo verification applies —
 * P75's rule, which `matchFactsOf` does not carry), that the event is one
 * Instant Match runs at, and that they are on its attendee list. It does
 * **not** ask the window: the screen has to be able to say "opens at 19:00",
 * and a refusal cannot say that.
 *
 * **Scanning** is the other attendee answering. It asks the flag, the code's
 * shape, the event rules and their own place on the list *before* any lookup;
 * then the code, scoped to its event; then the holder's place on the list;
 * then the dating engine's own question — `SwipeService.assertSwipeable`,
 * which is where Date Mode, a block either way and "that person is not
 * available" already live. Nothing here restates those: a second opinion on
 * who may be shown to whom is the one that leaks.
 *
 * ## Why showing the code is enough
 *
 * The holder presses nothing when the scan happens, so the credential carries
 * the consent by itself — which is why it is **single-use**, minted afresh for
 * each person, and why a mint replaces whatever the holder was showing
 * (ADR-054's rotation). One showing is one agreement to meet one person.
 *
 * ## No like is written
 *
 * A scan makes a **match**, not a like. `dating_swipes` is untouched and
 * `matches.origin` records `event_qr`, because fabricating a like to reach
 * the existing creation path would be putting words in somebody's mouth — and
 * the feed exclusion that matters (`MatchExclusionContributor`) covers every
 * counterpart whatever the origin.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  instantMatchDecision,
  instantMatchEventEligible,
  instantMatchWindow,
  isWithinInstantMatchWindow,
  looksLikeDatingCode,
  type EventDatingCode,
  type InstantMatchResult,
  type InstantMatchRules,
  type InstantMatchWindow,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { EventAttendanceRegistry } from '../../event/calendar/event-attendance.registry.js';
import {
  EVENT_RSVPS,
  type EventRsvpFacts,
  type EventRsvpsPort,
} from '../../event/rsvps/event-rsvps.port.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  DATING_PROFILES,
  type DatingProfiles,
} from '../../profile/directory/dating-profiles.port.js';
import {
  datingCodeNotFound,
  datingCodeUsed,
  DatingRejectedError,
  instantMatchEventNotFound,
  instantMatchRefused,
  modeOff,
  surfaceOff,
} from '../dating-errors.js';
import { configContextOf, flagContextOf, placeOf, type DatingActor } from '../dating.types.js';
import { MatchService } from '../matches/match.service.js';
import { SwipeService } from '../swipes/swipe.service.js';
import { hashDatingCode, mintDatingCode } from './dating-code.token.js';
import { InstantMatchStore } from './instant-match.store.js';

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

@Injectable()
export class InstantMatchService {
  private readonly logger = new Logger(InstantMatchService.name);

  constructor(
    private readonly store: InstantMatchStore,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly attendance: EventAttendanceRegistry,
    private readonly matches: MatchService,
    private readonly swipes: SwipeService,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    @Inject(DATING_PROFILES) private readonly profiles: DatingProfiles,
  ) {}

  /*
   * --------------------------------------------------------------- the holder
   */

  /**
   * Mint this account's dating code for an event, **replacing** whatever it
   * had. The code is returned here and nowhere else; only its SHA-256 is
   * stored, and the previous one — spent or not — stops working.
   */
  async mint(actor: DatingActor, eventId: string, now = new Date()): Promise<EventDatingCode> {
    const facts = await this.requireEvent(actor, eventId);
    await this.assertOn(actor);
    await this.assertInDateMode(actor, now);

    const rules = await this.rulesFor(actor);
    if (!instantMatchEventEligible(facts.type, facts.status, rules)) {
      throw instantMatchRefused('event_not_eligible', null);
    }
    const window = instantMatchWindow(facts.startsAt, facts.durationMin, rules);
    if (!(await this.attendingAmong(eventId, [actor.userId])).has(actor.userId)) {
      throw instantMatchRefused('scanner_not_attending', isoWindow(window));
    }

    const minted = mintDatingCode();
    const row = await this.store.mint(eventId, actor.userId, minted.hash, now);
    return {
      eventId,
      code: minted.code,
      issuedAt: row.issuedAt.toISOString(),
      opensAt: window?.opensAt.toISOString() ?? null,
      closesAt: window?.closesAt.toISOString() ?? null,
      open: isWithinInstantMatchWindow(window, now),
    };
  }

  /*
   * -------------------------------------------------------------- the scanner
   */

  /** Somebody scanned a code off another attendee's screen. */
  async scan(
    actor: DatingActor,
    eventId: string,
    code: string,
    now = new Date(),
  ): Promise<InstantMatchResult> {
    const facts = await this.requireEvent(actor, eventId);
    await this.assertOn(actor);

    // Refused on its shape before any lookup, so a phone pointed at somebody
    // else's QR costs a regular expression rather than a query (ADR-054).
    if (!looksLikeDatingCode(code)) throw datingCodeNotFound();

    const rules = await this.rulesFor(actor);
    const window = instantMatchWindow(facts.startsAt, facts.durationMin, rules);
    const scannerAttending = (await this.attendingAmong(eventId, [actor.userId])).has(actor.userId);
    this.assertDecision({ facts, rules, scannerAttending, now }, window);

    // Scoped to its event: a real code presented under another event's id is a
    // forged code, and answers the same as one that never existed.
    const row = await this.store.findByHash(eventId, hashDatingCode(code));
    if (row === undefined) throw datingCodeNotFound();
    if (row.userId === actor.userId) {
      throw new DatingRejectedError('invalid', 'That is your own code.');
    }

    /*
     * A code this same scanner already spent answers the match it made. The
     * alternative — a 409 — would turn a retried request into a lost match,
     * and the row already records that these two are the pair it is about.
     */
    if (row.usedAt !== null) {
      if (row.usedBy !== actor.userId || row.matchId === null) throw datingCodeUsed();
      return { match: await this.matches.get(actor, row.matchId, now), created: false };
    }

    const holderAttending = (await this.attendingAmong(eventId, [row.userId])).has(row.userId);
    this.assertDecision({ facts, rules, scannerAttending, holderAttending, now }, window);

    // Date Mode (both), a block either way, and "that person is not
    // available" — the dating engine's own question, asked its own way.
    await this.swipes.assertSwipeable(actor, row.userId, now);

    const outcome = await this.matches.createFromEventScan(
      {
        holderId: row.userId,
        scannerId: actor.userId,
        eventId,
        claim: async (manager, matchId) => {
          if (!(await this.store.claim(manager, row.id, actor.userId, matchId, now))) {
            throw datingCodeUsed();
          }
        },
      },
      now,
    );
    if ('skipped' in outcome) {
      // `mode_off` and `no_profile` cannot reach here — `assertSwipeable` asked
      // both a moment ago — and `unmatched` is a pair one of them ended, which
      // is answered the way a block is: the same sentence, saying nothing.
      throw new DatingRejectedError('not_found', 'That person is not available.');
    }

    return {
      match: await this.matches.get(actor, outcome.match.id, now),
      created: outcome.created,
    };
  }

  /*
   * ----------------------------------------------------------------- private
   */

  private async requireEvent(actor: DatingActor, eventId: string): Promise<EventRsvpFacts> {
    const facts = await this.events.visibleTo(actor.userId, eventId);
    if (facts === undefined) throw instantMatchEventNotFound();
    return facts;
  }

  /** The flag, asked at both acts that begin something and at neither read (P82b). */
  private async assertOn(actor: DatingActor): Promise<void> {
    let on: boolean;
    try {
      on = await this.flags.isOn('instant_match', flagContextOf(actor));
    } catch (error) {
      // Every flag failure resolves off (CLAUDE.md, flags).
      this.logger.warn(`could not resolve instant_match: ${messageOf(error)}`);
      on = false;
    }
    if (!on) throw surfaceOff();
  }

  /**
   * The person acting is in Date Mode **here** — `viewerFactsOf` with the
   * request's place, so a region that makes a photo verification a
   * precondition of Date Mode applies to Instant Match too (P75). The other
   * person's Date Mode is `assertSwipeable`'s and `createFromEventScan`'s.
   */
  private async assertInDateMode(actor: DatingActor, now: Date): Promise<void> {
    const viewer = await this.profiles.viewerFactsOf(actor.userId, now, placeOf(actor));
    if (viewer === null || !viewer.datingEnabled) throw modeOff(viewer?.requires);
  }

  private async rulesFor(actor: DatingActor): Promise<InstantMatchRules> {
    return this.config.get('dating.instant_match_rules', configContextOf(actor));
  }

  private assertDecision(
    input: {
      readonly facts: EventRsvpFacts;
      readonly rules: InstantMatchRules;
      readonly scannerAttending: boolean;
      readonly holderAttending?: boolean;
      readonly now: Date;
    },
    window: InstantMatchWindow | null,
  ): void {
    const decision = instantMatchDecision({
      eventType: input.facts.type,
      eventStatus: input.facts.status,
      startsAt: input.facts.startsAt,
      durationMin: input.facts.durationMin,
      rules: input.rules,
      scannerAttending: input.scannerAttending,
      holderAttending: input.holderAttending,
      now: input.now,
    });
    if (decision !== 'match') throw instantMatchRefused(decision, isoWindow(window));
  }

  /**
   * Who is on the list, through the registry `modules/rsvp` contributes to —
   * this module may not read `rsvps`. **A source that cannot answer refuses
   * the act**: an empty attendee list would read as "you are not on the list"
   * to somebody standing in the room, and a 503 says what actually happened.
   */
  private async attendingAmong(
    eventId: string,
    userIds: readonly string[],
  ): Promise<ReadonlySet<string>> {
    try {
      return await this.attendance.attendingAmong(eventId, userIds);
    } catch (error) {
      this.logger.warn(`could not read the attendee list for ${eventId}: ${messageOf(error)}`);
      throw new DatingRejectedError('unavailable', 'Instant Match is unavailable right now.');
    }
  }
}

/** The window as a client reads it, or `null` for an event with no start. */
function isoWindow(
  window: InstantMatchWindow | null,
): { readonly opensAt: string; readonly closesAt: string } | null {
  return window === null
    ? null
    : { opensAt: window.opensAt.toISOString(), closesAt: window.closesAt.toISOString() };
}
