/**
 * `jeiger://biz/:slug/book` — book an appointment (TASK-094f · `SVC-1`,
 * `BIZ-5`'s Book button; feature map §21 row 5 "Book"; the web's
 * `/biz/:slug/book`).
 *
 * `GET /businesses/:id/appointments/options` answers one of three things and
 * each is its own rendering: **off** is a sentence; **booking_url** is the
 * business's own https link, opened in the browser (it books elsewhere, and a
 * JEIGER form in front of it would be a form that goes nowhere); **jeiger** is
 * the open slots, grouped by the **business's** local day
 * (`groupAppointmentSlotsByDay`, the web's grouping, Hermes-safe since
 * TASK-094f) and written in its zone — "Tuesday 10:00" is the business's
 * Tuesday.
 *
 * `?lead=` is the quote this appointment is about, when it came from the
 * comparison; the API checks it is the caller's lead at this business. A time
 * somebody took in the seconds between is `slot_refused`, and the times are
 * re-read so the screen offers what is open now.
 */

import { useCallback, useState } from 'react';
import { Linking, ScrollView, Text, View } from 'react-native';
import { router, useLocalSearchParams, type Href } from 'expo-router';
import {
  APPOINTMENT_SLOT_REFUSALS,
  appointmentPath,
  groupAppointmentSlotsByDay,
  type AppointmentSlotRefusal,
} from '@jeiger/contracts';
import { Button, Input, useTheme } from '@jeiger/ui-native';

import { Chip } from '@/components/restaurant/parts';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { ApiError } from '@/lib/api/client';
import { business as listing } from '@/lib/api/discovery';
import { useClickOut } from '@/lib/api/click-outs';
import { isRefused, refusalOf } from '@/lib/api/refusal';
import { appointmentOptions, requestAppointment } from '@/lib/api/services';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { dayLabel } from '@/lib/reservation-copy';
import { SLOT_REFUSAL_LABEL, serviceRefusalSentence, slotTimeLabel } from '@/lib/services-copy';
import { readIdParam } from '@/lib/services-routes';

/** The engine's reason a slot was refused, from `details.slot`, when it is one it names. */
function slotReasonOf(caught: unknown): AppointmentSlotRefusal | undefined {
  if (!(caught instanceof ApiError)) return undefined;
  const slot = caught.envelope.details?.['slot'];
  return typeof slot === 'string' && (APPOINTMENT_SLOT_REFUSALS as readonly string[]).includes(slot)
    ? (slot as AppointmentSlotRefusal)
    : undefined;
}

export default function BookAppointmentScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ slug: string; lead?: string }>();
  const leadId = readIdParam(params.lead);

  const load = useCallback(async () => {
    const target = await listing(params.slug);
    return { target, options: await appointmentOptions(target.id) };
  }, [params.slug]);
  const read = useDatingRead(load);
  // TASK-339 · `MON-6`: a followed booking link is counted — which listing and when, never who.
  const countClickOut = useClickOut(read.value?.target.id, 'appointment_booking');
  const [startsAt, setStartsAt] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  if (read.value === undefined) {
    return (
      <Screen testID="book-screen">
        <ScreenHeader title="Book an appointment" />
        {read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )}
      </Screen>
    );
  }

  const { target, options } = read.value;
  const header = (
    <ScreenHeader
      title={`Book with ${target.name}`}
      {...(leadId === undefined ? {} : { subtitle: 'About your quote from this business.' })}
    />
  );

  if (options === null || isRefused(options) || options.mode === 'off') {
    return (
      <Screen testID="book-screen">
        {header}
        <Text style={{ ...theme.type.body, padding: theme.space[4] }} testID="book-unavailable">
          {isRefused(options) && options.status === 503
            ? 'Appointments cannot be read right now. Try again later.'
            : `${target.name} does not take appointments on JEIGER.`}
        </Text>
      </Screen>
    );
  }

  if (options.mode === 'booking_url') {
    const url = options.bookingUrl;
    return (
      <Screen testID="book-screen">
        {header}
        <View style={{ padding: theme.space[4], gap: theme.space[3] }}>
          <Text
            style={theme.type.body}
          >{`${target.name} books appointments on its own site.`}</Text>
          {url === null || !url.startsWith('https://') ? null : (
            <Button
              variant="secondary"
              onPress={() => {
                // Not awaited: the link opens whether or not the count is written.
                countClickOut();
                void Linking.openURL(url);
              }}
              testID="book-external"
            >
              Book on their site
            </Button>
          )}
        </View>
      </Screen>
    );
  }

  const timezone = options.timezone;
  const days = timezone === null ? [] : groupAppointmentSlotsByDay(options.slots, timezone);

  const request = async (): Promise<void> => {
    if (startsAt === null) return;
    setBusy(true);
    setProblem(null);
    try {
      const appointment = await requestAppointment(target.id, {
        startsAt,
        leadId: leadId ?? null,
        note: note.trim().length === 0 ? null : note.trim(),
      });
      router.replace(`${appointmentPath(appointment.id)}?done=requested` as Href);
    } catch (caught) {
      const refusal = refusalOf(caught, 'That time could not be requested.');
      const slot = slotReasonOf(caught);
      setProblem(
        slot === undefined
          ? serviceRefusalSentence(refusal.code, refusal.message)
          : `${serviceRefusalSentence(refusal.code, refusal.message)} ${SLOT_REFUSAL_LABEL[slot]}`,
      );
      // Taken in the seconds between: offer what is free now.
      if (refusal.code === 'slot_refused') {
        setStartsAt(null);
        void read.reload();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="book-screen">
      {header}
      <ScrollView
        contentContainerStyle={{ padding: theme.space[4], gap: theme.space[4] }}
        keyboardShouldPersistTaps="handled"
        testID="book-scroll"
      >
        {timezone === null ? (
          <Text style={theme.type.body} testID="book-no-timezone">
            This business has not set its time zone, so its times cannot be shown.
          </Text>
        ) : days.length === 0 ? (
          <Text style={theme.type.body} testID="book-no-slots">
            No free times in the coming weeks.
          </Text>
        ) : (
          <>
            <Text style={{ ...theme.type.label, color: theme.colors.foreground }}>
              Choose a time
            </Text>
            {days.map((day, dayIndex) => (
              <View key={day.date} style={{ gap: theme.space[2] }}>
                <Text style={theme.type.bodySm} testID="appointment-day">
                  {dayLabel(day.date)}
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
                  {day.slots.map((slot, slotIndex) => {
                    const label = slotTimeLabel(slot, timezone);
                    return (
                      <Chip
                        key={slot}
                        label={label}
                        selected={startsAt === slot}
                        onPress={() => setStartsAt(slot)}
                        accessibilityLabel={`${dayLabel(day.date)}, ${label}`}
                        testID={`appointment-slot-${String(dayIndex)}-${String(slotIndex)}`}
                      />
                    );
                  })}
                </View>
              </View>
            ))}
            <Input
              label="Anything they should know? (optional)"
              value={note}
              onChangeText={setNote}
              multiline
              maxLength={500}
              testID="appointment-note"
            />
            <Text style={caption}>{`Times are in the business’s time zone (${timezone}).`}</Text>
            {problem === null ? null : (
              <Text
                accessibilityLiveRegion="polite"
                style={{ color: theme.colors.danger }}
                testID="book-problem"
              >
                {problem}
              </Text>
            )}
            <Button
              loading={busy}
              disabled={startsAt === null}
              onPress={() => void request()}
              testID="appointment-request"
            >
              Ask for this time
            </Button>
          </>
        )}
      </ScrollView>
    </Screen>
  );
}
