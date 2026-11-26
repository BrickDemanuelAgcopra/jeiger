/**
 * Applies `settleDivision` (`tournament-admission.ts`) to a division's rows, under
 * the caller's transaction and the division's advisory lock (`TRN-4`; TASK-244b).
 *
 * Every write that can take or free a place calls `settle` first, so a lapsed
 * partner invitation or waitlist offer is settled by being touched and the
 * capacity sum the caller then reads is the true one.
 */

import { Injectable } from '@nestjs/common';
import type { TournamentStatus } from '@jeiger/contracts';

import { ConfigStore } from '../config/config-store.service.js';
import { TournamentStore, type Db, type DivisionRow } from './tournament.store.js';
import { settleDivision } from './tournament-admission.js';

/** Before the draw locks, a freed place is offered to the waitlist; after, it is not. */
export function offersPlaces(status: TournamentStatus): boolean {
  return status === 'registration_open' || status === 'registration_closed';
}

@Injectable()
export class TournamentAdmissionService {
  constructor(
    private readonly store: TournamentStore,
    private readonly config: ConfigStore,
  ) {}

  /**
   * Lapse what is past its deadline and, when `promote`, offer freed places.
   * The caller holds `divisionLockKey(division.id)`. Answers the entries offered.
   */
  async settle(
    db: Db,
    division: Pick<DivisionRow, 'id' | 'capacity'>,
    now: Date,
    promote: boolean,
  ): Promise<readonly string[]> {
    const entries = await this.store.entriesOfDivision(db, division.id);
    const members = await this.store.membersOf(
      db,
      entries.map((entry) => entry.id),
    );
    const decision = settleDivision({
      entries,
      members,
      capacity: division.capacity,
      now,
      promote,
    });
    for (const lapsed of decision.lapsedInvites) {
      // oxlint-disable-next-line no-await-in-loop -- a handful per touch, in order
      await this.store.answerMember(db, lapsed.memberId, 'declined', now);
      // oxlint-disable-next-line no-await-in-loop -- in order
      await this.store.moveAdmission(
        db,
        lapsed.entryId,
        ['pending_partner', 'waitlisted'],
        'withdrawn',
      );
    }
    for (const entryId of decision.lapsedOffers) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      await this.store.moveAdmission(db, entryId, ['offered'], 'withdrawn');
    }
    if (decision.offers.length === 0) return [];
    const minutes = await this.config.get('tournament.waitlist_offer_minutes');
    const offerExpiresAt = new Date(now.getTime() + minutes * 60_000);
    const offered: string[] = [];
    for (const entryId of decision.offers) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      const moved = await this.store.moveAdmission(db, entryId, ['waitlisted'], 'offered', {
        offerExpiresAt,
      });
      if (moved !== null) offered.push(entryId);
    }
    return offered;
  }
}
