/**
 * The strings `TournamentHoldActions` needs, resolved on the server (TASK-247c),
 * as `booking-copy.ts` does for the venue-request decisions: the component is a
 * Client Component and both pages that draw it are Server Components.
 */

import { getTranslations } from 'next-intl/server';

import type { TournamentHoldActionCopy } from '@/components/bookings/tournament-hold-actions';

export async function tournamentHoldActionCopy(): Promise<TournamentHoldActionCopy> {
  const t = await getTranslations('bookings.tournaments.actions');
  return {
    accept: t('accept'),
    decline: t('decline'),
    cancel: t('cancel'),
    note: t('note'),
    noteHint: t('noteHint'),
    settled: t('settled'),
    refusals: {
      not_found: t('refusals.not_found'),
      illegal_transition: t('refusals.illegal_transition'),
      unit_taken: t('refusals.unit_taken'),
      not_bookable: t('refusals.not_bookable'),
    },
  };
}
