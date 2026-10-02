/**
 * `/games/shop` — the RPS cosmetics shop (P102c · TASK-102c · `RPS-8`;
 * feature map §13 "Buy/earn/equip"). The phone half of the web's
 * `/games/shop`: one `GET /me/virtual-goods` read, drawn as `shopSections`
 * (`@jeiger/contracts`, the web's answer too), a Buy that spends coins and a
 * Gift that opens the gift screen.
 *
 * Gated by the `virtual_goods` flag through `can()`: a 403 whose step is
 * `flag` says the shop is not open here rather than an empty shop. Under the
 * age gate the catalogue shows without a Buy or a Gift. A purchase re-reads
 * the screen — the API's balance is the balance (P73).
 */

import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { shopSections, type ShopEntry } from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import { ItemCard } from '@/components/economy/ItemCard';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { isRefused, refusalOf } from '@/lib/api/refusal';
import { buyItem, myVirtualGoods } from '@/lib/api/virtual-goods';
import { useIdempotencyKey } from '@/lib/api/idempotency';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import {
  balanceSentence,
  coinsWord,
  ECONOMY_COPY,
  economyProblemOf,
  ELIGIBILITY_WORDS,
  KIND_TITLES,
} from '@/lib/economy-copy';

function statusOf(entry: ShopEntry): string {
  if (entry.equipped) return ECONOMY_COPY.equipped;
  if (entry.owned) return ECONOMY_COPY.owned;
  if (entry.item.priceCoins === null) return ECONOMY_COPY.notForSale;
  return coinsWord(entry.item.priceCoins);
}

export default function ShopScreen() {
  const theme = useTheme();
  const read = useDatingRead(myVirtualGoods);
  const keyFor = useIdempotencyKey();
  // The gift screen lands here with `done=gifted`; any other value is dropped.
  const { done } = useLocalSearchParams<{ done?: string }>();
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ itemId: string | null; text: string } | null>(null);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundSubtle };

  const buy = async (itemId: string): Promise<void> => {
    setBusy(itemId);
    setNotice(null);
    try {
      await buyItem(itemId, keyFor(`buy:${itemId}`));
      setNotice({ itemId: null, text: ECONOMY_COPY.bought });
      await read.reload();
    } catch (caught) {
      setNotice({
        itemId,
        text: economyProblemOf(refusalOf(caught, 'This item could not be bought.')),
      });
    } finally {
      setBusy(null);
    }
  };

  const header = (
    <ScreenHeader
      title={ECONOMY_COPY.shopTitle}
      subtitle={ECONOMY_COPY.cosmeticsOnly}
      right={
        <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
          <Button size="sm" variant="secondary" onPress={() => router.push('/games/inventory')}>
            Inventory
          </Button>
          <Button size="sm" variant="secondary" onPress={() => router.push('/games/coins')}>
            Coins
          </Button>
        </View>
      }
    />
  );

  if (read.value === undefined) {
    return (
      <Screen testID="shop-screen">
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
      <Screen testID="shop-screen">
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
    <Screen testID="shop-screen">
      {header}
      <ScrollView
        testID="shop-scroll"
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[10],
          gap: theme.space[4],
        }}
      >
        <Text style={{ ...theme.type.h3, color: theme.colors.foreground }} testID="coin-balance">
          {balanceSentence(view.coins.balance)}
        </Text>
        {view.eligibility.reason === null ? null : (
          <Text style={caption} testID="economy-age" accessibilityRole="alert">
            {ELIGIBILITY_WORDS[view.eligibility.reason]}
          </Text>
        )}
        {notice !== null && notice.itemId === null ? (
          <Text style={caption} accessibilityLiveRegion="polite" testID="shop-notice">
            {notice.text}
          </Text>
        ) : done === 'gifted' ? (
          <Text style={caption} accessibilityLiveRegion="polite" testID="shop-notice">
            {ECONOMY_COPY.gifted}
          </Text>
        ) : null}

        {shopSections(view).map((section) => (
          <View key={section.kind} style={{ gap: theme.space[3] }}>
            <Text
              style={{ ...theme.type.h2, color: theme.colors.foreground }}
              accessibilityRole="header"
            >
              {KIND_TITLES[section.kind]}
            </Text>
            {section.entries.map((entry) => (
              <ItemCard
                key={entry.item.id}
                item={entry.item}
                status={statusOf(entry)}
                testID={`shop-item-${entry.item.sku}`}
              >
                {entry.buyable && entry.affordable ? (
                  <Button
                    size="sm"
                    loading={busy === entry.item.id}
                    disabled={busy !== null}
                    onPress={() => void buy(entry.item.id)}
                    accessibilityLabel={`Buy ${entry.item.name} for ${coinsWord(entry.item.priceCoins ?? 0)}`}
                    testID={`shop-buy-${entry.item.sku}`}
                  >
                    {`Buy for ${coinsWord(entry.item.priceCoins ?? 0)}`}
                  </Button>
                ) : entry.buyable ? (
                  <Text style={caption}>{ECONOMY_COPY.short}</Text>
                ) : null}
                {entry.giftable ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onPress={() =>
                      router.push({
                        pathname: '/games/gift/[itemId]',
                        params: { itemId: entry.item.id },
                      })
                    }
                    accessibilityLabel={`Gift ${entry.item.name} to a friend`}
                    testID={`shop-gift-${entry.item.sku}`}
                  >
                    Gift to a friend
                  </Button>
                ) : null}
                {notice !== null && notice.itemId === entry.item.id ? (
                  <Text
                    style={{ ...caption, color: theme.colors.danger }}
                    accessibilityRole="alert"
                    testID="shop-refusal"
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
