/**
 * `jeiger://tournaments` — my tournament entries and the tournaments I
 * organize (TASK-244g · `TRN-1`, `TRN-4`; feature map §14a "Consumer").
 *
 * Three reads, each allowed to fail on its own: the `tournaments` flag in my
 * own context (the screen says tournaments are not open rather than vanishing
 * — P87e's rule), the entries I am on (`/me/tournament-entries`, partner
 * invitations included, so an invitation waiting for an answer is on this list)
 * and the tournaments I organize (`/me/tournaments`). Organizing is the web's
 * (q657): those rows open the public page, and a draft opens nothing because it
 * has no public page.
 *
 * TASK-244i: "Open tournaments" (`OpenTournaments`, `GET /tournaments`) lists
 * the published tournaments taking entries, filtered by sport, so a player can
 * find one without its shared link. It draws once the `tournaments` flag is on,
 * signed in or not.
 */

import { useCallback } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, type Href } from 'expo-router';
import { tournamentPath, type MyTournamentEntryView, type TournamentView } from '@jeiger/contracts';
import { Badge, Card, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { OpenTournaments } from '@/components/tournaments/OpenTournaments';
import { myFlagsOf } from '@/lib/api/flags';
import { isRefused, type Read } from '@/lib/api/refusal';
import { myOrganizedTournaments, myTournamentEntries } from '@/lib/api/tournaments';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { myUserId } from '@/lib/session/me';
import { tournamentCopy, tournamentLanguage, type TournamentCopy } from '@/lib/tournament-copy';

interface Mine {
  readonly open: boolean;
  readonly entries: Read<readonly MyTournamentEntryView[]>;
  readonly organized: Read<readonly TournamentView[]>;
  readonly viewerUserId: string | null;
}

export default function MyTournamentsScreen() {
  const theme = useTheme();
  const copy = tournamentCopy();
  const language = tournamentLanguage();
  const load = useCallback(async (): Promise<Mine> => {
    const [flags, entries, organized, viewerUserId] = await Promise.all([
      myFlagsOf(['tournaments']),
      myTournamentEntries(),
      myOrganizedTournaments().catch(() => null),
      myUserId(),
    ]);
    return { open: flags.tournaments, entries, organized, viewerUserId };
  }, []);
  const read = useDatingRead(load);
  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };
  const label = { ...theme.type.label, color: theme.colors.foregroundMuted };

  let body: React.ReactNode;
  if (read.value === undefined) {
    body =
      read.error === null ? (
        <Loading />
      ) : (
        <ErrorState message={read.error} onRetry={() => void read.reload()} />
      );
  } else if (!read.value.open) {
    body = (
      <Text style={{ ...caption, padding: theme.space[4] }} testID="tournaments-closed">
        {copy.closed}
      </Text>
    );
  } else {
    const { entries, organized, viewerUserId } = read.value;
    const organizedRows = organized === null || isRefused(organized) ? [] : organized;
    body = (
      <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}>
        <Text accessibilityRole="header" style={label}>
          {copy.entriesHeading}
        </Text>
        {entries !== null && isRefused(entries) ? (
          <Text style={caption}>{entries.message}</Text>
        ) : entries === null || entries.length === 0 ? (
          <Text style={caption} testID="tournament-entries-empty">
            {copy.noEntries}
          </Text>
        ) : (
          entries.map((row) => (
            <EntryRow key={row.entry.id} row={row} viewerUserId={viewerUserId} copy={copy} />
          ))
        )}

        {organizedRows.length === 0 ? null : (
          <View style={{ gap: theme.space[3] }} testID="tournaments-organized">
            <Text accessibilityRole="header" style={label}>
              {copy.organizedHeading}
            </Text>
            <Text style={caption}>{copy.organizedNote}</Text>
            {organizedRows.map((view) => (
              <Card
                key={view.id}
                variant="glass"
                {...(view.status === 'draft'
                  ? {}
                  : { onPress: () => router.push(tournamentPath(view.id) as Href) })}
                accessibilityLabel={`${view.title}, ${copy.tournamentStatus[view.status]}`}
                testID={`organized-${view.id}`}
              >
                <View style={{ gap: theme.space[1] }}>
                  <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
                    {view.title}
                  </Text>
                  <View style={{ flexDirection: 'row' }}>
                    <Badge size="sm">{copy.tournamentStatus[view.status]}</Badge>
                  </View>
                </View>
              </Card>
            ))}
          </View>
        )}

        <OpenTournaments copy={copy} language={language} />
      </ScrollView>
    );
  }

  return (
    <Screen testID="my-tournaments-screen">
      <ScreenHeader title={copy.listTitle} subtitle={copy.listSubtitle} />
      {body}
    </Screen>
  );
}

function EntryRow({
  row,
  viewerUserId,
  copy,
}: {
  readonly row: MyTournamentEntryView;
  readonly viewerUserId: string | null;
  readonly copy: TournamentCopy;
}): React.JSX.Element {
  const theme = useTheme();
  // An invitation still waiting for my answer is the row to notice first.
  const invited = row.entry.members.some(
    (member) =>
      member.userId === viewerUserId && member.role === 'partner' && member.status === 'invited',
  );
  const status = invited ? copy.acceptInvite : copy.admission[row.entry.admission];
  return (
    <Card
      variant="glass"
      onPress={() => router.push(tournamentPath(row.entry.tournamentId) as Href)}
      accessibilityLabel={`${row.tournamentTitle}, ${row.divisionName}, ${status}`}
      testID={`tournament-entry-${row.entry.id}`}
    >
      <View style={{ gap: theme.space[1] }}>
        <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
          {row.tournamentTitle}
        </Text>
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
          {`${row.divisionName} · ${row.entry.displayName}`}
        </Text>
        <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
          <Badge size="sm" tone={invited ? 'ember' : 'neutral'}>
            {status}
          </Badge>
          <Badge size="sm">{copy.tournamentStatus[row.tournamentStatus]}</Badge>
        </View>
      </View>
    </Card>
  );
}
