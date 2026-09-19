/**
 * A business's Request-a-Quote switches and appointment calendar (P80).
 *
 * Turning anything **on** is `PUT …/services/settings`, behind
 * `@Requires('raq')`; turning leads and Nearby Jobs **off** is `…/pause`,
 * behind nothing but the inbox permission — a business whose plan lapsed must
 * still be able to stop taking work (the ads module's `DELETE …/featured`
 * rule).
 *
 * JEIGER's own calendar needs to know which zone the windows are in, so it is
 * refused (`no_timezone`) for a listing whose zone cannot be resolved rather
 * than laying slots in UTC and telling nobody.
 */

import { Inject, Injectable } from '@nestjs/common';
import { ServiceSettingsWriteSchema, type ServiceSettingsWrite } from '@jeiger/contracts';

import {
  SERVICE_PROVIDERS,
  type ServiceProvidersPort,
} from '../../business/service-providers/service-providers.port.js';
import type { ServiceSettingsRow } from '../entities/services.entities.js';
import { ServicesRejectedError } from '../services.errors.js';
import { ServicesStore } from '../services.store.js';

@Injectable()
export class ServiceSettingsService {
  constructor(
    private readonly store: ServicesStore,
    @Inject(SERVICE_PROVIDERS) private readonly providers: ServiceProvidersPort,
  ) {}

  async get(businessId: string): Promise<ServiceSettingsRow | null> {
    return this.store.settingsOf(businessId);
  }

  async put(businessId: string, body: unknown, actorId: string): Promise<ServiceSettingsRow> {
    const parsed = ServiceSettingsWriteSchema.safeParse(body);
    if (!parsed.success) {
      throw new ServicesRejectedError(
        'invalid',
        parsed.error.issues[0]?.message ?? 'The settings are not valid.',
        {
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      );
    }
    const settings: ServiceSettingsWrite = parsed.data;
    if (settings.appointments.mode === 'jeiger') {
      const facts = (await this.providers.describe([businessId])).get(businessId);
      if (facts?.timezone === null || facts?.timezone === undefined) {
        throw new ServicesRejectedError(
          'no_timezone',
          'This listing has no time zone, so its appointment windows cannot be read. Set its location or time zone first.',
        );
      }
    }
    return this.store.putSettings({
      businessId,
      acceptingLeads: settings.acceptingLeads,
      nearbyJobs: settings.nearbyJobs,
      appointmentMode: settings.appointments.mode,
      bookingUrl:
        settings.appointments.mode === 'booking_url' ? settings.appointments.bookingUrl : null,
      slotMinutes:
        settings.appointments.mode === 'jeiger' ? settings.appointments.slotMinutes : null,
      windows: settings.appointments.windows,
      updatedBy: actorId,
    });
  }

  /** Stop taking leads and Nearby Jobs. Appointments already requested are unaffected. */
  async pause(businessId: string, actorId: string): Promise<ServiceSettingsRow> {
    const current = await this.store.settingsOf(businessId);
    return this.store.putSettings({
      businessId,
      acceptingLeads: false,
      nearbyJobs: false,
      appointmentMode: current?.appointmentMode ?? 'off',
      bookingUrl: current?.bookingUrl ?? null,
      slotMinutes: current?.slotMinutes ?? null,
      windows: current?.windows ?? {},
      updatedBy: actorId,
    });
  }
}
