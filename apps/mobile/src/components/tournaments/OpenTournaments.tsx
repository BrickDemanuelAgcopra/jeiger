/**
 * "Open tournaments" on the phone's tournaments list (TASK-244i · `TRN-9`,
 * PRD §12 q1365): published tournaments whose sport is on for me, soonest
 * first, from `GET /tournaments?open=true`.
 *
 * The sport filter offers only the sports that have a flag at all
 * (`TOURNAMENT_SPORT_FLAGS`) — a sport with none cannot have a tournament, so a
 * chip for it would always be empty. The API asks each flag in my context and
 * leaves out a switched-off sport whatever the filter says.
 *
 * What is drawn is **tagged with the filter it answers for** (`{ sport, … }`),
 * so a slow answer for the previous sport is never drawn under the new chip,
 * and no state is set synchronously inside the effect. "Show more" appends the
 * next keyset page (`nextCursor`).
 */

import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { router, type Href } from 'expo-router';
import {
  TOURNAMENT_SPORT_FLAGS,
  tournamentPath,
  type TournamentSport,
  type TournamentView,
} from '@jeiger/contracts';
import { Badge, Button, Card, useTheme } from '@jeiger/ui-native';

import { Loading } from '@/components/Screen';
import { isRefused } from '@/lib/api/refusal';
import { browseTournaments } from '@/lib/api/tournaments';
import {
  fill,
  tournamentDatesLabel,
  type TournamentCopy,
  type TournamentLanguage,
} from '@/lib/tournament-copy';

/** The sports a tournament can exist in: those behind a flag. */
export const BROWSABLE_SPORTS = Object.keys(TOURNAMENT_SPORT_FLAGS) as TournamentSport[];

interface Shown {
  readonly sport: TournamentSport | null;
  readonly items: readonly TournamentView[];
  readonly nextCursor: string | null;
  readonly failed: string | null;
}

export function OpenTournaments({
  copy,
  language,
}: {
  readonly copy: TournamentCopy;
  readonly language: TournamentLanguage;
}): React.JSX.Element {
  const theme = useTheme();
  const [sport, setSport] = useState<TournamentSport | null>(null);
  const [shown, setShown] = useState<Shown | undefined>(undefined);
  const [more, setMore] = useState(false);

  useEffect(() => {
    let live = true;
    void (async () => {
      const next = await fetchPage(sport, undefined, copy);
      if (live) setShown(next);
    })();
    return () => {
      live = false;
    };
  }, [sport, copy]);

  const showMore = async (): Promise<void> => {
    if (shown === undefined || shown.nextCursor === null) return;
    setMore(true);
    const next = await fetchPage(sport, shown.nextCursor, copy);
    setMore(false);
    setShown((current) =>
      current === undefined || current.sport !== sport
        ? current
        : { ...next, items: [...current.items, ...next.items] },
    );
  };

  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };
  const current = shown !== undefined && shown.sport === sport ? shown : undefined;

  return (
    <View style={{ gap: theme.space[3] }} testID="tournaments-open">
      <Text
        accessibilityRole="header"
        style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}
      >
        {copy.browseHeading}
      </Text>
      <Text style={caption}>{copy.browseNote}</Text>
      <View
        accessibilityRole="radiogroup"
        style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}
      >
        {[null, ...BROWSABLE_SPORTS].map((choice) => (
          <Button
            key={choice ?? 'all'}
            size="sm"
            variant={choice === sport ? 'primary' : 'secondary'}
            onPress={() => setSport(choice)}
            testID={`sport-${choice ?? 'all'}`}
          >
            {choice === null ? copy.sportAll : copy.sport[choice]}
          </Button>
        ))}
      </View>
      {current === undefined ? (
        <Loading testID="tournaments-open-loading" />
      ) : current.failed !== null ? (
        <Text style={caption} testID="tournaments-open-failed">
          {current.failed}
        </Text>
      ) : current.items.length === 0 ? (
        <Text style={caption} testID="tournaments-open-empty">
          {copy.browseEmpty}
        </Text>
      ) : (
        <>
          {current.items.map((view) => (
            <Card
              key={view.id}
              variant="glass"
              onPress={() => router.push(tournamentPath(view.id) as Href)}
              accessibilityLabel={`${view.title}, ${copy.tournamentStatus[view.status]}`}
              testID={`open-${view.id}`}
            >
              <View style={{ gap: theme.space[1] }}>
                <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
                  {view.title}
                </Text>
                <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
                  {tournamentDatesLabel(view.startsAt, view.endsAt, view.timezone, language)}
                  {view.organizerName === null
                    ? ''
                    : ` · ${fill(copy.organizedBy, { name: view.organizerName })}`}
                </Text>
                <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
                  <Badge size="sm">{copy.sport[view.sport]}</Badge>
                  <Badge size="sm">{copy.tournamentStatus[view.status]}</Badge>
                </View>
              </View>
            </Card>
          ))}
          {current.nextCursor === null ? null : (
            <Button
              variant="secondary"
              loading={more}
              onPress={() => void showMore()}
              testID="tournaments-open-more"
            >
              {copy.showMore}
            </Button>
          )}
        </>
      )}
    </View>
  );
}

async function fetchPage(
  sport: TournamentSport | null,
  cursor: string | undefined,
  copy: TournamentCopy,
): Promise<Shown> {
  try {
    const page = await browseTournaments({
      open: true,
      ...(sport === null ? {} : { sport }),
      ...(cursor === undefined ? {} : { cursor }),
    });
    if (page === null) return { sport, items: [], nextCursor: null, failed: null };
    if (isRefused(page)) return { sport, items: [], nextCursor: null, failed: page.message };
    return { sport, items: page.items, nextCursor: page.nextCursor, failed: null };
  } catch {
    return { sport, items: [], nextCursor: null, failed: copy.browseFailed };
  }
}
