/**
 * `https://jeiger.app/c/:shareSlug` — a collection opened from its share link
 * (`COL-1` "shareable", `COL-2`; P94d · TASK-094d).
 *
 * The web's `/c/:shareSlug`, on the phone: the universal link a friend sends
 * opens here, and so does `jeiger://c/:shareSlug`. A share link is a **read**
 * — nothing is removed from here, whoever is reading — and somebody else's
 * Wishlist offers "Gift this" on each product (`CollectionItems`), which opens
 * the web checkout addressed to the list's owner.
 *
 * A slug the API does not know (revoked, or never real) is a sentence, not an
 * error: "this link no longer works" is what somebody holding an old link
 * needs to hear.
 */

import { useCallback } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import type { GateOutcome } from '@jeiger/contracts';
import { useTheme } from '@jeiger/ui-native';

import { CollectionItems } from '@/components/collections/CollectionItems';
import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { ApiError } from '@/lib/api/client';
import { sharedCollection, sharedCollectionItems } from '@/lib/api/content';
import { gate } from '@/lib/can';
import { useDatingRead } from '@/lib/dating/use-dating-read';

export default function SharedCollectionScreen() {
  const theme = useTheme();
  const { shareSlug } = useLocalSearchParams<{ shareSlug: string }>();

  const load = useCallback(async () => {
    let list;
    try {
      list = await sharedCollection(String(shareSlug));
    } catch (caught) {
      if (caught instanceof ApiError && (caught.status === 404 || caught.status === 400)) {
        return null;
      }
      throw caught;
    }
    const [items, gift] = await Promise.all([
      // By slug: an unlisted list is not readable by its id (P94d).
      sharedCollectionItems(String(shareSlug)),
      gate('gift.send').catch((): GateOutcome => 'hide'),
    ]);
    return { list, items, gift };
  }, [shareSlug]);
  const read = useDatingRead(load);
  const found = read.value;

  return (
    <Screen insetBottom testID="shared-collection-screen">
      <ScreenHeader
        title={found?.list.name ?? 'Shared with you'}
        {...(found === undefined || found === null ? {} : { subtitle: 'Shared with you' })}
      />
      {found === undefined ? (
        read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )
      ) : found === null ? (
        <EmptyState
          icon="bookmark"
          title="This link no longer works"
          message="Whoever shared it may have stopped sharing it. Ask them for a new link."
          testID="shared-collection-gone"
        />
      ) : (
        <ScrollView testID="shared-collection-items">
          {found.list.description === null ? null : (
            <View style={{ padding: theme.space[4] }}>
              <Text style={{ ...theme.type.body, color: theme.colors.foregroundMuted }}>
                {found.list.description}
              </Text>
            </View>
          )}
          {found.items.length === 0 ? (
            <EmptyState
              icon="bookmark"
              title="Nothing here yet"
              message="Check back later."
              testID="shared-collection-empty"
            />
          ) : (
            <CollectionItems list={found.list} items={found.items} gift={found.gift} />
          )}
        </ScrollView>
      )}
    </Screen>
  );
}
