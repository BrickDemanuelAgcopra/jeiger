/**
 * A golf match-play division's cards on the phone (TASK-247b · `TRN-10`; PRD
 * §12 q1408–q1410).
 *
 * For a signed-in player of a golf knockout: their own matches in the division
 * (`GET /tournaments/:id/matches`) and each one's card
 * (`GET …/matches/:matchId/golf-card`) — each player with the strokes they
 * receive, their strokes per hole, and how the match stands, worded from the
 * contracts' reading (`golfMatchStateOf`) the web words too.
 *
 * TASK-247c (q1418): a card the viewer may write (`canRecord`: staff or a
 * player of either side, before a result is reported) is also **entered** here,
 * as on the web — each player's index as entered with its source and date, and
 * strokes per hole (`lib/tournament-golf-match.ts` reads the boxes), saved from
 * the version read. The saved card is the API's answer and replaces the one
 * drawn; a card somebody saved meanwhile is refused `scorecard_stale` and the
 * screen offers to read it again. A match's result is confirmed like any other
 * score.
 */

import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { golfMatchStateOf, type TournamentGolfMatchCardView } from '@jeiger/contracts';
import { Button, Input, useTheme } from '@jeiger/ui-native';

import { isRefused, refusalOf } from '@/lib/api/refusal';
import { golfMatchCard, myMatches, recordGolfMatchCard } from '@/lib/api/tournaments';
import { fill, tournamentProblemOf, type TournamentCopy } from '@/lib/tournament-copy';
import {
  GOLF_MATCH_SIDES,
  golfMatchBoxesOf,
  golfMatchCardInputOf,
  type GolfMatchBoxes,
  type GolfMatchPlayerBoxes,
  type GolfMatchSide,
} from '@/lib/tournament-golf-match';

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
  /** A card the API answered (a save or a re-read) replaces the one drawn. */
  const replace = useCallback((next: TournamentGolfMatchCardView) => {
    setCards((current) => current.map((card) => (card.matchId === next.matchId ? next : card)));
  }, []);
  const reread = useCallback(
    async (matchId: string): Promise<void> => {
      const card = await golfMatchCard(tournamentId, matchId);
      if (card !== null && !isRefused(card)) replace(card);
    },
    [tournamentId, replace],
  );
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
          {card.canRecord ? (
            <GolfMatchCardEntry
              // A new version is a new card: its boxes open on what was saved.
              key={`${card.matchId}-${String(card.version)}`}
              tournamentId={tournamentId}
              card={card}
              copy={copy}
              onSaved={replace}
              onReread={reread}
            />
          ) : null}
        </View>
      ))}
    </View>
  );
}

/** One golf match card's boxes, for a viewer who may write it (TASK-247c, q1418). */
function GolfMatchCardEntry({
  tournamentId,
  card,
  copy,
  onSaved,
  onReread,
}: {
  readonly tournamentId: string;
  readonly card: TournamentGolfMatchCardView;
  readonly copy: TournamentCopy;
  readonly onSaved: (card: TournamentGolfMatchCardView) => void;
  readonly onReread: (matchId: string) => Promise<void>;
}): React.JSX.Element {
  const theme = useTheme();
  const [boxes, setBoxes] = useState<GolfMatchBoxes>(() => golfMatchBoxesOf(card));
  const [problem, setProblem] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const testID = `golf-match-entry-${card.matchId}`;

  const setPlayer = (
    side: GolfMatchSide,
    at: number,
    patch: (player: GolfMatchPlayerBoxes) => GolfMatchPlayerBoxes,
  ): void => {
    setBoxes((current) => ({
      ...current,
      [side]: current[side].map((player, index) => (index === at ? patch(player) : player)),
    }));
  };

  const save = async (): Promise<void> => {
    const input = golfMatchCardInputOf(boxes, card.version);
    if (input === null) {
      setProblem(copy.golfMatchInvalid);
      return;
    }
    setBusy(true);
    setProblem(null);
    setStale(false);
    try {
      onSaved(await recordGolfMatchCard(tournamentId, card.matchId, input));
    } catch (caught) {
      // A refusal keeps every box as typed; a stale card is read again only when asked.
      const refusal = refusalOf(caught, copy.unknownProblem);
      if (refusal.code === 'scorecard_stale') {
        setStale(true);
        setProblem(copy.golfMatchStale);
      } else {
        setProblem(tournamentProblemOf(refusal, copy));
      }
    } finally {
      setBusy(false);
    }
  };

  const reread = async (): Promise<void> => {
    setBusy(true);
    try {
      await onReread(card.matchId);
    } catch (caught) {
      setProblem(tournamentProblemOf(refusalOf(caught, copy.unknownProblem), copy));
    } finally {
      setBusy(false);
    }
  };

  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };
  return (
    <View style={{ gap: theme.space[2] }} testID={testID}>
      {GOLF_MATCH_SIDES.flatMap((side) =>
        boxes[side].map((player, at) => {
          const prefix = `${testID}-${side}-${String(at)}`;
          return (
            <View key={prefix} style={{ gap: theme.space[1] }}>
              <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
                {fill(copy.golfMatchSidePlayer, {
                  name:
                    card.sides[side].entry?.displayName ??
                    (side === 'a' ? copy.golfMatchSideA : copy.golfMatchSideB),
                  n: at + 1,
                })}
              </Text>
              <Input
                label={copy.cardIndex}
                value={player.index}
                onChangeText={(value) => setPlayer(side, at, (row) => ({ ...row, index: value }))}
                keyboardType="numbers-and-punctuation"
                testID={`${prefix}-index`}
              />
              <Input
                label={copy.cardSource}
                value={player.source}
                onChangeText={(value) => setPlayer(side, at, (row) => ({ ...row, source: value }))}
                testID={`${prefix}-source`}
              />
              <Input
                label={copy.cardDate}
                value={player.date}
                onChangeText={(value) => setPlayer(side, at, (row) => ({ ...row, date: value }))}
                testID={`${prefix}-date`}
              />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
                {holeSlots(player.holes).map(({ key, hole, strokes }) => (
                  <View key={key} style={{ width: 72 }}>
                    <Input
                      label={fill(copy.cardHole, { n: hole + 1 })}
                      value={strokes}
                      onChangeText={(value) =>
                        setPlayer(side, at, (row) => ({
                          ...row,
                          holes: row.holes.map((text, index) => (index === hole ? value : text)),
                        }))
                      }
                      keyboardType="number-pad"
                      testID={`${prefix}-hole-${String(hole)}`}
                    />
                  </View>
                ))}
              </View>
            </View>
          );
        }),
      )}
      <Text style={caption}>{copy.golfMatchHoleNote}</Text>
      <Text style={caption}>{copy.cardIndexNote}</Text>
      {problem === null ? null : (
        <Text
          accessibilityRole="alert"
          style={{ ...theme.type.bodySm, color: theme.colors.danger }}
          testID={`${testID}-problem`}
        >
          {problem}
        </Text>
      )}
      {stale ? (
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          onPress={() => void reread()}
          testID={`${testID}-reread`}
        >
          {copy.golfMatchReread}
        </Button>
      ) : null}
      <Button
        size="sm"
        loading={busy}
        disabled={busy}
        onPress={() => void save()}
        testID={`${testID}-save`}
      >
        {copy.golfMatchSave}
      </Button>
    </View>
  );
}

/** A player's hole boxes with a stable key per hole (a hole never moves). */
function holeSlots(
  holes: readonly string[],
): { readonly key: string; readonly hole: number; readonly strokes: string }[] {
  const slots: { key: string; hole: number; strokes: string }[] = [];
  for (let hole = 0; hole < holes.length; hole += 1) {
    slots.push({ key: `hole-${String(hole)}`, hole, strokes: holes[hole] ?? '' });
  }
  return slots;
}
