/**
 * `jeiger://appointments/:appointmentId` — one appointment (TASK-094f ·
 * `SVC-1`; the web's `/appointments/:id`, over `GET /me/appointments/:id`).
 *
 * The path `business.appointment_update` links to (`appointmentPath`), so it is
 * not a free choice; `test/p94f-services-api.test.ts` resolves it to this file.
 * Cancel is drawn where `canCancelAppointment` says the lifecycle allows it —
 * the transition table `cancelOwn` asks — and is confirmed before anything is
 * sent. It is never gated: nobody is kept in an appointment by a switch.
 *
 * The time is written in the phone's zone: an `Appointment` carries no zone,
 * the gap PRD §12 q848 records for a reservation.
 */

import { useCallback, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { canCancelAppointment, type Appointment } from '@jeiger/contracts';
import { Badge, Button, useTheme } from '@jeiger/ui-native';

import { Notice } from '@/components/dating/parts';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { business as listing } from '@/lib/api/discovery';
import { isRefused, refusalOf, type Read } from '@/lib/api/refusal';
import { cancelAppointment, myAppointment } from '@/lib/api/services';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import {
  APPOINTMENT_STATUS_LABEL,
  appointmentWhenLabel,
  serviceRefusalSentence,
} from '@/lib/services-copy';
import { MY_APPOINTMENTS_PATH } from '@/lib/services-routes';

type Outcome = 'requested' | 'cancelled';

export default function AppointmentScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ appointmentId: string; done?: string }>();
  const [outcome, setOutcome] = useState<Outcome | undefined>(
    params.done === 'requested' || params.done === 'cancelled' ? params.done : undefined,
  );
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async (): Promise<{
    appointment: Read<Appointment>;
    name: string;
  }> => {
    const appointment = await myAppointment(params.appointmentId);
    const page =
      appointment === null || isRefused(appointment)
        ? null
        : await listing(appointment.businessId).catch(() => null);
    return { appointment, name: page?.name ?? 'the business' };
  }, [params.appointmentId]);
  const read = useDatingRead(load);

  if (read.value === undefined) {
    return (
      <Screen testID="appointment-screen">
        <ScreenHeader title="Appointment" />
        {read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )}
      </Screen>
    );
  }

  const { appointment, name } = read.value;
  if (appointment === null || isRefused(appointment)) {
    return (
      <Screen testID="appointment-screen">
        <ScreenHeader title="Appointment" />
        <Text style={{ ...theme.type.body, padding: theme.space[4] }} testID="appointment-missing">
          {appointment === null ? 'That appointment could not be found.' : appointment.message}
        </Text>
      </Screen>
    );
  }

  const cancel = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await cancelAppointment(appointment.id);
      setOutcome('cancelled');
      setConfirming(false);
      await read.reload();
    } catch (caught) {
      const refusal = refusalOf(caught, 'That appointment could not be cancelled.');
      setProblem(serviceRefusalSentence(refusal.code, refusal.message));
    } finally {
      setBusy(false);
    }
  };

  const muted = { ...theme.type.caption, color: theme.colors.foregroundMuted };

  return (
    <Screen testID="appointment-screen">
      <ScreenHeader title={`Appointment with ${name}`} />
      <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[4] }}>
        {outcome === undefined ? null : (
          <Notice testID="appointment-outcome">
            {outcome === 'requested'
              ? `Asked. ${name} will confirm or decline it, and you will be told.`
              : `Cancelled. ${name} has been told.`}
          </Notice>
        )}
        <View style={{ gap: theme.space[1] }}>
          <Text style={muted}>When</Text>
          <Text style={theme.type.body} testID="appointment-when">
            {appointmentWhenLabel(appointment.startsAt)}
          </Text>
        </View>
        <View style={{ gap: theme.space[1], alignItems: 'flex-start' }}>
          <Text style={muted}>Status</Text>
          <Badge testID="appointment-status">{APPOINTMENT_STATUS_LABEL[appointment.status]}</Badge>
        </View>
        {appointment.note === null ? null : (
          <View style={{ gap: theme.space[1] }}>
            <Text style={muted}>Your note</Text>
            <Text style={theme.type.bodySm}>{appointment.note}</Text>
          </View>
        )}
        {appointment.status === 'requested' ? (
          <Text style={theme.type.bodySm}>{`The time is held for you until ${name} answers.`}</Text>
        ) : null}

        {!canCancelAppointment(appointment.status) ? null : confirming ? (
          <View style={{ gap: theme.space[2] }}>
            <Text
              style={theme.type.bodySm}
            >{`Cancel this appointment? ${name} will be told.`}</Text>
            <Button
              variant="danger"
              loading={busy}
              onPress={() => void cancel()}
              testID="appointment-cancel-confirm"
            >
              Cancel appointment
            </Button>
            <Button variant="ghost" onPress={() => setConfirming(false)}>
              Keep it
            </Button>
          </View>
        ) : (
          <Button
            variant="secondary"
            onPress={() => setConfirming(true)}
            testID="appointment-cancel"
          >
            Cancel appointment
          </Button>
        )}
        {problem === null ? null : (
          <Text
            accessibilityLiveRegion="polite"
            style={{ color: theme.colors.danger }}
            testID="appointment-problem"
          >
            {problem}
          </Text>
        )}
        <Button variant="ghost" size="sm" onPress={() => router.push(MY_APPOINTMENTS_PATH)}>
          All your appointments
        </Button>
      </ScrollView>
    </Screen>
  );
}
