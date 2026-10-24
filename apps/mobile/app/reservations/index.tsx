/**
 * `jeiger://reservations` — tables I booked and lines I am standing in (P94e ·
 * TASK-094e · `RST-1`; the web's `/reservations`).
 *
 * Two reads, each allowed to fail on its own: a refused waitlist read must not
 * hide the bookings. Each row is worded (`RESERVATION_STATUS_LABEL`,
 * `WAITLIST_STATUS_LABEL`), never a raw enum (q459), and opens the screen the
 * seeded copy links to — `reservationPath` / `waitlistPartyPath`.
 */

import { useCallback } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, type Href } from 'expo-router';
import {
  reservationPath,
  waitlistPartyPath,
  type Reservation,
  type WaitlistParty,
} from '@jeiger/contracts';
import { Badge, Card, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { isRefused, type Read } from '@/lib/api/refusal';
import { myReservations, myWaitlistParties } from '@/lib/api/restaurant';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import {
  RESERVATION_STATUS_LABEL,
  WAITLIST_STATUS_LABEL,
  bookingWhenLabel,
  peopleLabel,
} from '@/lib/reservation-copy';

interface Mine {
  readonly bookings: Read<readonly Reservation[]>;
  readonly lines: Read<readonly WaitlistParty[]>;
}

export default function MyBookingsScreen() {
  const theme = useTheme();
  const load = useCallback(async (): Promise<Mine> => {
    const [bookings, lines] = await Promise.all([myReservations(), myWaitlistParties()]);
    return { bookings, lines };
  }, []);
  const read = useDatingRead(load);
  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  return (
    <Screen testID="my-bookings-screen">
      <ScreenHeader
        title="Your bookings"
        subtitle="Tables you have booked and lines you are standing in."
      />
      {read.value === undefined ? (
        read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )
      ) : (
        <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}>
          <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>Bookings</Text>
          <Section
            rows={rowsOf(read.value.bookings, (booking) => ({
              id: booking.id,
              title: booking.businessName ?? 'A restaurant',
              detail: `${bookingWhenLabel(booking.startsAt)} · ${peopleLabel(booking.partySize)}`,
              status: RESERVATION_STATUS_LABEL[booking.status],
              href: reservationPath(booking.id) as Href,
              testID: `my-booking-${booking.id}`,
            }))}
            empty="You have no bookings."
            testID="my-bookings-empty"
          />

          <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
            Waitlists
          </Text>
          <Section
            rows={rowsOf(read.value.lines, (party) => ({
              id: party.id,
              title: party.businessName ?? 'A restaurant',
              detail: peopleLabel(party.partySize),
              status: WAITLIST_STATUS_LABEL[party.status],
              href: waitlistPartyPath(party.id) as Href,
              testID: `my-line-${party.id}`,
            }))}
            empty="You are not in any line."
            testID="my-lines-empty"
          />
          <Text style={caption}>
            A booking is made from a restaurant’s page: look for Reserve or Join Waitlist.
          </Text>
        </ScrollView>
      )}
    </Screen>
  );
}

/** One row of either list, already worded. */
interface RowData {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
  readonly status: string;
  readonly href: Href;
  readonly testID: string;
}

function rowsOf<T>(
  read: Read<readonly T[]>,
  toRow: (item: T) => RowData,
): Read<readonly RowData[]> {
  return read === null || isRefused(read) ? read : read.map(toRow);
}

function Section({
  rows,
  empty,
  testID,
}: {
  readonly rows: Read<readonly RowData[]>;
  readonly empty: string;
  readonly testID: string;
}): React.JSX.Element {
  const theme = useTheme();
  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };
  if (rows !== null && isRefused(rows)) return <Text style={caption}>{rows.message}</Text>;
  if (rows === null || rows.length === 0) {
    return (
      <Text style={caption} testID={testID}>
        {empty}
      </Text>
    );
  }
  return (
    <View style={{ gap: theme.space[2] }}>
      {rows.map((row) => (
        <Row
          key={row.id}
          title={row.title}
          detail={row.detail}
          status={row.status}
          onPress={() => router.push(row.href)}
          testID={row.testID}
        />
      ))}
    </View>
  );
}

function Row({
  title,
  detail,
  status,
  onPress,
  testID,
}: {
  readonly title: string;
  readonly detail: string;
  readonly status: string;
  readonly onPress: () => void;
  readonly testID: string;
}): React.JSX.Element {
  const theme = useTheme();
  return (
    <Card
      variant="glass"
      onPress={onPress}
      accessibilityLabel={`${title}, ${detail}, ${status}`}
      testID={testID}
    >
      <View style={{ gap: theme.space[1] }}>
        <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>{title}</Text>
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>{detail}</Text>
        <View style={{ flexDirection: 'row' }}>
          <Badge size="sm">{status}</Badge>
        </View>
      </View>
    </Card>
  );
}
