/** `BUSINESS_LEADS`' implementation — see the port for the contract. */

import { Injectable } from '@nestjs/common';
import type { PublicApiLead } from '@jeiger/contracts';

import type { ServiceLeadRow, ServiceProjectRow } from '../entities/services.entities.js';
import { ServicesStore } from '../services.store.js';
import { toLead } from '../services.views.js';
import type { BusinessLeadsPage, BusinessLeadsPort } from './business-leads.port.js';

@Injectable()
export class BusinessLeadsSource implements BusinessLeadsPort {
  constructor(private readonly store: ServicesStore) {}

  async get(businessId: string, leadId: string): Promise<PublicApiLead | null> {
    const rows = await this.store.leadsPageOfBusiness(businessId, {
      after: null,
      limit: 1,
      id: leadId,
    });
    const [lead] = await this.project(rows);
    return lead ?? null;
  }

  async list(
    businessId: string,
    query: { readonly after: string | null; readonly limit: number },
  ): Promise<BusinessLeadsPage> {
    const rows = await this.store.leadsPageOfBusiness(businessId, {
      after: query.after,
      limit: query.limit + 1,
    });
    const page = rows.slice(0, query.limit);
    return {
      items: await this.project(page),
      nextAfter: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  private async project(rows: readonly ServiceLeadRow[]): Promise<PublicApiLead[]> {
    const projects = await this.store.projectsFor(rows.map((row) => row.projectId));
    const now = new Date();
    return rows.flatMap((row) => {
      const project = projects.get(row.projectId);
      return project === undefined ? [] : [toPublicLead(row, project, now)];
    });
  }
}

function toPublicLead(row: ServiceLeadRow, project: ServiceProjectRow, now: Date): PublicApiLead {
  // Through the dashboard's own view, so the two cannot disagree about a field.
  const lead = toLead(row, project, undefined, now);
  return {
    id: lead.id,
    status: lead.status,
    source: lead.source,
    deliveredAt: lead.deliveredAt,
    viewedAt: lead.viewedAt,
    firstResponseAt: lead.firstResponseAt,
    categoryId: lead.project.categoryId,
    title: lead.project.title,
    description: lead.project.description,
    timing: lead.project.timing,
    desiredDate: lead.project.desiredDate,
    budget: lead.project.budget,
    locationLabel: lead.project.locationLabel,
  };
}
