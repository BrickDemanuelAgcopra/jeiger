'use client';

/**
 * A team entry's roster (TASK-246 · `TRN-4`, PRD §12 q1383).
 *
 * Drawn under the viewer's own team entry. What it offers is
 * `tournamentRosterActions`, the contracts' copy of the API's rule, evaluated
 * by the page at the server's `now`: the captain invites a player or a coach
 * by a pasted profile link and removes anybody but themself; an invitee joins
 * or declines; a player or coach who joined may leave. The counts and the
 * "short" sentence are `rosterCounts`/`rosterShort` over the frozen ruleset's
 * bounds — a short roster is said, never refused (q1383).
 *
 * The invitation's Idempotency-Key is minted at the press and kept for a retry
 * of the same press, like a registration's.
 */

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Input, Select } from '@jeiger/ui';
import {
  rosterCounts,
  rosterShort,
  type TeamRules,
  type TournamentEntryView,
  type TournamentRosterAction,
} from '@jeiger/contracts';

import { inviteRosterMember, moveRoster } from '@/actions/tournament.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { TournamentFormError, useFieldError } from '@/components/tournaments/tournament-form-error';

export interface RosterPanelProps {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly entry: TournamentEntryView;
  readonly actions: readonly TournamentRosterAction[];
  /** The frozen ruleset's roster bounds; `null` when the snapshot is not readable. */
  readonly rules: TeamRules | null;
  /** The server's `now`, so the counts agree with the API's open invitations. */
  readonly nowMs: number;
}

export function RosterPanel(props: RosterPanelProps): React.JSX.Element {
  const { csrf, tournamentId, entry, actions, rules, nowMs } = props;
  const t = useTranslations('tournaments.entry.roster');
  const router = useRouter();
  const now = new Date(nowMs);
  const counts = rosterCounts(entry.members, now);
  const move = useKeptForm(moveRoster);
  const manage = actions.includes('manage');
  const answers = actions.filter((action) => action !== 'manage');

  useEffect(() => {
    if (move.result?.ok === true) router.refresh();
  }, [move.result, router]);

  return (
    <section
      className="flex flex-col gap-2"
      aria-label={t('heading')}
      data-testid="tournament-roster"
    >
      <h5 className="type-label">{t('heading')}</h5>
      {rules === null ? null : (
        <p className="text-sm text-foreground-muted" data-testid="roster-counts">
          {t('counts', { players: counts.players, max: rules.rosterMax, coaches: counts.coaches })}
        </p>
      )}
      {rules !== null && rosterShort(rules, entry.members, now) ? (
        <p className="text-sm text-foreground-muted" data-testid="roster-short">
          {t('short', { min: rules.rosterMin })}
        </p>
      ) : null}
      <TournamentFormError result={move.result} />
      {manage ? (
        <ul className="flex flex-col gap-1 text-sm">
          {entry.members
            .flatMap((member) =>
              member.role === 'captain' || member.userId === null ? [] : [member],
            )
            .map((member) => (
              <li key={member.userId ?? member.displayName}>
                <form
                  action={move.formProps.action}
                  onSubmit={move.formProps.onSubmit}
                  className="flex flex-wrap items-center gap-2"
                >
                  <CsrfField token={csrf} />
                  <input type="hidden" name="tournamentId" value={tournamentId} />
                  <input type="hidden" name="entryId" value={entry.id} />
                  <input type="hidden" name="userId" value={member.userId ?? ''} />
                  <span>{member.displayName}</span>
                  <Button
                    type="submit"
                    name="move"
                    value="remove"
                    size="sm"
                    variant="secondary"
                    disabled={move.pending}
                  >
                    {t('remove', { name: member.displayName })}
                  </Button>
                </form>
              </li>
            ))}
        </ul>
      ) : null}
      {answers.length === 0 ? null : (
        <form
          action={move.formProps.action}
          onSubmit={move.formProps.onSubmit}
          className="flex flex-wrap gap-2"
          aria-label={t('controlsLabel')}
        >
          <CsrfField token={csrf} />
          <input type="hidden" name="tournamentId" value={tournamentId} />
          <input type="hidden" name="entryId" value={entry.id} />
          {answers.map((action) => (
            <Button
              key={action}
              type="submit"
              name="move"
              value={action}
              variant={action === 'accept_roster' ? 'primary' : 'secondary'}
              disabled={move.pending}
            >
              {t(action)}
            </Button>
          ))}
        </form>
      )}
      {manage ? <InviteForm csrf={csrf} tournamentId={tournamentId} entry={entry} /> : null}
    </section>
  );
}

function InviteForm({
  csrf,
  tournamentId,
  entry,
}: {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly entry: TournamentEntryView;
}): React.JSX.Element {
  const t = useTranslations('tournaments.entry.roster');
  const router = useRouter();
  const key = useRef<string | null>(null);
  const invite = useKeptForm(
    async (previous: ActionResult<null> | undefined, form: FormData) => {
      key.current ??= crypto.randomUUID();
      form.set('idempotencyKey', key.current);
      return inviteRosterMember(previous, form);
    },
    { resetOnSuccess: true },
  );
  const errorFor = useFieldError(invite.result);

  useEffect(() => {
    if (invite.result?.ok === true) {
      key.current = null;
      router.refresh();
    }
  }, [invite.result, router]);

  return (
    <form
      action={invite.formProps.action}
      onSubmit={invite.formProps.onSubmit}
      className="flex flex-col gap-2"
      aria-label={t('inviteLabel', { team: entry.displayName })}
      data-testid="roster-invite"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="entryId" value={entry.id} />
      <Input
        name="memberAccount"
        label={t('memberAccount')}
        hint={t('memberAccountHint')}
        error={errorFor('memberAccount')}
        autoComplete="off"
      />
      <Select
        name="role"
        label={t('role')}
        defaultValue="player"
        options={[
          { value: 'player', label: t('rolePlayer') },
          { value: 'coach', label: t('roleCoach') },
        ]}
      />
      <TournamentFormError result={invite.result} />
      <div>
        <Button type="submit" loading={invite.pending}>
          {t('invite')}
        </Button>
      </div>
    </form>
  );
}
