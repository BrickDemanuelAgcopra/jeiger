/**
 * A table tennis team division's ties on the phone (TASK-245b · `TRN-7`,
 * `TRN-10`; PRD §12 q1440–q1443).
 *
 * For a signed-in player of a team division: their own matches in the division
 * (`GET /tournaments/:id/matches`) and each one's tie
 * (`GET …/matches/:matchId/tie`) — its rubbers in the system's order with each
 * one's winner and games, the one to play next, and those a clinch left
 * unplayed, as the API computed them. While the viewer may record
 * (`canRecord`), the **next** rubber's games are typed here and sent
 * (`POST …/tie/rubbers`); the tie the API answers replaces the one drawn. The
 * rubber that decides the tie reports its result, which the other team
 * confirms like any score.
 */

import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import type { TournamentTieView } from '@jeiger/contracts';
import { Button, Input, useTheme } from '@jeiger/ui-native';

import { isRefused, refusalOf } from '@/lib/api/refusal';
import { myMatches, recordTieRubber, teamTie } from '@/lib/api/tournaments';
import { fill, tournamentProblemOf, type TournamentCopy } from '@/lib/tournament-copy';
import {
  tieRubberInputOf,
  tieRubberLine,
  tieSentence,
  type TieGameBoxes,
} from '@/lib/tournament-tie';

interface TeamTiesProps {
  readonly tournamentId: string;
  readonly divisionId: string;
  readonly gameBoxes: number;
  readonly copy: TournamentCopy;
}

export function TeamTies({
  tournamentId,
  divisionId,
  gameBoxes,
  copy,
}: TeamTiesProps): React.JSX.Element | null {
  const theme = useTheme();
  const [ties, setTies] = useState<readonly TournamentTieView[]>([]);
  /** A tie the API answered (a saved rubber) replaces the one drawn. */
  const replace = useCallback((next: TournamentTieView) => {
    setTies((current) => current.map((tie) => (tie.matchId === next.matchId ? next : tie)));
  }, []);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const matches = await myMatches(tournamentId);
        if (matches === null || isRefused(matches)) return;
        const mine = matches.filter((match) => match.divisionId === divisionId);
        const read = await Promise.all(mine.map(async (match) => teamTie(tournamentId, match.id)));
        if (!live) return;
        setTies(read.flatMap((tie) => (tie === null || isRefused(tie) ? [] : [tie])));
      } catch {
        // A tie that cannot be read is not drawn; the match itself is still in the draw.
      }
    })();
    return () => {
      live = false;
    };
  }, [tournamentId, divisionId]);

  if (ties.length === 0) return null;
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };
  const body = { ...theme.type.bodySm, color: theme.colors.foreground };
  return (
    <View style={{ gap: theme.space[3] }} testID={`team-ties-${divisionId}`}>
      {ties.map((tie) => {
        const next = tie.rubbers.find((rubber) => rubber.status === 'next');
        return (
          <View
            key={tie.matchId}
            style={{ gap: theme.space[1] }}
            testID={`team-tie-${tie.matchId}`}
          >
            <Text
              accessibilityRole="header"
              style={{ ...theme.type.label, color: theme.colors.foreground }}
            >
              {copy.tieHeading}
            </Text>
            <Text style={caption}>
              {copy.tieSystem[tie.system]} ·{' '}
              {tie.stopOnClinch
                ? fill(copy.tieStopsOnClinch, { needed: tie.needed })
                : copy.tiePlaysAll}
            </Text>
            <Text style={body} testID={`team-tie-state-${tie.matchId}`}>
              {tieSentence(tie, copy)}
            </Text>
            {tie.rubbers.map((rubber) => (
              <Text
                key={rubber.index}
                style={caption}
                testID={`team-tie-rubber-${tie.matchId}-${String(rubber.index)}`}
              >
                {tieRubberLine(tie, rubber, copy)}
              </Text>
            ))}
            {tie.canRecord && next !== undefined ? (
              <TieRubberEntry
                // The next rubber is a new form: its boxes open empty.
                key={`${tie.matchId}-${String(next.index)}`}
                tournamentId={tournamentId}
                tie={tie}
                rubber={next}
                gameBoxes={gameBoxes}
                copy={copy}
                onSaved={replace}
              />
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

/** The next rubber's game boxes, for a viewer who may record it. */
function TieRubberEntry({
  tournamentId,
  tie,
  rubber,
  gameBoxes,
  copy,
  onSaved,
}: {
  readonly tournamentId: string;
  readonly tie: TournamentTieView;
  readonly rubber: TournamentTieView['rubbers'][number];
  readonly gameBoxes: number;
  readonly copy: TournamentCopy;
  readonly onSaved: (tie: TournamentTieView) => void;
}): React.JSX.Element {
  const theme = useTheme();
  const [boxes, setBoxes] = useState<readonly TieGameBoxes[]>(() =>
    Array.from({ length: gameBoxes }, () => ({ a: '', b: '' })),
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const testID = `team-tie-entry-${tie.matchId}`;

  const setBox = (game: number, side: 'a' | 'b', value: string): void => {
    setBoxes((current) =>
      current.map((box, index) => (index === game ? { ...box, [side]: value } : box)),
    );
  };

  const save = async (): Promise<void> => {
    const input = tieRubberInputOf(rubber.index, boxes);
    if (input === null) {
      setProblem(copy.tieInvalid);
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      onSaved(await recordTieRubber(tournamentId, tie.matchId, input));
    } catch (caught) {
      // A refusal keeps every box as typed.
      setProblem(tournamentProblemOf(refusalOf(caught, copy.unknownProblem), copy));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: theme.space[2] }} testID={testID}>
      <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
        {fill(copy.tieRecord, { n: rubber.index + 1, a: rubber.a, b: rubber.b })}
      </Text>
      {boxes.map((box, game) => (
        <View
          key={`game-${String(game)}`}
          style={{ flexDirection: 'row', gap: theme.space[2], alignItems: 'flex-end' }}
        >
          <View style={{ width: 96 }}>
            <Input
              label={`${fill(copy.tieGame, { n: game + 1 })} · ${tie.sides.a?.displayName ?? copy.tieSideA}`}
              value={box.a}
              onChangeText={(value) => setBox(game, 'a', value)}
              keyboardType="number-pad"
              testID={`${testID}-${String(game)}-a`}
            />
          </View>
          <View style={{ width: 96 }}>
            <Input
              label={`${fill(copy.tieGame, { n: game + 1 })} · ${tie.sides.b?.displayName ?? copy.tieSideB}`}
              value={box.b}
              onChangeText={(value) => setBox(game, 'b', value)}
              keyboardType="number-pad"
              testID={`${testID}-${String(game)}-b`}
            />
          </View>
        </View>
      ))}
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
        {fill(copy.tieSave, { n: rubber.index + 1 })}
      </Button>
    </View>
  );
}
