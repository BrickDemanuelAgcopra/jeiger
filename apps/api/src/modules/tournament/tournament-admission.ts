/**
 * Who holds a place in a division, decided as one pure pass (`TRN-4`; TASK-244b).
 *
 * Called under the division's advisory lock by every write that can free or take
 * a place — a registration, a withdrawal, a partner's answer, an accepted offer,
 * the draw — so a lapsed invitation or offer is settled **by being touched** (the
 * P86a/P86b rule: the deadline is compared to the caller's own `now`, and no job
 * is the guarantee). The pass:
 *
 * 1. lapses every doubles invitation past `invite_expires_at` (the member is
 *    `declined`, the provisional entry `withdrawn`);
 * 2. lapses every waitlist offer past `offer_expires_at` (`withdrawn` — an offer
 *    nobody took is given up, or the same entry would be offered again at once);
 * 3. lapses every paid entry's hold past `payment_due_at` (`withdrawn` — its
 *    shares are closed by the service: unpaid ones fail, paid ones are refunded
 *    in full, because the place was never the player's; TASK-244c);
 * 4. offers the freed places, in registration order, to waitlisted entries whose
 *    every member has accepted (an entry still waiting for its partner is not
 *    draw-ready, so it is not offered a place it could not take up).
 *
 * TASK-246 (q1383): a team's roster invitations (`player`, `coach`) never move
 * the entry — they neither lapse it nor keep a waitlisted team from an offer;
 * only the doubles partner's invitation does.
 */

import {
  ADMISSION_HOLDS_PLACE,
  type AdmissionState,
  type TournamentMemberRole,
  type TournamentMemberStatus,
} from '@jeiger/contracts';

export interface AdmissionEntry {
  readonly id: string;
  readonly admission: AdmissionState;
  readonly offerExpiresAt: Date | null;
  /** TASK-244c: while `pending_payment`, when the hold lapses. */
  readonly paymentDueAt?: Date | null;
  readonly createdAt: Date;
}

export interface AdmissionMember {
  readonly id: string;
  readonly entryId: string;
  readonly status: TournamentMemberStatus;
  readonly inviteExpiresAt: Date | null;
  /** TASK-246: a roster member (`player`, `coach`) never moves the entry; absent reads as one that does. */
  readonly role?: TournamentMemberRole;
}

/** Whether a member's answer decides the entry's admission (the captain and a doubles partner). */
function movesAdmission(member: AdmissionMember): boolean {
  return member.role !== 'player' && member.role !== 'coach';
}

export interface DivisionSettlement {
  /** Invitations past their deadline: the member declines and the entry is withdrawn. */
  readonly lapsedInvites: readonly { readonly memberId: string; readonly entryId: string }[];
  /** Offers past their deadline: withdrawn. */
  readonly lapsedOffers: readonly string[];
  /** TASK-244c: paid entries whose hold passed `payment_due_at` unpaid: withdrawn. */
  readonly lapsedPayments: readonly string[];
  /** Waitlisted entries to offer a place, in order. */
  readonly offers: readonly string[];
}

const LIVE: ReadonlySet<AdmissionState> = new Set([
  'pending_partner',
  'pending_payment',
  'waitlisted',
  'offered',
  'confirmed',
]);

/** How many places entries hold right now. */
export function placesHeld(entries: readonly Pick<AdmissionEntry, 'admission'>[]): number {
  return entries.filter((entry) => ADMISSION_HOLDS_PLACE.has(entry.admission)).length;
}

export function settleDivision(input: {
  readonly entries: readonly AdmissionEntry[];
  readonly members: readonly AdmissionMember[];
  readonly capacity: number;
  readonly now: Date;
  /** Whether freed places are offered — only before the draw locks. */
  readonly promote: boolean;
}): DivisionSettlement {
  const now = input.now.getTime();
  const withdrawn = new Set<string>();

  const lapsedInvites: { memberId: string; entryId: string }[] = [];
  const liveEntries = new Map(
    input.entries.filter((entry) => LIVE.has(entry.admission)).map((entry) => [entry.id, entry]),
  );
  for (const member of input.members) {
    if (!movesAdmission(member)) continue;
    if (member.status !== 'invited' || member.inviteExpiresAt === null) continue;
    if (member.inviteExpiresAt.getTime() > now) continue;
    const entry = liveEntries.get(member.entryId);
    if (entry === undefined || entry.admission === 'confirmed') continue;
    lapsedInvites.push({ memberId: member.id, entryId: entry.id });
    withdrawn.add(entry.id);
  }

  const lapsedOffers: string[] = [];
  for (const entry of input.entries) {
    if (entry.admission !== 'offered' || withdrawn.has(entry.id)) continue;
    if (entry.offerExpiresAt !== null && entry.offerExpiresAt.getTime() <= now) {
      lapsedOffers.push(entry.id);
      withdrawn.add(entry.id);
    }
  }

  const lapsedPayments: string[] = [];
  for (const entry of input.entries) {
    if (entry.admission !== 'pending_payment' || withdrawn.has(entry.id)) continue;
    const due = entry.paymentDueAt ?? null;
    if (due !== null && due.getTime() <= now) {
      lapsedPayments.push(entry.id);
      withdrawn.add(entry.id);
    }
  }

  const offers: string[] = [];
  if (input.promote) {
    const remaining = input.entries.filter((entry) => !withdrawn.has(entry.id));
    let free = input.capacity - placesHeld(remaining);
    const membersByEntry = new Map<string, AdmissionMember[]>();
    for (const member of input.members.filter(movesAdmission)) {
      membersByEntry.set(member.entryId, [...(membersByEntry.get(member.entryId) ?? []), member]);
    }
    const queue = remaining
      .filter((entry) => entry.admission === 'waitlisted')
      .filter((entry) =>
        (membersByEntry.get(entry.id) ?? []).every((member) => member.status === 'accepted'),
      )
      .toSorted(
        (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
      );
    for (const entry of queue) {
      if (free <= 0) break;
      offers.push(entry.id);
      free -= 1;
    }
  }

  return { lapsedInvites, lapsedOffers, lapsedPayments, offers };
}
