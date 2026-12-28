/**
 * One venue request — `/b/:businessId/bookings/:bookingId` (TASK-311 · `RST-4`,
 * PDD §8.5): accept it, decline it, or offer another time.
 *
 * ## What is offered is what the API would accept
 *
 * `venueBookingAwaitsVenue` first: an instant booking's hold may become
 * `accepted`, but by the platform, and the API refuses the venue. Then the
 * transition table, which leaves out a second proposal.
 *
 * ## The places held are a hint
 *
 * Counted over the accepted bookings overlapping this slot, as the dashboard
 * does. The API counts again under a lock when the request is accepted.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import {
  VENUE_BOOKING_DECISION_STATUS,
  VenueBookingProposeTimeSchema,
  canTransitionVenueBooking,
  dashboardPath,
  eventZone,
  isoToZonedLocal,
  occupancyOf,
  venueBookingAwaitsVenue,
  venueBookingReference,
  zonedLocalToIso,
  type LocalDateTime,
  type VenueBooking,
  type VenueBookingDecision,
  type VenueUnitChoices,
} from '@jeiger/contracts';
import { Button, Checkbox, GlassSurface, Input, formatMoney, useTheme } from '@jeiger/ui-native';

import { BusinessFrame } from '@/components/business/BusinessFrame';
import { LinkRow } from '@/components/business/LinkRow';
import { BookingCard, Line, Notice } from '@/components/business/parts';
import { DateTimeField } from '@/components/forms/DateTimeField';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import {
  answerVenueBooking,
  venueBooking,
  venueBookingUnits,
  venueBookings,
  venueFacts,
  type VenueAnswer,
} from '@/lib/api/business-bookings';
import { refusalOf } from '@/lib/api/refusal';
import { VENUE_BOOKING_STATUS } from '@/lib/business/booking-copy';
import { mayHere } from '@/lib/business/sections';
import { useRead } from '@/lib/business/use-read';
import { dashboardUrl, openOnSite } from '@/lib/for-business';
import { bookingWhenLabel, peopleLabel } from '@/lib/reservation-copy';

export default function BusinessBookingScreen() {
  const { businessId, bookingId } = useLocalSearchParams<{
    businessId: string;
    bookingId: string;
  }>();
  return (
    <BusinessFrame
      businessId={businessId}
      path={dashboardPath(businessId, 'bookings', bookingId)}
      title="Venue request"
      permission="permission.reservation.manage"
    >
      {(business) => (
        <Request
          key={bookingId}
          businessId={business.id}
          bookingId={bookingId}
          seesInbox={mayHere(business, 'permission.inbox.manage')}
        />
      )}
    </BusinessFrame>
  );
}

const ANSWERED: Readonly<Record<VenueAnswer['decision'], string>> = {
  accept: 'Accepted. The places are held and the organizer has been told.',
  decline: 'Declined. The organizer has been told.',
  'propose-time': 'Sent. The organizer answers by changing the event.',
};

function Request({
  businessId,
  bookingId,
  seesInbox,
}: {
  readonly businessId: string;
  readonly bookingId: string;
  readonly seesInbox: boolean;
}) {
  const theme = useTheme();
  const [sending, setSending] = useState<VenueAnswer['decision'] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const read = useCallback(async () => {
    const [facts, booking] = await Promise.all([
      venueFacts(businessId),
      venueBooking(businessId, bookingId),
    ]);
    // Neither may hide the request: without them there is no figure and no choice of court.
    const [overlapping, units] = await Promise.all([
      venueBookings(businessId, {
        status: 'accepted',
        from: booking.slotStart,
        to: booking.slotEnd,
      }).catch(() => null),
      venueBookingAwaitsVenue(booking.status)
        ? venueBookingUnits(businessId, bookingId).catch(() => null)
        : null,
    ]);
    return {
      zone: eventZone(facts.timezone),
      booking,
      occupancy:
        overlapping === null ? null : occupancyOf(overlapping.items, booking, facts.venueCapacity),
      units,
    };
  }, [businessId, bookingId]);
  const { state, reload } = useRead(read);

  const answer = async (what: VenueAnswer): Promise<void> => {
    setSending(what.decision);
    setProblem(null);
    setDone(null);
    try {
      await answerVenueBooking(businessId, bookingId, what);
      setDone(ANSWERED[what.decision]);
    } catch (caught) {
      setProblem(refusalOf(caught, 'That answer could not be sent.').message);
    }
    // After a refusal too: a colleague may have answered, or the event changed.
    await reload();
    setSending(null);
  };

  if (state.kind !== 'ready') {
    return (
      <Screen testID="business-booking">
        <ScreenHeader title="Venue request" />
        {state.kind === 'loading' ? (
          <Loading />
        ) : (
          <ErrorState message={state.message} onRetry={() => void reload()} />
        )}
      </Screen>
    );
  }

  const { booking, zone, occupancy, units } = state.value;
  const { conversationId } = booking;

  return (
    <Screen insetBottom testID="business-booking">
      <ScreenHeader title="Venue request" subtitle={venueBookingReference(booking.id)} />
      <ScrollView
        contentContainerStyle={{ padding: theme.space[3], gap: theme.space[3] }}
        keyboardShouldPersistTaps="handled"
      >
        <BookingCard
          title={booking.eventTitle ?? 'Untitled event'}
          status={VENUE_BOOKING_STATUS[booking.status]}
          testID="booking-card"
        >
          <Line
            parts={[
              `${bookingWhenLabel(booking.slotStart, zone)} to ${bookingWhenLabel(booking.slotEnd, zone)}`,
            ]}
            testID="booking-slot"
          />
          <Line muted parts={[`The venue’s own time (${zone})`]} />
          <Line parts={[peopleLabel(booking.partySize)]} />
          {occupancy === null || occupancy.capacity === null ? null : (
            <Line
              parts={[
                `${String(occupancy.held)} of ${String(occupancy.capacity)} places already held`,
                occupancy.fits === false && venueBookingAwaitsVenue(booking.status)
                  ? 'this party would not fit'
                  : null,
              ]}
              testID="booking-capacity"
            />
          )}
          {booking.proposedSlot === null ? null : (
            <Line
              parts={[
                `You proposed ${bookingWhenLabel(booking.proposedSlot.start, zone)} to ${bookingWhenLabel(booking.proposedSlot.end, zone)}. The organizer answers by changing the event.`,
              ]}
              testID="booking-proposed"
            />
          )}
          {booking.notes === null ? null : <Line muted parts={[`Last note: ${booking.notes}`]} />}
          {booking.preorder.length === 0 ? null : (
            <View style={{ gap: theme.space[1] }} testID="booking-preorder">
              <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
                Pre-ordered from you
              </Text>
              {booking.preorder.map((item) => (
                <Line
                  key={item.productId}
                  parts={[
                    `${String(item.quantity)} × ${item.name}`,
                    item.unitPriceMinor === null || item.currency === null
                      ? 'No price recorded'
                      : formatMoney(item.unitPriceMinor * item.quantity, item.currency),
                  ]}
                />
              ))}
            </View>
          )}
        </BookingCard>

        <Notice message={problem ?? state.stale} testID="booking-problem" />
        <Notice message={done} tone="success" testID="booking-done" />

        {venueBookingAwaitsVenue(booking.status) ? (
          <Answer
            // A new answer to give once the booking has moved on.
            key={`${booking.status}-${booking.slotStart}`}
            booking={booking}
            zone={zone}
            units={units}
            sending={sending}
            onAnswer={(what) => void answer(what)}
          />
        ) : null}

        {conversationId !== null && seesInbox ? (
          <LinkRow
            icon="message-circle"
            label="Conversation"
            detail="Talk to the organizer"
            onPress={() => router.push(dashboardPath(businessId, 'inbox', conversationId) as never)}
            testID="booking-thread"
          />
        ) : null}
        <LinkRow
          icon="building-2"
          label="Quote, payment and extras"
          detail="On the full dashboard"
          external
          onPress={() =>
            void openOnSite(dashboardUrl(dashboardPath(businessId, 'bookings', booking.id)))
          }
          testID="booking-dashboard"
        />
      </ScrollView>
    </Screen>
  );
}

function Answer({
  booking,
  zone,
  units,
  sending,
  onAnswer,
}: {
  readonly booking: VenueBooking;
  readonly zone: string;
  readonly units: VenueUnitChoices | null;
  readonly sending: VenueAnswer['decision'] | null;
  readonly onAnswer: (answer: VenueAnswer) => void;
}) {
  const theme = useTheme();
  const [panel, setPanel] = useState<'decline' | 'propose' | null>(null);
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [note, setNote] = useState('');
  const [start, setStart] = useState<LocalDateTime | null>(
    () => isoToZonedLocal(booking.slotStart, zone) ?? null,
  );
  const [minutes, setMinutes] = useState(() =>
    String(Math.round((Date.parse(booking.slotEnd) - Date.parse(booking.slotStart)) / 60_000)),
  );
  const [timeError, setTimeError] = useState<string | undefined>(undefined);

  const allows = (decision: VenueBookingDecision): boolean =>
    canTransitionVenueBooking(booking.status, VENUE_BOOKING_DECISION_STATUS[decision]);
  const notes = note.trim() === '' ? {} : { notes: note.trim() };
  // A court somebody else took since it was ticked is not sent.
  const unitIds = chosen.filter((id) => units?.units.some((unit) => unit.id === id && unit.free));

  const propose = (): void => {
    const startsAt = start === null ? undefined : zonedLocalToIso(start, zone);
    const length = Number(minutes);
    if (startsAt === undefined || !Number.isInteger(length) || length < 1) {
      setTimeError('Choose a date and time, and a whole number of minutes.');
      return;
    }
    const parsed = VenueBookingProposeTimeSchema.safeParse({
      slot: {
        start: startsAt,
        end: new Date(Date.parse(startsAt) + length * 60_000).toISOString(),
      },
      ...notes,
    });
    if (!parsed.success) {
      setTimeError('That time could not be read. Check it and try again.');
      return;
    }
    if (Date.parse(startsAt) <= Date.now()) {
      setTimeError('Choose a time that is still ahead.');
      return;
    }
    onAnswer({ decision: 'propose-time', body: parsed.data });
  };

  const noteField = (
    <Input
      label="Note to the organizer (optional)"
      value={note}
      onChangeText={setNote}
      multiline
      maxLength={1000}
      testID="booking-note"
    />
  );
  const back = (
    <Button variant="ghost" onPress={() => setPanel(null)} testID="booking-back">
      Never mind
    </Button>
  );

  if (panel === 'decline') {
    return (
      <GlassSurface padding={theme.space[4]}>
        <View style={{ gap: theme.space[3] }}>
          {noteField}
          <Button
            variant="danger"
            loading={sending === 'decline'}
            disabled={sending !== null}
            onPress={() => onAnswer({ decision: 'decline', body: notes })}
            testID="booking-decline"
          >
            Decline
          </Button>
          {back}
        </View>
      </GlassSurface>
    );
  }

  if (panel === 'propose') {
    return (
      <GlassSurface padding={theme.space[4]}>
        <View style={{ gap: theme.space[3] }}>
          <DateTimeField
            label="New start"
            value={start}
            zone={zone}
            onChange={(next) => {
              setStart(next);
              setTimeError(undefined);
            }}
            error={timeError}
            testID="booking-new-start"
          />
          <Input
            label="Minutes"
            value={minutes}
            onChangeText={(text) => {
              setMinutes(text);
              setTimeError(undefined);
            }}
            keyboardType="number-pad"
            maxLength={4}
            testID="booking-minutes"
          />
          {noteField}
          <Button
            loading={sending === 'propose-time'}
            disabled={sending !== null}
            onPress={propose}
            testID="booking-propose"
          >
            Send this time
          </Button>
          {back}
        </View>
      </GlassSurface>
    );
  }

  return (
    <View style={{ gap: theme.space[2] }} testID="booking-actions">
      {units === null || !allows('accept') ? null : (
        <GlassSurface padding={theme.space[4]}>
          <View style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
              {`Courts to give it (it asks for ${String(units.requested)})`}
            </Text>
            {units.units.map((unit) => (
              <Checkbox
                key={unit.id}
                label={unit.free ? unit.label : `${unit.label} (taken)`}
                checked={unitIds.includes(unit.id)}
                disabled={!unit.free}
                onChange={(on) =>
                  setChosen(on ? [...unitIds, unit.id] : unitIds.filter((id) => id !== unit.id))
                }
                testID={`unit-${unit.id}`}
              />
            ))}
            <Line muted parts={['Leave them all unticked to give it the first free ones.']} />
          </View>
        </GlassSurface>
      )}
      {allows('accept') ? (
        <Button
          loading={sending === 'accept'}
          disabled={sending !== null}
          onPress={() =>
            onAnswer({ decision: 'accept', body: unitIds.length === 0 ? {} : { unitIds } })
          }
          testID="booking-accept"
        >
          Accept
        </Button>
      ) : null}
      {allows('propose_time') ? (
        <Button
          variant="secondary"
          disabled={sending !== null}
          onPress={() => setPanel('propose')}
          testID="booking-propose-open"
        >
          Propose another time
        </Button>
      ) : null}
      {allows('decline') ? (
        <Button
          variant="ghost"
          disabled={sending !== null}
          onPress={() => setPanel('decline')}
          testID="booking-decline-open"
        >
          Decline
        </Button>
      ) : null}
    </View>
  );
}
