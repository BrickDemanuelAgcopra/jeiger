/**
 * `jeiger://biz/:slug/reserve` — reserve a table (P94e · TASK-094e · `RST-1`,
 * feature map §22 row 1 "Consumer"; the web's `/biz/:slug/reserve`).
 *
 * Three steps over the routes the web serves: party and day → a time, which
 * **holds** the table (`POST /restaurants/:id/reservations`) → details, which
 * book it (`POST /me/reservations/:id/confirm`). The hold's id goes into the
 * screen's own parameters (`?hold=`), so a phone that is backgrounded while
 * somebody finds their card comes back to the form for the table it holds,
 * not to a list of times while the hold runs on.
 *
 * What the screen offers is the contracts' and the API's, never its own: the
 * days are `reservationDates` in the **venue's** zone, the times are the
 * availability the engine answered, grouped by `groupSlotsByPeriod`, and the
 * card step appears when `cardRequiredFor` — the rule the API asks — says so.
 * Every refusal is the API's, under its lock: `slot_refused` re-reads the day
 * (the honest next step is "here is what is free now"), `hold_expired` starts
 * over at the same day and party.
 *
 * The card is **named, never entered**: the guest picks one of their own saved
 * cards by JEIGER's id. Adding one is the web's (the card step stays in the
 * browser — q474, q688), and a hold is nothing charged (q537).
 */

import { useCallback, useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Link, router, useLocalSearchParams, type Href } from 'expo-router';
import {
  cardRequiredFor,
  groupSlotsByPeriod,
  reservationDates,
  reservationPath,
  type PaymentMethod,
  type Reservation,
  type ReservationAvailability,
  type ReservationOptions,
} from '@jeiger/contracts';
import { Button, Checkbox, GlassSurface, Input, Radio, useTheme } from '@jeiger/ui-native';

import { Chip, PartyStepper } from '@/components/restaurant/parts';
import { ErrorState, Loading, Screen, ScreenHeader } from '@/components/Screen';
import { describeError, fieldErrorsOf } from '@/lib/api/describe';
import { business } from '@/lib/api/discovery';
import { isRefused, refusalOf, type Read } from '@/lib/api/refusal';
import {
  availability,
  confirmReservation,
  holdTable,
  myReservation,
  reservationOptions,
  savedCards,
} from '@/lib/api/restaurant';
import { useDatingRead } from '@/lib/dating/use-dating-read';
import {
  SLOT_PERIOD_LABEL,
  bookingWhenLabel,
  dayLabel,
  minutesUntil,
  peopleLabel,
  policySentence,
  slotTimeLabel,
} from '@/lib/reservation-copy';
import {
  joinWaitlistPath,
  readHoldParam,
  readLinkCodeParam,
  reservePath,
} from '@/lib/restaurant-routes';

export default function ReserveScreen() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ slug: string; hold?: string; link?: string }>();
  const slug = params.slug;
  const holdId = readHoldParam(params.hold);
  const linkCode = readLinkCodeParam(params.link);

  const load = useCallback(async () => {
    const listing = await business(slug);
    return { slug: listing.slug, options: await reservationOptions(listing.id) };
  }, [slug]);
  const read = useDatingRead(load);
  const caption = { ...theme.type.bodySm, color: theme.colors.foregroundMuted };

  if (read.value === undefined) {
    return (
      <Screen testID="reserve-screen">
        <ScreenHeader title="Reserve a table" />
        {read.error === null ? (
          <Loading />
        ) : (
          <ErrorState message={read.error} onRetry={() => void read.reload()} />
        )}
      </Screen>
    );
  }

  const { options } = read.value;

  if (options === null || isRefused(options)) {
    // A listing that takes no bookings through JEIGER, or a deployment with
    // the restaurant capability switched off. Neither is an error.
    return (
      <Screen testID="reserve-screen">
        <ScreenHeader title="Reserve a table" />
        <Text style={{ ...caption, padding: theme.space[4] }} testID="reserve-unavailable">
          {isRefused(options)
            ? options.message
            : 'This place does not take bookings through JEIGER.'}
        </Text>
      </Screen>
    );
  }

  return (
    <Screen testID="reserve-screen">
      <ScreenHeader title={`Reserve at ${options.businessName}`} />
      <ScrollView
        contentContainerStyle={{ padding: theme.space[4], gap: theme.space[4] }}
        keyboardShouldPersistTaps="handled"
      >
        {!options.accepting ? (
          <View style={{ gap: theme.space[2] }}>
            <Text style={theme.type.body} testID="reserve-not-accepting">
              This restaurant is not taking bookings at the moment.
            </Text>
            {options.waitlistOpen ? (
              <Link href={joinWaitlistPath(read.value.slug)} asChild>
                <Button variant="secondary" testID="reserve-to-waitlist">
                  Join the waitlist instead
                </Button>
              </Link>
            ) : null}
          </View>
        ) : holdId === undefined ? (
          <PickStep options={options} slug={read.value.slug} linkCode={linkCode} />
        ) : (
          <ConfirmStep
            holdId={holdId}
            timezone={options.timezone}
            onStartOver={() => router.replace(reservePath(read.value?.slug ?? slug, linkCode))}
          />
        )}
        <Text style={caption} testID="reserve-policy">
          {policySentence(options.policy)}
        </Text>
      </ScrollView>
    </Screen>
  );
}

/* ------------------------------------------------ steps 1 and 2: when, and what time */

/** An answer tagged with the question it answers, so a stale day is never drawn (P88g). */
interface Tagged<T> {
  readonly key: string;
  readonly value: T;
}

function PickStep({
  options,
  slug,
  linkCode,
}: {
  readonly options: ReservationOptions;
  readonly slug: string;
  readonly linkCode: string | undefined;
}): React.JSX.Element {
  const theme = useTheme();
  const zone = options.timezone ?? 'UTC';
  const [dates] = useState(() => reservationDates(zone, new Date(), options.maxDaysAhead));
  const [date, setDate] = useState(dates[0] ?? '');
  // The web's default: the smallest party the restaurant takes.
  const [partySize, setPartySize] = useState(options.minParty);
  const [areaId, setAreaId] = useState<string | null>(null);
  const [guarantee, setGuarantee] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [slots, setSlots] = useState<Tagged<Read<ReservationAvailability> | string> | null>(null);
  const [holding, setHolding] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const key = `${date}|${String(partySize)}|${String(generation)}`;
  useEffect(() => {
    let live = true;
    void (async () => {
      let value: Read<ReservationAvailability> | string;
      try {
        value = await availability(options.businessId, date, partySize);
      } catch (caught) {
        value = describeError(caught);
      }
      if (live) setSlots({ key, value });
    })();
    return () => {
      live = false;
    };
  }, [options.businessId, date, partySize, key]);

  const current = slots?.key === key ? slots.value : undefined;
  const areaNames = new Map(options.areas.map((area) => [area.id, area.name]));

  const hold = async (startsAt: string, areaIds: readonly string[]): Promise<void> => {
    setHolding(startsAt);
    setProblem(null);
    const fits = areaId !== null && areaIds.includes(areaId);
    try {
      const held = await holdTable(options.businessId, {
        startsAt,
        partySize,
        areaId: fits ? areaId : null,
        guaranteeArea: fits && guarantee,
        linkCode: linkCode ?? null,
      });
      router.setParams({ hold: held.id });
    } catch (caught) {
      const refusal = refusalOf(caught, 'That time could not be held.');
      setProblem(refusal.message);
      // Taken in the seconds between: show what is free now.
      if (refusal.code === 'slot_refused') setGeneration((value) => value + 1);
    } finally {
      setHolding(null);
    }
  };

  const offered =
    current === undefined || typeof current === 'string' || current === null || isRefused(current)
      ? []
      : current.slots;
  const offeredAreas = [...new Set(offered.flatMap((slot) => slot.areaIds))].filter((id) =>
    areaNames.has(id),
  );

  return (
    <View style={{ gap: theme.space[4] }}>
      <PartyStepper
        value={partySize}
        min={options.minParty}
        max={options.maxParty}
        onChange={setPartySize}
        testID="reserve-party"
      />

      <View style={{ gap: theme.space[1] }}>
        <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>Day</Text>
        <ScrollView horizontal contentContainerStyle={{ gap: theme.space[2] }}>
          {dates.map((day, index) => (
            <Chip
              key={day}
              label={dayLabel(day)}
              selected={day === date}
              onPress={() => setDate(day)}
              testID={`reserve-date-${String(index)}`}
            />
          ))}
        </ScrollView>
      </View>

      {offeredAreas.length === 0 ? null : (
        <View style={{ gap: theme.space[2] }}>
          <Text style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}>
            Where you would like to sit
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
            <Chip
              label="Anywhere"
              selected={areaId === null}
              onPress={() => {
                setAreaId(null);
                setGuarantee(false);
              }}
              testID="reserve-area-any"
            />
            {offeredAreas.map((id) => (
              <Chip
                key={id}
                label={areaNames.get(id) ?? id}
                selected={areaId === id}
                onPress={() => setAreaId(id)}
                testID={`reserve-area-${id}`}
              />
            ))}
          </View>
          {areaId === null ? null : (
            <Checkbox
              checked={guarantee}
              onChange={setGuarantee}
              label="I need this area"
              description="If it cannot be given you, the booking is refused rather than moved somewhere else."
              testID="reserve-guarantee"
            />
          )}
        </View>
      )}

      {current === undefined ? (
        <Loading />
      ) : typeof current === 'string' ? (
        <Text style={{ color: theme.colors.danger }}>{current}</Text>
      ) : current === null || isRefused(current) || current.slots.length === 0 ? (
        <Text style={theme.type.bodySm} testID="no-slots">
          {current !== null && isRefused(current)
            ? current.message
            : 'Nothing free that day. Try another day, or join the waitlist.'}
        </Text>
      ) : (
        groupSlotsByPeriod(
          current.slots.map((slot) => ({
            startsAt: new Date(slot.startsAt),
            areaIds: slot.areaIds,
          })),
          current.timezone,
        ).map((group) => (
          <View key={group.period} style={{ gap: theme.space[2] }}>
            <Text style={{ ...theme.type.label, color: theme.colors.foregroundMuted }}>
              {SLOT_PERIOD_LABEL[group.period]}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: theme.space[2] }}>
              {group.slots.map((slot) => {
                const iso = slot.startsAt.toISOString();
                const label = slotTimeLabel(iso, current.timezone);
                return (
                  <Chip
                    key={iso}
                    label={holding === iso ? 'Holding…' : label}
                    onPress={() => {
                      if (holding === null) void hold(iso, slot.areaIds);
                    }}
                    accessibilityLabel={`Hold a table at ${label}`}
                    testID="reserve-slot"
                  />
                );
              })}
            </View>
          </View>
        ))
      )}

      {problem === null ? null : (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: theme.colors.danger }}
          testID="reserve-problem"
        >
          {problem}
        </Text>
      )}

      <Link href={joinWaitlistPath(slug)} asChild>
        <Button variant="ghost" size="sm" testID="reserve-to-waitlist-link">
          Or join the waitlist
        </Button>
      </Link>
    </View>
  );
}

/* ------------------------------------------------------------- step 3: the details */

interface Held {
  readonly hold: Read<Reservation>;
  readonly cards: readonly PaymentMethod[];
  readonly cardNeeded: boolean;
}

function ConfirmStep({
  holdId,
  timezone,
  onStartOver,
}: {
  readonly holdId: string;
  readonly timezone: string | null;
  readonly onStartOver: () => void;
}): React.JSX.Element {
  const theme = useTheme();
  const load = useCallback(async (): Promise<Held> => {
    const hold = await myReservation(holdId);
    // The restaurant's own policy, asked with the rule the API asks.
    const cardNeeded =
      hold !== null && !isRefused(hold) && cardRequiredFor(hold.policy, hold.partySize);
    const cards = cardNeeded ? await savedCards() : null;
    return {
      hold,
      cardNeeded,
      cards: cards === null || isRefused(cards) ? [] : cards,
    };
  }, [holdId]);
  const read = useDatingRead(load);

  if (read.value === undefined) {
    return read.error === null ? (
      <Loading />
    ) : (
      <ErrorState message={read.error} onRetry={() => void read.reload()} />
    );
  }

  const { hold } = read.value;
  if (hold === null || isRefused(hold) || hold.status !== 'held') {
    return (
      <View style={{ gap: theme.space[2] }}>
        <Text style={theme.type.body} testID="hold-lost">
          That table is no longer held — a hold lasts a few minutes, and this one has run out or has
          already been used.
        </Text>
        <Button variant="secondary" onPress={onStartOver} testID="reserve-start-over">
          Pick another time
        </Button>
      </View>
    );
  }

  return (
    <ConfirmForm
      hold={hold}
      timezone={timezone}
      cardNeeded={read.value.cardNeeded}
      cards={read.value.cards}
      onStartOver={onStartOver}
    />
  );
}

function ConfirmForm({
  hold,
  timezone,
  cardNeeded,
  cards,
  onStartOver,
}: {
  readonly hold: Reservation;
  readonly timezone: string | null;
  readonly cardNeeded: boolean;
  readonly cards: readonly PaymentMethod[];
  readonly onStartOver: () => void;
}): React.JSX.Element {
  const theme = useTheme();
  const [guestName, setGuestName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [requests, setRequests] = useState('');
  const [cardId, setCardId] = useState<string | undefined>(cards[0]?.id);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ code: string; message: string } | null>(null);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});

  const expires = hold.holdExpiresAt;
  const [left, setLeft] = useState(() =>
    expires === null ? null : minutesUntil(expires, new Date()),
  );
  useEffect(() => {
    if (expires === null) return undefined;
    const tick = setInterval(() => setLeft(minutesUntil(expires, new Date())), 15_000);
    return () => clearInterval(tick);
  }, [expires]);

  const confirm = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    setErrors({});
    try {
      const booked = await confirmReservation(hold.id, {
        guestName: guestName.trim(),
        phone: phone.trim(),
        email: email.trim().length === 0 ? null : email.trim(),
        specialRequests: requests.trim().length === 0 ? null : requests.trim(),
        paymentMethodId: cardNeeded ? (cardId ?? null) : null,
      });
      router.replace(`${reservationPath(booked.id)}?booked=1` as Href);
    } catch (caught) {
      // Every field the person typed stays: a phone form has nothing to reset it.
      const refusal = refusalOf(caught, 'That booking could not be confirmed.');
      setProblem({ code: refusal.code, message: refusal.message });
      setErrors(fieldErrorsOf(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: theme.space[3] }} testID="confirm-form">
      <Text style={theme.type.body} testID="hold-summary">
        {`Holding a table for ${peopleLabel(hold.partySize)} on ${bookingWhenLabel(hold.startsAt, timezone)}.`}
      </Text>
      {left === null ? null : (
        // Not a live region: a countdown announced on every change would talk over the form.
        <Text
          style={{ ...theme.type.caption, color: theme.colors.foregroundMuted }}
          testID="hold-countdown"
        >
          {left === 0
            ? 'This hold has run out.'
            : `This table is held for another ${String(left)} min.`}
        </Text>
      )}

      <Input
        label="Your name"
        value={guestName}
        onChangeText={setGuestName}
        autoComplete="name"
        {...(errors['guestName'] === undefined ? {} : { error: errors['guestName'] })}
        testID="confirm-name"
      />
      <Input
        label="Mobile number"
        hint="The restaurant texts you a reminder and can reach you on the day. Start with + and your country code."
        value={phone}
        onChangeText={setPhone}
        keyboardType="phone-pad"
        autoComplete="tel"
        mono
        {...(errors['phone'] === undefined ? {} : { error: errors['phone'] })}
        testID="confirm-phone"
      />
      <Input
        label="Email"
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        autoCapitalize="none"
        autoComplete="email"
        {...(errors['email'] === undefined ? {} : { error: errors['email'] })}
        testID="confirm-email"
      />
      <Input
        label="Anything the restaurant should know"
        value={requests}
        onChangeText={setRequests}
        {...(errors['specialRequests'] === undefined ? {} : { error: errors['specialRequests'] })}
        testID="confirm-requests"
      />

      {!cardNeeded ? null : (
        <GlassSurface testID="confirm-card">
          <View style={{ gap: theme.space[2] }}>
            <Text style={theme.type.label}>Card</Text>
            <Text style={{ ...theme.type.bodySm, color: theme.colors.foregroundMuted }}>
              This restaurant asks for a card against a booking this size. Nothing is charged.
            </Text>
            {cards.length === 0 ? (
              <Text style={theme.type.bodySm} testID="confirm-no-card">
                You have no saved card. Add one on jeiger.com under Settings, then come back — this
                table stays held until the countdown above runs out.
              </Text>
            ) : (
              <Radio
                label="Card"
                value={cardId}
                onChange={setCardId}
                options={cards.map((card) => ({
                  value: card.id,
                  // The only detail PCI permits and a person needs to recognise their own card.
                  label: `${card.brand ?? card.kind} ···· ${card.last4 ?? '????'}`,
                }))}
                testID="confirm-card-choice"
              />
            )}
          </View>
        </GlassSurface>
      )}

      {problem === null ? null : (
        <View style={{ gap: theme.space[2] }}>
          <Text
            accessibilityLiveRegion="polite"
            style={{ color: theme.colors.danger }}
            testID="confirm-problem"
          >
            {problem.message}
          </Text>
          {problem.code === 'hold_expired' ? (
            <Button variant="secondary" size="sm" onPress={onStartOver} testID="reserve-start-over">
              Pick another time
            </Button>
          ) : null}
        </View>
      )}

      <Button loading={busy} onPress={() => void confirm()} testID="confirm-submit">
        Confirm the booking
      </Button>
    </View>
  );
}
