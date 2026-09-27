/**
 * `jeiger://tickets/:orderId` — one order (`RSVP-4`; P86c · TASK-086c).
 *
 * `GET /me/tickets/:orderId` **settles a pending payment on the way**
 * (ADR-104 §5), which is why opening this screen finishes a checkout the card
 * network has taken and why nothing here polls.
 *
 * It shows the lines, the discount, the fee and what came back, and nothing
 * else: there is no card, no address and no buyer name, because the only
 * person who reads it is the buyer.
 */

import { useCallback } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Link, useLocalSearchParams } from 'expo-router';
import { TICKET_ORDER_STATUS_LABELS } from '@jeiger/contracts';
import { Badge, Button, formatMoney, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { isRefused, myTicketOrder } from '@/lib/api/attendance';
import { useDatingRead } from '@/lib/dating/use-dating-read';

export default function TicketOrderScreen() {
  const theme = useTheme();
  const { orderId } = useLocalSearchParams<{ orderId: string }>();
  const load = useCallback(() => myTicketOrder(String(orderId)), [orderId]);
  const read = useDatingRead(load);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  if (read.value === undefined) {
    return (
      <Screen insetBottom testID="ticket-order-screen">
        <ScreenHeader title="Your order" />
        {read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )}
      </Screen>
    );
  }

  if (read.value === null || isRefused(read.value)) {
    return (
      <Screen insetBottom testID="ticket-order-screen">
        <ScreenHeader title="Your order" />
        <View style={{ padding: theme.space[4] }}>
          <Text style={caption} testID="order-unavailable">
            {read.value === null ? 'That order could not be found.' : read.value.message}
          </Text>
        </View>
      </Screen>
    );
  }

  const order = read.value;
  const money = (minor: number): string => formatMoney(minor, order.currency);

  return (
    <Screen insetBottom testID="ticket-order-screen">
      <ScreenHeader title="Your order" />
      <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}>
        <View style={{ flexDirection: 'row' }}>
          <Badge testID="order-status">{TICKET_ORDER_STATUS_LABELS[order.status]}</Badge>
        </View>
        <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
          {order.eventTitle ?? 'Untitled event'}
        </Text>

        {order.lines.map((line) => (
          <Row
            key={line.tierId}
            label={`${line.tierName} × ${line.quantity}${line.earlyBird ? ' · early bird' : ''}`}
            value={money(line.lineMinor)}
          />
        ))}
        {order.discountMinor === 0 ? null : (
          <Row
            label={`Discount${order.promoCode === null ? '' : ` (${order.promoCode})`}`}
            value={`−${money(order.discountMinor)}`}
          />
        )}
        {/* An exempt buyer's fee was never resolved, so there is no line (q651). */}
        {order.feeExempt ? null : <Row label="Service fee" value={money(order.serviceFeeMinor)} />}
        <Row label="Total" value={money(order.totalMinor)} testID="order-total" />
        {order.refundedMinor === 0 ? null : (
          <Row label="Refunded" value={money(order.refundedMinor)} testID="order-refunded" />
        )}

        {order.status === 'paid' ? (
          <Link
            href={{ pathname: '/events/[eventId]/ticket', params: { eventId: order.eventId } }}
            asChild
          >
            <Button testID="order-show-code">Show your code</Button>
          </Link>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

function Row({
  label,
  value,
  testID,
}: {
  readonly label: string;
  readonly value: string;
  readonly testID?: string;
}): React.JSX.Element {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: theme.space[3] }}>
      <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted, flex: 1 }}>
        {label}
      </Text>
      <Text style={{ ...theme.type.body, color: theme.colors.foreground }} testID={testID}>
        {value}
      </Text>
    </View>
  );
}
