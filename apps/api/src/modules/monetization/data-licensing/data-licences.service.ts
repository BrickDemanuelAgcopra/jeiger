/**
 * Licences: a business's request, JEIGER's terms, and what became of them
 * (TASK-106d · `MON-3`; feature map §39 "Request dataset / license" ·
 * "licensing terms"; ADR-165 §5).
 *
 * | Act | Who | Rule |
 * |---|---|---|
 * | request | the business's billing member | flag on; the dataset `published`; no other open licence for it |
 * | offer | an administrator (`permission.finance.manage`) | flag on; `requested` or `offered` (a new offer replaces the terms on the table); the dataset still `published` |
 * | decline | the same | `requested` or `offered`, with a note the business is shown |
 * | accept | the business's billing member | flag on; `offered`; the offer has not already ended; the dataset still `published` |
 * | withdraw | the business's billing member | `requested` or `offered` |
 * | terminate | an administrator | `active`, with a note |
 * | expire | the clock | `active` and `ends_at` passed — settled on every read, never by a job |
 *
 * **Accepting is the agreement.** Once `active`, the terms are frozen by
 * `data_licences_terms_guard`; nothing an administrator does later can move
 * what the business accepted (the gift/affiliate rule). Every administrator's
 * act is audited inside its own transaction; the business's acts are recorded
 * on the row (`requested_by`, `accepted_by`).
 *
 * The price is part of the terms and is collected by TASK-106j's invoices
 * (`billing/`): whoever accepts a **priced** licence must have a saved card,
 * because accepting is also the consent to be charged off-session for it, and
 * becomes its payer (the P101c rule: whoever is charged accepts).
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  dataLicenceInForce,
  dataLicenceTransition,
  type AdminDataLicence,
  type DataLicence,
  type DataLicenceAction,
  type DataLicenceOffer,
  type DataLicenceRequest,
  type DataLicenceStatus,
} from '@jeiger/contracts';
import type { EntityManager } from 'typeorm';

import { BusinessService } from '../../business/listing/business.service.js';
import {
  DATA_LICENCE_BILLING,
  type DataLicenceBillingPort,
} from '../../commerce/data-licence-billing/data-licence-billing.port.js';
import { AuditService } from '../../config/audit.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  DATA_LICENSING_AUDIT_ACTIONS,
  DATA_LICENSING_AUDIT_ENTITY_TYPES,
} from './data-licensing.constants.js';
import {
  DataLicensingStore,
  ONE_OPEN_LICENCE,
  type LicenceChange,
  type LicenceRow,
} from './data-licensing.store.js';
import { DataLicensingRejectedError } from './data-licensing.types.js';

type Page = { readonly after: string | null; readonly limit: number };

const PAST: Readonly<Record<DataLicenceAction, string>> = {
  offer: 'offered',
  decline: 'declined',
  accept: 'accepted',
  withdraw: 'withdrawn',
  terminate: 'terminated',
  expire: 'expired',
};

@Injectable()
export class DataLicencesService {
  constructor(
    private readonly store: DataLicensingStore,
    private readonly audit: AuditService,
    private readonly flags: FlagsService,
    private readonly businesses: BusinessService,
    @Inject(DATA_LICENCE_BILLING) private readonly billing: DataLicenceBillingPort,
  ) {}

  /* ------------------------------------------------------------------ reads */

  async listForBusiness(
    businessId: string,
    page: Page,
  ): Promise<{
    items: DataLicence[];
    nextAfter: string | null;
  }> {
    const listed = await this.listRows({ businessId, datasetId: null, status: null, ...page });
    return { items: await this.views(listed.rows), nextAfter: listed.nextAfter };
  }

  async getForBusiness(businessId: string, licenceId: string): Promise<DataLicence> {
    const [view] = await this.views([await this.ownedSettled(businessId, licenceId, new Date())]);
    return view as DataLicence;
  }

  async list(
    filter: {
      readonly businessId: string | null;
      readonly datasetId: string | null;
      readonly status: DataLicenceStatus | null;
    } & Page,
  ): Promise<{ items: AdminDataLicence[]; nextAfter: string | null }> {
    const listed = await this.listRows(filter);
    return { items: await this.adminViews(listed.rows), nextAfter: listed.nextAfter };
  }

  async get(licenceId: string): Promise<AdminDataLicence> {
    const row = await this.settle(await this.licenceOr404(licenceId), new Date());
    const [view] = await this.adminViews([row]);
    return view as AdminDataLicence;
  }

  /**
   * One business's licence, its expiry settled. Another business's is the
   * same 404 as none.
   */
  async ownedSettled(businessId: string, licenceId: string, now: Date): Promise<LicenceRow> {
    const row = await this.store.licence(licenceId);
    if (row?.businessId !== businessId) throw notFound();
    return this.settle(row, now);
  }

  /* --------------------------------------------------------------- licensee */

  async request(
    businessId: string,
    input: DataLicenceRequest,
    actorId: string,
  ): Promise<DataLicence> {
    await this.switchedOn(actorId);
    try {
      await this.businesses.get(businessId);
    } catch {
      throw new DataLicensingRejectedError('not_found', 'No such business.');
    }
    const dataset = await this.store.dataset(input.datasetId);
    if (dataset === null) throw new DataLicensingRejectedError('not_found', 'No such dataset.');
    if (dataset.status !== 'published') {
      throw new DataLicensingRejectedError('not_published', 'That dataset is not offered.');
    }
    const row = await this.uniquely(() =>
      this.store.transaction((manager) =>
        this.store.insertLicence(manager, {
          datasetId: dataset.id,
          businessId,
          purpose: input.purpose,
          delivery: input.delivery,
          cadence: input.cadence,
          requestedBy: actorId,
        }),
      ),
    );
    const [view] = await this.views([row]);
    return view as DataLicence;
  }

  async accept(
    businessId: string,
    licenceId: string,
    actorId: string,
    now = new Date(),
  ): Promise<DataLicence> {
    await this.switchedOn(actorId);
    // Asked before the lock (P60): commerce answers whether the acceptor can be charged.
    const canPay = await this.billing.hasSavedMethod(actorId);
    const row = await this.store.transaction(async (manager) => {
      const licence = await this.lockedOwned(manager, businessId, licenceId);
      this.allowed(licence.status, 'accept');
      if ((licence.priceMinor ?? 0) > 0 && !canPay) {
        throw new DataLicensingRejectedError(
          'no_payment_method',
          'Save a card before accepting: this licence’s invoices are charged to it.',
        );
      }
      if (licence.endsAt === null || licence.endsAt.getTime() <= now.getTime()) {
        throw new DataLicensingRejectedError(
          'invalid_transition',
          'This offer’s term has already ended; ask for a new one.',
        );
      }
      await this.datasetStillPublished(licence.datasetId, manager);
      return this.change(manager, licence, {
        status: 'active',
        acceptedBy: actorId,
        acceptedAt: now,
        payerUserId: actorId,
      });
    });
    const [view] = await this.views([row]);
    return view as DataLicence;
  }

  async withdraw(businessId: string, licenceId: string, actorId: string): Promise<DataLicence> {
    const row = await this.store.transaction(async (manager) => {
      const licence = await this.lockedOwned(manager, businessId, licenceId);
      this.allowed(licence.status, 'withdraw');
      return this.change(manager, licence, {
        status: 'withdrawn',
        decidedBy: actorId,
        endedAt: new Date(),
      });
    });
    const [view] = await this.views([row]);
    return view as DataLicence;
  }

  /* ------------------------------------------------------------------ admin */

  async offer(
    licenceId: string,
    offer: DataLicenceOffer,
    actorId: string,
  ): Promise<AdminDataLicence> {
    await this.switchedOn(actorId);
    const row = await this.store.transaction(async (manager) => {
      const licence = await this.locked(manager, licenceId);
      this.allowed(licence.status, 'offer');
      await this.datasetStillPublished(licence.datasetId, manager);
      const now = new Date();
      const changed = await this.change(manager, licence, {
        status: 'offered',
        delivery: offer.delivery,
        cadence: offer.cadence,
        startsAt: new Date(offer.startsAt),
        endsAt: new Date(offer.endsAt),
        priceMinor: offer.priceMinor,
        currency: offer.currency,
        terms: offer.terms,
        offeredBy: actorId,
        offeredAt: now,
      });
      await this.record(
        manager,
        actorId,
        DATA_LICENSING_AUDIT_ACTIONS.licenceOffer,
        licence,
        changed,
      );
      return changed;
    });
    const [view] = await this.adminViews([row]);
    return view as AdminDataLicence;
  }

  async decline(licenceId: string, note: string, actorId: string): Promise<AdminDataLicence> {
    return this.end(
      licenceId,
      'decline',
      note,
      actorId,
      DATA_LICENSING_AUDIT_ACTIONS.licenceDecline,
    );
  }

  async terminate(licenceId: string, note: string, actorId: string): Promise<AdminDataLicence> {
    return this.end(
      licenceId,
      'terminate',
      note,
      actorId,
      DATA_LICENSING_AUDIT_ACTIONS.licenceTerminate,
    );
  }

  /* ---------------------------------------------------------------- helpers */

  private async end(
    licenceId: string,
    action: 'decline' | 'terminate',
    note: string,
    actorId: string,
    auditAction: string,
  ): Promise<AdminDataLicence> {
    const row = await this.store.transaction(async (manager) => {
      const licence = await this.locked(manager, licenceId);
      const to = this.allowed(licence.status, action);
      const changed = await this.change(manager, licence, {
        status: to,
        decisionNote: note,
        decidedBy: actorId,
        endedAt: new Date(),
      });
      await this.record(manager, actorId, auditAction, licence, changed);
      return changed;
    });
    const [view] = await this.adminViews([row]);
    return view as AdminDataLicence;
  }

  /**
   * An active licence whose term has run out becomes `expired` when it is
   * next read. Its end is the term's end, not the instant somebody looked.
   */
  private async settle(row: LicenceRow, now: Date): Promise<LicenceRow> {
    if (row.status !== 'active' || row.endsAt === null || now.getTime() < row.endsAt.getTime()) {
      return row;
    }
    const endsAt = row.endsAt;
    const expired = await this.store.transaction((manager) =>
      this.store.changeLicence(manager, row.id, 'active', { status: 'expired', endedAt: endsAt }),
    );
    // Somebody else settled or terminated it first: read what they wrote.
    return expired ?? (await this.licenceOr404(row.id));
  }

  private async listRows(
    filter: {
      readonly businessId: string | null;
      readonly datasetId: string | null;
      readonly status: DataLicenceStatus | null;
    } & Page,
  ): Promise<{ rows: LicenceRow[]; nextAfter: string | null }> {
    const rows = await this.store.licences({ ...filter, limit: filter.limit + 1 });
    const page = rows.slice(0, filter.limit);
    const now = new Date();
    const settled: LicenceRow[] = [];
    for (const row of page) {
      // oxlint-disable-next-line no-await-in-loop -- at most one write per expired row on the page.
      settled.push(await this.settle(row, now));
    }
    return {
      rows: settled,
      nextAfter: rows.length > filter.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  private async licenceOr404(licenceId: string): Promise<LicenceRow> {
    const row = await this.store.licence(licenceId);
    if (row === null) throw notFound();
    return row;
  }

  private async locked(manager: EntityManager, licenceId: string): Promise<LicenceRow> {
    const row = await this.store.licence(licenceId, manager, true);
    if (row === null) throw notFound();
    return row;
  }

  private async lockedOwned(
    manager: EntityManager,
    businessId: string,
    licenceId: string,
  ): Promise<LicenceRow> {
    const row = await this.locked(manager, licenceId);
    if (row.businessId !== businessId) throw notFound();
    return row;
  }

  private allowed(from: DataLicenceStatus, action: DataLicenceAction): DataLicenceStatus {
    const to = dataLicenceTransition(from, action);
    if (to === null) {
      throw new DataLicensingRejectedError(
        'invalid_transition',
        `A ${from} licence cannot be ${PAST[action]}.`,
      );
    }
    return to;
  }

  private async change(
    manager: EntityManager,
    licence: LicenceRow,
    change: LicenceChange,
  ): Promise<LicenceRow> {
    const changed = await this.store.changeLicence(manager, licence.id, licence.status, change);
    // The row is locked; a miss means it moved under the lock, which it cannot.
    if (changed === null) throw new Error('data_licences: a locked licence moved');
    return changed;
  }

  private async datasetStillPublished(datasetId: string, manager: EntityManager): Promise<void> {
    const dataset = await this.store.dataset(datasetId, manager);
    if (dataset?.status !== 'published') {
      throw new DataLicensingRejectedError('not_published', 'That dataset is no longer offered.');
    }
  }

  private async switchedOn(userId: string): Promise<void> {
    if (!(await this.flags.isOn('data_licensing', { userId }))) {
      throw new DataLicensingRejectedError('switched_off', 'Data licensing is switched off.');
    }
  }

  private async uniquely<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if ((error as { constraint?: unknown }).constraint === ONE_OPEN_LICENCE) {
        throw new DataLicensingRejectedError(
          'already_licensed',
          'This business already has an open request or licence for that dataset.',
        );
      }
      throw error;
    }
  }

  private async record(
    manager: EntityManager,
    actorId: string,
    action: string,
    before: LicenceRow,
    after: LicenceRow,
  ): Promise<void> {
    await this.audit.record(
      {
        actorId,
        action,
        entityType: DATA_LICENSING_AUDIT_ENTITY_TYPES.licence,
        entityId: after.id,
        before: termsOf(before),
        after: termsOf(after),
      },
      manager,
    );
  }

  private async titles(rows: readonly LicenceRow[]): Promise<Map<string, string>> {
    const datasets = await this.store.datasetsByIds([...new Set(rows.map((row) => row.datasetId))]);
    return new Map(datasets.map((dataset) => [dataset.id, dataset.title]));
  }

  private async views(rows: readonly LicenceRow[]): Promise<DataLicence[]> {
    const titles = await this.titles(rows);
    const now = new Date();
    return rows.map((row) => licenceView(row, titles.get(row.datasetId) ?? '', now));
  }

  private async adminViews(rows: readonly LicenceRow[]): Promise<AdminDataLicence[]> {
    const titles = await this.titles(rows);
    const now = new Date();
    return rows.map((row) => ({
      ...licenceView(row, titles.get(row.datasetId) ?? '', now),
      payerUserId: row.payerUserId,
      requestedBy: row.requestedBy,
      offeredBy: row.offeredBy,
      acceptedBy: row.acceptedBy,
      decidedBy: row.decidedBy,
    }));
  }
}

function notFound(): DataLicensingRejectedError {
  return new DataLicensingRejectedError('not_found', 'No such licence.');
}

/** What an audit row keeps of a licence: its state and its terms. */
function termsOf(row: LicenceRow): Record<string, unknown> {
  return {
    status: row.status,
    delivery: row.delivery,
    cadence: row.cadence,
    startsAt: row.startsAt?.toISOString() ?? null,
    endsAt: row.endsAt?.toISOString() ?? null,
    priceMinor: row.priceMinor,
    currency: row.currency,
    terms: row.terms,
    decisionNote: row.decisionNote,
  };
}

export function licenceView(row: LicenceRow, datasetTitle: string, now: Date): DataLicence {
  return {
    id: row.id,
    datasetId: row.datasetId,
    datasetTitle,
    businessId: row.businessId,
    status: row.status,
    purpose: row.purpose,
    delivery: row.delivery,
    cadence: row.cadence,
    startsAt: row.startsAt?.toISOString() ?? null,
    endsAt: row.endsAt?.toISOString() ?? null,
    priceMinor: row.priceMinor,
    currency: row.currency,
    terms: row.terms,
    decisionNote: row.decisionNote,
    requestedAt: row.requestedAt.toISOString(),
    offeredAt: row.offeredAt?.toISOString() ?? null,
    acceptedAt: row.acceptedAt?.toISOString() ?? null,
    endedAt: row.endedAt?.toISOString() ?? null,
    inForce: dataLicenceInForce(row, now),
    billingStatus: row.billingStatus,
  };
}
