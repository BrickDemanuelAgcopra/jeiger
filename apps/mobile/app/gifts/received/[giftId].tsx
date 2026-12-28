/**
 * `jeiger://gifts/received/:giftId` — a gift sent to you, and "Show code"
 * (P76 · TASK-076b · `HOME-5`; ADR-084 §3). The path every gift push and inbox
 * row deep-links to: they never carry the code, this screen issues one.
 *
 * The code lives in this screen's state only — never storage, never a log —
 * and is gone when the screen is; showing it again issues another and retires
 * the last, which the screen says before the button is pressed.
 */

import { useCallback, useState } from 'react';
import { giftItemName } from '@jeiger/contracts';
import { ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Badge, Button, useTheme } from '@jeiger/ui-native';

import { CodeQr } from '@/components/CodeQr';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError } from '@/lib/api/describe';
import { receivedGift, revealGiftCode } from '@/lib/api/gifts';
import { GIFT_STATUS_LABEL, RECEIVED_CLOSED } from '@/lib/gift-copy';
import { useDatingRead } from '@/lib/dating/use-dating-read';

export default function ReceivedGiftScreen() {
  const theme = useTheme();
  const { giftId } = useLocalSearchParams<{ giftId: string }>();
  const load = useCallback(() => receivedGift(String(giftId)), [giftId]);
  const read = useDatingRead(load);
  const [code, setCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  const reveal = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      setCode((await revealGiftCode(String(giftId))).code);
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  };

  const gift = read.value;
  return (
    <Screen insetBottom testID="gift-screen">
      <ScreenHeader
        title={gift === null || gift === undefined ? 'Your gift' : giftItemName(gift)}
      />
      {gift === undefined ? (
        read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )
      ) : (
        <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[4] }}>
          <Text style={caption}>
            {`From ${gift.senderName ?? 'someone'} · redeem at ${gift.businessName}`}
          </Text>
          <View style={{ flexDirection: 'row' }}>
            <Badge size="sm" testID="gift-status">
              {GIFT_STATUS_LABEL[gift.status]}
            </Badge>
          </View>
          {gift.status !== 'active' ? (
            <Text style={caption}>{RECEIVED_CLOSED[gift.status]}</Text>
          ) : (
            <>
              {gift.expiresAt === null ? null : (
                <Text style={theme.type.body}>
                  {`Redeem it by ${new Date(gift.expiresAt).toLocaleDateString()}.`}
                </Text>
              )}
              {code === null ? (
                <Text style={caption}>
                  Showing the code issues a new one: the code in your email or text will stop
                  working.
                </Text>
              ) : (
                <View
                  style={{
                    padding: theme.space[4],
                    borderRadius: theme.radius.card,
                    backgroundColor: theme.colors.surfaceMuted,
                    alignItems: 'center',
                  }}
                  accessible
                  accessibilityLabel={`Your redeem code: ${code.split('').join(' ')}`}
                >
                  <Text style={caption}>Your redeem code</Text>
                  <Text
                    style={{ ...theme.type.h2, color: theme.colors.foreground }}
                    testID="gift-code"
                  >
                    {code}
                  </Text>
                </View>
              )}
              {/* What the counter scans (TASK-312); the characters above are what it types. */}
              {code === null ? null : (
                <View style={{ alignItems: 'center' }}>
                  <CodeQr
                    value={code}
                    label="Your redeem code, for the business to scan"
                    testID="gift-code-qr"
                  />
                </View>
              )}
              {error === null ? null : (
                <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.danger }}>
                  {error}
                </Text>
              )}
              <Button
                variant={code === null ? 'primary' : 'secondary'}
                loading={busy}
                onPress={() => void reveal()}
                testID="gift-show-code"
              >
                {code === null ? 'Show code' : 'Issue another code'}
              </Button>
            </>
          )}
        </ScrollView>
      )}
    </Screen>
  );
}
