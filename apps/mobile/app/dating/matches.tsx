/**
 * Matches — everyone matched with, and who writes first (`DATE-4`, P73).
 *
 * The list is where a new-match push lands when the app is open: the
 * foreground handler announces a dating change and `useDatingRead` re-reads
 * (`refresh.ts`). A match made a moment after a mutual like
 * (`MatchCreatedListener`) appears on the next focus or push, never from a
 * locally invented row.
 *
 * ## Suggest a Date's experiment arm
 *
 * TASK-105e (q1076, q1090): the `hidden` arm of `suggest_a_date` holds the
 * button back inside the flag's audience, never past it
 * (`suggestADateOffered`). A person in an arm has it shown where an active
 * match is drawn — the button's place — so that is when the exposure is
 * posted.
 */

import { FlatList, View } from 'react-native';
import { suggestADateOffered, type DatingMatch, type DatingMatchPage } from '@jeiger/contracts';
import { useTheme } from '@jeiger/ui-native';

import { MatchCard } from '@/components/dating/MatchCard';
import { ExposureBeacon } from '@/components/ExposureBeacon';
import { Notice, RefusedSection } from '@/components/dating/parts';
import { EmptyState, ErrorState, Loading } from '@/components/Screen';
import {
  isRefused,
  matches,
  personCards,
  userReportReasons,
  type PersonCard,
  type Read,
} from '@/lib/api/dating';
import { catalogOptions } from '@/lib/api/discovery';
import { myArmOf } from '@/lib/api/experiments';
import { myFlagsOf } from '@/lib/api/flags';
import { useDatingRead } from '@/lib/dating/use-dating-read';

interface MatchesState {
  readonly page: Read<DatingMatchPage>;
  readonly people: ReadonlyMap<string, PersonCard>;
  readonly away: ReadonlyMap<string, string>;
  readonly reasons: readonly { key: string; label: string }[];
  readonly suggestable: boolean;
  /** This person's `suggest_a_date` arm, or `null` — no exposure to post. */
  readonly suggestArm: string | null;
}

async function readMatches(): Promise<MatchesState> {
  const [page, flags, away, reasons, suggestArm] = await Promise.all([
    matches(),
    myFlagsOf(['suggest_a_date']),
    catalogOptions('snooze_statuses').catch(() => []),
    userReportReasons(),
    myArmOf('suggest_a_date'),
  ]);
  const items = page === null || isRefused(page) ? [] : page.items;
  const cards = await personCards(items.map((item) => ({ userId: item.otherUserId })));
  return {
    page,
    people: new Map(cards.map((card) => [card.userId, card])),
    away: new Map(away.map((item) => [item.key, item.label])),
    reasons,
    suggestable: suggestADateOffered(flags.suggest_a_date, suggestArm),
    suggestArm,
  };
}

export default function MatchesScreen() {
  const theme = useTheme();
  const read = useDatingRead(readMatches);

  if (read.value === undefined) {
    return read.error === null ? (
      <Loading />
    ) : (
      <ErrorState message={read.error} onRetry={() => void read.reload()} />
    );
  }

  const { page, people, away, reasons, suggestable, suggestArm } = read.value;
  if (page === null) {
    return <Notice testID="matches-unavailable">Your matches cannot be shown right now.</Notice>;
  }
  if (isRefused(page)) {
    return (
      <View style={{ padding: theme.space[4] }}>
        <RefusedSection refused={page} feature="Matches" />
      </View>
    );
  }

  const awayLabel = (match: DatingMatch): string | null => {
    const key = match.counterpartAway?.statusKey;
    return key == null ? null : (away.get(key) ?? null);
  };

  const armShown = suggestArm !== null && page.items.some((item) => item.status === 'active');

  return (
    <>
      {armShown ? <ExposureBeacon surface="suggest_a_date" /> : null}
      <FlatList
        data={page.items}
        keyExtractor={(item) => item.id}
        contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}
        ListEmptyComponent={
          <EmptyState icon="heart" title="No matches yet." testID="matches-empty" />
        }
        renderItem={({ item }) => (
          <MatchCard
            match={item}
            person={people.get(item.otherUserId) ?? null}
            awayLabel={awayLabel(item)}
            reportReasons={reasons}
            suggestable={suggestable}
            onChanged={() => void read.reload()}
          />
        )}
        testID="matches-list"
      />
    </>
  );
}
