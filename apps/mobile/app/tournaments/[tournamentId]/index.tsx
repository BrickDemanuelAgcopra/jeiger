/**
 * `jeiger://tournaments/:tournamentId` and `https://jeiger.com/tournaments/:id`
 * — one tournament, as a player reads it (TASK-244g · `TRN-1`, `TRN-4`,
 * `TRN-9`; PRD §6.11a, feature map §14a "Consumer").
 *
 * The header (title, dates in the tournament's zone, who organizes it —
 * TASK-244i's `organizerName`, absent once erased — and status), the rules frozen
 * at publish (`rulesetSnapshot`, never the ruleset row — q1353), and each
 * division with the viewer's part in it (`DivisionCard`): Register, a doubles
 * partner's invitation, a waitlist offer, Withdraw, and the bracket or pools
 * once the division is drawn. The organizer's console stays on the web (q657).
 *
 * Two reads: the public tournament (`null` for a draft, a switched-off sport or
 * a missing one — the API answers all three with one 404) and my entries,
 * which may fail on their own without hiding the tournament. The instant the
 * deadlines are measured against is captured in the loader, never in render.
 * `test/p244g-tournaments.test.tsx` resolves both deep links to this file.
 */

import { useCallback } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import {
  myDivisionEntry,
  type MyTournamentEntryView,
  type TournamentView,
} from '@jeiger/contracts';
import { Badge, GlassSurface, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { DivisionCard } from '@/components/tournaments/DivisionCard';
import { OfflineScores } from '@/components/tournaments/OfflineScores';
import { isRefused, type Read } from '@/lib/api/refusal';
import { myTournamentEntries, tournament } from '@/lib/api/tournaments';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { myUserId } from '@/lib/session/me';
import {
  fill,
  rulesSummary,
  tournamentCopy,
  tournamentDatesLabel,
  tournamentLanguage,
  tournamentProblemOf,
} from '@/lib/tournament-copy';

interface Loaded {
  readonly tournament: Read<TournamentView>;
  readonly mine: readonly MyTournamentEntryView[];
  readonly viewerUserId: string | null;
  readonly now: Date;
}

export default function TournamentScreen() {
  const theme = useTheme();
  const { tournamentId } = useLocalSearchParams<{ tournamentId: string }>();
  const language = tournamentLanguage();
  const copy = tournamentCopy();
  const load = useCallback(async (): Promise<Loaded> => {
    const [view, entries, viewerUserId] = await Promise.all([
      tournament(tournamentId),
      myTournamentEntries().catch(() => null),
      myUserId(),
    ]);
    const mine =
      entries === null || isRefused(entries)
        ? []
        : entries.filter((row) => row.entry.tournamentId === tournamentId);
    return { tournament: view, mine, viewerUserId, now: new Date() };
  }, [tournamentId]);
  const read = useDatingRead(load);
  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  let body: React.ReactNode;
  if (read.value === undefined) {
    body =
      read.error === null ? (
        <Loading />
      ) : (
        <ErrorState message={read.error} onRetry={() => void read.reload()} />
      );
  } else if (read.value.tournament === null) {
    body = (
      <Text style={{ ...caption, padding: theme.space[4] }} testID="tournament-missing">
        {copy.missing}
      </Text>
    );
  } else if (isRefused(read.value.tournament)) {
    body = (
      <Text style={{ ...caption, padding: theme.space[4] }} testID="tournament-refused">
        {tournamentProblemOf(
          { code: read.value.tournament.reason ?? '', message: read.value.tournament.message },
          copy,
        )}
      </Text>
    );
  } else {
    const { mine, viewerUserId, now } = read.value;
    const view = read.value.tournament;
    // A copy sorted in place: Hermes has no `toSorted` (q856).
    const divisions = [...view.divisions];
    divisions.sort((a, b) => a.ordinal - b.ordinal);
    body = (
      <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}>
        <GlassSurface testID="tournament-header">
          <View style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>{view.title}</Text>
            <Text style={caption} testID="tournament-dates">
              {tournamentDatesLabel(view.startsAt, view.endsAt, view.timezone, language)}
            </Text>
            {view.organizerName === null ? null : (
              <Text style={caption} testID="tournament-organizer">
                {fill(copy.organizedBy, { name: view.organizerName })}
              </Text>
            )}
            <View style={{ flexDirection: 'row' }}>
              <Badge size="sm" testID="tournament-status">
                {copy.tournamentStatus[view.status]}
              </Badge>
            </View>
            {view.description === null ? null : (
              <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
                {view.description}
              </Text>
            )}
          </View>
        </GlassSurface>

        <GlassSurface testID="tournament-rules">
          <View style={{ gap: theme.space[1] }}>
            <Text
              accessibilityRole="header"
              style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}
            >
              {copy.rulesHeading}
            </Text>
            {view.rulesetSnapshot === null ? (
              <Text style={caption}>{copy.rulesPending}</Text>
            ) : (
              rulesSummary(view.rulesetSnapshot, copy).map((line) => (
                <Text key={line} style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                  {line}
                </Text>
              ))
            )}
          </View>
        </GlassSurface>

        <Text
          accessibilityRole="header"
          style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}
        >
          {copy.divisionsHeading}
        </Text>
        {divisions.length === 0 ? (
          <Text style={caption}>{copy.noDivisions}</Text>
        ) : (
          divisions.map((division) => (
            <DivisionCard
              key={division.id}
              tournament={view}
              division={division}
              mine={
                viewerUserId === null ? undefined : myDivisionEntry(mine, division.id, viewerUserId)
              }
              viewerUserId={viewerUserId}
              now={now}
              copy={copy}
              language={language}
              onChanged={() => void read.reload()}
            />
          ))
        )}
        {/* TASK-248 (q1402): a player's scores, queued on the phone until they reach the API.
            TASK-248a (q1423): an entrant's are on each division card; this panel stays for a
            signed-in viewer with no entry here (staff scoring from the phone). */}
        {viewerUserId !== null &&
        mine.length === 0 &&
        (view.status === 'draw_locked' || view.status === 'live') ? (
          <GlassSurface testID="tournament-offline-scores">
            <OfflineScores tournamentId={view.id} copy={copy} now={() => new Date()} />
          </GlassSurface>
        ) : null}
      </ScrollView>
    );
  }

  return (
    <Screen testID="tournament-screen">
      <ScreenHeader title={copy.detailTitle} />
      {body}
    </Screen>
  );
}
