/**
 * One division of a tournament, with the viewer's part in it (TASK-244g ·
 * `TRN-4`, `TRN-5`, `TRN-9`).
 *
 * What it shows: the kind, the format, the places taken and the waitlist, and
 * the fee — "Free entry" or the price. What it offers is decided by
 * `@jeiger/contracts`, never here: Register while `tournamentRegistrationOpen`
 * and the viewer has no standing entry (`myDivisionEntry`, the API's own
 * `already_entered` test); on an entry, `tournamentEntryActions` (accept or
 * decline a partner's invitation, take a waitlist offer, withdraw).
 *
 * A paid division offers Register like a free one; the entry then waits for
 * payment (TASK-244i). The viewer's own share — its amount, its status and the
 * hold's deadline — is drawn natively, and **the card stays on the web**
 * (q688, PRD §12 q1369): "Pay on jeiger.com" opens the tournament page that
 * takes it, as dues and tickets do, and the screen re-reads on focus when the
 * person comes back. An offline entry says to pay the organizer, who marks it.
 * A doubles entry names its partner from the viewer's friends or by email
 * (`PartnerPicker`); a partner invited by email shows as such until claimed.
 * Withdrawing is confirmed first, because the place goes to the waitlist at
 * once and cannot be taken back. TASK-246: a team division registers under a
 * team name, and a team entry draws its roster (`RosterSection`).
 *
 * The registration's idempotency key belongs to the decision — the division,
 * the partner and how many entries this screen has already made — so a retry
 * replays and a fresh registration after a withdrawal is a new one.
 */

import { useRef, useState } from 'react';
import { Linking, Text, View } from 'react-native';
import {
  TOURNAMENT_TEAM_NAME_MAX,
  isEmailInvitation,
  teamRulesOf,
  tournamentEntryActions,
  tournamentPath,
  tournamentRegistrationOpen,
  type MyTournamentEntryView,
  type TournamentDivisionView,
  type TournamentEntryAction,
  type TournamentEntryView,
  type TournamentView,
} from '@jeiger/contracts';
import { Badge, Button, formatMoney, GlassSurface, Input, useTheme } from '@jeiger/ui-native';

import { useIdempotencyKey } from '@/lib/api/idempotency';
import { refusalOf } from '@/lib/api/refusal';
import {
  acceptPartnerInvite,
  acceptWaitlistOffer,
  declinePartnerInvite,
  registerForDivision,
  withdrawEntry,
  type TournamentPartner,
} from '@/lib/api/tournaments';
import { siteBaseUrl } from '@/lib/env';
import {
  deadlineLabel,
  fill,
  tournamentProblemOf,
  type TournamentCopy,
  type TournamentLanguage,
} from '@/lib/tournament-copy';
import { tieGameBoxes } from '@/lib/tournament-tie';

import { DrawView } from './DrawView';
import { GolfMatchCards } from './GolfMatchCards';
import { TeamTies } from './TeamTies';
import { LeaderboardView } from './LeaderboardView';
import { OfflineScores } from './OfflineScores';
import { PairedRoundsView } from './PairedRoundsView';
import { PartnerPicker } from './PartnerPicker';
import { RosterSection } from './RosterSection';

export interface DivisionCardProps {
  readonly tournament: TournamentView;
  readonly division: TournamentDivisionView;
  /** The viewer's standing entry here, if any. */
  readonly mine: MyTournamentEntryView | undefined;
  readonly viewerUserId: string | null;
  /** Captured by the loader, so render stays pure. */
  readonly now: Date;
  readonly copy: TournamentCopy;
  readonly language: TournamentLanguage;
  /** Re-read the tournament and my entries after any write, refused or not. */
  readonly onChanged: () => void;
}

export function DivisionCard({
  tournament,
  division,
  mine,
  viewerUserId,
  now,
  copy,
  language,
  onChanged,
}: DivisionCardProps): React.JSX.Element {
  const theme = useTheme();
  // Held here, not in Register or MyEntry: a refusal often moves the row (a
  // lapsed offer withdraws the entry), the re-read swaps one for the other, and
  // the sentence explaining why must survive the swap.
  const [problem, setProblem] = useState<string | null>(null);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };
  const full = division.placesTaken >= division.capacity;
  const fee =
    division.entryFeeMinor === 0
      ? copy.free
      : fill(copy.fee, { price: formatMoney(division.entryFeeMinor, tournament.currency) });

  return (
    <GlassSurface testID={`division-${division.id}`}>
      <View style={{ gap: theme.space[2] }}>
        <Text
          accessibilityRole="header"
          style={{ ...theme.type.title, color: theme.colors.foreground }}
        >
          {division.name}
        </Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
          <Badge size="sm">{copy.entryKind[division.entryKind]}</Badge>
          <Badge size="sm">{copy.format[division.format]}</Badge>
          <Badge
            size="sm"
            tone={division.entryFeeMinor === 0 ? 'success' : 'ember'}
            testID={`fee-${division.id}`}
          >
            {fee}
          </Badge>
        </View>
        <Text style={caption} testID={`places-${division.id}`}>
          {fill(copy.places, { taken: division.placesTaken, capacity: division.capacity })}
          {division.waitlisted > 0 ? ` · ${fill(copy.waitlisted, { n: division.waitlisted })}` : ''}
        </Text>
        <Problem text={problem} testID={`problem-${division.id}`} />

        {mine === undefined ? (
          tournamentRegistrationOpen(tournament.status) && division.status === 'active' ? (
            <Register
              tournament={tournament}
              division={division}
              full={full}
              copy={copy}
              onProblem={setProblem}
              onChanged={onChanged}
            />
          ) : null
        ) : (
          <MyEntry
            tournament={tournament}
            division={division}
            entry={mine.entry}
            viewerUserId={viewerUserId}
            now={now}
            copy={copy}
            language={language}
            onProblem={setProblem}
            onChanged={onChanged}
          />
        )}

        {division.status === 'drawn' && division.format === 'aggregate' ? (
          <LeaderboardView
            tournamentId={tournament.id}
            divisionId={division.id}
            signedIn={viewerUserId !== null}
            copy={copy}
          />
        ) : division.status === 'drawn' && division.format === 'rotating_partners' ? (
          // TASK-248a (q1420): games of four and individual standings, not a bracket of entries.
          <PairedRoundsView
            tournamentId={tournament.id}
            divisionId={division.id}
            format="rotating_partners"
            copy={copy}
          />
        ) : division.status === 'drawn' ? (
          <DrawView tournamentId={tournament.id} divisionId={division.id} copy={copy} />
        ) : null}
        {/* TASK-248a (q1423): a Swiss division's standings with its tie-breaks, below its rounds. */}
        {division.status === 'drawn' && division.format === 'swiss' ? (
          <PairedRoundsView
            tournamentId={tournament.id}
            divisionId={division.id}
            format="swiss"
            copy={copy}
          />
        ) : null}
        {/* TASK-248a (q1423): the viewer's own matches here waiting for a score, queued on the phone. */}
        {division.status === 'drawn' &&
        division.format !== 'aggregate' &&
        mine !== undefined &&
        (tournament.status === 'draw_locked' || tournament.status === 'live') ? (
          <OfflineScores
            tournamentId={tournament.id}
            divisionId={division.id}
            copy={copy}
            now={() => new Date()}
          />
        ) : null}
        {/* TASK-247b (q1408): a golf knockout's own matches each keep a hole-by-hole card. */}
        {division.status === 'drawn' &&
        tournament.sport === 'golf' &&
        division.format === 'single_elimination' &&
        viewerUserId !== null ? (
          <GolfMatchCards tournamentId={tournament.id} divisionId={division.id} copy={copy} />
        ) : null}
        {/* TASK-245b (q1441): a table tennis team division's matches are ties of rubbers. */}
        {division.status === 'drawn' &&
        division.formatSettings.teamTie !== undefined &&
        viewerUserId !== null ? (
          <TeamTies
            tournamentId={tournament.id}
            divisionId={division.id}
            gameBoxes={tieGameBoxes(tournament.rulesetSnapshot)}
            copy={copy}
          />
        ) : null}
      </View>
    </GlassSurface>
  );
}

function Problem({ text, testID }: { readonly text: string | null; readonly testID: string }) {
  const theme = useTheme();
  if (text === null) return null;
  return (
    <Text
      accessibilityLiveRegion="polite"
      style={{ ...theme.type.bodySm, color: theme.colors.danger }}
      testID={testID}
    >
      {text}
    </Text>
  );
}

function Register({
  tournament,
  division,
  full,
  copy,
  onProblem,
  onChanged,
}: {
  readonly tournament: TournamentView;
  readonly division: TournamentDivisionView;
  readonly full: boolean;
  readonly copy: TournamentCopy;
  readonly onProblem: (problem: string | null) => void;
  readonly onChanged: () => void;
}): React.JSX.Element {
  const theme = useTheme();
  const keyFor = useIdempotencyKey();
  const made = useRef(0);
  const doubles = division.entryKind === 'doubles';
  const team = division.entryKind === 'team';
  const [open, setOpen] = useState(false);
  const [partner, setPartner] = useState<TournamentPartner | null>(null);
  const [teamName, setTeamName] = useState('');
  const [busy, setBusy] = useState(false);
  const label = full ? copy.joinWaitlist : team ? copy.registerTeam : copy.register;

  const send = async (): Promise<void> => {
    if (doubles && partner === null) {
      onProblem(copy.refusal.partner_required);
      return;
    }
    const name = teamName.trim();
    if (team && name.length === 0) {
      onProblem(copy.refusal.team_name_required);
      return;
    }
    setBusy(true);
    onProblem(null);
    try {
      await registerForDivision(
        tournament.id,
        division.id,
        team ? { kind: 'team', teamName: name } : doubles ? partner : null,
        keyFor(
          `register:${division.id}:${team ? `team:${name}` : partnerKey(partner)}:${String(made.current)}`,
        ),
      );
      made.current += 1;
      setOpen(false);
      onChanged();
    } catch (caught) {
      onProblem(tournamentProblemOf(refusalOf(caught, copy.unknownProblem), copy));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: theme.space[2] }}>
      {full ? (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
          {copy.full}
        </Text>
      ) : null}
      {team ? (
        <Input
          label={copy.teamName}
          value={teamName}
          onChangeText={setTeamName}
          maxLength={TOURNAMENT_TEAM_NAME_MAX}
          testID={`team-name-${division.id}`}
        />
      ) : null}
      {doubles && open ? (
        <View style={{ gap: theme.space[2] }} testID={`register-form-${division.id}`}>
          <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
            {copy.partnerHint}
          </Text>
          <PartnerPicker
            value={partner}
            onChange={setPartner}
            copy={copy}
            testID={`partner-${division.id}`}
          />
          <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
            <Button
              size="sm"
              loading={busy}
              disabled={partner === null}
              onPress={() => void send()}
              accessibilityLabel={`${copy.sendInvite}: ${division.name}`}
              testID={`register-send-${division.id}`}
            >
              {copy.sendInvite}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onPress={() => setOpen(false)}
              testID={`register-cancel-${division.id}`}
            >
              {copy.cancel}
            </Button>
          </View>
        </View>
      ) : (
        <Button
          loading={busy}
          onPress={() => (doubles ? setOpen(true) : void send())}
          accessibilityLabel={fill(copy.registerFor, { division: division.name })}
          testID={`register-${division.id}`}
        >
          {label}
        </Button>
      )}
    </View>
  );
}

/** The partner, as the part of a registration's idempotency key that names the decision. */
function partnerKey(partner: TournamentPartner | null): string {
  if (partner === null) return 'solo';
  return partner.kind === 'account' ? partner.userId : `email:${partner.email.toLowerCase()}`;
}

function MyEntry({
  tournament,
  division,
  entry,
  viewerUserId,
  now,
  copy,
  language,
  onProblem,
  onChanged,
}: {
  readonly tournament: TournamentView;
  readonly division: TournamentDivisionView;
  readonly entry: TournamentEntryView;
  readonly viewerUserId: string | null;
  readonly now: Date;
  readonly copy: TournamentCopy;
  readonly language: TournamentLanguage;
  readonly onProblem: (problem: string | null) => void;
  readonly onChanged: () => void;
}): React.JSX.Element {
  const theme = useTheme();
  const [busy, setBusy] = useState<TournamentEntryAction | null>(null);
  const [confirming, setConfirming] = useState(false);
  const actions =
    viewerUserId === null
      ? []
      : tournamentEntryActions(entry, viewerUserId, tournament.status, now);
  const me = entry.members.find((member) => member.userId === viewerUserId);
  const captain = entry.members.find((member) => member.role === 'captain');
  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  const run = async (
    action: TournamentEntryAction,
    act: () => Promise<TournamentEntryView>,
  ): Promise<void> => {
    setBusy(action);
    onProblem(null);
    try {
      await act();
      setConfirming(false);
    } catch (caught) {
      onProblem(tournamentProblemOf(refusalOf(caught, copy.unknownProblem), copy));
    } finally {
      setBusy(null);
      // A refusal (`transition`, a lapsed offer) means the row moved: read where it stands.
      onChanged();
    }
  };

  const invited = actions.includes('decline_partner');
  const emailPartner = entry.members.some(isEmailInvitation);

  return (
    <View style={{ gap: theme.space[2] }} testID={`my-entry-${division.id}`}>
      <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
        {copy.yourEntry}
      </Text>
      <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
        {entry.displayName}
      </Text>
      <View style={{ flexDirection: 'row' }}>
        <Badge size="sm" testID={`admission-${division.id}`}>
          {copy.admission[entry.admission]}
        </Badge>
      </View>
      {invited ? (
        <Text style={caption} testID={`invite-${division.id}`}>
          {fill(copy.invitedBy, { name: captain?.displayName ?? copy.unnamed })}
          {me?.inviteExpiresAt == null
            ? ''
            : ` ${fill(copy.inviteUntil, { when: deadlineLabel(me.inviteExpiresAt, language) })}`}
        </Text>
      ) : null}
      {emailPartner && me?.role === 'captain' ? (
        <Text style={caption} testID={`email-invite-${division.id}`}>
          {copy.invitedByEmail}
        </Text>
      ) : null}
      {division.entryKind === 'team' && viewerUserId !== null ? (
        <RosterSection
          tournamentId={tournament.id}
          tournamentStatus={tournament.status}
          entry={entry}
          viewerUserId={viewerUserId}
          rules={
            tournament.rulesetSnapshot === null ? null : teamRulesOf(tournament.rulesetSnapshot)
          }
          now={now}
          copy={copy}
          testID={`roster-${division.id}`}
          onProblem={onProblem}
          onChanged={onChanged}
        />
      ) : null}
      <EntryPayment
        tournament={tournament}
        entry={entry}
        viewerUserId={viewerUserId}
        copy={copy}
        language={language}
        testID={`payment-${division.id}`}
      />
      {actions.includes('accept_offer') && entry.offerExpiresAt !== null ? (
        <Text style={caption} testID={`offer-${division.id}`}>
          {fill(copy.offerUntil, { when: deadlineLabel(entry.offerExpiresAt, language) })}
        </Text>
      ) : null}

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
        {actions.includes('accept_partner') ? (
          <Button
            size="sm"
            loading={busy === 'accept_partner'}
            disabled={busy !== null}
            onPress={() =>
              void run('accept_partner', () => acceptPartnerInvite(tournament.id, entry.id))
            }
            testID={`accept-invite-${division.id}`}
          >
            {copy.acceptInvite}
          </Button>
        ) : null}
        {actions.includes('decline_partner') ? (
          <Button
            variant="secondary"
            size="sm"
            loading={busy === 'decline_partner'}
            disabled={busy !== null}
            onPress={() =>
              void run('decline_partner', () => declinePartnerInvite(tournament.id, entry.id))
            }
            testID={`decline-invite-${division.id}`}
          >
            {copy.declineInvite}
          </Button>
        ) : null}
        {actions.includes('accept_offer') ? (
          <Button
            size="sm"
            loading={busy === 'accept_offer'}
            disabled={busy !== null}
            onPress={() =>
              void run('accept_offer', () => acceptWaitlistOffer(tournament.id, entry.id))
            }
            testID={`accept-offer-${division.id}`}
          >
            {copy.acceptOffer}
          </Button>
        ) : null}
        {actions.includes('withdraw') && !confirming ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={busy !== null}
            onPress={() => setConfirming(true)}
            testID={`withdraw-${division.id}`}
          >
            {copy.withdraw}
          </Button>
        ) : null}
      </View>

      {actions.includes('withdraw') && confirming ? (
        <View style={{ gap: theme.space[2] }} testID={`withdraw-confirm-${division.id}`}>
          <Text style={theme.type.bodySm}>
            {fill(copy.withdrawConfirm, { division: division.name })}
          </Text>
          <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
            <Button
              variant="danger"
              size="sm"
              loading={busy === 'withdraw'}
              onPress={() => void run('withdraw', () => withdrawEntry(tournament.id, entry.id))}
              testID={`withdraw-submit-${division.id}`}
            >
              {copy.withdrawYes}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={busy !== null}
              onPress={() => setConfirming(false)}
              testID={`withdraw-keep-${division.id}`}
            >
              {copy.keep}
            </Button>
          </View>
        </View>
      ) : null}
    </View>
  );
}

/**
 * The viewer's share of a paid entry (TASK-244i · `TRN-5`): what they owe,
 * where it stands, and until when the place is held. Card money is taken on the
 * web (q688, q1369); offline money is paid to the organizer, who marks it.
 */
function EntryPayment({
  tournament,
  entry,
  viewerUserId,
  copy,
  language,
  testID,
}: {
  readonly tournament: TournamentView;
  readonly entry: TournamentEntryView;
  readonly viewerUserId: string | null;
  readonly copy: TournamentCopy;
  readonly language: TournamentLanguage;
  readonly testID: string;
}): React.JSX.Element | null {
  const theme = useTheme();
  if (entry.payment === 'not_required' || viewerUserId === null) return null;
  const share = entry.payments.find((payment) => payment.userId === viewerUserId);
  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };
  const waiting = entry.admission === 'pending_payment';
  const owing = share !== undefined && (share.status === 'pending' || share.status === 'failed');
  const offline = entry.paymentRail === 'offline' || share?.rail === 'offline';
  return (
    <View style={{ gap: theme.space[1] }} testID={testID}>
      {share === undefined ? null : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
          <Text
            style={{ ...theme.type.body, color: theme.colors.foreground }}
            testID={`${testID}-amount`}
          >
            {fill(copy.shareDue, { amount: formatMoney(share.amountMinor, share.currency) })}
          </Text>
          <Badge
            size="sm"
            tone={share.status === 'paid' ? 'success' : 'ember'}
            testID={`${testID}-status`}
          >
            {copy.paymentStatus[share.status]}
          </Badge>
        </View>
      )}
      {waiting && entry.paymentDueAt !== null ? (
        <Text style={caption} testID={`${testID}-due`}>
          {fill(copy.payBy, { when: deadlineLabel(entry.paymentDueAt, language) })}
        </Text>
      ) : null}
      {waiting && owing && offline ? (
        <Text style={caption} testID={`${testID}-offline`}>
          {copy.offlineNote}
        </Text>
      ) : null}
      {waiting && owing && !offline ? (
        <View style={{ gap: theme.space[1] }}>
          <Text style={caption}>{copy.payOnWebNote}</Text>
          <Button
            size="sm"
            onPress={() => void Linking.openURL(`${siteBaseUrl()}${tournamentPath(tournament.id)}`)}
            testID={`${testID}-web`}
          >
            {copy.payOnWeb}
          </Button>
        </View>
      ) : null}
    </View>
  );
}
