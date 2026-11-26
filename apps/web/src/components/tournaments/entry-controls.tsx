'use client';

/**
 * A player's half of a tournament page (TASK-244e · `TRN-1`, feature map §14a
 * "Register, invite partner, accept, join waitlist, withdraw").
 *
 * - `RegisterForm` enters a division: singles is one press; doubles names a
 *   partner — a friend from the list, a profile link pasted (the API takes an
 *   account id, and a profile link is what people can share), or, TASK-244i, an
 *   email address the API sends a single-use invitation link to. Its
 *   Idempotency-Key is minted at the press and kept for a retry of the same press.
 *   TASK-246: a team division registers under a team name; its players and
 *   coaches are invited afterwards (`RosterPanel`).
 * - `EntryPanel` is one of the viewer's entries: where it stands, who is on it,
 *   and the controls `entryControlsFor` offers (decided by the page over the
 *   server's `now`, passed down so a hydrated page and the server agree).
 */

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import {
  TOURNAMENT_TEAM_NAME_MAX,
  type TournamentEntryKind,
  type TournamentEntryView,
} from '@jeiger/contracts';

import { answerEntry, registerEntry } from '@/actions/tournament.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { TournamentFormError, useFieldError } from '@/components/tournaments/tournament-form-error';
import { isInvitedByEmail, type EntryControl } from '@/lib/tournament-view';

export interface PartnerChoice {
  readonly userId: string;
  readonly name: string;
}

export interface RegisterFormProps {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly divisionId: string;
  readonly divisionName: string;
  readonly entryKind: TournamentEntryKind;
  /** Every place is held: a registration joins the waitlist. */
  readonly full: boolean;
  readonly friends: readonly PartnerChoice[];
}

export function RegisterForm(props: RegisterFormProps): React.JSX.Element {
  const { csrf, tournamentId, divisionId, divisionName, entryKind, full, friends } = props;
  const t = useTranslations('tournaments.register');
  const router = useRouter();
  const key = useRef<string | null>(null);
  const register = useKeptForm(async (previous: ActionResult<null> | undefined, form: FormData) => {
    key.current ??= crypto.randomUUID();
    form.set('idempotencyKey', key.current);
    return registerEntry(previous, form);
  });
  const errorFor = useFieldError(register.result);

  useEffect(() => {
    if (register.result?.ok === true) {
      key.current = null;
      router.refresh();
    }
  }, [register.result, router]);

  const partnerError = errorFor('partnerAccount');
  const emailError = errorFor('partnerEmail');
  return (
    <form
      action={register.formProps.action}
      onSubmit={register.formProps.onSubmit}
      className="flex flex-col gap-3"
      aria-label={t('formLabel', { division: divisionName })}
      data-testid="tournament-register"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="divisionId" value={divisionId} />
      <input type="hidden" name="entryKind" value={entryKind} />
      {entryKind === 'doubles' ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="type-label">{t('partner')}</legend>
          {friends.length === 0 ? null : (
            <Select
              name="partnerFriend"
              label={t('partnerFriend')}
              defaultValue=""
              options={[
                { value: '', label: t('partnerFriendNone') },
                ...friends.map((friend) => ({ value: friend.userId, label: friend.name })),
              ]}
            />
          )}
          <Input
            name="partnerAccount"
            label={t('partnerAccount')}
            hint={t('partnerAccountHint')}
            error={partnerError}
            autoComplete="off"
          />
          <Input
            name="partnerEmail"
            type="email"
            label={t('partnerEmail')}
            hint={t('partnerEmailHint')}
            error={emailError}
            autoComplete="off"
            maxLength={254}
          />
        </fieldset>
      ) : null}
      {entryKind === 'team' ? (
        <Input
          name="teamName"
          label={t('teamName')}
          hint={t('teamNameHint')}
          error={errorFor('teamName')}
          autoComplete="off"
          required
          maxLength={TOURNAMENT_TEAM_NAME_MAX}
        />
      ) : null}
      {full ? <p className="text-sm text-foreground-muted">{t('fullWaitlist')}</p> : null}
      <TournamentFormError result={register.result} />
      <div>
        <Button type="submit" loading={register.pending}>
          {full
            ? t('joinWaitlist')
            : entryKind === 'doubles'
              ? t('registerDoubles')
              : entryKind === 'team'
                ? t('registerTeam')
                : t('register')}
        </Button>
      </div>
    </form>
  );
}

export interface EntryPanelProps {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly entry: TournamentEntryView;
  readonly controls: readonly EntryControl[];
  /** The tournament's zone, for the deadlines. */
  readonly timezone: string;
}

export function EntryPanel(props: EntryPanelProps): React.JSX.Element {
  const { csrf, tournamentId, entry, controls, timezone } = props;
  const t = useTranslations('tournaments.entry');
  const tAdmission = useTranslations('tournaments.admission');
  const locale = useLocale();
  const router = useRouter();
  const answer = useKeptForm(answerEntry);

  useEffect(() => {
    if (answer.result?.ok === true) router.refresh();
  }, [answer.result, router]);

  const when = (iso: string): string =>
    new Intl.DateTimeFormat(locale, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: timezone,
    }).format(new Date(iso));
  const invite = entry.members.find(
    (member) => member.status === 'invited' && member.inviteExpiresAt !== null,
  );

  return (
    <div
      className="flex flex-col gap-2"
      data-testid="tournament-my-entry"
      data-admission={entry.admission}
    >
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-semibold">{entry.displayName}</span>
        <Badge size="sm">{tAdmission(entry.admission)}</Badge>
      </p>
      <ul className="flex flex-col gap-1 text-sm text-foreground-muted">
        {entry.members.map((member) => (
          <li key={`${member.role}-${member.userId ?? member.displayName}`}>
            {t('member', {
              name: isInvitedByEmail(member) ? t('invitedByEmail') : member.displayName,
              role: t(`role.${member.role}`),
              status: t(`memberStatus.${member.status}`),
            })}
          </li>
        ))}
      </ul>
      {entry.admission === 'pending_partner' && invite?.inviteExpiresAt != null ? (
        <p className="text-xs text-foreground-muted">
          {t('inviteUntil', { at: when(invite.inviteExpiresAt) })}
        </p>
      ) : null}
      {entry.admission === 'offered' && entry.offerExpiresAt !== null ? (
        <p className="text-xs text-foreground-muted">
          {t('offerUntil', { at: when(entry.offerExpiresAt) })}
        </p>
      ) : null}
      {controls.length === 0 ? null : (
        <form
          action={answer.formProps.action}
          onSubmit={answer.formProps.onSubmit}
          className="flex flex-col gap-2"
          aria-label={t('controlsLabel')}
        >
          <CsrfField token={csrf} />
          <input type="hidden" name="tournamentId" value={tournamentId} />
          <input type="hidden" name="entryId" value={entry.id} />
          <TournamentFormError result={answer.result} />
          <div className="flex flex-wrap gap-2">
            {controls.map((control) => (
              <Button
                key={control}
                type="submit"
                name="move"
                value={control}
                variant={
                  control === 'withdraw' || control === 'decline_partner' ? 'secondary' : 'primary'
                }
                disabled={answer.pending}
              >
                {t(`controls.${control}`)}
              </Button>
            ))}
          </div>
        </form>
      )}
    </div>
  );
}
