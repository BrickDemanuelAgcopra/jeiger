/**
 * A team entry's roster on the phone (TASK-246 · `TRN-4`, PRD §12 q1383),
 * mirroring the web's `RosterPanel`.
 *
 * What it offers is `tournamentRosterActions` — the contracts' copy of the
 * API's rule — at the loader's `now`: the captain invites a player or a coach
 * by a pasted profile link or account id and removes anybody but themself; an
 * invitee joins or declines; a player or coach who joined may leave. The counts
 * and the "short" sentence are `rosterCounts`/`rosterShort` over the frozen
 * ruleset's bounds — a short roster is said, never refused.
 *
 * The invitation's idempotency key belongs to the decision (entry, account,
 * role and how many invitations this screen has sent), so a retry replays and
 * a second invitation is a new one.
 */

import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import {
  rosterCounts,
  rosterShort,
  tournamentRosterActions,
  type TeamRules,
  type TournamentEntryView,
  type TournamentRosterRole,
  type TournamentStatus,
} from '@jeiger/contracts';
import { Button, Input, useTheme } from '@jeiger/ui-native';

import { useIdempotencyKey } from '@/lib/api/idempotency';
import { refusalOf } from '@/lib/api/refusal';
import { answerRosterInvite, inviteToRoster, removeFromRoster } from '@/lib/api/tournaments';
import { fill, tournamentProblemOf, type TournamentCopy } from '@/lib/tournament-copy';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu;

/** The account id in a pasted profile link or a bare id (the web's `accountIdIn`). */
export function rosterAccountIn(typed: string): string | undefined {
  return UUID.exec(typed)?.[0]?.toLowerCase();
}

export interface RosterSectionProps {
  readonly tournamentId: string;
  readonly tournamentStatus: TournamentStatus;
  readonly entry: TournamentEntryView;
  readonly viewerUserId: string;
  /** The frozen ruleset's roster bounds; `null` when there is no snapshot. */
  readonly rules: TeamRules | null;
  /** Captured by the loader, so render stays pure. */
  readonly now: Date;
  readonly copy: TournamentCopy;
  readonly testID: string;
  readonly onProblem: (problem: string | null) => void;
  readonly onChanged: () => void;
}

export function RosterSection({
  tournamentId,
  tournamentStatus,
  entry,
  viewerUserId,
  rules,
  now,
  copy,
  testID,
  onProblem,
  onChanged,
}: RosterSectionProps): React.JSX.Element {
  const theme = useTheme();
  const keyFor = useIdempotencyKey();
  const sent = useRef(0);
  const [account, setAccount] = useState('');
  const [role, setRole] = useState<TournamentRosterRole>('player');
  const [busy, setBusy] = useState<string | null>(null);
  const actions = tournamentRosterActions(entry, viewerUserId, tournamentStatus, now);
  const counts = rosterCounts(entry.members, now);
  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };
  const typedId = rosterAccountIn(account);

  const run = async (label: string, act: () => Promise<TournamentEntryView>): Promise<void> => {
    setBusy(label);
    onProblem(null);
    try {
      await act();
      if (label === 'invite') {
        sent.current += 1;
        setAccount('');
      }
    } catch (caught) {
      onProblem(tournamentProblemOf(refusalOf(caught, copy.unknownProblem), copy));
    } finally {
      setBusy(null);
      onChanged();
    }
  };

  return (
    <View style={{ gap: theme.space[2] }} testID={testID}>
      <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
        {copy.rosterHeading}
      </Text>
      {rules === null ? null : (
        <Text style={caption} testID={`${testID}-counts`}>
          {fill(copy.rosterCounts, {
            players: counts.players,
            max: rules.rosterMax,
            coaches: counts.coaches,
          })}
        </Text>
      )}
      {rules !== null && rosterShort(rules, entry.members, now) ? (
        <Text style={caption} testID={`${testID}-short`}>
          {fill(copy.rosterShort, { min: rules.rosterMin })}
        </Text>
      ) : null}
      {entry.members.map((member) => (
        <View
          key={member.userId ?? member.displayName}
          style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}
        >
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
            {`${member.displayName} · ${copy.role[member.role]} · ${copy.memberStatus[member.status]}`}
          </Text>
          {actions.includes('manage') && member.role !== 'captain' && member.userId !== null ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={busy !== null}
              loading={busy === `remove:${member.userId}`}
              onPress={() => {
                const userId = member.userId;
                if (userId === null) return;
                void run(`remove:${userId}`, () =>
                  removeFromRoster(tournamentId, entry.id, userId),
                );
              }}
              accessibilityLabel={fill(copy.rosterRemove, { name: member.displayName })}
              testID={`${testID}-remove-${member.userId}`}
            >
              {fill(copy.rosterRemove, { name: member.displayName })}
            </Button>
          ) : null}
        </View>
      ))}

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
        {actions.includes('accept_roster') ? (
          <Button
            size="sm"
            disabled={busy !== null}
            loading={busy === 'accept'}
            onPress={() =>
              void run('accept', () => answerRosterInvite(tournamentId, entry.id, true))
            }
            testID={`${testID}-join`}
          >
            {copy.rosterJoin}
          </Button>
        ) : null}
        {actions.includes('decline_roster') ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={busy !== null}
            loading={busy === 'decline'}
            onPress={() =>
              void run('decline', () => answerRosterInvite(tournamentId, entry.id, false))
            }
            testID={`${testID}-decline`}
          >
            {copy.rosterDecline}
          </Button>
        ) : null}
        {actions.includes('leave_roster') ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={busy !== null}
            loading={busy === 'leave'}
            onPress={() =>
              void run('leave', () => removeFromRoster(tournamentId, entry.id, viewerUserId))
            }
            testID={`${testID}-leave`}
          >
            {copy.rosterLeave}
          </Button>
        ) : null}
      </View>

      {actions.includes('manage') ? (
        <View style={{ gap: theme.space[2] }} testID={`${testID}-invite`}>
          <Input
            label={copy.rosterAccountLabel}
            {...(account.length > 0 && typedId === undefined
              ? { error: copy.rosterAccountInvalid }
              : {})}
            value={account}
            onChangeText={setAccount}
            autoCapitalize="none"
            autoCorrect={false}
            testID={`${testID}-account`}
          />
          <Text style={caption}>{copy.rosterAs}</Text>
          <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
            {(['player', 'coach'] as const).map((option) => (
              <Button
                key={option}
                size="sm"
                variant={role === option ? 'primary' : 'secondary'}
                onPress={() => setRole(option)}
                testID={`${testID}-role-${option}`}
              >
                {copy.role[option]}
              </Button>
            ))}
          </View>
          <View style={{ flexDirection: 'row' }}>
            <Button
              size="sm"
              disabled={busy !== null || typedId === undefined}
              loading={busy === 'invite'}
              onPress={() => {
                if (typedId === undefined) return;
                void run('invite', () =>
                  inviteToRoster(
                    tournamentId,
                    entry.id,
                    typedId,
                    role,
                    keyFor(`roster:${entry.id}:${typedId}:${role}:${String(sent.current)}`),
                  ),
                );
              }}
              testID={`${testID}-send`}
            >
              {copy.rosterInvite}
            </Button>
          </View>
        </View>
      ) : null}
    </View>
  );
}
