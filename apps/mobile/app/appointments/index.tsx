/**
 * `jeiger://appointments` — times I have asked businesses for (TASK-094f ·
 * `SVC-1`, feature map §21 row 5 "Book"; the web's `/appointments`).
 *
 * Each row names its business (`GET /businesses/:id` — an appointment carries
 * only the id), is worded (`APPOINTMENT_STATUS_LABEL`, q459) and opens the
 * screen the seeded copy links to (`appointmentPath`).
 */

import { useCallback } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, type Href } from 'expo-router';
import { appointmentPath } from '@jeiger/contracts';
import { Badge, Card, useTheme } from '@jeiger/ui-native';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { business as listing } from '@/lib/api/discovery';
import { isRefused } from '@/lib/api/refusal';
import { myAppointments } from '@/lib/api/services';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { APPOINTMENT_STATUS_LABEL, appointmentWhenLabel } from '@/lib/services-copy';

export default function MyAppointmentsScreen() {
  const theme = useTheme();
  const load = useCallback(async () => {
    const list = await myAppointments();
    if (list === null || isRefused(list)) return { list, names: new Map<string, string>() };
    const ids = [...new Set(list.items.map((item) => item.businessId))];
    const pages = await Promise.all(ids.map((id) => listing(id).catch(() => null)));
    return {
      list,
      names: new Map(pages.flatMap((page) => (page === null ? [] : [[page.id, page.name]]))),
    };
  }, []);
  const read = useDatingRead(load);
  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  return (
    <Screen testID="my-appointments-screen">
      <ScreenHeader
        title="Your appointments"
        subtitle="Times you have asked businesses for, latest first."
      />
      {read.value === undefined ? (
        read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )
      ) : (
        <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}>
          {read.value.list !== null && isRefused(read.value.list) ? (
            <Text style={caption}>{read.value.list.message}</Text>
          ) : read.value.list === null || read.value.list.items.length === 0 ? (
            <Text style={caption} testID="appointments-empty">
              You have no appointments.
            </Text>
          ) : (
            read.value.list.items.map((appointment) => {
              const name = read.value?.names.get(appointment.businessId) ?? 'A business';
              const when = appointmentWhenLabel(appointment.startsAt);
              const status = APPOINTMENT_STATUS_LABEL[appointment.status];
              return (
                <Card
                  variant="glass"
                  key={appointment.id}
                  onPress={() => router.push(appointmentPath(appointment.id) as Href)}
                  accessibilityLabel={`${name}, ${when}, ${status}`}
                  testID={`my-appointment-${appointment.id}`}
                >
                  <View style={{ gap: theme.space[1] }}>
                    <Text style={{ ...theme.type.body, color: theme.colors.foreground }}>
                      {name}
                    </Text>
                    <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
                      {when}
                    </Text>
                    <View style={{ flexDirection: 'row' }}>
                      <Badge size="sm">{status}</Badge>
                    </View>
                  </View>
                </Card>
              );
            })
          )}
          <Text style={caption}>
            An appointment is booked from a business’s page, or from a quote.
          </Text>
        </ScrollView>
      )}
    </Screen>
  );
}
