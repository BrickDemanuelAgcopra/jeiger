/**
 * A Swiss or rotating-partner division on the phone's division card (TASK-248a
 * · `TRN-3`; PRD §12 q1396–q1399, q1420, q1423).
 *
 * Read once the division is `drawn`, from the public reads the web draws
 * (`GET …/swiss`, `GET …/rotating`) and drawn as answered — nothing is ranked or
 * paired here. Swiss: the rounds paired so far and one line per entry (rank,
 * score, Buchholz). Rotating partners: each round's games of four (two
 * partners against two, the points once recorded) and who sat out, then one
 * line per player (rank, games won of played, point difference). Generating a
 * round stays the organizer's, on the web (q657).
 */

import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import type { TournamentRotatingView, TournamentSwissView } from '@jeiger/contracts';
import { useTheme } from '@jeiger/ui-native';

import { isRefused } from '@/lib/api/refusal';
import { divisionRotating, divisionSwiss } from '@/lib/api/tournaments';
import { fill, type TournamentCopy } from '@/lib/tournament-copy';

export interface PairedRoundsViewProps {
  readonly tournamentId: string;
  readonly divisionId: string;
  readonly format: 'swiss' | 'rotating_partners';
  readonly copy: TournamentCopy;
}

type Loaded =
  | { readonly kind: 'swiss'; readonly view: TournamentSwissView }
  | { readonly kind: 'rotating'; readonly view: TournamentRotatingView };

function signed(value: number): string {
  return value > 0 ? `+${String(value)}` : String(value);
}

export function PairedRoundsView({
  tournamentId,
  divisionId,
  format,
  copy,
}: PairedRoundsViewProps): React.JSX.Element {
  const theme = useTheme();
  const [loaded, setLoaded] = useState<Loaded | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const next: Loaded | null =
          format === 'swiss'
            ? await divisionSwiss(tournamentId, divisionId).then((read) =>
                read === null || isRefused(read) ? null : { kind: 'swiss' as const, view: read },
              )
            : await divisionRotating(tournamentId, divisionId).then((read) =>
                read === null || isRefused(read) ? null : { kind: 'rotating' as const, view: read },
              );
        if (live) setLoaded(next);
      } catch {
        if (live) setLoaded(null);
      }
    })();
    return () => {
      live = false;
    };
  }, [tournamentId, divisionId, format]);

  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };
  const body = { ...theme.type.bodySm, color: theme.colors.foreground };
  if (loaded === undefined) return <Text style={caption}>{copy.pairedLoading}</Text>;
  if (loaded === null) {
    return (
      <Text style={caption} testID={`paired-failed-${divisionId}`}>
        {copy.pairedFailed}
      </Text>
    );
  }
  const heading = (
    <Text
      accessibilityRole="header"
      style={{ ...theme.type.label, color: theme.colors.foreground }}
    >
      {loaded.kind === 'swiss' ? copy.swissHeading : copy.rotatingHeading}
    </Text>
  );

  if (loaded.kind === 'swiss') {
    const swiss = loaded.view;
    return (
      <View style={{ gap: theme.space[1] }} testID={`swiss-${divisionId}`}>
        {heading}
        <Text style={caption}>
          {swiss.complete
            ? copy.roundsComplete
            : fill(copy.swissRounds, { paired: swiss.roundsPaired, rounds: swiss.rounds })}
        </Text>
        {swiss.rows.map((row) => (
          <Text key={row.entryId} style={body} testID={`swiss-row-${row.entryId}`}>
            {fill(copy.swissRow, {
              rank: row.rank,
              name: row.displayName,
              score: row.score,
              buchholz: row.buchholz,
            })}
            {row.withdrawn ? ` (${copy.standingWithdrawn})` : ''}
          </Text>
        ))}
      </View>
    );
  }

  const rotating = loaded.view;
  return (
    <View style={{ gap: theme.space[2] }} testID={`rotating-${divisionId}`}>
      {heading}
      <Text style={caption}>
        {rotating.complete
          ? copy.roundsComplete
          : fill(copy.rotatingRounds, { paired: rotating.roundsPaired, rounds: rotating.rounds })}
      </Text>
      {rotating.schedule.map((round) => (
        <View key={round.round} style={{ gap: theme.space[1] }}>
          <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
            {fill(copy.rotatingRound, { n: round.round })}
          </Text>
          {round.games.map((game) => (
            <Text key={game.matchId} style={body} testID={`rotating-game-${game.matchId}`}>
              {fill(copy.rotatingGame, {
                a: game.teamA[0].displayName,
                b: game.teamA[1].displayName,
                c: game.teamB[0].displayName,
                d: game.teamB[1].displayName,
              })}
              {game.pointsA === null || game.pointsB === null
                ? ''
                : ` · ${fill(copy.rotatingScore, { a: game.pointsA, b: game.pointsB })}`}
            </Text>
          ))}
          {round.sitOut.length === 0 ? null : (
            <Text style={caption}>
              {fill(copy.rotatingSitOut, {
                list: round.sitOut.map((player) => player.displayName).join(', '),
              })}
            </Text>
          )}
        </View>
      ))}
      {rotating.rows.map((row) => (
        <Text key={row.entryId} style={body} testID={`rotating-row-${row.entryId}`}>
          {fill(copy.rotatingRow, {
            rank: row.rank,
            name: row.displayName,
            won: row.won,
            played: row.played,
            difference: signed(row.pointDifference),
          })}
          {row.withdrawn ? ` (${copy.standingWithdrawn})` : ''}
        </Text>
      ))}
    </View>
  );
}
