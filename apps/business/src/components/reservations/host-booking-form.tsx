'use client';

/**
 * A booking taken by phone or at the door (P81b · `RST-1`; feature map §22
 * "a booking taken by phone").
 *
 * ## A date and a time, in the venue's clock
 *
 * Two controls rather than a `datetime-local`, and the zone travels in a
 * hidden field the **server** rendered — never the browser's. A host taking
 * bookings for a restaurant in another city would otherwise write every one of
 * them several hours out, and the mistake would look like the restaurant's.
 *
 * ## No notice applies, but the room still does
 *
 * Somebody standing at the host stand is not going to be told the restaurant
 * needs thirty minutes' warning, so the API skips the notice for this route.
 * The shifts, the areas and the capacity are not skipped: this can be refused
 * `slot_refused`, which arrives as a message on the field it is about.
 */

import { type ReservationArea } from '@jeiger/contracts';
import { Checkbox, Input, Select } from '@jeiger/ui';

import { takeBooking } from '@/actions/reservation.actions';
import { ActionForm, Submit } from '@/components/action-form';

export interface HostBookingCopy {
  readonly date: string;
  readonly time: string;
  readonly partySize: string;
  readonly area: string;
  readonly anyArea: string;
  readonly guarantee: string;
  readonly guaranteeHint: string;
  readonly guestName: string;
  readonly phone: string;
  readonly email: string;
  readonly requests: string;
  readonly take: string;
  readonly taken: string;
}

export function HostBookingForm({
  businessId,
  timezone,
  defaultDate,
  areas,
  csrfField,
  copy,
}: {
  readonly businessId: string;
  /** The listing's IANA zone. The server rendered it; this never reads the browser's. */
  readonly timezone: string;
  /** The day the book is showing, so a booking lands where the host is looking. */
  readonly defaultDate: string;
  readonly areas: readonly ReservationArea[];
  readonly csrfField: React.ReactNode;
  readonly copy: HostBookingCopy;
}): React.JSX.Element {
  return (
    <ActionForm
      action={takeBooking}
      csrfField={csrfField}
      hidden={{ businessId, timezone }}
      success={copy.taken}
      label={copy.take}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <Input
          name="date"
          type="date"
          defaultValue={defaultDate}
          label={copy.date}
          data-testid="host-booking-date"
        />
        <Input name="time" type="time" label={copy.time} data-testid="host-booking-time" />
        <Input
          name="partySize"
          type="number"
          min={1}
          label={copy.partySize}
          data-testid="host-booking-party"
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          name="areaId"
          label={copy.area}
          options={[
            { value: '', label: copy.anyArea },
            ...areas
              .filter((area) => area.active)
              .map((area) => ({ value: area.id, label: area.name })),
          ]}
          data-testid="host-booking-area"
        />
        {/*
          A guaranteed area is **refused** rather than substituted when it
          cannot be given, which is the whole point of the flag — so it is
          worth saying, here, that ticking it can make the booking fail.
        */}
        <Checkbox
          name="guaranteeArea"
          label={copy.guarantee}
          description={copy.guaranteeHint}
          data-testid="host-booking-guarantee"
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Input name="guestName" label={copy.guestName} data-testid="host-booking-name" />
        <Input name="phone" type="tel" label={copy.phone} />
        <Input name="email" type="email" label={copy.email} />
      </div>

      <Input name="specialRequests" label={copy.requests} />

      <Submit data-testid="host-booking-take">{copy.take}</Submit>
    </ActionForm>
  );
}
