/**
 * A golf or bowling division on the phone (TASK-247 · `TRN-3`, `TRN-10`; PRD
 * §12 q1387–q1394).
 *
 * Read once the division is `drawn` (an aggregate division draws no bracket):
 * the leaderboards the API computes from the cards (`GET …/leaderboard`,
 * public) and, for a player of the division, their own cards
 * (`GET …/scorecards`, the ones with `canRecord`). A golf board is a line per
 * entry — position, strokes against par or Stableford points, the holes played
 * and the countback that separated a tie; a bowling board says scratch plus
 * handicap, then the stepladder's champion. A card is typed hole by hole (or
 * game by game) with each player's entered handicap, checked by the contracts
 * schema before it is sent and saved from the version read.
 */

import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import type {
  TournamentLeaderboardView,
  TournamentScorecardView,
  TournamentScorecardsView,
} from '@jeiger/contracts';
import { Button, Input, useTheme } from '@jeiger/ui-native';

import { isRefused, refusalOf } from '@/lib/api/refusal';
import { divisionLeaderboard, divisionScorecards, recordScorecard } from '@/lib/api/tournaments';
import { boxesOf, cardInputOf, type CardBoxes } from '@/lib/tournament-cards';
import { fill, tournamentProblemOf, type TournamentCopy } from '@/lib/tournament-copy';

interface Loaded {
  readonly board: TournamentLeaderboardView;
  readonly cards: TournamentScorecardsView | null;
}

function toPar(value: number | null): string {
  if (value === null) return '–';
  if (value === 0) return 'E';
  return value > 0 ? `+${String(value)}` : String(value);
}

interface LeaderboardViewProps {
  readonly tournamentId: string;
  readonly divisionId: string;
  readonly signedIn: boolean;
  readonly copy: TournamentCopy;
}

/** A saved card re-reads the board and the cards: the board is mounted afresh (`key`). */
export function LeaderboardView(props: LeaderboardViewProps): React.JSX.Element {
  const [generation, setGeneration] = useState(0);
  const reread = useCallback(() => {
    setGeneration((value) => value + 1);
  }, []);
  return <Board key={generation} {...props} onSaved={reread} />;
}

function Board({
  tournamentId,
  divisionId,
  signedIn,
  copy,
  onSaved,
}: LeaderboardViewProps & { readonly onSaved: () => void }): React.JSX.Element {
  const theme = useTheme();
  const [loaded, setLoaded] = useState<Loaded | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const [board, cards] = await Promise.all([
          divisionLeaderboard(tournamentId, divisionId),
          signedIn ? divisionScorecards(tournamentId, divisionId) : Promise.resolve(null),
        ]);
        if (!live) return;
        if (board === null || isRefused(board)) {
          setLoaded(null);
          return;
        }
        setLoaded({ board, cards: cards === null || isRefused(cards) ? null : cards });
      } catch {
        if (live) setLoaded(null);
      }
    })();
    return () => {
      live = false;
    };
  }, [tournamentId, divisionId, signedIn]);

  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };
  const body = { ...theme.type.bodySm, color: theme.colors.foreground };
  if (loaded === undefined) return <Text style={caption}>{copy.leaderboardLoading}</Text>;
  if (loaded === null) {
    return (
      <Text style={caption} testID={`leaderboard-failed-${divisionId}`}>
        {copy.leaderboardFailed}
      </Text>
    );
  }
  const { board, cards } = loaded;
  const mine = cards === null ? [] : cards.cards.filter((card) => card.canRecord);

  return (
    <View style={{ gap: theme.space[3] }} testID={`leaderboard-${divisionId}`}>
      <Text
        accessibilityRole="header"
        style={{ ...theme.type.label, color: theme.colors.foreground }}
      >
        {copy.leaderboardHeading}
      </Text>
      {board.golf === null ? null : (
        <View style={{ gap: theme.space[2] }}>
          {board.golf.course === null ? null : (
            <Text style={caption}>
              {fill(copy.leaderboardCourse, {
                name: board.golf.course.name,
                tee: board.golf.course.tee,
                par: board.golf.course.par,
              })}
            </Text>
          )}
          <Text style={caption}>{copy.leaderboardEnteredNote}</Text>
          {board.golf.competitions.map((competition) => (
            <View
              key={competition.competition}
              style={{ gap: theme.space[1] }}
              testID={`leaderboard-${divisionId}-${competition.competition}`}
            >
              <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
                {copy.competition[competition.competition]}
              </Text>
              {competition.rows.map((row) => (
                <Text key={row.entryId} style={body}>
                  {`${row.position === null ? '–' : String(row.position)}. ${row.displayName} · `}
                  {row.total === null
                    ? fill(copy.leaderboardThru, {
                        n: row.rounds.reduce((sum, line) => sum + line.thru, 0),
                      })
                    : competition.lowerIsBetter
                      ? fill(copy.leaderboardStrokes, { total: row.total, toPar: toPar(row.toPar) })
                      : fill(copy.leaderboardPoints, { total: row.total })}
                  {row.countback === null
                    ? ''
                    : ` · ${fill(copy.leaderboardCountback, { n: row.countback })}`}
                </Text>
              ))}
            </View>
          ))}
        </View>
      )}
      {board.bowling === null ? null : (
        <View style={{ gap: theme.space[1] }} testID={`leaderboard-${divisionId}-bowling`}>
          {board.bowling.rows.map((row) => (
            <Text key={row.entryId} style={body}>
              {`${row.position === null ? '–' : String(row.position)}. ${row.displayName} · `}
              {fill(copy.leaderboardBowling, {
                total: row.total,
                scratch: row.scratch,
                handicap: row.handicap,
              })}
            </Text>
          ))}
          {board.bowling.stepladder?.champion == null ? null : (
            <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
              {fill(copy.leaderboardChampion, {
                name:
                  board.bowling.stepladder.finalists.find(
                    (finalist) => finalist.seed === board.bowling?.stepladder?.champion,
                  )?.displayName ?? '–',
              })}
            </Text>
          )}
        </View>
      )}
      {cards === null
        ? null
        : mine.map((card) => (
            <CardEntry
              key={`${card.entryId}-${String(card.round)}-${String(card.version)}`}
              tournamentId={tournamentId}
              view={cards}
              card={card}
              copy={copy}
              onSaved={onSaved}
            />
          ))}
    </View>
  );
}

function CardEntry({
  tournamentId,
  view,
  card,
  copy,
  onSaved,
}: {
  readonly tournamentId: string;
  readonly view: TournamentScorecardsView;
  readonly card: TournamentScorecardView;
  readonly copy: TournamentCopy;
  readonly onSaved: () => void;
}): React.JSX.Element {
  const theme = useTheme();
  // TASK-247b (q1411): a summed team's card holds every member's series, member by member.
  const summed = view.teamFormat === 'summed';
  // TASK-247c (q1415): a four-ball side's card holds both partners' holes, partner by partner.
  const fourBall = view.fourBall === true;
  const [boxes, setBoxes] = useState<CardBoxes>(() =>
    boxesOf(card, summed || fourBall ? view.slots * view.players : view.slots, view.players),
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const golf = view.sport === 'golf';
  const testID = `card-${card.entryId}-${String(card.round)}`;

  const setScore = (index: number, value: string): void => {
    setBoxes((current) => ({
      ...current,
      scores: current.scores.map((score, at) => (at === index ? value : score)),
    }));
  };
  const setPlayer = (
    index: number,
    field: keyof CardBoxes['players'][number],
    value: string,
  ): void => {
    setBoxes((current) => ({
      ...current,
      players: current.players.map((player, at) =>
        at === index ? Object.assign({}, player, { [field]: value }) : player,
      ),
    }));
  };

  const save = async (): Promise<void> => {
    const input = cardInputOf(view.sport, boxes, card.version);
    if (input === null) {
      setProblem(copy.cardInvalid);
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await recordScorecard(tournamentId, view.divisionId, card.entryId, card.round, input);
      onSaved();
    } catch (caught) {
      // A refusal keeps every box as typed; nothing is re-read under the person's thumbs.
      setProblem(tournamentProblemOf(refusalOf(caught, copy.unknownProblem), copy));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: theme.space[2] }} testID={testID}>
      <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
        {fill(copy.cardHeading, { round: card.round })}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
        {slotsOf(boxes.scores).map(({ key, index, value: score }) => (
          <View key={key} style={{ width: 72 }}>
            <Input
              label={
                fourBall
                  ? fill(copy.cardPartnerHole, {
                      partner: Math.floor(index / view.slots) + 1,
                      n: (index % view.slots) + 1,
                    })
                  : summed
                    ? fill(copy.cardMemberGame, {
                        member: Math.floor(index / view.slots) + 1,
                        n: (index % view.slots) + 1,
                      })
                    : fill(golf ? copy.cardHole : copy.cardGame, { n: index + 1 })
              }
              value={score}
              onChangeText={(value) => setScore(index, value)}
              keyboardType="number-pad"
              testID={`${testID}-score-${String(index)}`}
            />
          </View>
        ))}
      </View>
      {slotsOf(boxes.players).map(({ key, index, value: player }) =>
        golf ? (
          <View key={key} style={{ gap: theme.space[1] }}>
            <Input
              label={copy.cardIndex}
              value={player.index}
              onChangeText={(value) => setPlayer(index, 'index', value)}
              keyboardType="numbers-and-punctuation"
              testID={`${testID}-index-${String(index)}`}
            />
            <Input
              label={copy.cardSource}
              value={player.source}
              onChangeText={(value) => setPlayer(index, 'source', value)}
              testID={`${testID}-source-${String(index)}`}
            />
            <Input
              label={copy.cardDate}
              value={player.date}
              onChangeText={(value) => setPlayer(index, 'date', value)}
              testID={`${testID}-date-${String(index)}`}
            />
          </View>
        ) : (
          <View key={key} style={{ gap: theme.space[1] }}>
            <Input
              label={copy.cardAverage}
              value={player.average}
              onChangeText={(value) => setPlayer(index, 'average', value)}
              keyboardType="number-pad"
              testID={`${testID}-average-${String(index)}`}
            />
            <Input
              label={copy.cardAverageGames}
              value={player.averageGames}
              onChangeText={(value) => setPlayer(index, 'averageGames', value)}
              keyboardType="number-pad"
              testID={`${testID}-averageGames-${String(index)}`}
            />
          </View>
        ),
      )}
      {golf ? (
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
          {copy.cardIndexNote}
        </Text>
      ) : null}
      {problem === null ? null : (
        <Text
          accessibilityRole="alert"
          style={{ ...theme.type.bodySm, color: theme.colors.danger }}
          testID={`${testID}-problem`}
        >
          {problem}
        </Text>
      )}
      <Button
        size="sm"
        loading={busy}
        disabled={busy}
        onPress={() => void save()}
        testID={`${testID}-save`}
      >
        {copy.cardSave}
      </Button>
    </View>
  );
}

/** A card's boxes with a stable key per position (a hole, a game, a player never moves). */
function slotsOf<T>(values: readonly T[]): { key: string; index: number; value: T }[] {
  const slots: { key: string; index: number; value: T }[] = [];
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (value !== undefined) slots.push({ key: `slot-${String(index)}`, index, value });
  }
  return slots;
}
