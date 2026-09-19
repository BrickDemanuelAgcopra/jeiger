/**
 * `AUTH-6`/`AUTH-7` for Request a Quote and appointments (P80).
 *
 * - **A consumer's projects are theirs** and are deleted, with their leads,
 *   quotes and broadcast updates (the foreign keys cascade). The inbox threads
 *   are `modules/social`'s rows and are erased by its own contributor.
 * - **An appointment is also the business's calendar**, so the person is
 *   detached (`user_id`, the note) and the slot's history kept.
 * - **A business member who wrote a quote, decided a lead, changed settings or
 *   edited a questionnaire** is detached from each; the rows are the business's
 *   or the platform's records.
 *
 * Nothing here stores a person's address: a project's point is rounded and goes
 * with the project.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { ServicesStore } from './services.store.js';

@Injectable()
export class ServicesDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: ServicesStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'services',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const projects = await this.store.deleteProjectsOf(userId);
    const appointments = await this.store.detachAppointmentsOf(userId);
    const authored = await this.store.detachActor(userId);
    return {
      removed: { service_projects: projects },
      retained: { service_appointments: appointments, service_records_authored: authored },
    };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const page = { limit: 1000, offset: 0 };
    const [projects, appointments] = await Promise.all([
      this.store.projectsOf(userId, page),
      this.store.appointmentsOfUser(userId, page),
    ]);
    return {
      serviceProjects: projects.items.map((project) => ({
        id: project.id,
        status: project.status,
        title: project.title,
        description: project.description,
        answers: project.answers,
        timing: project.timing,
        desiredDate: project.desiredDate,
        locationLabel: project.locationLabel,
        createdAt: project.createdAt.toISOString(),
      })),
      appointments: appointments.items.map((appointment) => ({
        id: appointment.id,
        businessId: appointment.businessId,
        startsAt: appointment.startsAt.toISOString(),
        status: appointment.status,
        note: appointment.note,
      })),
    };
  }
}
