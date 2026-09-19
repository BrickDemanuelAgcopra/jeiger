/**
 * `jeiger://settlements/:chargeId` — one cost-share share (P77 · TASK-077b ·
 * `CS-8`, `PAY-3`; ADR-085). The path every settlement push and inbox notice
 * deep-links to: they never carry the pay link's token, and the session says
 * whose share it is.
 *
 * "Pay" opens the web page for the share in the system browser (PRD §12 q488);
 * the screen re-reads when it comes back into view, so a payment made there
 * shows here once the API has heard from Stripe.
 */

import { useCallback } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { Badge, Button, formatMoney, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { mySettlementCharge, sharePaymentUrl } from '@/lib/api/settlements';
import { useDatingRead } from '@/lib/dating/use-dating-read';

export default function SettlementChargeScreen() {
  const theme = useTheme();
  const { chargeId } = useLocalSearchParams<{ chargeId: string }>();
  const load = useCallback(() => mySettlementCharge(String(chargeId)), [chargeId]);
  const read = useDatingRead(load);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };
  const charge = read.value;

  return (
    <Screen insetBottom testID="settlement-screen">
      <ScreenHeader title={charge?.eventTitle ?? 'Your share'} />
      {charge === undefined ? (
        read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )
      ) : (
        <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[4] }}>
          <Text style={theme.type.body}>
            {`${charge.sharePct}% · ${formatMoney(charge.amount, charge.currency)}`}
          </Text>
          {charge.decidedByRps ? (
            <Text style={caption}>Decided by the Rock-Paper-Scissors Challenge.</Text>
          ) : null}
          <View style={{ flexDirection: 'row' }}>
            <Badge size="sm" testID="settlement-status">
              {charge.status.replaceAll('_', ' ')}
            </Badge>
          </View>
          {charge.payBy === null || !charge.payable ? null : (
            <Text style={caption}>{`Pay by ${new Date(charge.payBy).toLocaleString()}.`}</Text>
          )}
          {charge.payable ? (
            <Button
              onPress={() => {
                void WebBrowser.openBrowserAsync(sharePaymentUrl(charge.id)).then(() =>
                  read.reload(),
                );
              }}
              testID="settlement-pay"
            >
              {`Pay ${formatMoney(charge.amount, charge.currency)}`}
            </Button>
          ) : null}
        </ScrollView>
      )}
    </Screen>
  );
}
