/**
 * "Events with this product" on the product screen (TASK-132b · `HOME-8`,
 * `HOME-4`; `GET /products/:id/events`).
 *
 * The published events that use the product as their Theme, as this viewer may
 * see them — the API decides which, this draws what it answers, as the group
 * screen's events tab does. Each row opens the event screen, which asks again.
 *
 * The read is a keyset: "More events" appends the next page. A failure draws
 * nothing — one section must not take the price and the actions down with it.
 */

import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { formatEventWhen, type GroupEventSummary } from '@jeiger/contracts';
import { Button, Card, useTheme } from '@jeiger/ui-native';

import { productEvents } from '@/lib/api/discovery';

export function ProductEvents({ productId }: { readonly productId: string }) {
  const theme = useTheme();
  const [items, setItems] = useState<readonly GroupEventSummary[] | null>(null);
  const [nextAfter, setNextAfter] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  useFocusEffect(
    useCallback(() => {
      let live = true;
      void (async () => {
        try {
          const page = await productEvents(productId);
          if (!live) return;
          setItems(page.items);
          setNextAfter(page.nextAfter);
        } catch {
          if (live) setItems(null);
        }
      })();
      return () => {
        live = false;
      };
    }, [productId]),
  );

  const more = async (): Promise<void> => {
    if (nextAfter === null || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await productEvents(productId, nextAfter);
      setItems((current) => [...(current ?? []), ...page.items]);
      setNextAfter(page.nextAfter);
    } catch {
      // The rows already drawn stay; the button is still there to try again.
    } finally {
      setLoadingMore(false);
    }
  };

  if (items === null) return null;

  return (
    <View style={{ gap: theme.space[2] }} testID="product-events">
      <Text accessibilityRole="header" style={{ ...theme.type.h3, color: theme.colors.foreground }}>
        Events with this product
      </Text>
      {items.length === 0 ? (
        <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
          No events use this product yet.
        </Text>
      ) : (
        items.map((event) => (
          <Pressable
            key={event.id}
            accessibilityRole="button"
            onPress={() => router.push(`/events/${encodeURIComponent(event.id)}`)}
            testID={`product-event-${event.id}`}
          >
            <Card variant="glass">
              <View style={{ gap: theme.space[1] }}>
                <Text style={{ ...theme.type.bodySm, color: theme.colors.foreground }}>
                  {event.title ?? 'Untitled event'}
                </Text>
                <Text style={{ ...theme.type.caption, color: theme.colors.foregroundSubtle }}>
                  {formatEventWhen(event, 'en-GB') ?? 'No time set yet'}
                </Text>
              </View>
            </Card>
          </Pressable>
        ))
      )}
      {nextAfter === null ? null : (
        <Button
          size="sm"
          variant="secondary"
          disabled={loadingMore}
          onPress={() => void more()}
          testID="product-events-more"
        >
          More events
        </Button>
      )}
    </View>
  );
}
