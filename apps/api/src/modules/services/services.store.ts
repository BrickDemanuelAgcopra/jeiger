/**
 * Every read and write of the services tables (P80 · `SVC-1`). Nothing outside
 * this module touches them; every other module's facts arrive through a port.
 *
 * Two PostgreSQL habits the rest of the repository learned the hard way are
 * kept here: an `UPDATE … RETURNING` through `manager.query` answers
 * `[rows, affected]`, so every one is wrapped in a CTE (P50, P58); and a rule
 * that is a question about several rows (a consumer's open projects, a
 * business's calendar) takes an advisory lock before it counts (P44).
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, type EntityManager } from 'typeorm';
import type {
  AppointmentStatus,
  Coordinates,
  LeadCreditReason,
  LeadCreditStatus,
  ServiceLeadSource,
  ServiceLeadStatus,
  ServiceProjectStatus,
  ServiceQuestion,
  ServiceResponseKind,
} from '@jeiger/contracts';

import {
  ServiceAppointmentRow,
  ServiceLeadRow,
  ServiceProjectRow,
  ServiceProjectUpdateRow,
  ServiceQuestionnaireRow,
  ServiceQuoteRow,
  ServiceSettingsRow,
} from './entities/services.entities.js';

/** One `service_lead_credit_requests` row as the store reads it (TASK-323). */
export interface LeadCreditRequestRow {
  readonly leadId: string;
  readonly businessId: string;
  readonly campaignId: string;
  readonly reason: LeadCreditReason;
  readonly note: string | null;
  readonly status: LeadCreditStatus;
  readonly amountMinor: string;
  readonly currency: string;
  readonly requestedAt: Date;
  readonly decidedAt: Date | null;
  readonly decisionNote: string | null;
  readonly creditId: string | null;
}

const LEAD_CREDIT_COLUMNS = `lead_id AS "leadId", business_id AS "businessId",
  campaign_id AS "campaignId", reason, note, status, amount_minor::text AS "amountMinor",
  currency, requested_at AS "requestedAt", decided_at AS "decidedAt",
  decision_note AS "decisionNote", credit_id AS "creditId"`;

export type NewProject = Pick<
  ServiceProjectRow,
  | 'userId'
  | 'categoryId'
  | 'categoryPath'
  | 'title'
  | 'description'
  | 'answers'
  | 'questions'
  | 'questionnaireVersion'
  | 'timing'
  | 'desiredDate'
  | 'budgetMinMinor'
  | 'budgetMaxMinor'
  | 'budgetCurrency'
  | 'locationLabel'
  | 'photoMediaIds'
  | 'nearbyOptIn'
> & { readonly coordinates: Coordinates };

export type ProjectPatch = Partial<
  Pick<
    ServiceProjectRow,
    | 'categoryId'
    | 'categoryPath'
    | 'status'
    | 'title'
    | 'description'
    | 'answers'
    | 'questions'
    | 'questionnaireVersion'
    | 'timing'
    | 'desiredDate'
    | 'budgetMinMinor'
    | 'budgetMaxMinor'
    | 'budgetCurrency'
    | 'locationLabel'
    | 'photoMediaIds'
    | 'nearbyOptIn'
    | 'region'
    | 'hiredLeadId'
    | 'openedAt'
    | 'expiresAt'
    | 'closedAt'
  >
>;

export type LeadPatch = Partial<
  Pick<
    ServiceLeadRow,
    | 'status'
    | 'conversationId'
    | 'viewedAt'
    | 'firstResponseAt'
    | 'respondedVia'
    | 'declineReason'
    | 'decidedBy'
    | 'decidedAt'
  >
>;

export type QuoteWrite = Pick<
  ServiceQuoteRow,
  | 'leadId'
  | 'businessId'
  | 'priceType'
  | 'amountMinor'
  | 'maxAmountMinor'
  | 'currency'
  | 'earliestStart'
  | 'availabilityNote'
  | 'message'
  | 'validUntil'
  | 'createdBy'
>;

export interface NearbyJobRow {
  readonly project: ServiceProjectRow;
  readonly distanceKm: number;
  readonly nearbyLeads: number;
}

export interface Page {
  readonly limit: number;
  readonly offset: number;
}

interface PinRow {
  id: string;
  lat: number | string;
  lon: number | string;
}

/** A 64-bit advisory lock key for a scope, the `hashtextextended` convention (P44). */
const LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`;

@Injectable()
export class ServicesStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /** Serialise the rules that count one consumer's projects. */
  /**
   * P101g · whether this account sent **any** of these listings a quote
   * request since `since` — an enterprise audience's `service_customers` rule,
   * asked about one viewer at a serve. A lead is the request as it reached the
   * listing, whatever the listing did with it.
   */
  async requestedQuoteSince(
    userId: string,
    businessIds: readonly string[],
    since: Date,
  ): Promise<boolean> {
    if (businessIds.length === 0) return false;
    const rows: unknown[] = await this.dataSource.query(
      `SELECT 1 FROM service_leads l
         JOIN service_projects p ON p.id = l.project_id
        WHERE p.user_id = $1 AND l.business_id = ANY($2::uuid[]) AND l.delivered_at >= $3
        LIMIT 1`,
      [userId, [...businessIds], since],
    );
    return rows.length > 0;
  }

  async lockUser(userId: string, manager: EntityManager): Promise<void> {
    await manager.query(LOCK_SQL, [`services:user:${userId}`]);
  }

  /** Serialise the overlap rule on one business's calendar. */
  async lockCalendar(businessId: string, manager: EntityManager): Promise<void> {
    await manager.query(LOCK_SQL, [`services:calendar:${businessId}`]);
  }

  /* ---------------------------------------------------------- questionnaires */

  async questionnaireFor(
    categoryId: string,
    manager?: EntityManager,
  ): Promise<ServiceQuestionnaireRow | null> {
    return this.manager(manager).getRepository(ServiceQuestionnaireRow).findOneBy({ categoryId });
  }

  async questionnairesFor(categoryIds: readonly string[]): Promise<ServiceQuestionnaireRow[]> {
    if (categoryIds.length === 0) return [];
    return this.manager()
      .getRepository(ServiceQuestionnaireRow)
      .findBy({ categoryId: In([...categoryIds]) });
  }

  async listQuestionnaires(): Promise<ServiceQuestionnaireRow[]> {
    return this.manager()
      .getRepository(ServiceQuestionnaireRow)
      .find({ order: { updatedAt: 'DESC' } });
  }

  /** Write one category's questionnaire, bumping `version` when it already existed. */
  async putQuestionnaire(
    input: {
      readonly categoryId: string;
      readonly questions: readonly ServiceQuestion[];
      readonly active: boolean;
      readonly updatedBy: string | null;
    },
    manager: EntityManager,
  ): Promise<ServiceQuestionnaireRow> {
    const rows = await manager.query<{ id: string }[]>(
      `INSERT INTO service_questionnaires (category_id, questions, active, updated_by)
         VALUES ($1, $2::jsonb, $3, $4)
       ON CONFLICT (category_id) DO UPDATE
         SET questions = EXCLUDED.questions,
             active = EXCLUDED.active,
             updated_by = EXCLUDED.updated_by,
             version = service_questionnaires.version + 1,
             updated_at = now()
       RETURNING id`,
      [input.categoryId, JSON.stringify(input.questions), input.active, input.updatedBy],
    );
    return manager
      .getRepository(ServiceQuestionnaireRow)
      .findOneByOrFail({ id: (rows[0] as { id: string }).id });
  }

  /* ---------------------------------------------------------------- settings */

  async settingsOf(
    businessId: string,
    manager?: EntityManager,
  ): Promise<ServiceSettingsRow | null> {
    return this.manager(manager).getRepository(ServiceSettingsRow).findOneBy({ businessId });
  }

  async settingsFor(businessIds: readonly string[]): Promise<Map<string, ServiceSettingsRow>> {
    if (businessIds.length === 0) return new Map();
    const rows = await this.manager()
      .getRepository(ServiceSettingsRow)
      .findBy({ businessId: In([...businessIds]) });
    return new Map(rows.map((row) => [row.businessId, row]));
  }

  async putSettings(
    row: Omit<ServiceSettingsRow, 'createdAt' | 'updatedAt'>,
    manager?: EntityManager,
  ): Promise<ServiceSettingsRow> {
    const repository = this.manager(manager).getRepository(ServiceSettingsRow);
    await repository.upsert(row, ['businessId']);
    return repository.findOneByOrFail({ businessId: row.businessId });
  }

  /* ---------------------------------------------------------------- projects */

  async insertProject(input: NewProject, manager: EntityManager): Promise<ServiceProjectRow> {
    const rows = await manager.query<{ id: string }[]>(
      `INSERT INTO service_projects
         (user_id, category_id, category_path, title, description, answers, questions,
          questionnaire_version, timing, desired_date, budget_min_minor, budget_max_minor,
          budget_currency, location_label, geom, photo_media_ids, nearby_opt_in)
       VALUES ($1, $2, $3::uuid[], $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, $11, $12, $13, $14,
               ST_SetSRID(ST_MakePoint($15, $16), 4326), $17::uuid[], $18)
       RETURNING id`,
      [
        input.userId,
        input.categoryId,
        input.categoryPath,
        input.title,
        input.description,
        JSON.stringify(input.answers),
        JSON.stringify(input.questions),
        input.questionnaireVersion,
        input.timing,
        input.desiredDate,
        input.budgetMinMinor,
        input.budgetMaxMinor,
        input.budgetCurrency,
        input.locationLabel,
        input.coordinates.longitude,
        input.coordinates.latitude,
        input.photoMediaIds,
        input.nearbyOptIn,
      ],
    );
    return manager
      .getRepository(ServiceProjectRow)
      .findOneByOrFail({ id: (rows[0] as { id: string }).id });
  }

  async findProject(id: string, manager?: EntityManager): Promise<ServiceProjectRow | null> {
    return this.manager(manager).getRepository(ServiceProjectRow).findOneBy({ id });
  }

  async lockProject(id: string, manager: EntityManager): Promise<ServiceProjectRow | null> {
    return manager
      .getRepository(ServiceProjectRow)
      .findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
  }

  async updateProject(id: string, patch: ProjectPatch, manager?: EntityManager): Promise<void> {
    if (Object.keys(patch).length === 0) return;
    await this.manager(manager).getRepository(ServiceProjectRow).update({ id }, patch);
  }

  async setProjectLocation(
    id: string,
    coordinates: Coordinates,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `UPDATE service_projects SET geom = ST_SetSRID(ST_MakePoint($2, $3), 4326) WHERE id = $1`,
      [id, coordinates.longitude, coordinates.latitude],
    );
  }

  async coordinatesOf(ids: readonly string[]): Promise<Map<string, Coordinates>> {
    if (ids.length === 0) return new Map();
    const rows = await this.manager().query<PinRow[]>(
      `SELECT id, ST_Y(geom) AS lat, ST_X(geom) AS lon FROM service_projects WHERE id = ANY($1::uuid[])`,
      [[...ids]],
    );
    return new Map(
      rows.map((row) => [row.id, { latitude: Number(row.lat), longitude: Number(row.lon) }]),
    );
  }

  async projectsOf(
    userId: string,
    page: Page,
    status?: ServiceProjectStatus,
  ): Promise<{ items: ServiceProjectRow[]; total: number }> {
    const [items, total] = await this.manager()
      .getRepository(ServiceProjectRow)
      .findAndCount({
        where: status === undefined ? { userId } : { userId, status },
        order: { createdAt: 'DESC', id: 'ASC' },
        take: page.limit,
        skip: page.offset,
      });
    return { items, total };
  }

  async countLive(userId: string, manager: EntityManager): Promise<number> {
    return manager
      .getRepository(ServiceProjectRow)
      .countBy({ userId, status: In(['draft', 'open', 'hired']) });
  }

  async countSentSince(userId: string, since: Date, manager: EntityManager): Promise<number> {
    const rows = await manager.query<{ count: string }[]>(
      `SELECT count(*)::text AS count FROM service_projects WHERE user_id = $1 AND opened_at >= $2`,
      [userId, since],
    );
    return Number(rows[0]?.count ?? 0);
  }

  /** Open projects past their expiry, oldest first — the sweep's page. */
  async dueForExpiry(now: Date, limit: number): Promise<string[]> {
    const rows = await this.manager().query<{ id: string }[]>(
      `SELECT id FROM service_projects WHERE status = 'open' AND expires_at <= $1
        ORDER BY expires_at, id LIMIT $2`,
      [now, limit],
    );
    return rows.map((row) => row.id);
  }

  /**
   * Nearby Jobs for one business: open, opted-in projects within the radius of
   * its pin, filed under one of its categories or beneath one, that it does not
   * already hold a lead on. Nearest first, then newest.
   */
  async nearbyJobs(input: {
    readonly businessId: string;
    readonly origin: Coordinates;
    readonly radiusKm: number;
    readonly categoryIds: readonly string[];
    readonly maxNearbyLeads: number;
    readonly now: Date;
    readonly page: Page;
  }): Promise<NearbyJobRow[]> {
    if (input.categoryIds.length === 0) return [];
    const rows = await this.manager().query<
      { id: string; distance_m: number | string; nearby_leads: number | string }[]
    >(
      `SELECT p.id,
              ST_Distance(p.geom::geography, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography) AS distance_m,
              (SELECT count(*) FROM service_leads n
                WHERE n.project_id = p.id AND n.source = 'nearby') AS nearby_leads
         FROM service_projects p
        WHERE p.status = 'open'
          AND p.nearby_opt_in
          AND p.expires_at > $6
          AND p.category_path && $5::uuid[]
          AND ST_DWithin(p.geom::geography,
                         ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, $4)
          AND NOT EXISTS (SELECT 1 FROM service_leads l
                           WHERE l.project_id = p.id AND l.business_id = $1)
          AND (SELECT count(*) FROM service_leads n
                WHERE n.project_id = p.id AND n.source = 'nearby') < $7
        ORDER BY distance_m, p.opened_at DESC, p.id
        LIMIT $8 OFFSET $9`,
      [
        input.businessId,
        input.origin.longitude,
        input.origin.latitude,
        input.radiusKm * 1000,
        [...input.categoryIds],
        input.now,
        input.maxNearbyLeads,
        input.page.limit,
        input.page.offset,
      ],
    );
    if (rows.length === 0) return [];
    const projects = await this.manager()
      .getRepository(ServiceProjectRow)
      .findBy({ id: In(rows.map((row) => row.id)) });
    const byId = new Map(projects.map((project) => [project.id, project]));
    return rows.flatMap((row) => {
      const project = byId.get(row.id);
      return project === undefined
        ? []
        : [
            {
              project,
              distanceKm: Math.round(Number(row.distance_m) / 100) / 10,
              nearbyLeads: Number(row.nearby_leads),
            },
          ];
    });
  }

  /** Is this project within `radiusKm` of a point? The claim's re-check. */
  async withinRadius(
    projectId: string,
    origin: Coordinates,
    radiusKm: number,
    manager: EntityManager,
  ): Promise<boolean> {
    const rows = await manager.query<{ within: boolean }[]>(
      `SELECT ST_DWithin(geom::geography, ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography, $4) AS within
         FROM service_projects WHERE id = $1`,
      [projectId, origin.longitude, origin.latitude, radiusKm * 1000],
    );
    return rows[0]?.within === true;
  }

  async adminProjects(
    filter: { readonly status?: ServiceProjectStatus | undefined; readonly categoryId?: string },
    page: Page,
  ): Promise<{ items: ServiceProjectRow[]; total: number }> {
    const where: Record<string, unknown> = {};
    if (filter.status !== undefined) where['status'] = filter.status;
    if (filter.categoryId !== undefined) where['categoryId'] = filter.categoryId;
    const [items, total] = await this.manager()
      .getRepository(ServiceProjectRow)
      .findAndCount({
        where,
        order: { createdAt: 'DESC', id: 'ASC' },
        take: page.limit,
        skip: page.offset,
      });
    return { items, total };
  }

  async deleteProjectsOf(userId: string): Promise<number> {
    const result = await this.manager().getRepository(ServiceProjectRow).delete({ userId });
    return result.affected ?? 0;
  }

  /* ------------------------------------------------------------------- leads */

  /**
   * P101b: what an organization's lead routing may ask about one lead — the
   * listing, the project's category path and its (already rounded) point.
   * Never the title, the description or the customer.
   */
  async leadRoutingFacts(leadId: string): Promise<{
    businessId: string;
    categoryPath: string[];
    latitude: number;
    longitude: number;
  } | null> {
    const rows = await this.dataSource.query<
      { business_id: string; category_path: string[]; latitude: number; longitude: number }[]
    >(
      `SELECT l.business_id, p.category_path,
              ST_Y(p.geom) AS latitude, ST_X(p.geom) AS longitude
         FROM service_leads l
         JOIN service_projects p ON p.id = l.project_id
        WHERE l.id = $1`,
      [leadId],
    );
    const row = rows[0];
    return row === undefined
      ? null
      : {
          businessId: row.business_id,
          categoryPath: row.category_path,
          latitude: Number(row.latitude),
          longitude: Number(row.longitude),
        };
  }

  /**
   * Deliver one lead. `null` when the business already holds one on this project
   * — the unique key, so a resend or a racing claim cannot deliver twice.
   */
  async insertLead(
    input: {
      readonly projectId: string;
      readonly businessId: string;
      readonly source: ServiceLeadSource;
      readonly deliveredAt: Date;
    },
    manager: EntityManager,
  ): Promise<ServiceLeadRow | null> {
    const rows = await manager.query<{ id: string }[]>(
      `INSERT INTO service_leads (project_id, business_id, source, delivered_at)
         VALUES ($1, $2, $3, $4)
       ON CONFLICT (project_id, business_id) DO NOTHING
       RETURNING id`,
      [input.projectId, input.businessId, input.source, input.deliveredAt],
    );
    const id = rows[0]?.id;
    return id === undefined ? null : manager.getRepository(ServiceLeadRow).findOneByOrFail({ id });
  }

  /*
   * ------------------------------------------------- sponsored offers (TASK-322)
   * Read and written by name: two small tables with no row to load and save.
   */

  /**
   * The sponsored businesses a project's matches just showed, each with its
   * served unit. A business offered again replaces its earlier unit — the
   * newest is the one still inside its click window.
   */
  async rememberSponsoredOffers(
    projectId: string,
    offers: readonly { readonly businessId: string; readonly impressionId: string }[],
  ): Promise<void> {
    if (offers.length === 0) return;
    await this.manager().query(
      `INSERT INTO service_sponsored_offers (project_id, business_id, impression_id)
       SELECT $1, u.business_id, u.impression_id
         FROM unnest($2::uuid[], $3::text[]) AS u(business_id, impression_id)
       ON CONFLICT (project_id, business_id)
       DO UPDATE SET impression_id = EXCLUDED.impression_id, offered_at = now()`,
      [
        projectId,
        offers.map((offer) => offer.businessId),
        offers.map((offer) => offer.impressionId),
      ],
    );
  }

  async sponsoredOffersFor(
    projectId: string,
    businessIds: readonly string[],
  ): Promise<Map<string, string>> {
    if (businessIds.length === 0) return new Map();
    const rows = await this.manager().query<{ business_id: string; impression_id: string }[]>(
      `SELECT business_id, impression_id FROM service_sponsored_offers
        WHERE project_id = $1 AND business_id = ANY($2::uuid[])`,
      [projectId, [...businessIds]],
    );
    return new Map(rows.map((row) => [row.business_id, row.impression_id]));
  }

  /** Once per lead: a second delivery of the same event writes nothing. */
  async recordSponsoredLead(input: {
    readonly leadId: string;
    readonly campaignId: string;
    readonly impressionId: string;
    readonly costMillis: number;
  }): Promise<void> {
    await this.manager().query(
      `INSERT INTO service_sponsored_leads (lead_id, campaign_id, impression_id, cost_millis)
       VALUES ($1, $2, $3, $4) ON CONFLICT (lead_id) DO NOTHING`,
      [input.leadId, input.campaignId, input.impressionId, String(input.costMillis)],
    );
  }

  /** What a sponsored lead was charged, or `null` for a lead that was not one. */
  async sponsoredLeadOf(
    leadId: string,
  ): Promise<{ readonly campaignId: string; readonly costMillis: number } | null> {
    const rows = await this.manager().query<{ campaign_id: string; cost_millis: string }[]>(
      `SELECT campaign_id, cost_millis::text FROM service_sponsored_leads WHERE lead_id = $1`,
      [leadId],
    );
    const row = rows[0];
    return row === undefined
      ? null
      : { campaignId: row.campaign_id, costMillis: Number(row.cost_millis) };
  }

  /*
   * ------------------------------------------- lead credit requests (TASK-323)
   */

  async findLeadCreditRequest(leadId: string): Promise<LeadCreditRequestRow | null> {
    const rows = await this.manager().query<LeadCreditRequestRow[]>(
      `SELECT ${LEAD_CREDIT_COLUMNS} FROM service_lead_credit_requests WHERE lead_id = $1`,
      [leadId],
    );
    return rows[0] ?? null;
  }

  /** `null` when the lead already has a request — the first one stands. */
  async insertLeadCreditRequest(input: {
    readonly leadId: string;
    readonly businessId: string;
    readonly campaignId: string;
    readonly reason: LeadCreditReason;
    readonly note: string | null;
    readonly amountMinor: number;
    readonly currency: string;
  }): Promise<LeadCreditRequestRow | null> {
    const rows = await this.manager().query<LeadCreditRequestRow[]>(
      `INSERT INTO service_lead_credit_requests
         (lead_id, business_id, campaign_id, reason, note, amount_minor, currency)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (lead_id) DO NOTHING
       RETURNING ${LEAD_CREDIT_COLUMNS}`,
      [
        input.leadId,
        input.businessId,
        input.campaignId,
        input.reason,
        input.note,
        String(input.amountMinor),
        input.currency,
      ],
    );
    return rows[0] ?? null;
  }

  async lockLeadCreditRequest(
    leadId: string,
    manager: EntityManager,
  ): Promise<LeadCreditRequestRow | null> {
    const rows = await manager.query<LeadCreditRequestRow[]>(
      `SELECT ${LEAD_CREDIT_COLUMNS} FROM service_lead_credit_requests
        WHERE lead_id = $1 FOR UPDATE`,
      [leadId],
    );
    return rows[0] ?? null;
  }

  /** Written once: the caller holds the row's lock and has seen it pending. */
  async decideLeadCreditRequest(
    leadId: string,
    decision: {
      readonly status: 'approved' | 'rejected';
      readonly decidedAt: Date;
      readonly decisionNote: string | null;
      readonly creditId: string | null;
    },
    manager: EntityManager,
  ): Promise<LeadCreditRequestRow> {
    // A CTE, because TypeORM answers a bare `UPDATE … RETURNING` with `[rows, count]`.
    const rows = await manager.query<LeadCreditRequestRow[]>(
      `WITH decided AS (
         UPDATE service_lead_credit_requests
            SET status = $2, decided_at = $3, decision_note = $4, credit_id = $5
          WHERE lead_id = $1 AND status = 'pending'
          RETURNING *
       )
       SELECT ${LEAD_CREDIT_COLUMNS} FROM decided`,
      [leadId, decision.status, decision.decidedAt, decision.decisionNote, decision.creditId],
    );
    return rows[0] as LeadCreditRequestRow;
  }

  async listLeadCreditRequests(
    status: LeadCreditStatus | undefined,
    page: Page,
  ): Promise<{ rows: LeadCreditRequestRow[]; total: number }> {
    const where = status === undefined ? '' : 'WHERE status = $3';
    const params: unknown[] = [page.limit, page.offset];
    if (status !== undefined) params.push(status);
    const rows = await this.manager().query<LeadCreditRequestRow[]>(
      `SELECT ${LEAD_CREDIT_COLUMNS} FROM service_lead_credit_requests ${where}
        ORDER BY requested_at, lead_id LIMIT $1 OFFSET $2`,
      params,
    );
    const counted = await this.manager().query<{ n: string }[]>(
      `SELECT count(*)::text AS n FROM service_lead_credit_requests ${
        status === undefined ? '' : 'WHERE status = $1'
      }`,
      status === undefined ? [] : [status],
    );
    return { rows, total: Number(counted[0]?.n ?? 0) };
  }

  async findLead(id: string, manager?: EntityManager): Promise<ServiceLeadRow | null> {
    return this.manager(manager).getRepository(ServiceLeadRow).findOneBy({ id });
  }

  async lockLead(id: string, manager: EntityManager): Promise<ServiceLeadRow | null> {
    return manager
      .getRepository(ServiceLeadRow)
      .findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
  }

  async updateLead(id: string, patch: LeadPatch, manager?: EntityManager): Promise<void> {
    if (Object.keys(patch).length === 0) return;
    await this.manager(manager).getRepository(ServiceLeadRow).update({ id }, patch);
  }

  async leadsOfProject(projectId: string, manager?: EntityManager): Promise<ServiceLeadRow[]> {
    return this.manager(manager)
      .getRepository(ServiceLeadRow)
      .find({ where: { projectId }, order: { deliveredAt: 'ASC', id: 'ASC' } });
  }

  async leadCounts(projectIds: readonly string[]): Promise<Map<string, number>> {
    if (projectIds.length === 0) return new Map();
    const rows = await this.manager().query<{ project_id: string; count: string }[]>(
      `SELECT project_id, count(*)::text AS count FROM service_leads
        WHERE project_id = ANY($1::uuid[]) GROUP BY project_id`,
      [[...projectIds]],
    );
    return new Map(rows.map((row) => [row.project_id, Number(row.count)]));
  }

  async leadsOfBusiness(
    businessId: string,
    filter: { readonly status?: ServiceLeadStatus | undefined },
    page: Page,
  ): Promise<{ items: ServiceLeadRow[]; total: number }> {
    const [items, total] = await this.manager()
      .getRepository(ServiceLeadRow)
      .findAndCount({
        where: filter.status === undefined ? { businessId } : { businessId, status: filter.status },
        order: { deliveredAt: 'DESC', id: 'ASC' },
        take: page.limit,
        skip: page.offset,
      });
    return { items, total };
  }

  /**
   * P91 · `INT-1`: a business's leads as a keyset page on the primary key — the
   * public Leads API's read (`BUSINESS_LEADS`). Every status; reading marks
   * nothing viewed.
   */
  async leadsPageOfBusiness(
    businessId: string,
    query: { readonly after: string | null; readonly limit: number; readonly id?: string },
  ): Promise<ServiceLeadRow[]> {
    const builder = this.manager()
      .getRepository(ServiceLeadRow)
      .createQueryBuilder('l')
      .where('l.business_id = :businessId', { businessId })
      .orderBy('l.id', 'ASC')
      .take(query.limit);
    if (query.id !== undefined) builder.andWhere('l.id = :id', { id: query.id });
    if (query.after !== null) builder.andWhere('l.id > :after', { after: query.after });
    return builder.getMany();
  }

  async adminLeads(
    filter: { readonly status?: ServiceLeadStatus | undefined; readonly businessId?: string },
    page: Page,
  ): Promise<{ items: ServiceLeadRow[]; total: number }> {
    const where: Record<string, unknown> = {};
    if (filter.status !== undefined) where['status'] = filter.status;
    if (filter.businessId !== undefined) where['businessId'] = filter.businessId;
    const [items, total] = await this.manager()
      .getRepository(ServiceLeadRow)
      .findAndCount({
        where,
        order: { deliveredAt: 'DESC', id: 'ASC' },
        take: page.limit,
        skip: page.offset,
      });
    return { items, total };
  }

  async leadByConversation(conversationId: string): Promise<ServiceLeadRow | null> {
    return this.manager().getRepository(ServiceLeadRow).findOneBy({ conversationId });
  }

  async projectsFor(ids: readonly string[]): Promise<Map<string, ServiceProjectRow>> {
    if (ids.length === 0) return new Map();
    const rows = await this.manager()
      .getRepository(ServiceProjectRow)
      .findBy({ id: In([...new Set(ids)]) });
    return new Map(rows.map((row) => [row.id, row]));
  }

  /**
   * Record a lead's first answer — once. The conditional update is the whole
   * rule: whichever answer lands first sets the instant, and every later one,
   * or a redelivered `message.sent`, changes nothing.
   */
  async markFirstResponse(
    leadId: string,
    at: Date,
    via: ServiceResponseKind,
    manager?: EntityManager,
  ): Promise<boolean> {
    const rows = await this.manager(manager).query<{ id: string }[]>(
      `WITH marked AS (
         UPDATE service_leads
            SET first_response_at = GREATEST($2::timestamptz, delivered_at),
                responded_via = $3,
                updated_at = now()
          WHERE id = $1 AND first_response_at IS NULL
          RETURNING id)
       SELECT id FROM marked`,
      [leadId, at, via],
    );
    return rows.length > 0;
  }

  /** What response time and rate are computed from: every lead delivered since `since`. */
  async metricsLeads(
    businessId: string,
    since: Date,
  ): Promise<{ deliveredAt: Date; firstResponseAt: Date | null }[]> {
    const rows = await this.manager().query<
      { delivered_at: Date; first_response_at: Date | null }[]
    >(
      `SELECT delivered_at, first_response_at FROM service_leads
        WHERE business_id = $1 AND delivered_at > $2`,
      [businessId, since],
    );
    return rows.map((row) => ({
      deliveredAt: new Date(row.delivered_at),
      firstResponseAt: row.first_response_at === null ? null : new Date(row.first_response_at),
    }));
  }

  /* ------------------------------------------------------------------ quotes */

  async quoteOf(leadId: string, manager?: EntityManager): Promise<ServiceQuoteRow | null> {
    return this.manager(manager).getRepository(ServiceQuoteRow).findOneBy({ leadId });
  }

  async quotesFor(leadIds: readonly string[]): Promise<Map<string, ServiceQuoteRow>> {
    if (leadIds.length === 0) return new Map();
    const rows = await this.manager()
      .getRepository(ServiceQuoteRow)
      .findBy({ leadId: In([...leadIds]) });
    return new Map(rows.map((row) => [row.leadId, row]));
  }

  /** Write the lead's standing quote; a revision bumps `revision`. */
  async putQuote(input: QuoteWrite, manager: EntityManager): Promise<ServiceQuoteRow> {
    const rows = await manager.query<{ id: string }[]>(
      `INSERT INTO service_quotes
         (lead_id, business_id, price_type, amount_minor, max_amount_minor, currency,
          earliest_start, availability_note, message, valid_until, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (lead_id) DO UPDATE
         SET price_type = EXCLUDED.price_type,
             amount_minor = EXCLUDED.amount_minor,
             max_amount_minor = EXCLUDED.max_amount_minor,
             currency = EXCLUDED.currency,
             earliest_start = EXCLUDED.earliest_start,
             availability_note = EXCLUDED.availability_note,
             message = EXCLUDED.message,
             valid_until = EXCLUDED.valid_until,
             created_by = EXCLUDED.created_by,
             revision = service_quotes.revision + 1,
             updated_at = now()
       RETURNING id`,
      [
        input.leadId,
        input.businessId,
        input.priceType,
        input.amountMinor,
        input.maxAmountMinor,
        input.currency,
        input.earliestStart,
        input.availabilityNote,
        input.message,
        input.validUntil,
        input.createdBy,
      ],
    );
    return manager
      .getRepository(ServiceQuoteRow)
      .findOneByOrFail({ id: (rows[0] as { id: string }).id });
  }

  /* ----------------------------------------------------------------- updates */

  async insertUpdate(
    projectId: string,
    body: string,
    manager: EntityManager,
  ): Promise<ServiceProjectUpdateRow> {
    const repository = manager.getRepository(ServiceProjectUpdateRow);
    return repository.save(repository.create({ projectId, body }));
  }

  async updatesOf(projectId: string): Promise<ServiceProjectUpdateRow[]> {
    return this.manager()
      .getRepository(ServiceProjectUpdateRow)
      .find({ where: { projectId }, order: { createdAt: 'ASC', id: 'ASC' } });
  }

  /* ------------------------------------------------------------ appointments */

  async insertAppointment(
    input: Pick<
      ServiceAppointmentRow,
      'businessId' | 'userId' | 'leadId' | 'startsAt' | 'endsAt' | 'note'
    >,
    manager: EntityManager,
  ): Promise<ServiceAppointmentRow> {
    const repository = manager.getRepository(ServiceAppointmentRow);
    return repository.save(repository.create({ ...input, status: 'requested' }));
  }

  async findAppointment(
    id: string,
    manager?: EntityManager,
  ): Promise<ServiceAppointmentRow | null> {
    return this.manager(manager).getRepository(ServiceAppointmentRow).findOneBy({ id });
  }

  async lockAppointment(id: string, manager: EntityManager): Promise<ServiceAppointmentRow | null> {
    return manager
      .getRepository(ServiceAppointmentRow)
      .findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
  }

  async updateAppointment(
    id: string,
    patch: Partial<Pick<ServiceAppointmentRow, 'status' | 'decidedBy' | 'decidedAt'>>,
    manager: EntityManager,
  ): Promise<void> {
    await manager.getRepository(ServiceAppointmentRow).update({ id }, patch);
  }

  /** Requested or confirmed appointments overlapping `[from, to)`. */
  async holdingBetween(
    businessId: string,
    from: Date,
    to: Date,
    manager?: EntityManager,
  ): Promise<{ start: Date; end: Date }[]> {
    const rows = await this.manager(manager).query<{ starts_at: Date; ends_at: Date }[]>(
      `SELECT starts_at, ends_at FROM service_appointments
        WHERE business_id = $1 AND status IN ('requested', 'confirmed')
          AND starts_at < $3 AND ends_at > $2`,
      [businessId, from, to],
    );
    return rows.map((row) => ({ start: new Date(row.starts_at), end: new Date(row.ends_at) }));
  }

  async appointmentsOfBusiness(
    businessId: string,
    filter: { readonly status?: AppointmentStatus | undefined },
    page: Page,
  ): Promise<{ items: ServiceAppointmentRow[]; total: number }> {
    const [items, total] = await this.manager()
      .getRepository(ServiceAppointmentRow)
      .findAndCount({
        where: filter.status === undefined ? { businessId } : { businessId, status: filter.status },
        order: { startsAt: 'ASC', id: 'ASC' },
        take: page.limit,
        skip: page.offset,
      });
    return { items, total };
  }

  async appointmentsOfUser(
    userId: string,
    page: Page,
  ): Promise<{ items: ServiceAppointmentRow[]; total: number }> {
    const [items, total] = await this.manager()
      .getRepository(ServiceAppointmentRow)
      .findAndCount({
        where: { userId },
        order: { startsAt: 'DESC', id: 'ASC' },
        take: page.limit,
        skip: page.offset,
      });
    return { items, total };
  }

  async adminAppointments(
    filter: { readonly status?: AppointmentStatus | undefined; readonly businessId?: string },
    page: Page,
  ): Promise<{ items: ServiceAppointmentRow[]; total: number }> {
    const where: Record<string, unknown> = {};
    if (filter.status !== undefined) where['status'] = filter.status;
    if (filter.businessId !== undefined) where['businessId'] = filter.businessId;
    const [items, total] = await this.manager()
      .getRepository(ServiceAppointmentRow)
      .findAndCount({
        where,
        order: { startsAt: 'DESC', id: 'ASC' },
        take: page.limit,
        skip: page.offset,
      });
    return { items, total };
  }

  /** Erasure: an appointment is also the business's calendar, so the person is detached. */
  async detachAppointmentsOf(userId: string): Promise<number> {
    const result = await this.manager()
      .getRepository(ServiceAppointmentRow)
      .update({ userId }, { userId: null, note: null });
    return result.affected ?? 0;
  }

  /** Erasure: the person as the author of quotes, settings and decisions on a business's side. */
  async detachActor(userId: string): Promise<number> {
    const manager = this.manager();
    const [quotes, leads, settings, questionnaires, appointments] = await Promise.all([
      manager.getRepository(ServiceQuoteRow).update({ createdBy: userId }, { createdBy: null }),
      manager.getRepository(ServiceLeadRow).update({ decidedBy: userId }, { decidedBy: null }),
      manager.getRepository(ServiceSettingsRow).update({ updatedBy: userId }, { updatedBy: null }),
      manager
        .getRepository(ServiceQuestionnaireRow)
        .update({ updatedBy: userId }, { updatedBy: null }),
      manager
        .getRepository(ServiceAppointmentRow)
        .update({ decidedBy: userId }, { decidedBy: null }),
    ]);
    return [quotes, leads, settings, questionnaires, appointments].reduce(
      (sum, result) => sum + (result.affected ?? 0),
      0,
    );
  }
}
