/**
 * Appointments — feature map §21 row 5, "Book" for the consumer and
 * "Calendar/URL" for the business (P80 · `SVC-1`; ADR-088 §5).
 *
 * A request holds its slot until the business confirms or declines it, so two
 * people cannot request the same hour. The rule is a question about several
 * rows, so it is asked under a **per-business advisory lock** (the P44 rule),
 * with `appointmentSlotRefusal` — the same pure function that laid the slots
 * the consumer was offered — deciding.
 *
 * Booking re-asks `can('raq')` on the business at the act (the P61 rule): the
 * calendar was switched on behind `@Requires('raq')`, and a plan that lapsed
 * since must stop new requests. Deciding a request already made is never gated.
 */

import { Injectable } from '@nestjs/common';
import {
  APPOINTMENT_DECISION_STATUS,
  AppointmentRequestSchema,
  appointmentSlotRefusal,
  canTransitionAppointment,
  type Appointment,
  type AppointmentDecision,
  type AppointmentOptions,
  type AppointmentStatus,
  type FlagContext,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import type { ServiceAppointmentRow } from '../entities/services.entities.js';
import { ServicesAnnouncer, type ServiceActor } from '../services.announcer.js';
import { ServicesRejectedError } from '../services.errors.js';
import { ServicesStore, type Page } from '../services.store.js';
import { ServiceTargetsService } from '../targets/service-targets.service.js';
import { toAppointment } from '../services.views.js';
import { AppointmentProviderRegistry } from './appointment-providers.js';

const MS_PER_DAY = 86_400_000;

@Injectable()
export class AppointmentService {
  constructor(
    private readonly store: ServicesStore,
    private readonly targets: ServiceTargetsService,
    private readonly providers: AppointmentProviderRegistry,
    private readonly announcer: ServicesAnnouncer,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
  ) {}

  /** What a person may book at this business right now. */
  async options(
    businessId: string,
    flags: FlagContext,
    now = new Date(),
  ): Promise<AppointmentOptions> {
    const off = this.providers.for('off').options({
      bookingUrl: null,
      slotMinutes: null,
      windows: {},
      timezone: null,
      rules: { minNoticeMinutes: 0, maxDaysAhead: 1 },
      taken: [],
      now,
    });
    if (!(await this.flags.isOn('services', flags))) return off;
    const facts = await this.targets.facts(businessId);
    if (facts === undefined || !facts.published) {
      throw new ServicesRejectedError('not_found', 'No such business.');
    }
    const settings = await this.store.settingsOf(businessId);
    const provider = this.providers.for(settings?.appointmentMode ?? 'off');
    if (provider.books && !(await this.targets.mayTakeWork(facts))) return off;
    const rules = await this.config.get(
      'services.appointment_rules',
      facts.country === null ? {} : { region: facts.country },
    );
    const taken = provider.books
      ? await this.store.holdingBetween(
          businessId,
          now,
          new Date(now.getTime() + (rules.maxDaysAhead + 1) * MS_PER_DAY),
        )
      : [];
    return provider.options({
      bookingUrl: settings?.bookingUrl ?? null,
      slotMinutes: settings?.slotMinutes ?? null,
      windows: settings?.windows ?? {},
      timezone: facts.timezone,
      rules,
      taken,
      now,
    });
  }

  /** Ask for a slot on the business's JEIGER calendar. */
  async request(
    userId: string,
    businessId: string,
    body: unknown,
    flags: FlagContext,
    now = new Date(),
  ): Promise<Appointment> {
    if (!(await this.flags.isOn('services', flags))) {
      throw new ServicesRejectedError('disabled', 'Appointments are not available here yet.');
    }
    const parsed = AppointmentRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new ServicesRejectedError(
        'invalid',
        parsed.error.issues[0]?.message ?? 'Invalid request.',
      );
    }
    const facts = await this.targets.facts(businessId);
    if (facts === undefined || !facts.published) {
      throw new ServicesRejectedError('not_found', 'No such business.');
    }
    const settings = await this.store.settingsOf(businessId);
    const provider = this.providers.for(settings?.appointmentMode ?? 'off');
    if (!provider.books || settings === null || settings.slotMinutes === null) {
      throw new ServicesRejectedError(
        'appointments_off',
        settings?.appointmentMode === 'booking_url'
          ? 'This business takes bookings on its own site.'
          : 'This business does not take appointments here.',
        settings?.appointmentMode === 'booking_url' ? { bookingUrl: settings.bookingUrl } : {},
      );
    }
    if (facts.timezone === null) {
      throw new ServicesRejectedError(
        'no_timezone',
        'This business’s calendar has no time zone yet.',
      );
    }
    if (await this.targets.worksInbox(userId, businessId, true)) {
      throw new ServicesRejectedError('not_eligible', 'You cannot book your own business.');
    }
    if (!(await this.targets.mayTakeWork(facts))) {
      throw new ServicesRejectedError(
        'not_eligible',
        'This business cannot take appointments right now.',
      );
    }
    if (parsed.data.leadId !== null)
      await this.assertOwnLead(userId, businessId, parsed.data.leadId);

    const rules = await this.config.get(
      'services.appointment_rules',
      facts.country === null ? {} : { region: facts.country },
    );
    const startsAt = new Date(parsed.data.startsAt);
    const slotMinutes = settings.slotMinutes;
    const endsAt = new Date(startsAt.getTime() + slotMinutes * 60_000);
    const timezone = facts.timezone;

    const row = await this.store.transaction(async (manager) => {
      await this.store.lockCalendar(businessId, manager);
      const taken = await this.store.holdingBetween(
        businessId,
        new Date(startsAt.getTime() - MS_PER_DAY),
        new Date(endsAt.getTime() + MS_PER_DAY),
        manager,
      );
      const refusal = appointmentSlotRefusal(startsAt, {
        windows: settings.windows,
        timezone,
        slotMinutes,
        rules,
        taken,
        now,
      });
      if (refusal !== null) {
        throw new ServicesRejectedError('slot_refused', slotMessage(refusal), { slot: refusal });
      }
      return this.store.insertAppointment(
        {
          businessId,
          userId,
          leadId: parsed.data.leadId,
          startsAt,
          endsAt,
          note: parsed.data.note,
        },
        manager,
      );
    });

    await this.announcer.appointmentRequested(row, facts.name);
    await this.announcer.appointmentChanged(row, { type: 'user', id: userId });
    return toAppointment(row);
  }

  /** The business decides: confirm, decline, cancel or complete. Never gated by a plan. */
  async decide(
    businessId: string,
    appointmentId: string,
    decision: AppointmentDecision,
    actorId: string,
    now = new Date(),
  ): Promise<Appointment> {
    const row = await this.move(
      appointmentId,
      APPOINTMENT_DECISION_STATUS[decision],
      actorId,
      now,
      (found) => found.businessId === businessId,
    );
    const name = (await this.targets.facts(businessId))?.name ?? 'The business';
    await this.announcer.appointmentDecided(row, name, true);
    await this.announcer.appointmentChanged(row, { type: 'business', id: actorId });
    return toAppointment(row);
  }

  /** The customer cancels their own request or booking. */
  async cancelOwn(userId: string, appointmentId: string, now = new Date()): Promise<Appointment> {
    const row = await this.move(
      appointmentId,
      'cancelled',
      userId,
      now,
      (found) => found.userId === userId,
    );
    const name = (await this.targets.facts(row.businessId))?.name ?? 'The business';
    await this.announcer.appointmentDecided(row, name, false);
    await this.announcer.appointmentChanged(row, {
      type: 'user',
      id: userId,
    } satisfies ServiceActor);
    return toAppointment(row);
  }

  async forBusiness(
    businessId: string,
    status: AppointmentStatus | undefined,
    page: Page,
  ): Promise<{ items: Appointment[]; total: number }> {
    const result = await this.store.appointmentsOfBusiness(businessId, { status }, page);
    return { items: result.items.map(toAppointment), total: result.total };
  }

  /**
   * One of the caller's own appointments (TASK-094c): the page the customer's
   * `business.appointment_update` email links to. Another person's
   * appointment is the same answer as none.
   */
  async getOwn(userId: string, appointmentId: string): Promise<Appointment> {
    const row = await this.store.findAppointment(appointmentId);
    if (row === null || row.userId !== userId) {
      throw new ServicesRejectedError('not_found', 'No such appointment.');
    }
    return toAppointment(row);
  }

  async forUser(userId: string, page: Page): Promise<{ items: Appointment[]; total: number }> {
    const result = await this.store.appointmentsOfUser(userId, page);
    return { items: result.items.map(toAppointment), total: result.total };
  }

  private async move(
    appointmentId: string,
    to: AppointmentStatus,
    actorId: string,
    now: Date,
    mine: (row: ServiceAppointmentRow) => boolean,
  ): Promise<ServiceAppointmentRow> {
    return this.store.transaction(async (manager) => {
      const row = await this.store.lockAppointment(appointmentId, manager);
      if (row === null || !mine(row)) {
        throw new ServicesRejectedError('not_found', 'No such appointment.');
      }
      if (!canTransitionAppointment(row.status, to)) {
        throw new ServicesRejectedError(
          'invalid_transition',
          `A ${row.status} appointment cannot become ${to}.`,
          {
            from: row.status,
            to,
          },
        );
      }
      await this.store.updateAppointment(
        row.id,
        { status: to, decidedBy: actorId, decidedAt: now },
        manager,
      );
      return Object.assign(row, { status: to, decidedBy: actorId, decidedAt: now });
    });
  }

  /** An appointment may name a lead only if it is the customer's own lead with this business. */
  private async assertOwnLead(userId: string, businessId: string, leadId: string): Promise<void> {
    const lead = await this.store.findLead(leadId);
    const project = lead === null ? null : await this.store.findProject(lead.projectId);
    if (lead === null || lead.businessId !== businessId || project?.userId !== userId) {
      throw new ServicesRejectedError('not_found', 'No such lead.', { field: 'leadId' });
    }
  }
}

function slotMessage(refusal: string): string {
  switch (refusal) {
    case 'too_soon':
      return 'That time is too soon to book.';
    case 'too_far':
      return 'That time is too far ahead to book.';
    case 'taken':
      return 'That time has just been taken.';
    default:
      return 'That is not one of the times this business offers.';
  }
}
