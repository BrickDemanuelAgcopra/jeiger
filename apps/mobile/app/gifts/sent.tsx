/**
 * `jeiger://gifts/sent` — the gifts you bought (P94d · TASK-094d · `HOME-5`,
 * `PAY-3`; the web's `/gifts/sent`, and the path the seeded gift copy links
 * to, so a push about a gift you sent lands here).
 *
 * What was paid, a **masked** recipient (the API never answers an address
 * whole) and the status. The card step is the web's (q474, q688); cancelling
 * is not a card step — the refund goes back to the card that paid — so it is
 * native, offered only where the API says `cancellable` (the refund policy is
 * `gift.refund_rules`, never restated here), and confirmed first, because a
 * refund cannot be undone and retires the recipient's code.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Link } from 'expo-router';
import { Badge, Button, Card, formatMoney, useTheme } from '@jeiger/ui-native';
import { giftItemName, type SentGift } from '@jeiger/contracts';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { cancelGift, sentGifts } from '@/lib/api/gifts';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { GIFT_STATUS_LABEL } from '@/lib/gift-copy';

export default function SentGiftsScreen() {
  const theme = useTheme();
  const load = useCallback(() => sentGifts(), []);
  const read = useDatingRead(load);
  const [notice, setNotice] = useState<string | null>(null);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  return (
    <Screen insetBottom testID="sent-gifts-screen">
      <ScreenHeader title="Gifts you sent" />
      {read.value === undefined ? (
        read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )
      ) : (
        <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}>
          <Link href="/gifts/received" asChild>
            <Button variant="ghost" size="sm" testID="to-received-gifts">
              Gifts sent to you
            </Button>
          </Link>
          {notice === null ? null : (
            <Text accessibilityLiveRegion="polite" style={caption} testID="sent-gifts-notice">
              {notice}
            </Text>
          )}
          {read.value.length === 0 ? (
            <Text style={caption} testID="sent-gifts-empty">
              You haven’t sent any gifts yet. “Gift this” on a product or on a friend’s Wishlist
              finishes in your browser, and the gift appears here.
            </Text>
          ) : (
            read.value.map((gift) => (
              <SentRow
                key={gift.id}
                gift={gift}
                onCancelled={() => {
                  setNotice('The gift was cancelled and a refund issued.');
                  void read.reload();
                }}
              />
            ))
          )}
        </ScrollView>
      )}
    </Screen>
  );
}

function SentRow({
  gift,
  onCancelled,
}: {
  readonly gift: SentGift;
  readonly onCancelled: () => void;
}): React.JSX.Element {
  const theme = useTheme();
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cancel = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await cancelGift(gift.id);
      setConfirming(false);
      onCancelled();
    } catch (caught) {
      // `not_cancellable` (redeemed or expired meanwhile) arrives as the API's sentence.
      setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card variant="glass" testID={`sent-gift-${gift.id}`}>
      <View style={{ gap: theme.space[2] }}>
        <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
          {giftItemName(gift)}
        </Text>
        <Text style={caption}>
          {`${gift.businessName} · to ${gift.recipientLabel} · ${formatMoney(gift.total, gift.currency)}`}
        </Text>
        <View style={{ flexDirection: 'row' }}>
          <Badge size="sm" testID={`sent-gift-status-${gift.id}`}>
            {GIFT_STATUS_LABEL[gift.status]}
          </Badge>
        </View>
        {error === null ? null : (
          <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.danger }}>
            {error}
          </Text>
        )}
        {!gift.cancellable ? null : confirming ? (
          <View style={{ gap: theme.space[2] }}>
            <Text style={theme.type.bodySm}>
              Cancel this gift? The refund goes back to the card that paid, and the recipient’s code
              stops working.
            </Text>
            <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
              <Button
                variant="danger"
                size="sm"
                loading={busy}
                onPress={() => void cancel()}
                testID={`confirm-cancel-gift-${gift.id}`}
              >
                Cancel and refund
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onPress={() => setConfirming(false)}
                testID={`keep-gift-${gift.id}`}
              >
                Keep it
              </Button>
            </View>
          </View>
        ) : (
          <Button
            variant="secondary"
            size="sm"
            accessibilityLabel={`Cancel the ${gift.productName} gift and refund it`}
            onPress={() => setConfirming(true)}
            testID={`cancel-gift-${gift.id}`}
          >
            Cancel and refund
          </Button>
        )}
      </View>
    </Card>
  );
}
