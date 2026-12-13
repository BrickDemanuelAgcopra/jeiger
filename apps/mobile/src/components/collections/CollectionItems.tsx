/**
 * A collection's rows, for the collection screen and a shared link's screen
 * (`COL-1`, `COL-2`; P94d).
 *
 * ## An item names an entity by type and id, and a product is resolved here
 *
 * `CollectionItem` carries `entityType` and `entityId` and no copy of the
 * owner's row. A product row is named by `GET /products/:id` — the phone's
 * "Gift this" needs a name to say *what* is being gifted, to a screen reader
 * as much as to anybody — and a product that no longer resolves reads as
 * "no longer available" and is offered nothing. Places and events stay one tap
 * away, as they were.
 *
 * ## "Gift this" is the web's card step
 *
 * `wishlistRowGiftable` (contracts, the rule the web's rows apply) decides
 * whether a row offers it; the screen's `gift.send` outcome decides whether it
 * is drawn, upgraded or hidden (`Gate`). The button opens the web checkout
 * with the list and the row (`giftCheckoutUrl`), where the API resolves the
 * list's owner — the phone never learns who that is — and the card is taken
 * (PRD §12 q474, q688).
 */

import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import {
  wishlistRowGiftable,
  type Collection,
  type CollectionItem,
  type GateOutcome,
} from '@jeiger/contracts';
import { Button, Icon, useTheme, type IconName } from '@jeiger/ui-native';

import { Gate } from '@/components/Gate';
import { product } from '@/lib/api/discovery';
import { giftCheckoutUrl } from '@/lib/api/gifts';

/** Where each entity type lives, and what it looks like. */
const ENTITY: Readonly<Record<string, { icon: IconName; label: string; path: string }>> = {
  product: { icon: 'package', label: 'Product', path: '/products' },
  business: { icon: 'building-2', label: 'Place', path: '/biz' },
  event: { icon: 'calendar', label: 'Event', path: '/events' },
};

/** A product's name, `null` once it did not resolve, absent while it is being read. */
type Names = Readonly<Record<string, string | null>>;

export interface CollectionItemsProps {
  readonly list: Pick<Collection, 'id' | 'kind' | 'relation'>;
  readonly items: readonly CollectionItem[];
  /** `gift.send`, resolved once by the screen. */
  readonly gift: GateOutcome | undefined;
  /** Given only to somebody who may edit the list (owner or collaborator). */
  readonly onRemove?: (item: CollectionItem) => void;
}

export function CollectionItems({ list, items, gift, onRemove }: CollectionItemsProps) {
  const theme = useTheme();
  const names = useProductNames(items);

  return (
    <View>
      {items.map((item) => {
        const entity = ENTITY[item.entityType];
        const name = item.entityType === 'product' ? names[item.entityId] : undefined;
        const title =
          name === null ? 'No longer available' : (name ?? entity?.label ?? item.entityType);
        const giftable = wishlistRowGiftable(list, item) && typeof name === 'string';

        return (
          <View
            key={item.id}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: theme.space[3],
              paddingRight: theme.space[4],
              // A glass row: the Card-glass colours, no blur per row (TASK-117u4).
              marginHorizontal: theme.space[3],
              marginBottom: theme.space[2],
              borderRadius: theme.radius.card,
              borderWidth: 1,
              borderColor: theme.colors.borderStrong,
              backgroundColor: theme.colors.glass,
              overflow: 'hidden',
            }}
            testID={`collection-item-${item.id}`}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${title}, ${entity?.label ?? item.entityType}`}
              onPress={() => {
                if (entity !== undefined) router.push(`${entity.path}/${item.entityId}` as never);
              }}
              onLongPress={onRemove === undefined ? undefined : () => onRemove(item)}
              style={({ pressed }) => ({
                flex: 1,
                flexDirection: 'row',
                alignItems: 'center',
                gap: theme.space[3],
                minHeight: theme.control.lg,
                paddingLeft: theme.space[4],
                paddingVertical: theme.space[2],
                backgroundColor: pressed ? theme.colors.surfaceMuted : 'transparent',
              })}
              testID={`collection-open-${item.id}`}
            >
              <Icon
                name={entity?.icon ?? 'package'}
                size={18}
                color={theme.colors.foregroundMuted}
              />
              <View style={{ flex: 1 }}>
                <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>{title}</Text>
                {/* TASK-294: the combination wished for ("Navy / M"). */}
                {item.variantLabel == null ? null : (
                  <Text
                    style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}
                    testID={`collection-variant-${item.id}`}
                  >
                    {item.variantLabel}
                  </Text>
                )}
                {item.note === null ? null : (
                  <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                    {item.note}
                  </Text>
                )}
              </View>
            </Pressable>
            {giftable ? (
              <Gate
                outcome={gift}
                upgradeMessage="Gifting needs a different plan."
                testID={`gate-wishlist-gift-${item.id}`}
              >
                <Button
                  variant="secondary"
                  size="sm"
                  accessibilityLabel={`Gift ${name}`}
                  onPress={() =>
                    void WebBrowser.openBrowserAsync(
                      giftCheckoutUrl(
                        item.entityId,
                        { collectionId: list.id, itemId: item.id },
                        item.variantId ?? null,
                      ),
                    )
                  }
                  testID={`wishlist-gift-${item.id}`}
                >
                  Gift this
                </Button>
              </Gate>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

/**
 * Every product row's name, read concurrently. A read that fails is `null`
 * ("no longer available") rather than an error for the whole list: one
 * unpublished product should not hide the rest of somebody's wishlist.
 */
function useProductNames(items: readonly CollectionItem[]): Names {
  const [names, setNames] = useState<Names>({});
  const ids = [...new Set(items.filter((i) => i.entityType === 'product').map((i) => i.entityId))];
  const key = ids.join(',');

  useEffect(() => {
    let live = true;
    const wanted = key.length === 0 ? [] : key.split(',');
    const resolve = async (): Promise<void> => {
      const results = await Promise.allSettled(wanted.map((id) => product(id)));
      const next: Record<string, string | null> = {};
      results.forEach((result, index) => {
        const id = wanted[index];
        if (id !== undefined) next[id] = result.status === 'fulfilled' ? result.value.name : null;
      });
      if (live) setNames(next);
    };
    void resolve();
    return () => {
      live = false;
    };
  }, [key]);

  return names;
}
