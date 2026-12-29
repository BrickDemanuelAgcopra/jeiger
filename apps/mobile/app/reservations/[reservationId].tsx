/**
 * `jeiger://reservations/:reservationId` — one of my bookings (P94e ·
 * TASK-094e · `RST-1`; the web's `/reservations/:id`).
 *
 * The path is `RESTAURANT_DEEP_LINK_TEMPLATES.reservation`, what every seeded
 * reservation message's push opens (confirmation, reminders, a change by the
 * restaurant), and `test/p94e-restaurant.test.tsx` resolves it to this file.
 *
 * The controls are `guestReservationActionsFor(status)` — the contracts table
 * derived from the transition rules the service asks under its row lock — so
 * the screen cannot offer a change that 409s or hide a cancel that would have
 * worked. Whether cancelling *now* is late is `cancellationCharge` against the
 * policy **fixed on this row** at confirmation, the same function the API
 * uses; a late cancellation's fee is the venue's to charge or waive (`RST-8`), and the
 * screen says so. Cancelling is confirmed first because it gives the table
 * back and cannot be undone.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Link, useLocalSearchParams } from 'expo-router';
import {
  RESERVATION_PARTY_CEILING,
  cancellationCharge,
  guestReservationActionsFor,
  type Reservation,
} from '@jeiger/contracts';
import { Badge, Button, formatMoney, GlassSurface, Input, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { PartyStepper } from '@/components/restaurant/parts';
import { describeError, fieldErrorsOf } from '@/lib/api/describe';
import { isRefused } from '@/lib/api/refusal';
import { cancelReservation, modifyReservation, myReservation } from '@/lib/api/restaurant';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { RESERVATION_STATUS_LABEL, bookingWhenLabel, peopleLabel } from '@/lib/reservation-copy';
import { MY_BOOKINGS_PATH } from '@/lib/restaurant-routes';

export default function ReservationScreen() {
  const theme = useTheme();
  const { reservationId, booked } = useLocalSearchParams<{
    reservationId: string;
    booked?: string;
  }>();
  const load = useCallback(() => myReservation(reservationId), [reservationId]);
  const read = useDatingRead(load);
  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  return (
    <Screen testID="reservation-screen">
      <ScreenHeader title="Your booking" />
      {read.value === undefined ? (
        read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )
      ) : read.value === null ? (
        <Text style={{ ...caption, padding: theme.space[4] }} testID="reservation-missing">
          This booking is not yours, or no longer exists.
        </Text>
      ) : isRefused(read.value) ? (
        <Text style={{ ...caption, padding: theme.space[4] }} testID="reservation-refused">
          {read.value.message}
        </Text>
      ) : (
        <ScrollView
          contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}
          keyboardShouldPersistTaps="handled"
        >
          {/* `booked` is a closed value from the Reserve screen, checked against a literal. */}
          {booked === '1' ? (
            <GlassSurface testID="just-booked">
              <Text accessibilityLiveRegion="polite" style={theme.type.bodySm}>
                Booked. The restaurant has your details and will remind you nearer the time.
              </Text>
            </GlassSurface>
          ) : null}
          <Details booking={read.value} />
          <Actions booking={read.value} onChanged={() => void read.reload()} />
          <Link href={MY_BOOKINGS_PATH} asChild>
            <Button variant="ghost" size="sm" testID="to-my-bookings">
              Your bookings
            </Button>
          </Link>
        </ScrollView>
      )}
    </Screen>
  );
}

function Details({ booking }: { readonly booking: Reservation }): React.JSX.Element {
  const theme = useTheme();
  const rows: readonly (readonly [string, string, string?])[] = [
    ['When', bookingWhenLabel(booking.startsAt), 'reservation-when'],
    ['Party', peopleLabel(booking.partySize), 'reservation-party'],
    ['Booking code', booking.code, 'reservation-code'],
    ...(booking.areaName === null ? [] : [['Where you will sit', booking.areaName] as const]),
    ...(booking.specialRequests === null
      ? []
      : [['Your requests', booking.specialRequests] as const]),
    // Held, never charged — and `cardHeld` is all this app has ever seen of it.
    ...(booking.cardHeld
      ? [
          [
            'Card',
            'Held with this booking. It is charged only if you cancel late or do not arrive, and only if the restaurant decides to.',
          ] as const,
        ]
      : []),
  ];

  return (
    <GlassSurface>
      <View style={{ gap: theme.space[2] }}>
        <Text style={{ ...theme.type.h3, color: theme.colors.foreground }}>
          {booking.businessName ?? 'A restaurant'}
        </Text>
        <View style={{ flexDirection: 'row' }}>
          <Badge size="sm" testID="reservation-status">
            {RESERVATION_STATUS_LABEL[booking.status]}
          </Badge>
        </View>
        {rows.map(([label, value, testID]) => (
          <View key={label}>
            <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
              {label}
            </Text>
            <Text style={theme.type.body} {...(testID === undefined ? {} : { testID })}>
              {value}
            </Text>
          </View>
        ))}
        {booking.feeDueMinor > 0 && booking.feeCurrency !== null ? (
          <Text style={theme.type.bodySm} testID="reservation-fee">
            {`${formatMoney(booking.feeDueMinor, booking.feeCurrency)} is owed on this booking under the restaurant’s policy. The restaurant may charge it to the card you held the table with, or waive it.`}
          </Text>
        ) : null}
      </View>
    </GlassSurface>
  );
}

function Actions({
  booking,
  onChanged,
}: {
  readonly booking: Reservation;
  readonly onChanged: () => void;
}): React.JSX.Element {
  const theme = useTheme();
  const offered = guestReservationActionsFor(booking.status);
  const [changing, setChanging] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [partySize, setPartySize] = useState(booking.partySize);
  const [requests, setRequests] = useState(booking.specialRequests ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});

  if (offered.length === 0) {
    return (
      <Text
        style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}
        testID="reservation-settled"
      >
        There is nothing left to do with this booking.
      </Text>
    );
  }

  const late = cancellationCharge(
    booking.policy,
    booking.partySize,
    new Date(booking.startsAt),
    new Date(),
  ).late;

  const run = async (act: () => Promise<Reservation>): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setErrors({});
    try {
      await act();
      setChanging(false);
      setConfirmingCancel(false);
      onChanged();
    } catch (caught) {
      setProblem(describeError(caught));
      setErrors(fieldErrorsOf(caught));
    } finally {
      setBusy(false);
    }
  };

  const save = (): Promise<void> => {
    const trimmed = requests.trim();
    return run(() =>
      modifyReservation(booking.id, {
        ...(partySize === booking.partySize ? {} : { partySize }),
        // An emptied field is "clear it", which is a change; unchanged is not sent.
        ...(trimmed === (booking.specialRequests ?? '')
          ? {}
          : { specialRequests: trimmed.length === 0 ? null : trimmed }),
      }),
    );
  };

  return (
    <View style={{ gap: theme.space[3] }}>
      {problem === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: theme.colors.danger }}
          testID="reservation-problem"
        >
          {problem}
        </Text>
      )}

      {!offered.includes('modify') ? null : changing ? (
        <GlassSurface testID="modify-form">
          <View style={{ gap: theme.space[3] }}>
            <PartyStepper
              value={partySize}
              // The restaurant's own maximum is not on the booking; the API
              // refuses a party it cannot seat, with its reason.
              min={1}
              max={RESERVATION_PARTY_CEILING}
              onChange={setPartySize}
              testID="modify-party"
            />
            {errors['partySize'] === undefined ? null : (
              <Text style={{ color: theme.colors.danger }}>{errors['partySize']}</Text>
            )}
            <Input
              label="Anything the restaurant should know"
              value={requests}
              onChangeText={setRequests}
              {...(errors['specialRequests'] === undefined
                ? {}
                : { error: errors['specialRequests'] })}
              testID="modify-requests"
            />
            <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
              <Button size="sm" loading={busy} onPress={() => void save()} testID="modify-save">
                Save the change
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onPress={() => setChanging(false)}
                testID="modify-cancel"
              >
                Never mind
              </Button>
            </View>
          </View>
        </GlassSurface>
      ) : (
        <Button variant="secondary" onPress={() => setChanging(true)} testID="modify-open">
          Change this booking
        </Button>
      )}

      {!offered.includes('cancel') ? null : confirmingCancel ? (
        <GlassSurface testID="cancel-confirm">
          <View style={{ gap: theme.space[2] }}>
            <Text style={theme.type.bodySm} testID="cancel-warning">
              {late
                ? 'Cancelling now is outside this restaurant’s free window. Under its policy a late-cancellation fee applies, and the restaurant may charge it to the card you held the table with.'
                : 'Cancelling now is free.'}
            </Text>
            <View style={{ flexDirection: 'row', gap: theme.space[2] }}>
              <Button
                variant="danger"
                size="sm"
                loading={busy}
                onPress={() => void run(() => cancelReservation(booking.id))}
                testID="cancel-submit"
              >
                Cancel this booking
              </Button>
              <Button
                variant="secondary"
                size="sm"
                disabled={busy}
                onPress={() => setConfirmingCancel(false)}
                testID="cancel-keep"
              >
                Keep it
              </Button>
            </View>
          </View>
        </GlassSurface>
      ) : (
        <Button variant="secondary" onPress={() => setConfirmingCancel(true)} testID="cancel-open">
          Cancel this booking
        </Button>
      )}
    </View>
  );
}
