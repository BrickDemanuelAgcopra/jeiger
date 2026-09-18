/**
 * Discover — the day's "Recommended for You" set (`DATE-3`, P73).
 *
 * The set is drawn by the API once per Discover day (`discoverDayOf`) and says
 * when it refreshes; each row is `open` until something was sent to that
 * person. Like and "Not for me" are the deck's own two actions
 * (`POST /me/dating/swipes`), so a like here counts against the same quota and
 * can make the same match.
 */

import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import type { DatingDiscoverPage, SwipeAction } from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import { useDatingOutcome } from '@/components/dating/outcome';
import { Notice, RefusedSection } from '@/components/dating/parts';
import { PersonCardView } from '@/components/dating/PersonCardView';
import { ErrorState, Loading } from '@/components/Screen';
import {
  discover,
  isRefused,
  personCards,
  refusalOf,
  swipe,
  type PersonCard,
  type Read,
} from '@/lib/api/dating';
import { useDatingRead } from '@/lib/dating/use-dating-read';

async function readDiscover(): Promise<{
  page: Read<DatingDiscoverPage>;
  people: ReadonlyMap<string, PersonCard>;
}> {
  const page = await discover();
  const items = page === null || isRefused(page) ? [] : page.items;
  const cards = await personCards(items);
  return { page, people: new Map(cards.map((card) => [card.userId, card])) };
}

export default function DiscoverScreen() {
  const theme = useTheme();
  const { show } = useDatingOutcome();
  const read = useDatingRead(readDiscover);
  const [busy, setBusy] = useState<string | null>(null);

  if (read.value === undefined) {
    return read.error === null ? (
      <Loading />
    ) : (
      <ErrorState message={read.error} onRetry={() => void read.reload()} />
    );
  }

  const { page, people } = read.value;
  if (page === null) return <Notice>Discover cannot be shown right now.</Notice>;
  if (isRefused(page)) {
    return (
      <View style={{ padding: theme.space[4] }}>
        <RefusedSection refused={page} feature="Discover" />
      </View>
    );
  }

  const answer = async (person: PersonCard, action: SwipeAction): Promise<void> => {
    const name = person.name ?? 'Someone';
    setBusy(person.userId);
    try {
      const result = await swipe(person.userId, action);
      show(
        result.mutual
          ? { kind: 'match', name }
          : action === 'like'
            ? { kind: 'liked', name }
            : { kind: 'passed', name },
      );
      await read.reload();
    } catch (caught) {
      show({ kind: 'refused', message: refusalOf(caught, 'That could not be sent.').message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <ScrollView
      contentContainerStyle={{ padding: theme.space[4], gap: theme.space[4] }}
      testID="dating-discover"
    >
      <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
        {`Recommended for you today. New recommendations ${new Date(page.refreshesAt).toLocaleString()}.`}
      </Text>
      {page.reason === 'no_location' ? (
        <Notice>Set your home location on your profile to get recommendations.</Notice>
      ) : page.items.length === 0 ? (
        <Notice testID="discover-empty">No recommendations today.</Notice>
      ) : (
        page.items.map((item) => {
          const person = people.get(item.userId);
          if (person === undefined) return null;
          const name = person.name ?? 'Someone';
          return (
            <PersonCardView key={item.userId} person={person}>
              {item.open ? (
                <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy !== null}
                    onPress={() => void answer(person, 'pass')}
                    accessibilityLabel={`Not for me: ${name}`}
                  >
                    Not for me
                  </Button>
                  <Button
                    size="sm"
                    disabled={busy !== null}
                    loading={busy === item.userId}
                    onPress={() => void answer(person, 'like')}
                    accessibilityLabel={`Like ${name}`}
                  >
                    Like
                  </Button>
                </View>
              ) : (
                <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                  You have already answered.
                </Text>
              )}
            </PersonCardView>
          );
        })
      )}
    </ScrollView>
  );
}
