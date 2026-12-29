/**
 * `jeiger://gifts/received` — the gifts sent to you (P94d · TASK-094d ·
 * `HOME-5`, `COL-2`; the web's `/gifts/received`).
 *
 * Each row opens the gift, where "Show code" issues a code; the list never
 * carries one. A gift bought from your Wishlist says so.
 */

import { useCallback } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Link } from 'expo-router';
import { Badge, Button, Card, formatMoney, useTheme } from '@jeiger/ui-native';
import { giftItemName, type ReceivedGift } from '@jeiger/contracts';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { receivedGifts } from '@/lib/api/gifts';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { GIFT_STATUS_LABEL } from '@/lib/gift-copy';
import { MY_VOUCHERS_PATH } from '@/lib/listing-routes';

export default function ReceivedGiftsScreen() {
  const theme = useTheme();
  const load = useCallback(() => receivedGifts(), []);
  const read = useDatingRead(load);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  return (
    <Screen insetBottom testID="received-gifts-screen">
      <ScreenHeader title="Gifts sent to you" />
      {read.value === undefined ? (
        read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )
      ) : (
        <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}>
          <Link href="/gifts/sent" asChild>
            <Button variant="ghost" size="sm" testID="to-sent-gifts">
              Gifts you sent
            </Button>
          </Link>
          {/* TASK-338: deals and gift certificates somebody bought for themselves live beside gifts. */}
          <Link href={MY_VOUCHERS_PATH} asChild>
            <Button variant="ghost" size="sm" testID="to-my-vouchers">
              Your vouchers
            </Button>
          </Link>
          {read.value.length === 0 ? (
            <Text style={caption} testID="received-gifts-empty">
              Nobody has sent you a gift yet.
            </Text>
          ) : (
            read.value.map((gift) => <ReceivedRow key={gift.id} gift={gift} />)
          )}
        </ScrollView>
      )}
    </Screen>
  );
}

function ReceivedRow({ gift }: { readonly gift: ReceivedGift }): React.JSX.Element {
  const theme = useTheme();
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  return (
    <Card variant="glass" testID={`received-gift-${gift.id}`}>
      <View style={{ gap: theme.space[2] }}>
        <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
          {giftItemName(gift)}
        </Text>
        <Text style={caption}>
          {`From ${gift.senderName ?? 'someone'} · redeem at ${gift.businessName}`}
        </Text>
        <View style={{ flexDirection: 'row', gap: theme.space[2], alignItems: 'center' }}>
          <Badge size="sm">{GIFT_STATUS_LABEL[gift.status]}</Badge>
          <Text style={caption}>
            {`${formatMoney(gift.price, gift.currency)}${gift.fromWishlist ? ' · from your Wishlist' : ''}`}
          </Text>
        </View>
        <Link href={{ pathname: '/gifts/received/[giftId]', params: { giftId: gift.id } }} asChild>
          <Button
            variant="secondary"
            size="sm"
            accessibilityLabel={`Open the ${gift.productName} gift`}
            testID={`open-received-gift-${gift.id}`}
          >
            Open
          </Button>
        </Link>
      </View>
    </Card>
  );
}
