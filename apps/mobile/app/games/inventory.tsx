/**
 * `/games/inventory` — what this player owns and wears into a match (P102c ·
 * TASK-102c · `RPS-8`). The phone half of the web's `/games/inventory`:
 * `inventorySections` over `GET /me/virtual-goods`, one
 * `PUT /me/virtual-goods/equipped` per slot to equip or take off. The default
 * arena is never "taken off" — an empty arena slot is the default — and
 * emotes are not a slot. The room reads what is equipped when a player joins
 * (PRD §12 q1016), so the screen says a change shows from the next match.
 */

import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router } from 'expo-router';
import { DEFAULT_ARENA_THEME_SKU, inventorySections, type EquipSlot } from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import { ItemCard } from '@/components/economy/ItemCard';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { isRefused, refusalOf } from '@/lib/api/refusal';
import { equipItem, myVirtualGoods } from '@/lib/api/virtual-goods';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { ECONOMY_COPY, economyProblemOf, ELIGIBILITY_WORDS, KIND_TITLES } from '@/lib/economy-copy';

export default function InventoryScreen() {
  const theme = useTheme();
  const read = useDatingRead(myVirtualGoods);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ itemId: string | null; text: string } | null>(null);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundSubtle };

  const equip = async (slot: EquipSlot, itemId: string | null, target: string): Promise<void> => {
    setBusy(target);
    setNotice(null);
    try {
      await equipItem(slot, itemId);
      setNotice({ itemId: null, text: ECONOMY_COPY.saved });
      await read.reload();
    } catch (caught) {
      setNotice({
        itemId: target,
        text: economyProblemOf(refusalOf(caught, 'This could not be equipped.')),
      });
    } finally {
      setBusy(null);
    }
  };

  const header = (
    <ScreenHeader
      title={ECONOMY_COPY.inventoryTitle}
      subtitle={ECONOMY_COPY.inventoryIntro}
      right={
        <Button size="sm" variant="secondary" onPress={() => router.push('/games/shop')}>
          Shop
        </Button>
      }
    />
  );

  if (read.value === undefined) {
    return (
      <Screen testID="inventory-screen">
        {header}
        {read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )}
      </Screen>
    );
  }

  const view = read.value;
  if (view === null || isRefused(view)) {
    return (
      <Screen testID="inventory-screen">
        {header}
        <Text style={{ ...caption, padding: theme.space[4] }} testID="economy-closed">
          {view !== null && view.reason === 'flag'
            ? ECONOMY_COPY.closed
            : (view?.message ?? ECONOMY_COPY.unreadable)}
        </Text>
      </Screen>
    );
  }

  return (
    <Screen testID="inventory-screen">
      {header}
      <ScrollView
        testID="inventory-scroll"
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[10],
          gap: theme.space[4],
        }}
      >
        {view.eligibility.reason === null ? null : (
          <Text style={caption} testID="economy-age" accessibilityRole="alert">
            {ELIGIBILITY_WORDS[view.eligibility.reason]}
          </Text>
        )}
        {notice !== null && notice.itemId === null ? (
          <Text style={caption} accessibilityLiveRegion="polite" testID="inventory-notice">
            {notice.text}
          </Text>
        ) : null}

        {inventorySections(view).map((section) => (
          <View key={section.kind} style={{ gap: theme.space[3] }}>
            <Text
              style={{ ...theme.type.h2, color: theme.colors.foreground }}
              accessibilityRole="header"
            >
              {KIND_TITLES[section.kind]}
            </Text>
            {section.entries.map(({ item, slot, equipped }) => (
              <ItemCard
                key={item.id}
                item={item}
                status={
                  slot === null
                    ? ECONOMY_COPY.emote
                    : equipped
                      ? ECONOMY_COPY.equipped
                      : ECONOMY_COPY.owned
                }
                testID={`inventory-item-${item.sku}`}
              >
                {slot === null ? null : equipped ? (
                  item.sku === DEFAULT_ARENA_THEME_SKU && slot === 'arena_theme' ? null : (
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={busy === item.id}
                      disabled={busy !== null}
                      onPress={() => void equip(slot, null, item.id)}
                      accessibilityLabel={`Take off ${item.name}`}
                      testID={`inventory-unequip-${item.sku}`}
                    >
                      Take off
                    </Button>
                  )
                ) : view.eligibility.allowed ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={busy === item.id}
                    disabled={busy !== null}
                    onPress={() => void equip(slot, item.id, item.id)}
                    accessibilityLabel={`Equip ${item.name}`}
                    testID={`inventory-equip-${item.sku}`}
                  >
                    Equip
                  </Button>
                ) : null}
                {notice !== null && notice.itemId === item.id ? (
                  <Text
                    style={{ ...caption, color: theme.colors.danger }}
                    accessibilityRole="alert"
                    testID="inventory-refusal"
                  >
                    {notice.text}
                  </Text>
                ) : null}
              </ItemCard>
            ))}
          </View>
        ))}
      </ScrollView>
    </Screen>
  );
}
