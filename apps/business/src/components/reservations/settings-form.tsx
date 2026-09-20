'use client';

/**
 * The booking terms (P81b · `RST-1`; feature map §22 "Shifts, inventory,
 * capacity, seating areas, policies").
 *
 * ## The platform's bounds are shown, not enforced here
 *
 * `rules` is what `GET …/reservations/rules` resolved for this listing's
 * country, and it is rendered as hint text beside the field it bounds — "at
 * least 30 minutes; you may ask for more" — rather than as a `max` attribute.
 * A `max` would be a second copy of a region-scoped config row, and the first
 * region whose row differs would have a form that refuses a value the API
 * would have taken. The API answers `invalid` naming the field, and that
 * message lands on the field.
 *
 * ## Pausing is its own button
 *
 * `POST …/settings/pause` is never gated by a plan, while saving these terms
 * is. Folding "stop taking bookings" into this form would put it behind
 * `@Requires('reservations')`, and a restaurant must always be able to stop.
 */

import { useState } from 'react';
import {
  RESERVATION_CARD_RULES,
  type BusinessReservationRules,
  type ReservationCardRule,
  type ReservationSettings,
} from '@jeiger/contracts';
import { Checkbox, Input, Select } from '@jeiger/ui';

import { pauseReservations, saveReservationSettings } from '@/actions/reservation.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { MAX_DURATION_ROWS, toMajorUnits } from '@/lib/reservation-form';

export interface SettingsCopy {
  readonly accepting: string;
  readonly acceptingHint: string;
  readonly waitlistOpen: string;
  readonly waitlistOpenHint: string;
  readonly minParty: string;
  readonly maxParty: string;
  readonly maxPartyHint: string;
  readonly intervalMinutes: string;
  readonly intervalHint: string;
  readonly minNotice: string;
  readonly minNoticeHint: string;
  readonly maxDaysAhead: string;
  readonly maxDaysAheadHint: string;
  readonly durations: string;
  readonly durationsHint: string;
  readonly durationParty: string;
  readonly durationMinutes: string;
  readonly policy: string;
  readonly policyHint: string;
  readonly freeCancel: string;
  readonly lateFee: string;
  readonly noShowFee: string;
  readonly currency: string;
  readonly cardRequired: string;
  readonly cardFromParty: string;
  readonly cardRules: Readonly<Record<ReservationCardRule, string>>;
  readonly feesRecorded: string;
  readonly holdHint: string;
  readonly save: string;
  readonly saved: string;
  readonly pause: string;
  readonly paused: string;
}

export function SettingsForm({
  businessId,
  settings,
  rules,
  csrfField,
  copy,
}: {
  readonly businessId: string;
  readonly settings: ReservationSettings;
  readonly rules: BusinessReservationRules | null;
  readonly csrfField: React.ReactNode;
  readonly copy: SettingsCopy;
}): React.JSX.Element {
  const [cardRule, setCardRule] = useState<ReservationCardRule>(settings.policy.cardRequired);

  const durations = [...settings.durations];
  while (durations.length < MAX_DURATION_ROWS) durations.push({ maxParty: 0, minutes: 0 });

  return (
    <div className="space-y-6">
      <ActionForm
        action={saveReservationSettings}
        csrfField={csrfField}
        hidden={{ businessId }}
        success={copy.saved}
        label={copy.save}
      >
        <div className="space-y-3">
          <Checkbox
            name="accepting"
            defaultChecked={settings.accepting}
            label={copy.accepting}
            description={copy.acceptingHint}
            data-testid="settings-accepting"
          />
          <Checkbox
            name="waitlistOpen"
            defaultChecked={settings.waitlistOpen}
            label={copy.waitlistOpen}
            description={copy.waitlistOpenHint}
            data-testid="settings-waitlist-open"
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <Input
            name="minParty"
            type="number"
            min={1}
            defaultValue={String(settings.minParty)}
            label={copy.minParty}
          />
          <Input
            name="maxParty"
            type="number"
            min={1}
            defaultValue={String(settings.maxParty)}
            label={copy.maxParty}
            hint={
              rules === null ? copy.maxPartyHint : `${copy.maxPartyHint} (${rules.maxPartySize})`
            }
            data-testid="settings-max-party"
          />
          <Input
            name="intervalMinutes"
            type="number"
            min={5}
            step={5}
            defaultValue={settings.intervalMinutes === null ? '' : String(settings.intervalMinutes)}
            label={copy.intervalMinutes}
            hint={
              rules === null
                ? copy.intervalHint
                : `${copy.intervalHint} (${String(rules.intervalMinutes)})`
            }
          />
          <Input
            name="minNoticeMinutes"
            type="number"
            min={0}
            defaultValue={
              settings.minNoticeMinutes === null ? '' : String(settings.minNoticeMinutes)
            }
            label={copy.minNotice}
            hint={
              rules === null
                ? copy.minNoticeHint
                : `${copy.minNoticeHint} (${String(rules.bookingRules.minNoticeMinutes)})`
            }
          />
          <Input
            name="maxDaysAhead"
            type="number"
            min={1}
            defaultValue={settings.maxDaysAhead === null ? '' : String(settings.maxDaysAhead)}
            label={copy.maxDaysAhead}
            hint={
              rules === null
                ? copy.maxDaysAheadHint
                : `${copy.maxDaysAheadHint} (${String(rules.bookingRules.maxDaysAhead)})`
            }
          />
        </div>

        <fieldset className="space-y-3">
          <legend className="type-h4">{copy.durations}</legend>
          <p className="text-sm text-foreground-muted">{copy.durationsHint}</p>
          {durations.map((rule, index) => (
            // The index is the identity: the grid renders a fixed number of
            // rows so the field names are stable across a save, and a row whose
            // party size is cleared is how one is deleted.
            // eslint-disable-next-line react/no-array-index-key
            <div key={index} className="grid gap-3 sm:grid-cols-2">
              <Input
                name={`duration-${String(index)}-maxParty`}
                type="number"
                min={1}
                defaultValue={rule.maxParty === 0 ? '' : String(rule.maxParty)}
                label={`${copy.durationParty} ${String(index + 1)}`}
              />
              <Input
                name={`duration-${String(index)}-minutes`}
                type="number"
                min={15}
                step={5}
                defaultValue={rule.minutes === 0 ? '' : String(rule.minutes)}
                label={copy.durationMinutes}
              />
            </div>
          ))}
        </fieldset>

        <fieldset className="space-y-3">
          <legend className="type-h4">{copy.policy}</legend>
          <p className="text-sm text-foreground-muted">{copy.policyHint}</p>
          {/*
            The fees are the business's own terms and are **recorded** on a
            booking, never charged — no `MON-2` stream prices them and no
            document says who is paid (PRD §12 q537). Saying so here is the
            difference between a restaurant setting a deterrent and a
            restaurant expecting money to arrive.
          */}
          <p className="text-sm" data-testid="settings-fees-recorded">
            {copy.feesRecorded}
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              name="policy-freeCancelMinutes"
              type="number"
              min={0}
              defaultValue={String(settings.policy.freeCancelMinutes)}
              label={copy.freeCancel}
            />
            <Input
              name="policy-currency"
              defaultValue={settings.policy.currency ?? ''}
              maxLength={3}
              label={copy.currency}
            />
            <Input
              name="policy-lateCancelFee"
              inputMode="decimal"
              defaultValue={toMajorUnits(settings.policy.lateCancelFeeMinorPerPerson)}
              label={copy.lateFee}
            />
            <Input
              name="policy-noShowFee"
              inputMode="decimal"
              defaultValue={toMajorUnits(settings.policy.noShowFeeMinorPerPerson)}
              label={copy.noShowFee}
            />
            <Select
              name="policy-cardRequired"
              defaultValue={settings.policy.cardRequired}
              onChange={(value) => setCardRule(value as ReservationCardRule)}
              label={copy.cardRequired}
              hint={copy.holdHint}
              options={RESERVATION_CARD_RULES.map((rule) => ({
                value: rule,
                label: copy.cardRules[rule],
              }))}
              data-testid="settings-card-required"
            />
            {/*
              Only rendered for `from_party`, because the schema refuses a party
              size on a rule that does not ask for one — and the parser drops a
              value left behind when the rule changes, so switching back does
              not produce an error about a box nobody can see.
            */}
            {cardRule === 'from_party' ? (
              <Input
                name="policy-cardRequiredFromParty"
                type="number"
                min={1}
                defaultValue={
                  settings.policy.cardRequiredFromParty === null
                    ? ''
                    : String(settings.policy.cardRequiredFromParty)
                }
                label={copy.cardFromParty}
              />
            ) : null}
          </div>
        </fieldset>

        <Submit data-testid="settings-save">{copy.save}</Submit>
      </ActionForm>

      <ActionForm
        action={pauseReservations}
        csrfField={csrfField}
        hidden={{ businessId }}
        success={copy.paused}
        label={copy.pause}
      >
        <Submit variant="secondary" data-testid="settings-pause">
          {copy.pause}
        </Submit>
      </ActionForm>
    </div>
  );
}
