'use client';

/**
 * Claiming an emailed doubles invitation (TASK-244i · `TRN-4`, PRD §12 q1366).
 *
 * The link is `/tournaments/:id/join?t=<token>`. The token goes back **in the
 * form body** with the CSRF field, never in a URL the answer lands on: success
 * `redirect()`s to the tournament page, which reads nothing from it. A kept
 * form, so a refusal (lapsed, already claimed, already entered) is a sentence
 * beside the button. The Idempotency-Key is minted at the press and kept for a
 * retry of the same press.
 */

import { useRef } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';

import { claimTournamentInvitation } from '@/actions/tournament.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { TournamentFormError } from '@/components/tournaments/tournament-form-error';

export function JoinInvitationForm({
  csrf,
  tournamentId,
  token,
}: {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly token: string;
}): React.JSX.Element {
  const t = useTranslations('tournaments.join');
  const key = useRef<string | null>(null);
  const claim = useKeptForm(async (previous: ActionResult<null> | undefined, form: FormData) => {
    key.current ??= crypto.randomUUID();
    form.set('idempotencyKey', key.current);
    return claimTournamentInvitation(previous, form);
  });

  return (
    <form
      action={claim.formProps.action}
      onSubmit={claim.formProps.onSubmit}
      className="flex flex-col gap-3"
      aria-label={t('formLabel')}
      data-testid="tournament-join"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="token" value={token} />
      <TournamentFormError result={claim.result} />
      <div>
        <Button type="submit" loading={claim.pending}>
          {t('accept')}
        </Button>
      </div>
    </form>
  );
}
