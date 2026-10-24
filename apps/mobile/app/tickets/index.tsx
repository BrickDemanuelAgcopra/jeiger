/**
 * `jeiger://tickets` — the wallet (`RSVP-4`; P86c · TASK-086c; feature map §14
 * row 5, Consumer column).
 *
 * **It lists orders, not tickets** (ADR-104 §1): there is no per-attendee
 * ticket row, so two people on one order share one place and one code, and the
 * thing you show at the door is the *event's* code — which is why a settled
 * row links to `/events/:id/ticket` rather than drawing one of its own.
 *
 * Reading the list is what **settles** a payment the card network has already
 * taken, so nothing here polls and a buyer who closed the app mid-payment
 * finds the order settled when they open this screen.
 */

import { useCallback } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Link } from 'expo-router';
import { Badge, Button, Card, useTheme } from '@jeiger/ui-native';
import { formatMoney } from '@jeiger/ui-native';
import { TICKET_ORDER_STATUS_LABELS, type TicketOrder } from '@jeiger/contracts';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { isRefused, myTicketOrders } from '@/lib/api/attendance';
import { useDatingRead } from '@/lib/dating/use-dating-read';

export default function TicketsScreen() {
  const theme = useTheme();
  const load = useCallback(() => myTicketOrders(), []);
  const read = useDatingRead(load);
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  return (
    <Screen insetBottom testID="tickets-screen">
      <ScreenHeader title="Your tickets" />
      {read.value === undefined ? (
        read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )
      ) : (
        <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}>
          {isRefused(read.value) ? (
            // The step, kept: "tickets are not on sale here" and "your plan
            // does not include this" are different facts.
            <Text style={caption} testID="tickets-refused">
              {read.value.message}
            </Text>
          ) : read.value === null || read.value.length === 0 ? (
            <Text style={caption} testID="tickets-empty">
              You have not bought a ticket yet.
            </Text>
          ) : (
            read.value.map((order) => <OrderRow key={order.id} order={order} />)
          )}
        </ScrollView>
      )}
    </Screen>
  );
}

function OrderRow({ order }: { readonly order: TicketOrder }): React.JSX.Element {
  const theme = useTheme();
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  return (
    <Card variant="glass" testID="ticket-order">
      <View style={{ gap: theme.space[2] }}>
        <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
          {order.eventTitle ?? 'Untitled event'}
        </Text>
        <View style={{ flexDirection: 'row', gap: theme.space[2], alignItems: 'center' }}>
          <Badge size="sm" testID="order-status">
            {TICKET_ORDER_STATUS_LABELS[order.status]}
          </Badge>
          <Text style={caption}>
            {`${order.quantity} · ${formatMoney(order.totalMinor, order.currency)}`}
          </Text>
        </View>
        <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
          <Link href={{ pathname: '/tickets/[orderId]', params: { orderId: order.id } }} asChild>
            <Button variant="secondary" size="sm" testID="order-details">
              Details
            </Button>
          </Link>
          {order.status === 'paid' ? (
            <Link
              href={{ pathname: '/events/[eventId]/ticket', params: { eventId: order.eventId } }}
              asChild
            >
              <Button size="sm" testID="order-show-code">
                Show your code
              </Button>
            </Link>
          ) : null}
        </View>
      </View>
    </Card>
  );
}
