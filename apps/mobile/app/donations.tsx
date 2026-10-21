/**
 * `jeiger://donations` — _My donations_ (TASK-103c · `RSVP-5`; feature map §14
 * row 6, Consumer column).
 *
 * Everything the account has given (`GET /me/donations`): the gift, what was
 * charged with the `donation_fee` on top (q1035), anything refunded, whether
 * it was anonymous, and the event it went to — named from the event's own read
 * and opening its screen.
 */

import { useCallback } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Badge, Card, formatMoney, useTheme } from '@jeiger/ui-native';
import type { Donation, EventView } from '@jeiger/contracts';

import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import * as events from '@/lib/api/events';
import { myDonations } from '@/lib/api/giving';
import { isRefused, type Read } from '@/lib/api/refusal';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import { DONATION_STATUS_LABELS } from '@/lib/giving-copy';

interface Row {
  readonly donation: Donation;
  readonly event: EventView | null;
}

async function load(): Promise<Read<readonly Row[]>> {
  const donations = await myDonations();
  if (donations === null || isRefused(donations)) return donations;
  const ids = [...new Set(donations.map((row) => row.eventId))];
  const found = new Map(
    await Promise.all(
      ids.map(async (id) => [id, await events.event(id).catch(() => null)] as const),
    ),
  );
  return donations.map((donation) => ({
    donation,
    event: found.get(donation.eventId) ?? null,
  }));
}

export default function MyDonationsScreen() {
  const theme = useTheme();
  const read = useDatingRead(useCallback(async () => load(), []));
  const caption = { ...theme.type.caption, color: theme.colors.foregroundMuted };
  const body = { ...theme.type.bodySm, color: theme.colors.foreground };

  return (
    <Screen insetBottom testID="my-donations-screen">
      <ScreenHeader title="My donations" />
      {read.value === undefined ? (
        read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )
      ) : (
        <ScrollView contentContainerStyle={{ padding: theme.space[4], gap: theme.space[3] }}>
          {isRefused(read.value) ? (
            <Text style={caption} testID="my-donations-refused">
              {read.value.message}
            </Text>
          ) : read.value === null || read.value.length === 0 ? (
            <Text style={caption} testID="my-donations-empty">
              You haven’t given to a campaign yet.
            </Text>
          ) : (
            read.value.map(({ donation, event }) => {
              const money = (minor: number): string => formatMoney(minor, donation.currency);
              return (
                <Pressable
                  key={donation.id}
                  accessibilityRole={event === null ? undefined : 'link'}
                  accessibilityLabel={
                    event === null ? undefined : `Open ${event.title ?? 'the event'}`
                  }
                  disabled={event === null}
                  onPress={() => {
                    if (event !== null) router.push(`/events/${encodeURIComponent(event.id)}`);
                  }}
                  testID="my-donation-row"
                >
                  <Card variant="glass">
                    <View style={{ gap: theme.space[1] }}>
                      <View
                        style={{ flexDirection: 'row', alignItems: 'center', gap: theme.space[2] }}
                      >
                        <Text
                          style={{ ...theme.type.body, color: theme.colors.foreground, flex: 1 }}
                        >
                          {event === null
                            ? 'An event you can no longer see'
                            : (event.title ?? 'Untitled event')}
                        </Text>
                        <Badge size="sm">{DONATION_STATUS_LABELS[donation.status]}</Badge>
                      </View>
                      <Text style={body}>
                        {`${money(donation.amountMinor)} gift · ${money(donation.totalMinor)} charged`}
                      </Text>
                      {donation.refundedMinor === 0 ? null : (
                        <Text style={body}>{`${money(donation.refundedMinor)} refunded`}</Text>
                      )}
                      <Text style={caption}>
                        {new Date(donation.paidAt ?? donation.createdAt).toLocaleDateString()}
                        {donation.anonymous ? ' · Given anonymously' : ''}
                      </Text>
                    </View>
                  </Card>
                </Pressable>
              );
            })
          )}
        </ScrollView>
      )}
    </Screen>
  );
}
