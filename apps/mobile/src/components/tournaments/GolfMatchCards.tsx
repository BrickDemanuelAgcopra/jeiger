/**
 * A golf match-play division's cards on the phone (TASK-247b · `TRN-10`; PRD
 * §12 q1408–q1410).
 *
 * For a signed-in player of a golf knockout: their own matches in the division
 * (`GET /tournaments/:id/matches`) and each one's card
 * (`GET …/matches/:matchId/golf-card`) — each player with the strokes they
 * receive, their strokes per hole, and how the match stands, worded from the
 * contracts' reading (`golfMatchStateOf`) the web words too. Read-only: the card
 * is entered on the web (q1413, TASK-247c), and a match's result is confirmed
 * like any other score.
 */

import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { golfMatchStateOf, type TournamentGolfMatchCardView } from '@jeiger/contracts';
import { useTheme } from '@jeiger/ui-native';

import { isRefused } from '@/lib/api/refusal';
import { golfMatchCard, myMatches } from '@/lib/api/tournaments';
import { fill, type TournamentCopy } from '@/lib/tournament-copy';

interface GolfMatchCardsProps {
  readonly tournamentId: string;
  readonly divisionId: string;
  readonly copy: TournamentCopy;
}

/** The sentence a card's state is told in, on the phone. */
export function golfMatchSentence(card: TournamentGolfMatchCardView, copy: TournamentCopy): string {
  const state = golfMatchStateOf(card);
  const side = state.side === null ? null : card.sides[state.side];
  const name =
    side?.entry?.displayName ?? (state.side === 'b' ? copy.golfMatchSideB : copy.golfMatchSideA);
  const values = { ...state.values, name };
  switch (state.key) {
    case 'notStarted':
      return copy.golfMatchNotStarted;
    case 'up':
      return fill(copy.golfMatchUp, values);
    case 'allSquare':
      return fill(copy.golfMatchAllSquare, values);
    case 'won':
      return fill(copy.golfMatchWon, values);
    case 'wonExtra':
      return fill(copy.golfMatchWonExtra, values);
    case 'wonSeed':
      return fill(copy.golfMatchWonSeed, values);
    case 'halved':
      return copy.golfMatchHalved;
  }
}

export function GolfMatchCards({
  tournamentId,
  divisionId,
  copy,
}: GolfMatchCardsProps): React.JSX.Element | null {
  const theme = useTheme();
  const [cards, setCards] = useState<readonly TournamentGolfMatchCardView[]>([]);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const matches = await myMatches(tournamentId);
        if (matches === null || isRefused(matches)) return;
        const mine = matches.filter((match) => match.divisionId === divisionId);
        const read = await Promise.all(
          mine.map(async (match) => golfMatchCard(tournamentId, match.id)),
        );
        if (!live) return;
        setCards(read.flatMap((card) => (card === null || isRefused(card) ? [] : [card])));
      } catch {
        // A card that cannot be read is not drawn; the match itself is still in the draw.
      }
    })();
    return () => {
      live = false;
    };
  }, [tournamentId, divisionId]);

  if (cards.length === 0) return null;
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };
  const body = { ...theme.type.bodySm, color: theme.colors.foreground };
  return (
    <View style={{ gap: theme.space[3] }} testID={`golf-match-cards-${divisionId}`}>
      {cards.map((card) => (
        <View
          key={card.matchId}
          style={{ gap: theme.space[1] }}
          testID={`golf-match-${card.matchId}`}
        >
          <Text
            accessibilityRole="header"
            style={{ ...theme.type.label, color: theme.colors.foreground }}
          >
            {copy.golfMatchHeading}
          </Text>
          <Text style={body} testID={`golf-match-state-${card.matchId}`}>
            {golfMatchSentence(card, copy)}
          </Text>
          {(['a', 'b'] as const).flatMap((side) =>
            card.sides[side].players.map((player, index) => (
              <Text key={`${side}-${String(index)}`} style={caption}>
                {fill(copy.golfMatchPlayer, {
                  name:
                    card.sides[side].entry?.displayName ??
                    (side === 'a' ? copy.golfMatchSideA : copy.golfMatchSideB),
                  n: index + 1,
                  strokes: player.strokes,
                })}
                {' · '}
                {fill(copy.golfMatchHoles, {
                  holes: player.holes
                    .map((strokes) => (strokes === null ? '–' : String(strokes)))
                    .join(' '),
                })}
              </Text>
            )),
          )}
          {card.canRecord ? <Text style={caption}>{copy.golfMatchOnWeb}</Text> : null}
        </View>
      ))}
    </View>
  );
}
