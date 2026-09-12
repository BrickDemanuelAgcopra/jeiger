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
 */

import { useCallback, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import type { Collection, CollectionItem } from '@jeiger/contracts';
import { Badge, Icon, useTheme, type IconName } from '@jeiger/ui-native';

import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { collection, collectionItems, removeFromCollection } from '@/lib/api/content';
import { describeError } from '@/lib/api/describe';

/** Where each entity type lives, and what it looks like. */
const ENTITY: Readonly<Record<string, { icon: IconName; label: string; path: string }>> = {
  product: { icon: 'package', label: 'Product', path: '/products' },
  business: { icon: 'building-2', label: 'Place', path: '/biz' },
  event: { icon: 'calendar', label: 'Event', path: '/events' },
};

export default function CollectionScreen() {
  const theme = useTheme();
  const { collectionId } = useLocalSearchParams<{ collectionId: string }>();

  const [meta, setMeta] = useState<Collection | null>(null);
  const [items, setItems] = useState<readonly CollectionItem[]>([]);
  const [phase, setPhase] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    if (collectionId === undefined) return;

    try {
      const [next, contents] = await Promise.all([
        collection(collectionId),
        collectionItems(collectionId),
      ]);
      setMeta(next);
      setItems(contents);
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

  if (phase === 'failed') {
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

  return (
    <Screen testID="collection-screen">
      <ScreenHeader
        title={meta?.name ?? 'Collection'}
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
            message="Save a product from the feed to fill it."
            testID="collection-empty"
          />
        ) : (
          items.map((item) => {
            const entity = ENTITY[item.entityType];

            return (
              <Pressable
                key={item.id}
                accessibilityRole="button"
                accessibilityLabel={`${entity?.label ?? item.entityType}, saved`}
                onPress={() => {
                  if (entity !== undefined) {
                    router.push(`${entity.path}/${item.entityId}` as never);
                  }
                }}
                onLongPress={() => {
                  // Long-press removes, because a swipe-to-delete row needs a
                  // gesture handler this screen does not otherwise use and a
                  // trailing X on every row would be twenty extra tap targets.
                  void removeFromCollection(item.collectionId, item.id)
                    .then(read)
                    .catch((caught: unknown) => setError(describeError(caught)));
                }}
                style={({ pressed }) => ({
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: theme.space[3],
                  minHeight: theme.control.lg,
                  paddingHorizontal: theme.space[4],
                  borderBottomWidth: 1,
                  borderBottomColor: theme.colors.border,
                  backgroundColor: pressed ? theme.colors.surfaceMuted : 'transparent',
                })}
                testID={`collection-item-${item.id}`}
              >
                <Icon
                  name={entity?.icon ?? 'package'}
                  size={18}
                  color={theme.colors.foregroundMuted}
                />
                <View style={{ flex: 1 }}>
                  <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
                    {entity?.label ?? item.entityType}
                  </Text>
                  {item.note === null ? null : (
                    <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                      {item.note}
                    </Text>
                  )}
                </View>
                <Badge size="sm" mono>
                  Open
                </Badge>
              </Pressable>
            );
          })
        )}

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
      </ScrollView>
    </Screen>
  );
}
