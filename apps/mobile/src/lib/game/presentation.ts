/**
 * The two names, the title and the stake, from what this viewer may read
 * (`RPS-2`; P63 · TASK-063 — the phone twin of the web page's `presentationFor`).
 *
 * Every read here is one that already exists for its own screen: the
 * organizer sees their event, its cost share and its participant list; the
 * invitee sees their invitation, which names the organizer. A failure in any
 * of them leaves a placeholder name rather than a broken arena, because none
 * of it is something the game decides by — the seat, the score and the window
 * are `GET /games/:gameId`'s, and the outcome is the room's.
 */

import type { ArenaPresentation, GameView, RpsPlayer, RpsViewState } from '@jeiger/contracts';

import { costShare, event, participants } from '../api/events';
import { myInvitation } from '../api/invitations';
import { myProfile } from '../api/profile';

export interface PresentationLabels {
  /** What to call the viewer when their profile has no display name. */
  readonly you: string;
  readonly untitledEvent: string;
  readonly opponent: string;
}

export const DEFAULT_LABELS: PresentationLabels = {
  you: 'You',
  untitledEvent: 'Your date',
  opponent: 'Player',
};

/** A read whose failure is a placeholder, never a broken arena. */
async function quietly<T>(read: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await read();
  } catch {
    return fallback;
  }
}

export function stakeOf(
  estimate: { readonly effectiveMinor: number; readonly currency: string } | null | undefined,
): { stake?: RpsViewState['stake'] } {
  if (estimate === undefined || estimate === null || estimate.effectiveMinor <= 0) return {};
  return { stake: { amount: estimate.effectiveMinor, currency: estimate.currency } };
}

export async function presentationFor(
  game: GameView,
  labels: PresentationLabels = DEFAULT_LABELS,
): Promise<ArenaPresentation> {
  const profile = await quietly(myProfile, null);
  const me: RpsPlayer = { name: profile?.displayName?.trim() || labels.you };

  if (game.seat === 'challenger') {
    const [view, terms, people] = await Promise.all([
      quietly(() => event(game.eventId), null),
      quietly(() => costShare(game.eventId), null),
      quietly(() => participants(game.eventId), []),
    ]);
    const invitee =
      people.find((p) => p.userId !== null && p.status === 'Accepted') ??
      people.find((p) => p.userId !== null) ??
      people[0];
    return {
      seat: game.seat,
      me,
      opponent: { name: invitee?.name.trim() || labels.opponent },
      eventTitle: view?.title?.trim() || labels.untitledEvent,
      ...stakeOf(terms?.estimate),
    };
  }

  const invitation = await quietly(() => myInvitation(game.eventId), null);
  return {
    seat: game.seat,
    me,
    opponent: { name: invitation?.organizerName.trim() || labels.opponent },
    eventTitle: invitation?.title?.trim() || labels.untitledEvent,
    ...stakeOf(invitation?.estimate),
  };
}
