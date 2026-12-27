/**
 * The remote waitlist — feature map §22 row 2 (P81 · `RST-1`; ADR-089 §7).
 *
 * "Join remotely, party size, AI estimated wait, live status, place in line,
 * SMS updates, table-ready, cancel, no-show timeout."
 *
 * ## The line is one lock
 *
 * The cap (`waitlist.max_parties`), "one live entry per account and per
 * number", and who is at the head are questions about several rows, so every
 * write takes the venue's waitlist lock first and asks the pure
 * `waitlistLine` / `nextWaitlistParty` under it. The partial unique indexes
 * are the last word if anything slips past.
 *
 * ## SMS updates
 *
 * Joined (place in line and the quoted wait), at the front ("you're next",
 * once, the first time a party becomes the head), table ready (the claim
 * window's minutes), and left without being seated (removed, timed out). Each
 * is sent after commit and never fails the act. A party with no account gets a
 * status link — a bearer token stored only as its hash — and, because only the
 * hash is kept, each later message **re-mints** it: the newest SMS carries the
 * link that works (the P77 rule for a re-sent bearer link).
 *
 * ## The no-show timeout is a delayed job carrying `notified_at`
 *
 * Notifying a party schedules `waitlist-claim-expiry` for
 * `notified_at + waitlist.claim_window_minutes`. The handler locks, and acts
 * only if the party is still notified **at that instant** — a party seated, or
 * notified again, since is left alone.
 *
 * The guest's side asks the `restaurant` flag and the business's
 * `can('reservations')` at the act, before any lock (P60, P61); the host's
 * routes carry `@Requires('reservations')` on adding a party and nothing on
 * working the line, so a lapsed plan still clears it.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  WAITLIST_HOST_ACTION_STATUS,
  WaitlistJoinSchema,
  canTransitionWaitlist,
  isActiveWaitlistStatus,
  nextWaitlistParty,
  positionInLine,
  waitlistLine,
  type BusinessWaitlistParty,
  type FlagContext,
  type KioskPartyStatus,
  type WaitlistHostActionName,
  type WaitlistJoinResult,
  type WaitlistParty,
  type WaitlistSource,
  type WaitlistStatus,
  type WaitlistSummary,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import type { ServiceProviderFacts } from '../../business/service-providers/service-providers.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { CONTACT_VAULT, type ContactVault } from '../../identity/crypto/contact-vault.port.js';
import {
  hashBearerToken,
  looksLikeBearerToken,
  mintBearerToken,
} from '../../../common/bearer-token.js';
import type { WaitlistPartyRow } from '../entities/restaurant.entities.js';
import {
  RestaurantAnnouncer,
  type GuestContact,
  type RestaurantActor,
  type WaitlistChange,
} from '../restaurant.announcer.js';
import { RestaurantCapabilities } from '../restaurant-capabilities.service.js';
import { RestaurantRejectedError, parse } from '../restaurant.errors.js';
import type { WaitlistClaimJob } from '../restaurant.jobs.js';
import { RestaurantStore, type WaitlistPatch } from '../restaurant.store.js';
import { RestaurantTimers } from '../restaurant-timers.service.js';
import { toBusinessParty, toParty, type PartyPlace } from '../restaurant.views.js';
import { WaitEstimator } from './wait-estimator.service.js';
import { assertGuestRequests } from '../guest-requests.js';

const MS_PER_HOUR = 3_600_000;
/** How far back the front of house's list shows parties that already left. */
const RECENT_HOURS = 12;
/** How many of those it shows. The live line is never drawn from this page. */
const RECENT_PAGE = 500;

export interface WaitlistCaller {
  /** The account joining, or null for a kiosk, a host adding a walk-in, or a phone call (P99b). */
  readonly userId: string | null;
  readonly flags: FlagContext;
  readonly source: WaitlistSource;
  /** Who acted: the account, the host, or the kiosk's business. */
  readonly actor: RestaurantActor;
  /** P97b: the language a kiosk party chose (P99b: a caller's), which its texts are sent in. */
  readonly locale?: string | null;
}

export type ClaimOutcome = 'no_show' | 'stale' | 'missing';

const UPDATE_OF: Partial<Record<WaitlistStatus, string>> = {
  removed: 'The restaurant took your party off the waitlist.',
  no_show: 'Your table was held but nobody arrived in time, so your party has left the waitlist.',
};

/** A party that has just left the line, and whether a claim timer was running for it. */
export interface WaitlistDeparture {
  readonly row: WaitlistPartyRow;
  readonly wasNotified: Date | null;
}

@Injectable()
export class WaitlistService {
  private readonly logger = new Logger(WaitlistService.name);

  constructor(
    private readonly store: RestaurantStore,
    private readonly capabilities: RestaurantCapabilities,
    private readonly estimator: WaitEstimator,
    private readonly announcer: RestaurantAnnouncer,
    private readonly timers: RestaurantTimers,
    private readonly config: ConfigStore,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
  ) {}

  /* ================================================================ public */

  /** What the business page and the kiosk show before anybody joins. Heuristic only. */
  async summary(
    businessId: string,
    flags: FlagContext,
    now = new Date(),
  ): Promise<WaitlistSummary> {
    const facts = await this.capabilities.facts(businessId);
    if (facts === undefined || !facts.published) {
      throw new RestaurantRejectedError('not_found', 'No such business.');
    }
    const [settings, maxPartySize] = await Promise.all([
      this.store.settingsOf(businessId),
      this.config.get('reservation.max_party_size', regionOf(facts)),
    ]);
    const open =
      settings?.waitlistOpen === true &&
      (await this.capabilities.flagOn(flags)) &&
      (await this.capabilities.allows(facts, 'reservations'));
    const line = waitlistLine(await this.store.activeParties(businessId));
    // A party joining now would wait behind everybody already in line.
    const estimate = open
      ? (await this.estimator.heuristicFor(businessId, now))(line.length)
      : null;
    return {
      businessId,
      businessName: facts.name,
      open,
      partiesWaiting: line.length,
      estimatedWaitMinutes: estimate,
      maxPartySize,
    };
  }

  /* ================================================================== join */

  async join(
    caller: WaitlistCaller,
    businessId: string,
    body: unknown,
    now = new Date(),
  ): Promise<WaitlistJoinResult> {
    const request = parse(WaitlistJoinSchema, body);
    await assertGuestRequests(this.config, request.requests);
    const facts = await this.capabilities.facts(businessId);
    if (facts === undefined || !facts.published) {
      throw new RestaurantRejectedError('not_found', 'No such business.');
    }
    const [settings, maxPartySize, maxParties] = await Promise.all([
      this.store.settingsOf(businessId),
      this.config.get('reservation.max_party_size', regionOf(facts)),
      this.config.get('waitlist.max_parties', regionOf(facts)),
    ]);
    if (caller.source !== 'host') {
      if (!(await this.capabilities.flagOn(caller.flags))) {
        throw new RestaurantRejectedError('disabled', 'The waitlist is not available here yet.');
      }
      if (settings?.waitlistOpen !== true) {
        throw new RestaurantRejectedError(
          'waitlist_closed',
          'This restaurant is not taking waitlist parties right now.',
        );
      }
      if (!(await this.capabilities.allows(facts, 'reservations'))) {
        throw new RestaurantRejectedError(
          'not_eligible',
          'This restaurant cannot take waitlist parties right now.',
        );
      }
    }
    if (
      caller.userId !== null &&
      (await this.capabilities.worksBook(caller.userId, businessId, true))
    ) {
      throw new RestaurantRejectedError(
        'own_business',
        'You cannot join your own restaurant’s waitlist.',
      );
    }
    if (request.partySize > maxPartySize) {
      throw new RestaurantRejectedError(
        'invalid',
        `Parties larger than ${maxPartySize} should speak to the host.`,
        { field: 'partySize', limit: maxPartySize },
      );
    }

    const ahead = waitlistLine(await this.store.activeParties(businessId)).length;
    const quoted = await this.estimator.estimate(
      businessId,
      request.partySize,
      ahead,
      {
        // A host is adding a walk-in in front of them, and a caller (P99b's
        // `phone`) is on a live line the receptionist's own model turn has
        // already spent seconds of: both are quoted the heuristic, at once.
        allowModel: caller.source !== 'host' && caller.source !== 'phone',
        context: caller.userId === null ? {} : { userId: caller.userId },
      },
      now,
    );
    const phone =
      request.phone === null
        ? null
        : this.vault.seal('waitlist_parties.guest_phone', request.phone);
    const token = caller.userId === null ? mintBearerToken() : null;

    const joined = await this.store.transaction(async (manager) => {
      await this.store.lockWaitlist(businessId, manager);
      const active = await this.store.activeParties(businessId, manager);
      if (active.length >= maxParties) {
        throw new RestaurantRejectedError(
          'waitlist_full',
          'The waitlist is full right now. Please ask the host.',
          { limit: maxParties },
        );
      }
      const duplicate = active.some(
        (party) =>
          (caller.userId !== null && party.userId === caller.userId) ||
          (phone !== null && party.guestPhoneIndex === phone.index),
      );
      if (duplicate) {
        throw new RestaurantRejectedError(
          'already_waiting',
          'This party is already on the waitlist here.',
        );
      }
      const row = await this.store.insertParty(
        {
          businessId,
          userId: caller.userId,
          source: caller.source,
          partySize: request.partySize,
          guestName: request.guestName,
          guestPhoneEncrypted: phone?.envelope ?? null,
          guestPhoneIndex: phone?.index ?? null,
          note: request.note,
          requests: [...request.requests],
          locale: caller.locale ?? null,
          quotedWaitMinutes: quoted.minutes,
          quotedSource: quoted.source,
          statusTokenHash: token?.hash ?? null,
          joinedAt: now,
        },
        manager,
      );
      const line = waitlistLine([...active, row]);
      const position = positionInLine(line, row.id) ?? line.length;
      // The head of the line is told "you're next" in the joined message itself.
      if (position === 1) {
        await this.store.updateParty(row.id, { frontNotifiedAt: now }, manager);
        row.frontNotifiedAt = now;
      }
      return { row, position };
    });

    const { row, position } = joined;
    const statusUrl = await this.announcer.statusUrl(row, token?.token ?? null);
    await this.announcer.waitlistJoined(
      row,
      facts.name,
      this.contactOf(row),
      position,
      quoted.minutes,
      statusUrl,
    );
    // A kiosk acts as the business too, so the source tells a host's own entry apart.
    if (row.source !== 'host') await this.announcer.staffWaitlist(row, facts.name);
    await this.announcer.partyChanged(row, 'joined', caller.actor);
    return {
      party: toParty(row, {
        businessName: facts.name,
        position,
        partiesAhead: position - 1,
        estimatedWaitMinutes: quoted.minutes,
        claimWindowMinutes: await this.claimWindow(facts),
      }),
      statusToken: token?.token ?? null,
    };
  }

  /* ========================================================== guest reads */

  async statusOwn(userId: string, partyId: string, now = new Date()): Promise<WaitlistParty> {
    const row = await this.store.findParty(partyId);
    if (row === null || row.userId !== userId) throw notFound();
    return this.guestView(row, now);
  }

  async listOwn(userId: string, now = new Date()): Promise<WaitlistParty[]> {
    return this.viewPage(await this.store.partiesOfUser(userId), now);
  }

  /**
   * A party a kiosk added, as that kiosk may keep showing it (P97b): place,
   * the wait quoted at joining, the live heuristic, and whether the host said
   * the table is ready — no name, no number. Only a kiosk party of this
   * business; anything else is `not_found`.
   */
  async kioskStatus(
    businessId: string,
    partyId: string,
    now = new Date(),
  ): Promise<KioskPartyStatus> {
    const row = await this.store.findParty(partyId);
    if (row?.businessId !== businessId || row.source !== 'kiosk') throw notFound();
    const view = await this.guestView(row, now);
    return {
      partyId: row.id,
      status: row.status,
      position: view.position,
      quotedWaitMinutes: row.quotedWaitMinutes,
      estimatedWaitMinutes: view.estimatedWaitMinutes,
      tableReady: row.status === 'notified',
    };
  }

  async statusByToken(token: unknown, now = new Date()): Promise<WaitlistParty> {
    return this.guestView(await this.byToken(token, now), now);
  }

  async cancelOwn(userId: string, partyId: string, now = new Date()): Promise<WaitlistParty> {
    const row = await this.store.findParty(partyId);
    if (row === null || row.userId !== userId) throw notFound();
    return this.guestView(
      await this.depart(row.businessId, row.id, 'cancelled', { type: 'user', id: userId }, now),
      now,
    );
  }

  async cancelByToken(token: unknown, now = new Date()): Promise<WaitlistParty> {
    const row = await this.byToken(token, now);
    return this.guestView(
      await this.depart(row.businessId, row.id, 'cancelled', { type: 'system', id: null }, now),
      now,
    );
  }

  /* ======================================================= front of house */

  /**
   * The line, and the parties that left it in the last hours.
   *
   * The **line comes from `activeParties`**, which is unbounded, and the page
   * only adds history: deriving it from a page of recent rows made a venue that
   * turns over more parties than the page holds show a short queue and the
   * wrong places (found by the P81a review).
   */
  async listForBusiness(businessId: string, now = new Date()): Promise<BusinessWaitlistParty[]> {
    const active = await this.store.activeParties(businessId);
    const { items } = await this.store.listParties(
      { businessId, closedSince: new Date(now.getTime() - RECENT_HOURS * MS_PER_HOUR) },
      { limit: RECENT_PAGE, offset: 0 },
    );
    const live = new Set(active.map((party) => party.id));
    const rows = [...active, ...items.filter((row) => !live.has(row.id))];

    const line = waitlistLine(active);
    const facts = await this.capabilities.facts(businessId);
    const estimate = await this.estimator.heuristicFor(businessId, now);
    const claimWindowMinutes = await this.claimWindow(facts);
    return rows.map((row) =>
      toBusinessParty(
        row,
        this.placeIn(line, row, facts?.name ?? null, estimate, claimWindowMinutes),
        this.openPhone(row),
      ),
    );
  }

  /** §40's platform-wide list (P81): the party's own shape, no number. */
  async listAll(
    filter: { businessId?: string | undefined; status?: WaitlistStatus | undefined },
    page: { limit: number; offset: number },
    now = new Date(),
  ): Promise<{ items: WaitlistParty[]; total: number }> {
    const result = await this.store.listParties(filter, page);
    return { items: await this.viewPage(result.items, now), total: result.total };
  }

  /** Notify, seat, remove or record a no-show — never gated by a plan. */
  async hostAction(
    businessId: string,
    partyId: string,
    action: WaitlistHostActionName,
    actorId: string,
    now = new Date(),
  ): Promise<BusinessWaitlistParty> {
    const actor: RestaurantActor = { type: 'business', id: actorId };
    const target = WAITLIST_HOST_ACTION_STATUS[action];
    const row =
      action === 'notify'
        ? await this.notify(businessId, partyId, actor, now)
        : await this.depart(businessId, partyId, target, actor, now);
    return this.businessView(row, now);
  }

  /** A walk-in the host adds. Its status link, if it gave a number, goes by SMS. */
  async hostAdd(
    businessId: string,
    body: unknown,
    actorId: string,
    now = new Date(),
  ): Promise<BusinessWaitlistParty> {
    const joined = await this.join(
      { userId: null, flags: {}, source: 'host', actor: { type: 'business', id: actorId } },
      businessId,
      body,
      now,
    );
    const row = await this.store.findParty(joined.party.id);
    /* c8 ignore next -- just inserted. */
    if (row === null) throw notFound();
    return this.businessView(row, now);
  }

  /** A table for `tableSize` is free: notify the first party in line it seats. */
  async notifyNext(
    businessId: string,
    tableSize: number | null,
    actorId: string,
    now = new Date(),
  ): Promise<BusinessWaitlistParty> {
    const line = waitlistLine(await this.store.activeParties(businessId));
    const next = nextWaitlistParty(line, tableSize);
    if (next === null) {
      throw new RestaurantRejectedError(
        'nobody_waiting',
        tableSize === null ? 'Nobody is waiting.' : `Nobody waiting fits a table for ${tableSize}.`,
      );
    }
    const row = await this.notify(businessId, next.id, { type: 'business', id: actorId }, now);
    return this.businessView(row, now);
  }

  /* ================================================================ timers */

  /** A notified party's claim window closed. Acts only if the row still says that window. */
  async expireClaim(job: WaitlistClaimJob, now = new Date()): Promise<ClaimOutcome> {
    const found = await this.store.findParty(job.partyId);
    if (found === null) return 'missing';
    const claimMinutes = await this.claimWindow(await this.capabilities.facts(found.businessId));
    const outcome = await this.store.transaction(async (manager) => {
      await this.store.lockWaitlist(found.businessId, manager);
      const row = await this.store.lockParty(job.partyId, manager);
      if (row === null) return null;
      if (row.status !== 'notified' || row.notifiedAt?.toISOString() !== job.notifiedAt) {
        return null;
      }
      const deadline = row.notifiedAt.getTime() + claimMinutes * 60_000;
      if (now.getTime() < deadline) return null;
      const patch: WaitlistPatch = { status: 'no_show', closedAt: now };
      await this.store.updateParty(row.id, patch, manager);
      return Object.assign(row, patch);
    });
    if (outcome === null) return 'stale';
    await this.afterDeparture(outcome, 'no_show', { type: 'system', id: null }, now);
    return 'no_show';
  }

  /* =============================================================== private */

  private async notify(
    businessId: string,
    partyId: string,
    actor: RestaurantActor,
    now: Date,
  ): Promise<WaitlistPartyRow> {
    const row = await this.store.transaction(async (manager) => {
      await this.store.lockWaitlist(businessId, manager);
      const locked = await this.store.lockParty(partyId, manager);
      if (locked === null || locked.businessId !== businessId) throw notFound();
      if (!canTransitionWaitlist(locked.status, 'notified')) {
        throw invalidTransition(locked.status, 'notified');
      }
      const patch: WaitlistPatch = { status: 'notified', notifiedAt: now };
      await this.store.updateParty(locked.id, patch, manager);
      return Object.assign(locked, patch);
    });

    const facts = await this.capabilities.facts(businessId);
    const claimMinutes = await this.claimWindow(facts);
    await this.timers.scheduleClaimExpiry({ id: row.id, notifiedAt: now }, claimMinutes, now);
    await this.announcer.tableReady(
      row,
      facts?.name ?? 'The restaurant',
      this.contactOf(row),
      claimMinutes,
      await this.freshStatusUrl(row),
      now,
    );
    await this.announcer.partyChanged(row, 'notified', actor);
    // The party left the line: whoever is now first is told they are next.
    await this.advanceHead(businessId, now);
    return row;
  }

  /** Seat, remove, no-show or cancel: the party leaves the venue's line. */
  private async depart(
    businessId: string,
    partyId: string,
    target: WaitlistStatus,
    actor: RestaurantActor,
    now: Date,
  ): Promise<WaitlistPartyRow> {
    const departed = await this.store.transaction((manager) =>
      this.departIn(manager, businessId, partyId, target, now),
    );
    await this.afterDepart(departed, actor, now);
    return departed.row;
  }

  /**
   * A party leaves the line, inside the caller's transaction (P97a): the Guest
   * Manager seats a waitlist party at its tables in the same transaction that
   * writes the floor. Takes the waitlist lock itself, so a caller holding the
   * venue lock takes it second — the order every path keeps (ADR-130 §3).
   */
  async departIn(
    manager: EntityManager,
    businessId: string,
    partyId: string,
    target: WaitlistStatus,
    now: Date,
  ): Promise<WaitlistDeparture> {
    await this.store.lockWaitlist(businessId, manager);
    const locked = await this.store.lockParty(partyId, manager);
    if (locked === null || locked.businessId !== businessId) throw notFound();
    if (!canTransitionWaitlist(locked.status, target)) {
      throw invalidTransition(locked.status, target);
    }
    const patch: WaitlistPatch = {
      status: target,
      closedAt: now,
      ...(target === 'seated' ? { seatedAt: now } : {}),
    };
    const wasNotified = locked.status === 'notified' ? locked.notifiedAt : null;
    await this.store.updateParty(locked.id, patch, manager);
    return { row: Object.assign(locked, patch), wasNotified };
  }

  /** Everything a departure does after commit: the claim timer, the SMS, the new head of the line. */
  async afterDepart(departed: WaitlistDeparture, actor: RestaurantActor, now: Date): Promise<void> {
    if (departed.wasNotified !== null) {
      await this.timers.cancelClaimExpiry({
        id: departed.row.id,
        notifiedAt: departed.wasNotified,
      });
    }
    await this.afterDeparture(departed.row, departed.row.status as WaitlistChange, actor, now);
  }

  private async afterDeparture(
    row: WaitlistPartyRow,
    change: WaitlistChange,
    actor: RestaurantActor,
    now: Date,
  ): Promise<void> {
    const update = UPDATE_OF[row.status];
    if (update !== undefined) {
      const facts = await this.capabilities.facts(row.businessId);
      await this.announcer.waitlistUpdate(
        row,
        facts?.name ?? 'The restaurant',
        this.contactOf(row),
        update,
        await this.freshStatusUrl(row),
      );
    }
    await this.announcer.partyChanged(row, change, actor);
    await this.advanceHead(row.businessId, now);
  }

  /**
   * Whoever is first in line and has not been told yet is told they are next —
   * once (`front_notified_at`), decided under the waitlist lock so two
   * departures at once cannot both tell the same party, or skip one.
   */
  private async advanceHead(businessId: string, now: Date): Promise<void> {
    try {
      const head = await this.store.transaction(async (manager) => {
        await this.store.lockWaitlist(businessId, manager);
        const first = waitlistLine(await this.store.activeParties(businessId, manager))[0];
        if (first === undefined || first.frontNotifiedAt !== null) return null;
        await this.store.updateParty(first.id, { frontNotifiedAt: now }, manager);
        return Object.assign(first, { frontNotifiedAt: now });
      });
      if (head === null) return;
      const facts = await this.capabilities.facts(businessId);
      await this.announcer.waitlistReady(
        head,
        facts?.name ?? 'The restaurant',
        this.contactOf(head),
        await this.freshStatusUrl(head),
      );
    } catch (error) {
      this.logger.error(
        `could not advance the waitlist head at ${businessId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /**
   * The link a message carries: the account's page, or — for a party with no
   * account — a freshly minted bearer link, the old one retired (only the hash
   * is stored, so a link cannot be re-sent, only replaced). A closed party's
   * link is replaced too, so its last message still opens its final status.
   */
  private async freshStatusUrl(row: WaitlistPartyRow): Promise<string> {
    if (row.userId !== null || row.statusTokenHash === null) {
      return this.announcer.statusUrl(row, null);
    }
    const token = mintBearerToken();
    try {
      await this.store.updatePartyToken(row.id, token.hash);
      row.statusTokenHash = token.hash;
      return await this.announcer.statusUrl(row, token.token);
    } catch (error) {
      this.logger.warn(
        `could not refresh the status link for ${row.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return '';
    }
  }

  private async byToken(token: unknown, now: Date): Promise<WaitlistPartyRow> {
    if (!looksLikeBearerToken(token)) throw notFound();
    const row = await this.store.partyByTokenHash(hashBearerToken(token));
    if (row === null) throw notFound();
    const hours = await this.config.get('waitlist.status_link_hours');
    if (now.getTime() > row.joinedAt.getTime() + hours * MS_PER_HOUR) {
      throw new RestaurantRejectedError('not_found', 'This waitlist link has expired.');
    }
    return row;
  }

  /**
   * A page of parties, with **one set of reads per business** rather than per
   * row: a hundred rows at one venue cost one facts read, one config read, one
   * line and one pace (found by the P81a review).
   */
  private async viewPage(rows: readonly WaitlistPartyRow[], now: Date): Promise<WaitlistParty[]> {
    const businessIds = [...new Set(rows.map((row) => row.businessId))];
    const facts = await this.capabilities.describe(businessIds);
    const perBusiness = new Map<
      string,
      { line: WaitlistPartyRow[]; estimate: (ahead: number) => number; claimWindowMinutes: number }
    >();
    for (const businessId of businessIds) {
      /* eslint-disable no-await-in-loop -- one business at a time; a page holds a handful. */
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const line = waitlistLine(await this.store.activeParties(businessId));
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const estimate = await this.estimator.heuristicFor(businessId, now);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const claimWindowMinutes = await this.claimWindow(facts.get(businessId));
      perBusiness.set(businessId, { line, estimate, claimWindowMinutes });
      /* eslint-enable no-await-in-loop */
    }
    return rows.map((row) => {
      const context = perBusiness.get(row.businessId);
      /* c8 ignore next -- every row's business is in the map by construction. */
      if (context === undefined) throw notFound();
      return toParty(
        row,
        this.placeIn(
          context.line,
          row,
          facts.get(row.businessId)?.name ?? null,
          context.estimate,
          context.claimWindowMinutes,
        ),
      );
    });
  }

  /** Where a row sits in its venue's line, and what that is worth in minutes. */
  private placeIn(
    line: readonly WaitlistPartyRow[],
    row: WaitlistPartyRow,
    businessName: string | null,
    estimate: (ahead: number) => number,
    claimWindowMinutes: number,
  ): PartyPlace {
    const position = row.status === 'waiting' ? positionInLine(line, row.id) : null;
    return {
      businessName,
      position,
      partiesAhead: position === null ? null : position - 1,
      estimatedWaitMinutes: position === null ? null : estimate(position - 1),
      claimWindowMinutes,
    };
  }

  private async guestView(row: WaitlistPartyRow, now: Date): Promise<WaitlistParty> {
    const facts = await this.capabilities.facts(row.businessId);
    const claimWindowMinutes = await this.claimWindow(facts);
    if (!isActiveWaitlistStatus(row.status) || row.status === 'notified') {
      return toParty(row, {
        businessName: facts?.name ?? null,
        position: null,
        partiesAhead: null,
        estimatedWaitMinutes: null,
        claimWindowMinutes,
      });
    }
    const line = waitlistLine(await this.store.activeParties(row.businessId));
    const position = positionInLine(line, row.id);
    const estimate = await this.estimator.heuristicFor(row.businessId, now);
    return toParty(row, {
      businessName: facts?.name ?? null,
      position,
      partiesAhead: position === null ? null : position - 1,
      estimatedWaitMinutes: position === null ? null : estimate(position - 1),
      claimWindowMinutes,
    });
  }

  private async businessView(row: WaitlistPartyRow, now: Date): Promise<BusinessWaitlistParty> {
    const view = await this.guestView(row, now);
    return {
      ...view,
      guestPhone: this.openPhone(row),
      note: row.note,
      requests: [...(row.requests ?? [])],
      hasAccount: row.userId !== null,
    };
  }

  private async claimWindow(facts: ServiceProviderFacts | undefined): Promise<number> {
    return this.config.get(
      'waitlist.claim_window_minutes',
      facts === undefined ? {} : regionOf(facts),
    );
  }

  private contactOf(row: WaitlistPartyRow): GuestContact {
    return { userId: row.userId, phone: this.openPhone(row), email: null, locale: row.locale };
  }

  private openPhone(row: WaitlistPartyRow): string | null {
    if (row.guestPhoneEncrypted === null) return null;
    try {
      return this.vault.open('waitlist_parties.guest_phone', row.guestPhoneEncrypted);
    } catch (error) {
      this.logger.error(
        `could not open the number on waitlist party ${row.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return null;
    }
  }
}

function regionOf(facts: ServiceProviderFacts): { region?: string } {
  return facts.country === null ? {} : { region: facts.country };
}

function notFound(): RestaurantRejectedError {
  return new RestaurantRejectedError('not_found', 'No such waitlist party.');
}

function invalidTransition(from: WaitlistStatus, to: WaitlistStatus): RestaurantRejectedError {
  return new RestaurantRejectedError('invalid_transition', `A ${from} party cannot become ${to}.`, {
    from,
    to,
  });
}
