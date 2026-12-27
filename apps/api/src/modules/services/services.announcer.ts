/**
 * Everything the services module tells anyone after a decision commits (P80):
 * domain events, lines in a lead's inbox thread, and notifications.
 *
 * **Best-effort, after commit.** A project row, a lead row and a quote row are
 * the record; a failed thread line or notice is logged and never raised, for
 * the reason `VenueBookingService` gives — a consumer told "your hire failed"
 * when it did not would hire again, and the second is refused as an illegal
 * transition.
 *
 * **Who hears about a lead is `BUSINESS_THREADS.businessTeam`**: everyone
 * holding `permission.inbox.manage` at the business, the same set the thread's
 * business side is built from, so nobody is told about a thread they cannot
 * open. No notice carries a price (the quote is in the app, beside the others).
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  BUSINESS_THREAD_SUBJECT_TYPES,
  appointmentPath,
  serviceProjectPath,
  type AppointmentStatus,
  type ServiceLeadStatus,
  type ServiceProjectStatus,
  dashboardPath,
} from '@jeiger/contracts';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';
import { ConfigStore } from '../config/config-store.service.js';
import { NotificationsService } from '../notification/notifications.service.js';
import {
  BUSINESS_THREADS,
  type BusinessThreadsPort,
} from '../social/inbox/business-threads.port.js';
import type {
  ServiceAppointmentRow,
  ServiceLeadRow,
  ServiceProjectRow,
} from './entities/services.entities.js';

export type ServiceProjectChange =
  'sent' | 'resent' | 'hired' | 'closed' | 'cancelled' | 'expired' | 'broadcast';

export type ServiceLeadChange =
  'delivered' | 'viewed' | 'quoted' | 'declined' | 'won' | 'lost' | 'cancelled' | 'responded';

export interface ServiceActor {
  readonly type: 'user' | 'business' | 'admin' | 'system';
  readonly id: string | null;
}

@Injectable()
export class ServicesAnnouncer {
  private readonly logger = new Logger(ServicesAnnouncer.name);

  constructor(
    private readonly events: EventBusPublisher,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigStore,
    @Inject(BUSINESS_THREADS) private readonly threads: BusinessThreadsPort,
  ) {}

  /* ------------------------------------------------------------ domain events */

  async projectChanged(
    project: Pick<ServiceProjectRow, 'id' | 'userId' | 'categoryId'> & {
      readonly status: ServiceProjectStatus;
    },
    change: ServiceProjectChange,
    actor: ServiceActor,
  ): Promise<void> {
    await this.safely(`service_project.updated(${change}) for ${project.id}`, () =>
      this.events.publish({
        name: 'service_project.updated',
        actor: actorOf(actor),
        subject: { type: 'service_project', id: project.id },
        payload: {
          projectId: project.id,
          userId: project.userId,
          categoryId: project.categoryId,
          status: project.status,
          change,
        },
      }),
    );
  }

  async leadChanged(
    lead: Pick<ServiceLeadRow, 'id' | 'projectId' | 'businessId' | 'source'> & {
      readonly status: ServiceLeadStatus;
    },
    change: ServiceLeadChange,
    actor: ServiceActor,
  ): Promise<void> {
    await this.safely(`service_lead.updated(${change}) for ${lead.id}`, () =>
      this.events.publish({
        name: 'service_lead.updated',
        actor: actorOf(actor),
        subject: { type: 'service_lead', id: lead.id },
        payload: {
          leadId: lead.id,
          projectId: lead.projectId,
          businessId: lead.businessId,
          source: lead.source,
          status: lead.status,
          change,
        },
      }),
    );
  }

  async appointmentChanged(
    appointment: Pick<ServiceAppointmentRow, 'id' | 'businessId' | 'userId' | 'leadId'> & {
      readonly status: AppointmentStatus;
    },
    actor: ServiceActor,
  ): Promise<void> {
    await this.safely(`service_appointment.updated for ${appointment.id}`, () =>
      this.events.publish({
        name: 'service_appointment.updated',
        actor: actorOf(actor),
        subject: { type: 'service_appointment', id: appointment.id },
        payload: {
          appointmentId: appointment.id,
          businessId: appointment.businessId,
          userId: appointment.userId,
          leadId: appointment.leadId,
          status: appointment.status,
        },
      }),
    );
  }

  /* ----------------------------------------------------------------- threads */

  /**
   * Put a lead in the business's inbox as a `service_lead` thread. Idempotent
   * by `conversations_subject_key`; answers the conversation id, or `null` when
   * the inbox could not be reached (the lead is re-routed on its next read).
   */
  async openThread(
    lead: Pick<ServiceLeadRow, 'id' | 'businessId' | 'source'>,
    project: Pick<
      ServiceProjectRow,
      'userId' | 'title' | 'locationLabel' | 'timing' | 'desiredDate'
    >,
  ): Promise<{ conversationId: string; created: boolean } | null> {
    try {
      return await this.threads.openSystemThread({
        businessId: lead.businessId,
        customerId: project.userId,
        subjectType: BUSINESS_THREAD_SUBJECT_TYPES.serviceLead,
        subjectId: lead.id,
        title: `Quote request · ${project.title}`,
        body: requestLine(project, lead.source),
      });
    } catch (error) {
      this.logger.error(`could not open the inbox thread for lead ${lead.id}: ${messageOf(error)}`);
      return null;
    }
  }

  async line(conversationId: string | null, body: string): Promise<void> {
    if (conversationId === null) return;
    await this.safely(`a thread line in ${conversationId}`, () =>
      this.threads.postSystemLine(conversationId, body),
    );
  }

  /* ----------------------------------------------------------- notifications */

  async newLead(
    lead: Pick<ServiceLeadRow, 'id' | 'businessId' | 'source'>,
    project: Pick<ServiceProjectRow, 'title' | 'locationLabel'>,
    businessName: string,
  ): Promise<void> {
    await this.safely(`business.lead for ${lead.id}`, async () => {
      const team = await this.threads.businessTeam(lead.businessId);
      if (team.length === 0) return;
      await this.notifications.trigger({
        templateKey: 'business.lead',
        recipients: team.map((userId) => ({ userId })),
        variables: {
          businessName,
          projectTitle: project.title,
          locationLabel: project.locationLabel,
          source: lead.source === 'nearby' ? 'from Nearby Jobs' : '',
          leadUrl: await this.leadUrl(lead),
          businessId: lead.businessId,
          leadId: lead.id,
        },
        idempotencyKey: `service-lead:${lead.id}`,
      });
    });
  }

  async quoteReceived(
    project: Pick<ServiceProjectRow, 'id' | 'userId' | 'title'>,
    lead: Pick<ServiceLeadRow, 'id'>,
    businessName: string,
    revision: number,
  ): Promise<void> {
    await this.safely(`business.quote_received for ${lead.id}`, async () => {
      const baseUrl = await this.config.get('notification.web_base_url');
      await this.notifications.trigger({
        templateKey: 'business.quote_received',
        recipients: [{ userId: project.userId }],
        variables: {
          businessName,
          projectTitle: project.title,
          projectUrl: `${baseUrl}${serviceProjectPath(project.id)}`,
          projectId: project.id,
        },
        idempotencyKey: `service-quote:${lead.id}:${revision}`,
      });
    });
  }

  /** The consumer's hire, told to the business it chose (`hired`) and to every other it did not. */
  async quoteReply(
    lead: Pick<ServiceLeadRow, 'id' | 'businessId'>,
    project: Pick<ServiceProjectRow, 'title'>,
    businessName: string,
    hired: boolean,
  ): Promise<void> {
    await this.safely(`business.quote_reply for ${lead.id}`, async () => {
      const team = await this.threads.businessTeam(lead.businessId);
      if (team.length === 0) return;
      await this.notifications.trigger({
        templateKey: 'business.quote_reply',
        recipients: team.map((userId) => ({ userId })),
        variables: {
          businessName,
          projectTitle: project.title,
          hired,
          leadUrl: await this.leadUrl(lead),
          businessId: lead.businessId,
          leadId: lead.id,
        },
        idempotencyKey: `service-reply:${lead.id}:${hired ? 'hired' : 'lost'}`,
      });
    });
  }

  async leadUpdate(
    lead: Pick<ServiceLeadRow, 'id' | 'businessId'>,
    project: Pick<ServiceProjectRow, 'title'>,
    businessName: string,
    update: string,
    key: string,
  ): Promise<void> {
    await this.safely(`business.lead_update for ${lead.id}`, async () => {
      const team = await this.threads.businessTeam(lead.businessId);
      if (team.length === 0) return;
      await this.notifications.trigger({
        templateKey: 'business.lead_update',
        recipients: team.map((userId) => ({ userId })),
        variables: {
          businessName,
          projectTitle: project.title,
          update,
          leadUrl: await this.leadUrl(lead),
          businessId: lead.businessId,
          leadId: lead.id,
        },
        idempotencyKey: `service-update:${lead.id}:${key}`,
      });
    });
  }

  async appointmentRequested(
    appointment: Pick<ServiceAppointmentRow, 'id' | 'businessId' | 'startsAt'>,
    businessName: string,
  ): Promise<void> {
    await this.safely(`business.appointment_requested for ${appointment.id}`, async () => {
      const [team, baseUrl] = await Promise.all([
        this.threads.businessTeam(appointment.businessId),
        this.config.get('notification.web_base_url'),
      ]);
      if (team.length === 0) return;
      await this.notifications.trigger({
        templateKey: 'business.appointment_requested',
        recipients: team.map((userId) => ({ userId })),
        variables: {
          businessName,
          startsAt: appointment.startsAt.toISOString(),
          appointmentsUrl: `${baseUrl}${dashboardPath(appointment.businessId, 'quotes', 'appointments')}`,
          businessId: appointment.businessId,
        },
        idempotencyKey: `service-appointment:${appointment.id}:requested`,
      });
    });
  }

  /**
   * A decision on an appointment, told to the other side: the customer when the
   * business decided, the business's team when the customer cancelled.
   */
  async appointmentDecided(
    appointment: Pick<ServiceAppointmentRow, 'id' | 'businessId' | 'userId' | 'startsAt'> & {
      readonly status: AppointmentStatus;
    },
    businessName: string,
    toCustomer: boolean,
  ): Promise<void> {
    await this.safely(`business.appointment_update for ${appointment.id}`, async () => {
      const baseUrl = await this.config.get('notification.web_base_url');
      const recipients = toCustomer
        ? appointment.userId === null
          ? []
          : [{ userId: appointment.userId }]
        : (await this.threads.businessTeam(appointment.businessId)).map((userId) => ({ userId }));
      if (recipients.length === 0) return;
      const path = toCustomer
        ? appointmentPath(appointment.id)
        : dashboardPath(appointment.businessId, 'quotes', 'appointments');
      await this.notifications.trigger({
        templateKey: 'business.appointment_update',
        recipients,
        variables: {
          businessName,
          startsAt: appointment.startsAt.toISOString(),
          decision: appointment.status,
          appointmentUrl: `${baseUrl}${path}`,
          // The template writes the leading slash, so the stored link is a path.
          appointmentPath: path.slice(1),
        },
        idempotencyKey: `service-appointment:${appointment.id}:${appointment.status}`,
      });
    });
  }

  /* ----------------------------------------------------------------- private */

  private async leadUrl(lead: Pick<ServiceLeadRow, 'id' | 'businessId'>): Promise<string> {
    const baseUrl = await this.config.get('notification.web_base_url');
    return `${baseUrl}${dashboardPath(lead.businessId, 'quotes', lead.id)}`;
  }

  private async safely(what: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.error(`could not announce ${what}: ${messageOf(error)}`);
    }
  }
}

function actorOf(actor: ServiceActor): { type: ServiceActor['type']; id?: string } {
  return actor.id === null ? { type: actor.type } : { type: actor.type, id: actor.id };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}

const TIMING_PHRASE = {
  flexible: 'Timing is flexible',
  asap: 'Wanted as soon as possible',
} as const;

function requestLine(
  project: Pick<ServiceProjectRow, 'title' | 'locationLabel' | 'timing' | 'desiredDate'>,
  source: ServiceLeadRow['source'],
): string {
  const when =
    project.timing === 'on_date' && project.desiredDate !== null
      ? `Wanted on ${String(project.desiredDate).slice(0, 10)}`
      : TIMING_PHRASE[project.timing === 'asap' ? 'asap' : 'flexible'];
  return [
    `Quote request${source === 'nearby' ? ' from Nearby Jobs' : ''}: “${project.title}” in ${project.locationLabel}.`,
    `${when}.`,
    'Open the lead to read the details and send a quote, or reply here.',
  ].join('\n');
}
