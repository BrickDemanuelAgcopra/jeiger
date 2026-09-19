/**
 * Appointment providers — feature map §21 row 5's "Calendar/URL" for the
 * business and "Provider integrations" for the Super Admin (P80 · `SVC-1`).
 *
 * A business's `appointment_mode` names a provider, and the provider answers
 * the one question every surface asks: *what can somebody book here?* Two ship:
 *
 * - **`booking_url`** — the business books somewhere else; the answer is its
 *   link, and JEIGER holds no appointment rows for it.
 * - **`jeiger`** — JEIGER's own calendar: weekly windows in the listing's zone,
 *   a slot length, requests the business confirms. Only this one `books`.
 *
 * A calendar integration (Google Calendar, Calendly, a POS) is a further
 * provider registered here, not a branch in the service — PRD §12 q528 records
 * that no document names which, so none is invented.
 */

import { Injectable } from '@nestjs/common';
import {
  appointmentSlots,
  type AppointmentMode,
  type AppointmentOptions,
  type AppointmentRules,
  type SlotInterval,
  type WeeklyHours,
} from '@jeiger/contracts';

export interface AppointmentProviderContext {
  readonly bookingUrl: string | null;
  readonly slotMinutes: number | null;
  readonly windows: WeeklyHours;
  readonly timezone: string | null;
  readonly rules: AppointmentRules;
  readonly taken: readonly SlotInterval[];
  readonly now: Date;
}

export interface AppointmentProvider {
  readonly mode: AppointmentMode;
  /** Whether a request is booked through JEIGER (and so held, confirmed and listed here). */
  readonly books: boolean;
  options(context: AppointmentProviderContext): AppointmentOptions;
}

const OFF: AppointmentProvider = {
  mode: 'off',
  books: false,
  options: () => ({ mode: 'off', bookingUrl: null, slotMinutes: null, timezone: null, slots: [] }),
};

const BOOKING_URL: AppointmentProvider = {
  mode: 'booking_url',
  books: false,
  options: (context) => ({
    mode: 'booking_url',
    bookingUrl: context.bookingUrl,
    slotMinutes: null,
    timezone: null,
    slots: [],
  }),
};

const JEIGER: AppointmentProvider = {
  mode: 'jeiger',
  books: true,
  options: (context) => {
    if (context.timezone === null || context.slotMinutes === null) {
      return {
        mode: 'jeiger',
        bookingUrl: null,
        slotMinutes: context.slotMinutes,
        timezone: null,
        slots: [],
      };
    }
    return {
      mode: 'jeiger',
      bookingUrl: null,
      slotMinutes: context.slotMinutes,
      timezone: context.timezone,
      slots: appointmentSlots({
        windows: context.windows,
        timezone: context.timezone,
        slotMinutes: context.slotMinutes,
        rules: context.rules,
        taken: context.taken,
        now: context.now,
      }).map((slot) => slot.toISOString()),
    };
  },
};

@Injectable()
export class AppointmentProviderRegistry {
  private readonly providers = new Map<AppointmentMode, AppointmentProvider>(
    [OFF, BOOKING_URL, JEIGER].map((provider) => [provider.mode, provider]),
  );

  /** A mode nobody provides answers as `off` — nothing bookable rather than a broken button. */
  for(mode: AppointmentMode): AppointmentProvider {
    return this.providers.get(mode) ?? OFF;
  }
}
