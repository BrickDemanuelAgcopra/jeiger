/**
 * One collection's contents (`COL-1`).
 *
 * ## An item names an entity by type and id, and nothing else
 *
 * `CollectionItem` carries `entityType` and `entityId` — a product, a business
 * or an event — and deliberately not a denormalised name or image. That keeps
 * `content` from holding a copy of three other modules' rows, and it is why
 * each row here routes by type rather than rendering a title: resolving twenty
 * names would be twenty requests, and resolving them *wrongly* would show a
 * stale product name for ever.
 *
 * So a row shows what it is and opens the screen that owns it. The name a user
 * recognises is on the other side of the tap, one screen away, always current.
 * Recorded in PRD §12 — a batch "resolve these refs" endpoint would fix it and
 * belongs with the feature that needs it more than this screen does.
 *
 * P94d · `COL-2`: product rows are now named (`CollectionItems`), because
 * somebody else's Wishlist offers "Gift this" on them and a gift needs a name.
 * Only somebody who may edit the list is offered press-and-hold to remove.
 */

import { useCallback, useState } from 'react';
import { RefreshControl, ScrollView, Text } from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import type { Collection, CollectionItem, GateOutcome } from '@jeiger/contracts';
import { useTheme } from '@jeiger/ui-native';

import { CollectionItems } from '@/components/collections/CollectionItems';
import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { collection, collectionItems, removeFromCollection } from '@/lib/api/content';
import { describeError } from '@/lib/api/describe';
import { gate } from '@/lib/can';

export default function CollectionScreen() {
  const theme = useTheme();
  const { collectionId } = useLocalSearchParams<{ collectionId: string }>();

  const [meta, setMeta] = useState<Collection | null>(null);
  const [items, setItems] = useState<readonly CollectionItem[]>([]);
  const [gift, setGift] = useState<GateOutcome | undefined>(undefined);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    if (collectionId === undefined) return;

    try {
      const [next, contents, outcome] = await Promise.all([
        collection(collectionId),
        collectionItems(collectionId),
        // A failed decision hides the button rather than failing the list.
        gate('gift.send').catch((): GateOutcome => 'hide'),
      ]);
      setMeta(next);
      setItems(contents);
      setGift(outcome);
      setPhase('ready');
    } catch (caught) {
      setError(describeError(caught));
      setPhase('failed');
    }
  }, [collectionId]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  if (phase === 'loading') {
    return (
      <Screen testID="collection-screen">
        <ScreenHeader title="Collection" />
        <Loading />
      </Screen>
    );
  }

  if (phase === 'failed' || meta === null) {
    return (
      <Screen testID="collection-screen">
        <ScreenHeader title="Collection" />
        <ErrorState
          message={error ?? 'Could not load that collection.'}
          onRetry={() => void read()}
        />
      </Screen>
    );
  }

  const editable = meta.relation === 'owner' || meta.relation === 'collaborator';

  return (
    <Screen testID="collection-screen">
      <ScreenHeader
        title={meta.name}
        subtitle={`${String(items.length)} item${items.length === 1 ? '' : 's'}`}
      />

      <ScrollView
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void read().finally(() => setRefreshing(false));
            }}
          />
        }
        testID="collection-items"
      >
        {items.length === 0 ? (
          <EmptyState
            icon="bookmark"
            title="Nothing saved here yet"
            message={editable ? 'Save a product from the feed to fill it.' : 'Check back later.'}
            testID="collection-empty"
          />
        ) : (
          <CollectionItems
            list={meta}
            items={items}
            gift={gift}
            {...(editable
              ? {
                  // Long-press removes, because a swipe-to-delete row needs a
                  // gesture handler this screen does not otherwise use and a
                  // trailing X on every row would be twenty extra tap targets.
                  onRemove: (item: CollectionItem) => {
                    void removeFromCollection(item.collectionId, item.id)
                      .then(read)
                      .catch((caught: unknown) => setError(describeError(caught)));
                  },
                }
              : {})}
          />
        )}

        {error === null || phase !== 'ready' ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ color: theme.colors.danger, padding: theme.space[4] }}
          >
            {error}
          </Text>
        )}

        {editable && items.length > 0 ? (
          <Text
            style={{
              ...theme.type.caption,
              color: theme.colors.foregroundSubtle,
              paddingHorizontal: theme.space[4],
              paddingVertical: theme.space[3],
            }}
          >
            Press and hold a row to remove it.
          </Text>
        ) : null}
      </ScrollView>
    </Screen>
  );
}
