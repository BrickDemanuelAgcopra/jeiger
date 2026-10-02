/**
 * `/games/gift/:itemId` — buy a cosmetic for a friend (P102c · TASK-102c ·
 * `RPS-8`; PDD §9.4 "non-transferable except cosmetic gifting"). The phone
 * half of the web's `/games/shop/gift/:itemId`.
 *
 * The recipient is one of this person's friends (PRD §12 q1022), named
 * through their public profile. Friends are `friends_enabled`'s: where the
 * list is refused the screen says gifting needs friends. Whether the friend
 * may receive the item is the API's answer, and every reason is the same
 * `recipient_ineligible` (PRD §12 q1018). The key belongs to the decision —
 * the item and the friend — so a retry is the same gift.
 */

import { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { shopEntryOf } from '@jeiger/contracts';
import { Button, useTheme } from '@jeiger/ui-native';

import { ItemCard } from '@/components/economy/ItemCard';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { useIdempotencyKey } from '@/lib/api/idempotency';
import { publicProfile } from '@/lib/api/profile';
import { isRefused, refusalOf } from '@/lib/api/refusal';
import { friends } from '@/lib/api/social';
import { giftItem, myVirtualGoods } from '@/lib/api/virtual-goods';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import {
  balanceSentence,
  coinsWord,
  ECONOMY_COPY,
  economyProblemOf,
  ELIGIBILITY_WORDS,
} from '@/lib/economy-copy';

interface Recipient {
  readonly userId: string;
  readonly name: string;
}

export default function GiftScreen() {
  const theme = useTheme();
  const { itemId } = useLocalSearchParams<{ itemId: string }>();
  const read = useDatingRead(myVirtualGoods);
  const keyFor = useIdempotencyKey();
  const [recipients, setRecipients] = useState<readonly Recipient[] | null | undefined>(undefined);
  const [chosen, setChosen] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundSubtle };

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const list = await friends();
        const named = await Promise.all(
          list.items.map(async (row) => ({
            userId: row.userId,
            name:
              (await publicProfile(row.userId).catch(() => null))?.displayName?.trim() ||
              ECONOMY_COPY.unnamed,
          })),
        );
        if (live) {
          setRecipients(named);
          setChosen(named[0]?.userId ?? null);
        }
      } catch {
        // `friends_enabled` off answers like a refusal; either way there is nobody to choose.
        if (live) setRecipients(null);
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  const send = async (): Promise<void> => {
    if (chosen === null) {
      setProblem(ECONOMY_COPY.chooseFriend);
      return;
    }
    setSending(true);
    setProblem(null);
    try {
      await giftItem(itemId, chosen, keyFor(`gift:${itemId}:${chosen}`));
      router.replace({ pathname: '/games/shop', params: { done: 'gifted' } });
    } catch (caught) {
      setProblem(economyProblemOf(refusalOf(caught, 'This gift could not be sent.')));
    } finally {
      setSending(false);
    }
  };

  const header = <ScreenHeader title={ECONOMY_COPY.giftTitle} />;
  if (read.value === undefined) {
    return (
      <Screen testID="gift-screen">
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
      <Screen testID="gift-screen">
        {header}
        <Text style={{ ...caption, padding: theme.space[4] }} testID="economy-closed">
          {view !== null && view.reason === 'flag'
            ? ECONOMY_COPY.closed
            : (view?.message ?? ECONOMY_COPY.unreadable)}
        </Text>
      </Screen>
    );
  }
  const item = view.catalogue.find((entry) => entry.id === itemId);
  const entry = item === undefined ? undefined : shopEntryOf(view, item);

  let body: React.ReactNode;
  if (item === undefined || entry === undefined) {
    body = <Text style={caption}>{ECONOMY_COPY.unknownItem}</Text>;
  } else if (view.eligibility.reason !== null) {
    body = (
      <Text style={caption} testID="economy-age">
        {ELIGIBILITY_WORDS[view.eligibility.reason]}
      </Text>
    );
  } else if (!entry.giftable) {
    body = <Text style={caption}>{ECONOMY_COPY.notGiftable}</Text>;
  } else if (recipients === undefined) {
    body = <Loading />;
  } else if (recipients === null) {
    body = (
      <Text style={caption} testID="gift-friends-off">
        {ECONOMY_COPY.friendsOff}
      </Text>
    );
  } else if (recipients.length === 0) {
    body = (
      <View style={{ gap: theme.space[2] }}>
        <Text style={caption} testID="gift-no-friends">
          {ECONOMY_COPY.noFriends}
        </Text>
        <Button variant="secondary" onPress={() => router.push('/friends')}>
          Find friends
        </Button>
      </View>
    );
  } else {
    const price = item.priceCoins ?? 0;
    body = (
      <View style={{ gap: theme.space[3] }}>
        <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
          {balanceSentence(view.coins.balance)}
        </Text>
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel="Friend"
          style={{ gap: theme.space[1] }}
        >
          {recipients.map((person) => (
            <Pressable
              key={person.userId}
              accessibilityRole="radio"
              accessibilityState={{ checked: chosen === person.userId }}
              onPress={() => setChosen(person.userId)}
              testID={`gift-recipient-${person.userId}`}
              style={{
                paddingVertical: theme.space[2],
                paddingHorizontal: theme.space[3],
                borderRadius: theme.radius.md,
                borderWidth: 1,
                borderColor: chosen === person.userId ? theme.colors.brand : theme.colors.border,
              }}
            >
              <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
                {person.name}
              </Text>
            </Pressable>
          ))}
        </View>
        {price > view.coins.balance ? (
          <Text style={caption}>{ECONOMY_COPY.short}</Text>
        ) : (
          <Button
            loading={sending}
            onPress={() => void send()}
            accessibilityLabel={`Send ${item.name} for ${coinsWord(price)}`}
            testID="gift-send"
          >
            {`Send for ${coinsWord(price)}`}
          </Button>
        )}
        {problem === null ? null : (
          <Text
            style={{ ...caption, color: theme.colors.danger }}
            accessibilityRole="alert"
            testID="gift-refusal"
          >
            {problem}
          </Text>
        )}
        <Text style={caption}>{ECONOMY_COPY.giftRule}</Text>
      </View>
    );
  }

  return (
    <Screen testID="gift-screen">
      {header}
      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: theme.space[4],
          paddingBottom: theme.space[10],
          gap: theme.space[4],
        }}
      >
        {item === undefined ? null : (
          <ItemCard
            item={item}
            status={item.priceCoins === null ? ECONOMY_COPY.notForSale : coinsWord(item.priceCoins)}
          />
        )}
        {body}
      </ScrollView>
    </Screen>
  );
}
