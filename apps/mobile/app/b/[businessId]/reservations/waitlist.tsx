/**
 * The line at the door — `/b/:businessId/reservations/waitlist` (TASK-311 ·
 * `RST-1`, `BIZ-14`), and what a waitlist alert opens.
 *
 * The order is the API's and is not re-sorted. "A table is free" lets the API
 * choose the first party the table seats; a row's own "Tell them" is for when
 * the order is not what should happen.
 */

import { useCallback, useState } from 'react';
import { RefreshControl, ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import {
  WaitlistNotifyNextSchema,
  dashboardPath,
  eventZone,
  isActiveWaitlistStatus,
  waitlistHostActionsFor,
  type BusinessWaitlistParty,
  type WaitlistHostActionName,
} from '@jeiger/contracts';
import { Button, GlassSurface, Input, useTheme } from '@jeiger/ui-native';

import { BusinessFrame } from '@/components/business/BusinessFrame';
import { HostActions } from '@/components/business/HostActions';
import { LinkRow } from '@/components/business/LinkRow';
import { BookTabs, BookingCard, CallButton, Line, Notice } from '@/components/business/parts';
import { EmptyState, ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import {
  actOnParty,
  notifyNextParty,
  venueFacts,
  waitlistParties,
} from '@/lib/api/business-bookings';
import { refusalOf } from '@/lib/api/refusal';
import { LINE_STATUS, WAITLIST_ACTION, requestLabel } from '@/lib/business/booking-copy';
import { useRead } from '@/lib/business/use-read';
import { dashboardUrl, openOnSite } from '@/lib/for-business';
import { peopleLabel, slotTimeLabel } from '@/lib/reservation-copy';

export default function BusinessWaitlistScreen() {
  const { businessId } = useLocalSearchParams<{ businessId: string }>();
  return (
    <BusinessFrame
      businessId={businessId}
      path={dashboardPath(businessId, 'reservations', 'waitlist')}
      title="Waitlist"
      permission="permission.reservation.manage"
    >
      {(business) => <Queue key={business.id} businessId={business.id} name={business.name} />}
    </BusinessFrame>
  );
}

type Acting =
  | { readonly kind: 'next' }
  | { readonly kind: 'party'; readonly id: string; readonly name: WaitlistHostActionName };

function Queue({ businessId, name }: { readonly businessId: string; readonly name: string }) {
  const theme = useTheme();
  const [seats, setSeats] = useState('');
  const [seatsError, setSeatsError] = useState<string | undefined>(undefined);
  const [acting, setActing] = useState<Acting | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const read = useCallback(async () => {
    const [facts, parties] = await Promise.all([
      venueFacts(businessId),
      waitlistParties(businessId),
    ]);
    return { zone: eventZone(facts.timezone), parties };
  }, [businessId]);
  const { state, reload } = useRead(read);

  const send = async (what: Acting, write: () => Promise<string | null>): Promise<void> => {
    setActing(what);
    setProblem(null);
    setDone(null);
    try {
      setDone(await write());
    } catch (caught) {
      setProblem(refusalOf(caught, 'That could not be saved.').message);
    }
    // After a refusal too: every act moves everybody's place.
    await reload();
    setActing(null);
  };

  const notifyNext = (): void => {
    const typed = seats.trim();
    const parsed = WaitlistNotifyNextSchema.safeParse({
      tableSize: typed === '' ? null : Number(typed),
    });
    if (!parsed.success) {
      setSeatsError('A whole number from 1 to 100, or nothing.');
      return;
    }
    void send({ kind: 'next' }, async () => {
      const party = await notifyNextParty(businessId, parsed.data.tableSize);
      setSeats('');
      return `${party.guestName ?? 'The next party'} has been told the table is ready.`;
    });
  };

  const row = (party: BusinessWaitlistParty, zone: string) => (
    <Party
      key={party.id}
      party={party}
      zone={zone}
      busy={acting?.kind === 'party' && acting.id === party.id ? acting.name : null}
      disabled={acting !== null}
      onAct={(action) =>
        void send({ kind: 'party', id: party.id, name: action }, async () => {
          await actOnParty(businessId, party.id, action);
          return null;
        })
      }
    />
  );

  const active =
    state.kind === 'ready'
      ? state.value.parties.filter((party) => isActiveWaitlistStatus(party.status))
      : [];
  const gone =
    state.kind === 'ready'
      ? state.value.parties.filter((party) => !isActiveWaitlistStatus(party.status))
      : [];

  return (
    <Screen insetBottom testID="business-waitlist">
      <ScreenHeader title="Waitlist" subtitle={name} />
      <BookTabs businessId={businessId} active="waitlist" />

      {state.kind === 'loading' ? (
        <Loading />
      ) : state.kind === 'failed' ? (
        <ErrorState message={state.message} onRetry={() => void reload()} />
      ) : (
        <ScrollView
          contentContainerStyle={{ padding: theme.space[3], gap: theme.space[3] }}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void reload().finally(() => setRefreshing(false));
              }}
            />
          }
        >
          <Notice message={problem ?? state.stale} testID="waitlist-problem" />
          <Notice message={done} tone="success" testID="waitlist-done" />

          {active.some((party) => party.status === 'waiting') ? (
            <GlassSurface padding={theme.space[4]}>
              <View style={{ gap: theme.space[3] }}>
                <Input
                  label="Table seats"
                  hint="Optional. Skips parties the table would not fit."
                  {...(seatsError === undefined ? {} : { error: seatsError })}
                  value={seats}
                  onChangeText={(text) => {
                    setSeats(text);
                    setSeatsError(undefined);
                  }}
                  keyboardType="number-pad"
                  maxLength={3}
                  testID="notify-next-size"
                />
                <Button
                  loading={acting?.kind === 'next'}
                  disabled={acting !== null}
                  onPress={notifyNext}
                  testID="notify-next"
                >
                  A table is free
                </Button>
              </View>
            </GlassSurface>
          ) : null}

          <Heading text={`In line (${String(active.length)})`} />
          {active.length === 0 ? (
            <EmptyState icon="users" title="Nobody is waiting" testID="waitlist-empty" />
          ) : (
            active.map((party) => row(party, state.value.zone))
          )}

          {gone.length === 0 ? null : (
            <>
              <Heading text="Seated or left" />
              {gone.map((party) => row(party, state.value.zone))}
            </>
          )}

          <LinkRow
            icon="plus"
            label="Add a walk-in"
            external
            onPress={() =>
              void openOnSite(dashboardUrl(dashboardPath(businessId, 'reservations', 'waitlist')))
            }
            testID="waitlist-dashboard"
          />
        </ScrollView>
      )}
    </Screen>
  );
}

function Party({
  party,
  zone,
  busy,
  disabled,
  onAct,
}: {
  readonly party: BusinessWaitlistParty;
  readonly zone: string;
  readonly busy: WaitlistHostActionName | null;
  readonly disabled: boolean;
  readonly onAct: (action: WaitlistHostActionName) => void;
}) {
  const guest = party.guestName ?? 'No name given';
  const active = isActiveWaitlistStatus(party.status);
  return (
    <BookingCard
      title={`${guest} · ${peopleLabel(party.partySize)}`}
      status={LINE_STATUS[party.status]}
      testID={`party-${party.id}`}
    >
      <Line
        muted
        parts={[
          party.position === null ? null : `Number ${String(party.position)} in line`,
          `Joined ${slotTimeLabel(party.joinedAt, zone)}`,
          party.quotedWaitMinutes === null ? null : `Quoted ${String(party.quotedWaitMinutes)} min`,
        ]}
      />
      {party.status === 'notified' && party.claimDeadline !== null ? (
        <Line parts={[`Told. They have until ${slotTimeLabel(party.claimDeadline, zone)}.`]} />
      ) : null}
      {party.note === null ? null : <Line parts={[party.note]} />}
      {party.requests.length === 0 ? null : (
        <Line parts={[`Asked for: ${party.requests.map(requestLabel).join(', ')}`]} />
      )}
      {!active ? null : party.guestPhone === null ? (
        <Line muted parts={['No phone. Call them over.']} />
      ) : (
        <CallButton phone={party.guestPhone} name={guest} testID={`party-${party.id}-call`} />
      )}
      <HostActions
        offered={waitlistHostActionsFor(party.status)}
        actions={WAITLIST_ACTION}
        about={guest}
        busy={busy}
        disabled={disabled}
        onAct={onAct}
        testID={`party-${party.id}`}
      />
    </BookingCard>
  );
}

function Heading({ text }: { readonly text: string }) {
  const theme = useTheme();
  return (
    <Text
      accessibilityRole="header"
      style={{ ...theme.type.title, color: theme.colors.foreground }}
    >
      {text}
    </Text>
  );
}
