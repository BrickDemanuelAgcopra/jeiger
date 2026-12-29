'use client';

/**
 * Instant booking on the Create Event form — TASK-241c (`EVT-22`, PRD §12
 * q1348, ADR-180 §3–4).
 *
 * Where the venue offers the event's venue type for instant booking, the
 * organizer can hold its free courts for the event's slot (`venue.hold_minutes`)
 * and Send confirms them with no answer from the venue. Where it cannot — the
 * notice is too short, the venue does not offer it, the courts are taken — the
 * panel says why, and the venue is asked as before when the event is sent.
 *
 * TASK-243c (`RST-7`): a golf course is held by **places** at the event's tee
 * time, never by course — "Book N places", or "Reserve the whole tee time" only
 * where the course sells one, with the pairing said beside it. A start between
 * tee times lists the day's tee times to move to.
 *
 * TASK-243d (`RST-6`, `RST-7`): where the venue sells extras (carts, shoes,
 * rental clubs), the hold takes how many of each the organizer writes, while
 * stock lasts over the slot; they are paid with the courts or places.
 *
 * The countdown paints first from the server's `now` (identical hydration) and
 * is not a live region; a lapsed hold reads as none on the next load.
 */

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Button, buttonVariants, Checkbox, cn, formatMoney, Input, Select } from '@jeiger/ui';
import type {
  VenueExtraHoldOptions,
  VenueHoldOptions,
  VenueHoldRefusal,
  VenueTeeHoldOptions,
} from '@jeiger/contracts';

import { holdEventVenue, releaseEventVenueHold } from '@/actions/event.actions';
import { EventFields } from '@/components/events/event-fields';
import { OutboundLink } from '@/components/business/outbound-link';
import { EventFormError } from '@/components/events/event-form-error';
import { VenueSlotPrice } from '@/components/events/venue-slot-price';
import { useKeptForm } from '@/components/forms/kept-form';

export interface VenueHoldPanelProps {
  readonly csrf: string;
  /** TASK-339: the venue's listing, so a tap on its own booking site is counted there. */
  readonly venueBusinessId?: string | undefined;
  readonly eventId: string;
  readonly options: VenueHoldOptions;
  /** The event's zone, for the tee times (TASK-243c). */
  readonly timezone?: string;
  /** The server's clock when the page was drawn. */
  readonly now: string;
  readonly locked: boolean;
  /** TASK-284: the courts the Game form's calendar picked, ticked to start with. */
  readonly picked?: readonly string[];
}

/** Whole minutes and seconds left, never negative. */
export function remainingOf(expiresAt: string, now: number): { minutes: number; seconds: number } {
  const left = Math.max(0, Math.floor((Date.parse(expiresAt) - now) / 1000));
  return { minutes: Math.floor(left / 60), seconds: left % 60 };
}

/** A tee time as the event's wall clock reads it. */
export function teeClock(at: string, locale: string, timezone: string | undefined): string {
  return new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    ...(timezone === undefined ? {} : { timeZone: timezone }),
  }).format(new Date(at));
}

export function VenueHoldPanel(props: VenueHoldPanelProps): React.JSX.Element | null {
  const { csrf, eventId, options, now, locked, timezone, picked = [] } = props;
  const t = useTranslations('events.venueHold');
  const locale = useLocale();
  const router = useRouter();
  const hold = useKeptForm(holdEventVenue);
  const release = useKeptForm(releaseEventVenueHold);
  const [clock, setClock] = useState(() => Date.parse(now));

  useEffect(() => {
    if (hold.result?.ok === true || release.result?.ok === true) router.refresh();
  }, [hold.result, release.result, router]);

  useEffect(() => {
    if (options.hold === null) return undefined;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [options.hold]);

  if (options.refusal === 'off' || options.refusal === 'no_venue') return null;

  const refusedBy = refusalCode(hold.result);
  // TASK-286/287: rules not agreed and a code that does not apply are fixed on the form.
  const inline = refusedBy === 'rules' || refusedBy === 'promo' ? refusedBy : null;
  const reason: VenueHoldRefusal | null =
    (inline === null ? refusedBy : null) ?? (options.available ? null : options.refusal);
  const promoRefusal =
    hold.result !== undefined && !hold.result.ok
      ? (hold.result.details?.['promoRefusal'] ?? null)
      : null;
  const live = options.hold !== null && Date.parse(options.hold.expiresAt) > clock;
  const labelOf = new Map(options.freeUnits.map((unit) => [unit.id, unit.label]));
  const tee = options.tee;
  const timeOf = (at: string): string => teeClock(at, locale, timezone);

  return (
    <section
      aria-labelledby={`${eventId}-venue-hold`}
      className="flex flex-col gap-3 border-t border-border pt-4"
      data-testid="venue-hold"
    >
      <h3 id={`${eventId}-venue-hold`} className="type-label">
        {t('heading')}
      </h3>

      {live && options.hold !== null ? (
        <form
          action={release.formProps.action}
          onSubmit={release.formProps.onSubmit}
          className="flex flex-col gap-2"
        >
          <EventFields csrf={csrf} eventId={eventId} />
          <p className="text-sm" data-testid="venue-hold-held">
            {t('held', {
              units:
                tee?.held == null
                  ? options.hold.unitIds.map((id) => labelOf.get(id) ?? t('aUnit')).join(', ')
                  : t('tee.heldPlaces', {
                      count: tee.held.places,
                      time: tee.teeTime === null ? '' : timeOf(tee.teeTime),
                      whole: tee.held.exclusive ? 'yes' : 'no',
                    }),
              minutes: remainingOf(options.hold.expiresAt, clock).minutes,
              seconds: String(remainingOf(options.hold.expiresAt, clock).seconds).padStart(2, '0'),
            })}
          </p>
          {options.reference === undefined ? null : (
            <p className="text-sm" data-testid="venue-hold-reference">
              {t('reference', { reference: options.reference })}
            </p>
          )}
          {options.promo === undefined ? null : (
            <p className="text-sm" data-testid="venue-hold-promo">
              {t('promo.held', { code: options.promo.code })}
            </p>
          )}
          {tee?.held == null ? null : <TeeHeldRoute held={tee.held} timeOf={timeOf} />}
          {options.price === undefined ? null : (
            <VenueSlotPrice price={options.price} timezone={timezone} />
          )}
          {options.extras === undefined || options.extras.held.length === 0 ? null : (
            <p className="text-sm" data-testid="venue-hold-extras-held">
              {t('extras.held', {
                list: options.extras.held
                  .map((ask) => {
                    const extra = options.extras?.offered.find((one) => one.id === ask.extraId);
                    return `${String(ask.quantity)} × ${extra?.name ?? t('extras.anExtra')}`;
                  })
                  .join(', '),
              })}
            </p>
          )}
          <p className="text-sm text-foreground-muted">{t('heldHint')}</p>
          <EventFormError result={release.result} />
          {locked ? null : (
            <Button type="submit" variant="ghost" loading={release.pending} className="self-start">
              {t('release')}
            </Button>
          )}
        </form>
      ) : reason !== null ? (
        <>
          <p className="text-sm text-foreground-muted" data-testid="venue-hold-refusal">
            {t(`refusals.${reason}`)}
          </p>
          {reason === 'external' && options.externalBookingUrl !== undefined ? (
            // TASK-243g: the venue books this on its own site; nothing is held or charged here.
            props.venueBusinessId === undefined ? (
              <a
                href={options.externalBookingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className={cn(buttonVariants({ variant: 'secondary' }), 'self-start')}
                data-testid="venue-hold-external"
              >
                {t('external')}
              </a>
            ) : (
              // TASK-339: counted when followed — which venue and when, never who.
              <OutboundLink
                href={options.externalBookingUrl}
                csrf={csrf}
                businessId={props.venueBusinessId}
                kind="venue_booking"
                className={cn(buttonVariants({ variant: 'secondary' }), 'self-start')}
                data-testid="venue-hold-external"
              >
                {t('external')}
              </OutboundLink>
            )
          ) : null}
          {tee === undefined || tee.teeTimes.length === 0 ? null : (
            <TeeTimesOfDay tee={tee} timeOf={timeOf} />
          )}
        </>
      ) : tee !== undefined ? (
        <form
          action={hold.formProps.action}
          onSubmit={hold.formProps.onSubmit}
          className="flex flex-col gap-3"
          data-testid="venue-hold-tee"
        >
          <EventFields csrf={csrf} eventId={eventId} />
          <TeeHoldFields
            tee={tee}
            asked={options.unitsRequested}
            holdMinutes={options.holdMinutes}
            timeOf={timeOf}
            locked={locked}
          />
          {options.extras === undefined ? null : (
            <ExtrasFields extras={options.extras} locked={locked} />
          )}
          <EventFormError result={hold.result} />
          {locked ? null : (
            <Button type="submit" loading={hold.pending} className="self-start">
              {t('tee.hold')}
            </Button>
          )}
        </form>
      ) : (
        <form
          action={hold.formProps.action}
          onSubmit={hold.formProps.onSubmit}
          className="flex flex-col gap-3"
        >
          <EventFields csrf={csrf} eventId={eventId} />
          <p className="text-sm text-foreground-muted">
            {t('available', { count: options.unitsRequested, minutes: options.holdMinutes })}
          </p>
          {options.price === undefined ? null : (
            <VenueSlotPrice price={options.price} timezone={timezone} />
          )}
          <fieldset className="flex flex-wrap gap-3" disabled={locked}>
            <legend className="sr-only">{t('choose', { count: options.unitsRequested })}</legend>
            {options.freeUnits.map((unit) => (
              <Checkbox
                key={unit.id}
                name="unitId"
                value={unit.id}
                label={unit.label}
                defaultChecked={picked.includes(unit.id)}
              />
            ))}
          </fieldset>
          <p className="text-xs text-foreground-muted">
            {picked.length > 0 &&
            picked.every((id) => options.freeUnits.some((unit) => unit.id === id))
              ? t('pickedHint')
              : t('chooseHint')}
          </p>
          {options.extras === undefined ? null : (
            <ExtrasFields extras={options.extras} locked={locked} />
          )}
          <DeskFields
            rules={options.rules ?? []}
            promoCodes={options.promoCodes === true}
            locked={locked}
            inline={inline}
            promoRefusal={promoRefusal}
          />
          {inline === null ? <EventFormError result={hold.result} /> : null}
          {locked ? null : (
            <Button type="submit" loading={hold.pending} className="self-start">
              {t('hold', { count: options.unitsRequested })}
            </Button>
          )}
        </form>
      )}
    </section>
  );
}

/** Places, the round and (where sold) the whole tee time, with who may join said beside them. */
function TeeHoldFields(props: {
  readonly tee: VenueTeeHoldOptions;
  readonly asked: number;
  readonly holdMinutes: number;
  readonly timeOf: (at: string) => string;
  readonly locked: boolean;
}): React.JSX.Element {
  const { tee, asked, holdMinutes, timeOf, locked } = props;
  const t = useTranslations('events.venueHold.tee');
  const locale = useLocale();
  const here = tee.teeTimes.find((time) => time.at === tee.teeTime);
  const priceOf = (minor: number | null): string =>
    minor === null || tee.currency === null
      ? t('noPrice')
      : formatMoney(minor, tee.currency, locale);

  return (
    <fieldset className="flex flex-col gap-3" disabled={locked}>
      <legend className="text-sm text-foreground-muted">
        {t('available', {
          time: tee.teeTime === null ? '' : timeOf(tee.teeTime),
          free: here?.free ?? 0,
          minutes: holdMinutes,
        })}
      </legend>
      <Input
        name="places"
        type="number"
        label={t('places')}
        min={tee.minPlayers}
        max={Math.min(tee.playersPerTeeTime, here?.free ?? tee.playersPerTeeTime)}
        defaultValue={asked}
        hint={t('placesHint', { min: tee.minPlayers, max: tee.playersPerTeeTime })}
      />
      {tee.products.length > 1 ? (
        <Select
          name="holes"
          label={t('round')}
          defaultValue={String(tee.products[0]?.holes ?? 18)}
          options={tee.products.map((product) => ({
            value: String(product.holes),
            label: t('roundOption', {
              holes: product.holes,
              price: priceOf(product.pricePerPlayerMinor),
            }),
          }))}
        />
      ) : (
        <p className="text-sm">
          {t('roundOne', {
            holes: tee.products[0]?.holes ?? 18,
            price: priceOf(tee.products[0]?.pricePerPlayerMinor ?? null),
          })}
        </p>
      )}
      {tee.pairing === 'exclusive_option' ? <Checkbox name="exclusive" label={t('whole')} /> : null}
      {tee.turnMin == null ? null : (
        <div className="flex flex-col gap-1" data-testid="venue-hold-route">
          <Checkbox
            name="backNine"
            label={t(tee.crossover === true ? 'tenthTee' : 'backNine', {
              free: here?.freeBack ?? 0,
            })}
          />
          <p className="text-xs text-foreground-muted">
            {t(tee.crossover === true ? 'turnCrossover' : 'turn', { minutes: tee.turnMin })}
          </p>
        </div>
      )}
      <p className="text-xs text-foreground-muted" data-testid="venue-hold-pairing">
        {t(`pairing.${tee.pairing}`, { size: tee.playersPerTeeTime })}
      </p>
    </fieldset>
  );
}

/** TASK-243j/k: where a held round starts, and the other nine's tee time an 18-hole round turns at. */
function TeeHeldRoute(props: {
  readonly held: NonNullable<VenueTeeHoldOptions['held']>;
  readonly timeOf: (at: string) => string;
}): React.JSX.Element | null {
  const { held, timeOf } = props;
  const t = useTranslations('events.venueHold.tee');
  if (held.nine === 'back') {
    return (
      <p className="text-xs text-foreground-muted" data-testid="venue-hold-held-route">
        {held.turnTime == null ? t('heldBack') : t('heldBackTurn', { time: timeOf(held.turnTime) })}
      </p>
    );
  }
  if (held.turnTime == null) return null;
  return (
    <p className="text-xs text-foreground-muted" data-testid="venue-hold-held-route">
      {t('heldTurn', { time: timeOf(held.turnTime) })}
    </p>
  );
}

/** How many of each extra to take with the hold; each box says its price and what is free. */
function ExtrasFields(props: {
  readonly extras: VenueExtraHoldOptions;
  readonly locked: boolean;
}): React.JSX.Element {
  const { extras, locked } = props;
  const t = useTranslations('events.venueHold.extras');
  const locale = useLocale();
  const priceOf = (minor: number): string =>
    extras.currency === null ? t('noPrice') : formatMoney(minor, extras.currency, locale);
  return (
    <fieldset className="flex flex-col gap-3" disabled={locked} data-testid="venue-hold-extras">
      <legend className="text-sm text-foreground-muted">{t('legend')}</legend>
      {extras.offered.map((extra) => (
        <Input
          key={extra.id}
          name={`extra.${extra.id}`}
          type="number"
          min={0}
          max={Math.min(99, extra.free === null ? 99 : extra.free * (extra.personsPerItem ?? 1))}
          defaultValue={0}
          label={t(extra.charge === 'per_person' ? 'labelPerPerson' : 'labelPerItem', {
            name: extra.name,
            price: priceOf(extra.priceMinor),
          })}
          hint={
            extra.free === null
              ? undefined
              : extra.charge === 'per_person'
                ? t('freePerPerson', { count: extra.free, persons: extra.personsPerItem ?? 1 })
                : t('free', { count: extra.free })
          }
        />
      ))}
    </fieldset>
  );
}

/** The day's tee times with the places free, for an organizer moving the start to one. */
function TeeTimesOfDay(props: {
  readonly tee: VenueTeeHoldOptions;
  readonly timeOf: (at: string) => string;
}): React.JSX.Element {
  const t = useTranslations('events.venueHold.tee');
  const open = props.tee.teeTimes.filter((time) => time.free > 0);
  return (
    <div className="flex flex-col gap-1" data-testid="venue-hold-tee-times">
      <p className="text-sm">{t('dayHeading')}</p>
      {open.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('dayFull')}</p>
      ) : (
        <ul className="flex flex-wrap gap-2 text-sm">
          {open.slice(0, 24).map((time) => (
            <li key={time.at}>{t('dayTime', { time: props.timeOf(time.at), free: time.free })}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * TASK-286/287 (PRD §12 q1498 (8), (9)): the venue's court rules, agreed to
 * with one box before anything is held, and a promo code box while the venue
 * takes codes. A refusal of either is said here and the form stays.
 */
function DeskFields(props: {
  readonly rules: readonly string[];
  readonly promoCodes: boolean;
  readonly locked: boolean;
  readonly inline: 'rules' | 'promo' | null;
  readonly promoRefusal: string | null;
}): React.JSX.Element | null {
  const t = useTranslations('events.venueHold');
  const { rules, promoCodes, locked, inline, promoRefusal } = props;
  if (rules.length === 0 && !promoCodes) return null;
  const promoSentence =
    promoRefusal !== null && t.has(`promo.refusals.${promoRefusal}`)
      ? t(`promo.refusals.${promoRefusal}`)
      : t('promo.refusals.unknown');
  return (
    <div className="flex flex-col gap-3">
      {rules.length === 0 ? null : (
        <fieldset className="flex flex-col gap-2" disabled={locked} data-testid="venue-hold-rules">
          <legend className="text-sm font-medium">{t('rules.heading')}</legend>
          <ol className="list-decimal pl-5 text-sm">
            {rules.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ol>
          <Checkbox name="acceptRules" required label={t('rules.accept')} />
          {inline === 'rules' ? (
            <p className="text-sm text-danger" role="alert">
              {t('rules.required')}
            </p>
          ) : null}
        </fieldset>
      )}
      {promoCodes ? (
        <Input
          name="promoCode"
          label={t('promo.label')}
          maxLength={24}
          disabled={locked}
          error={inline === 'promo' ? promoSentence : undefined}
        />
      ) : null}
    </div>
  );
}

/** The refusal a hold came back with (`code: hold:<reason>`), or null. */
function refusalCode(
  result: { readonly ok: boolean; readonly code?: string | undefined } | undefined,
): VenueHoldRefusal | null {
  if (result === undefined || result.ok || result.code?.startsWith('hold:') !== true) return null;
  return result.code.slice('hold:'.length) as VenueHoldRefusal;
}
