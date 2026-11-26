/**
 * A division's locked draw on the phone (TASK-244g · `TRN-3`, `TRN-9`).
 *
 * Read once the division is `drawn`: the stages and matches
 * (`GET …/draw`) and the entries' public names (`GET …/entries`), together. A
 * bracket stage is drawn as columns of rounds in a **horizontal** scroll — a
 * phone is narrower than any bracket of eight — and a round-robin or pools
 * stage as each pool's pairs, round by round. Rounds and pools are grouped by
 * `@jeiger/contracts` (`tournamentBracketRounds`, `tournamentPools`), the same
 * functions the web's pages will use, so the two never order a draw
 * differently. An empty side names where its player will come from (seed,
 * winner of a match, a pool place), never a blank. TASK-245a (q1375): a
 * double-elimination stage is its brackets one under the other (winners,
 * losers, grand final; `tournamentEliminationSections`), each a horizontal
 * scroll of rounds like a bracket.
 */

import { useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import {
  tournamentBracketRounds,
  tournamentEliminationSections,
  tournamentPoolLetter,
  tournamentPools,
  type DrawSource,
  type TournamentMatchView,
  type TournamentPublicEntryView,
  type TournamentStageView,
} from '@jeiger/contracts';
import { Badge, GlassSurface, Icon, useTheme } from '@jeiger/ui-native';

import { divisionDraw, divisionEntries } from '@/lib/api/tournaments';
import {
  drawSourceWords,
  eliminationRoundName,
  fill,
  roundName,
  type TournamentCopy,
} from '@/lib/tournament-copy';

interface Loaded {
  readonly stages: readonly TournamentStageView[];
  readonly names: ReadonlyMap<string, string>;
}

export function DrawView({
  tournamentId,
  divisionId,
  copy,
}: {
  readonly tournamentId: string;
  readonly divisionId: string;
  readonly copy: TournamentCopy;
}): React.JSX.Element {
  const theme = useTheme();
  const [loaded, setLoaded] = useState<Loaded | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const [stages, entries] = await Promise.all([
          divisionDraw(tournamentId, divisionId),
          divisionEntries(tournamentId, divisionId),
        ]);
        if (live) setLoaded({ stages, names: namesOf(entries) });
      } catch {
        if (live) setLoaded(null);
      }
    })();
    return () => {
      live = false;
    };
  }, [tournamentId, divisionId]);

  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };
  if (loaded === undefined) {
    return <Text style={caption}>{copy.drawLoading}</Text>;
  }
  if (loaded === null) {
    return (
      <Text style={caption} testID={`draw-failed-${divisionId}`}>
        {copy.drawFailed}
      </Text>
    );
  }

  return (
    <View style={{ gap: theme.space[3] }} testID={`draw-${divisionId}`}>
      <Text
        accessibilityRole="header"
        style={{ ...theme.type.label, color: theme.colors.foreground }}
      >
        {copy.drawHeading}
      </Text>
      {loaded.stages.map((stage) =>
        stage.kind === 'single_elimination' ? (
          <Bracket key={stage.id} stage={stage} names={loaded.names} copy={copy} />
        ) : stage.kind === 'double_elimination' ? (
          <DoubleElimination key={stage.id} stage={stage} names={loaded.names} copy={copy} />
        ) : (
          <Pools key={stage.id} stage={stage} names={loaded.names} copy={copy} />
        ),
      )}
    </View>
  );
}

function namesOf(entries: readonly TournamentPublicEntryView[]): ReadonlyMap<string, string> {
  return new Map(entries.map((entry) => [entry.id, entry.displayName]));
}

/** One side of a match: the entry's name, or where it will come from. */
function sideName(
  entryId: string | null,
  source: DrawSource,
  names: ReadonlyMap<string, string>,
  copy: TournamentCopy,
): string {
  if (entryId === null) return drawSourceWords(source, copy);
  return names.get(entryId) ?? copy.toBeDecided;
}

function Bracket({
  stage,
  names,
  copy,
}: {
  readonly stage: TournamentStageView;
  readonly names: ReadonlyMap<string, string>;
  readonly copy: TournamentCopy;
}): React.JSX.Element {
  const theme = useTheme();
  const rounds = tournamentBracketRounds(stage);
  const last = rounds.at(-1)?.round ?? 1;

  return (
    <View style={{ gap: theme.space[2] }}>
      <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
        {copy.bracket}
      </Text>
      <ScrollView
        horizontal
        accessibilityLabel={copy.bracket}
        contentContainerStyle={{ gap: theme.space[3], paddingBottom: theme.space[2] }}
        testID={`bracket-${stage.id}`}
      >
        {rounds.map((round) => (
          <View
            key={round.round}
            style={{ width: 220, gap: theme.space[2], justifyContent: 'space-around' }}
            testID={`bracket-round-${String(round.round)}`}
          >
            <Text
              accessibilityRole="header"
              style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}
            >
              {roundName(round.round, last, copy)}
            </Text>
            {round.matches.map((match) => (
              <MatchCard
                key={match.id}
                match={match}
                names={names}
                copy={copy}
                {...(match.thirdPlace ? { title: copy.thirdPlace } : {})}
              />
            ))}
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

function DoubleElimination({
  stage,
  names,
  copy,
}: {
  readonly stage: TournamentStageView;
  readonly names: ReadonlyMap<string, string>;
  readonly copy: TournamentCopy;
}): React.JSX.Element {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.space[3] }} testID={`double-elimination-${stage.id}`}>
      {tournamentEliminationSections(stage).map((section) => (
        <View key={section.bracket} style={{ gap: theme.space[2] }}>
          <Text
            accessibilityRole="header"
            style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
          >
            {copy.brackets[section.bracket]}
          </Text>
          <ScrollView
            horizontal
            accessibilityLabel={copy.brackets[section.bracket]}
            contentContainerStyle={{ gap: theme.space[3], paddingBottom: theme.space[2] }}
            testID={`bracket-${stage.id}-${section.bracket}`}
          >
            {section.rounds.map((round) => (
              <View
                key={round.round}
                style={{ width: 220, gap: theme.space[2], justifyContent: 'space-around' }}
                testID={`bracket-${section.bracket}-round-${String(round.round)}`}
              >
                <Text
                  accessibilityRole="header"
                  style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}
                >
                  {eliminationRoundName(section.bracket, round.round, round.fromEnd, copy)}
                </Text>
                {round.matches.map((match) => (
                  <MatchCard key={match.id} match={match} names={names} copy={copy} />
                ))}
              </View>
            ))}
          </ScrollView>
        </View>
      ))}
    </View>
  );
}

function Pools({
  stage,
  names,
  copy,
}: {
  readonly stage: TournamentStageView;
  readonly names: ReadonlyMap<string, string>;
  readonly copy: TournamentCopy;
}): React.JSX.Element {
  const theme = useTheme();
  return (
    <View style={{ gap: theme.space[3] }}>
      {tournamentPools(stage).map((pool) => (
        <View
          key={pool.pool}
          style={{ gap: theme.space[2] }}
          testID={`pool-${stage.id}-${String(pool.pool)}`}
        >
          <Text
            accessibilityRole="header"
            style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}
          >
            {fill(copy.pool, { letter: tournamentPoolLetter(pool.pool) })}
          </Text>
          {pool.matches.map((match) => (
            <MatchCard
              key={match.id}
              match={match}
              names={names}
              copy={copy}
              title={fill(copy.round, { n: match.round })}
            />
          ))}
        </View>
      ))}
    </View>
  );
}

function MatchCard({
  match,
  names,
  copy,
  title,
}: {
  readonly match: TournamentMatchView;
  readonly names: ReadonlyMap<string, string>;
  readonly copy: TournamentCopy;
  readonly title?: string;
}): React.JSX.Element {
  const theme = useTheme();
  const a = sideName(match.entryA, match.sourceA, names, copy);
  const b = sideName(match.entryB, match.sourceB, names, copy);
  const wonA = match.winnerEntry !== null && match.winnerEntry === match.entryA;
  const wonB = match.winnerEntry !== null && match.winnerEntry === match.entryB;
  const winner = wonA ? a : wonB ? b : null;
  const label = [
    title,
    `${a} ${copy.versus} ${b}`,
    winner === null ? undefined : `${copy.winner}: ${winner}`,
  ]
    .filter((part) => part !== undefined)
    .join(', ');

  const side = (name: string, won: boolean): React.JSX.Element => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[1] }}>
      <Text
        numberOfLines={1}
        style={{
          ...(won ? theme.type.label : theme.type.bodySm),
          flex: 1,
          color: won ? theme.colors.foreground : theme.colors.foregroundMuted,
        }}
      >
        {name}
      </Text>
      {won ? <Icon name="check" size={14} color={theme.colors.brand} /> : null}
    </View>
  );

  return (
    <GlassSurface padding={theme.space[3]} testID={`match-${match.id}`}>
      <View accessible accessibilityLabel={label} style={{ gap: theme.space[1] }}>
        {title === undefined ? null : (
          <View style={{ flexDirection: 'row' }}>
            <Badge size="sm" mono>
              {title}
            </Badge>
          </View>
        )}
        {side(a, wonA)}
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
          {copy.versus}
        </Text>
        {side(b, wonB)}
      </View>
    </GlassSurface>
  );
}
