/**
 * The SDK licence manager (TASK-107c · `MON-4`; feature map §39 "SDK license
 * manager"; ADR-172 §1, §2).
 *
 * JEIGER issues a licence `draft` to a licensee — a live **business
 * `integration` partner** (q1187), read through `SDK_LICENSEES` — and opens it
 * once that partner is active. A licence covers engines, a per-minute rate
 * limit its keys share and a term of UTC days (q1188); it is in force while
 * `active` and inside its term (`sdkLicenceInForce`).
 *
 * The licensee's dashboard reaches a licence only through {@link heldBy}: the
 * business's live partner must be the licence's partner, and any other
 * licence — however its id was learned — is the same `not_found` as none
 * (ADR-011 §6's isolation rule, applied here).
 *
 * Every write is audited in its own transaction. The `sdk_licensing` flag is
 * asked when a licence is issued; suspending and ending are never gated, so a
 * switch turned off cannot stop JEIGER stopping a licensee.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  sdkEnginesInOrder,
  sdkLicenceActionNeedsReason,
  sdkLicenceInForce,
  sdkLicenceTransition,
  type SdkLicence,
  type SdkLicenceInput,
  type SdkLicenceList,
  type SdkLicenceState,
  type SdkLicenceTransition,
  type SdkLicenceUpdate,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import {
  SDK_LICENSEES,
  type SdkLicensee,
  type SdkLicenseesPort,
} from '../affiliates/sdk-licensees.port.js';
import { SDK_AUDIT, SDK_AUDIT_ENTITY } from './sdk.constants.js';
import { SdkStore } from './sdk.store.js';
import { SdkRejectedError, type SdkLicenceRow } from './sdk.types.js';

export function toSdkLicence(row: SdkLicenceRow, now: Date): SdkLicence {
  return {
    id: row.id,
    partnerId: row.partnerId,
    name: row.name,
    engines: sdkEnginesInOrder(row.engines),
    rateLimitPerMinute: row.rateLimitPerMinute,
    startsOn: row.startsOn,
    endsOn: row.endsOn,
    state: row.state,
    stateReason: row.stateReason,
    inForce: sdkLicenceInForce(row, now),
    billingStatus: row.billingStatus,
    payerUserId: row.payerUserId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** A licensee is a business `integration` partner that is not terminated (q1187). */
export function mayHoldLicence(partner: SdkLicensee | null): partner is SdkLicensee {
  return (
    partner !== null &&
    partner.kind === 'integration' &&
    partner.businessId !== null &&
    partner.state !== 'terminated'
  );
}

@Injectable()
export class SdkLicencesService {
  constructor(
    private readonly store: SdkStore,
    private readonly audit: AuditService,
    private readonly flags: FlagsService,
    @Inject(SDK_LICENSEES) private readonly licensees: SdkLicenseesPort,
  ) {}

  /* ------------------------------------------------------------ the console */

  async list(
    filter: {
      readonly state: SdkLicenceState | null;
      readonly partnerId: string | null;
      readonly after: string | null;
      readonly limit: number;
    },
    now = new Date(),
  ): Promise<SdkLicenceList> {
    const rows = await this.store.licences({ ...filter, limit: filter.limit + 1 });
    const page = rows.slice(0, filter.limit);
    return {
      items: page.map((row) => toSdkLicence(row, now)),
      nextAfter: rows.length > filter.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async get(id: string, now = new Date()): Promise<SdkLicence> {
    return toSdkLicence(await this.row(id), now);
  }

  async row(id: string): Promise<SdkLicenceRow> {
    const row = await this.store.licence(id);
    if (row === null) throw new SdkRejectedError('not_found', 'No such licence.');
    return row;
  }

  async create(input: SdkLicenceInput, actorId: string, now = new Date()): Promise<SdkLicence> {
    if (!(await this.flags.isOn('sdk_licensing'))) {
      throw new SdkRejectedError('switched_off', 'SDK licensing is switched off.');
    }
    const partner = await this.licensees.partner(input.partnerId);
    if (!mayHoldLicence(partner)) {
      throw new SdkRejectedError(
        'not_licensee',
        'A licence is issued to a live `integration` partner that is a business.',
      );
    }

    const created = await this.store.transaction(async (manager) => {
      const row = await this.store.insertLicence(
        manager,
        { ...input, engines: sdkEnginesInOrder(input.engines) },
        actorId,
      );
      await this.audit.record(
        {
          actorId,
          action: SDK_AUDIT.create,
          entityType: SDK_AUDIT_ENTITY.licence,
          entityId: row.id,
          before: null,
          after: toSdkLicence(row, now),
        },
        manager,
      );
      return row;
    });
    return toSdkLicence(created, now);
  }

  /** The terms, replaced. An ended licence never changes. */
  async update(
    id: string,
    input: SdkLicenceUpdate,
    actorId: string,
    now = new Date(),
  ): Promise<SdkLicence> {
    const updated = await this.store.transaction(async (manager) => {
      const before = await this.store.licence(id, manager, true);
      if (before === null) throw new SdkRejectedError('not_found', 'No such licence.');
      if (before.state === 'ended') {
        throw new SdkRejectedError('licence_ended', 'An ended licence never changes.');
      }
      const row = await this.store.updateTerms(
        manager,
        id,
        { ...input, engines: sdkEnginesInOrder(input.engines) },
        actorId,
      );
      await this.audit.record(
        {
          actorId,
          action: SDK_AUDIT.update,
          entityType: SDK_AUDIT_ENTITY.licence,
          entityId: id,
          before: toSdkLicence(before, now),
          after: toSdkLicence(row, now),
        },
        manager,
      );
      return row;
    });
    return toSdkLicence(updated, now);
  }

  async transition(
    id: string,
    input: SdkLicenceTransition,
    actorId: string,
    now = new Date(),
  ): Promise<SdkLicence> {
    if (sdkLicenceActionNeedsReason(input.action) && input.reason === null) {
      throw new SdkRejectedError('reason_required', `To ${input.action} a licence, say why.`);
    }
    // Opening asks the partner first, outside the lock (P60).
    const current = await this.row(id);
    if (input.action === 'activate' || input.action === 'reinstate') {
      const partner = await this.licensees.partner(current.partnerId);
      if (!mayHoldLicence(partner) || partner.state !== 'active') {
        throw new SdkRejectedError(
          'licensee_not_active',
          'A licence opens only while its licensee partner is active.',
        );
      }
    }

    const moved = await this.store.transaction(async (manager) => {
      const before = await this.store.licence(id, manager, true);
      if (before === null) throw new SdkRejectedError('not_found', 'No such licence.');
      const next = sdkLicenceTransition(before.state, input.action);
      if (next === null) {
        throw new SdkRejectedError(
          'invalid_transition',
          `A ${before.state} licence cannot ${input.action}.`,
        );
      }
      const reason = next === 'suspended' || next === 'ended' ? input.reason : null;
      const row = await this.store.setState(manager, id, next, reason, actorId);
      await this.audit.record(
        {
          actorId,
          action: SDK_AUDIT.transition,
          entityType: SDK_AUDIT_ENTITY.licence,
          entityId: id,
          before: { state: before.state, stateReason: before.stateReason },
          after: { state: row.state, stateReason: row.stateReason, action: input.action },
        },
        manager,
      );
      return row;
    });
    return toSdkLicence(moved, now);
  }

  /* ----------------------------------------------------------- the licensee */

  /** The licences a business holds, newest first; empty when it is no licensee. */
  async heldList(
    businessId: string,
    page: { readonly after: string | null; readonly limit: number },
    now = new Date(),
  ): Promise<SdkLicenceList> {
    const partner = await this.licensees.partnerOfBusiness(businessId);
    if (!mayHoldLicence(partner)) return { items: [], nextAfter: null };
    return this.list({ state: null, partnerId: partner.partnerId, ...page }, now);
  }

  /** A licence the business holds — another business's is the same 404 as none. */
  async heldBy(businessId: string, licenceId: string): Promise<SdkLicenceRow> {
    const [partner, row] = await Promise.all([
      this.licensees.partnerOfBusiness(businessId),
      this.store.licence(licenceId),
    ]);
    if (row === null || !mayHoldLicence(partner) || row.partnerId !== partner.partnerId) {
      throw new SdkRejectedError('not_found', 'No such licence held here.');
    }
    return row;
  }
}
