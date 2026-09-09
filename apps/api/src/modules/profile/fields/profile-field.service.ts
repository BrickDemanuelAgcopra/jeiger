/**
 * The profile field catalogue (`PROF-3`) — the one thing P18 will ask this
 * module for before it can validate a single answer.
 *
 * `PROF-3` asks for a profile that is catalog-driven from Super Admin, and this
 * is the read and write side of that catalogue. It stores no answers: those are
 * `profile_field_values`, which P18 adds beside this file.
 *
 * Three things worth knowing:
 *
 * **`forCountry()` is the method that matters.** A client rendering a profile
 * form needs to know which fields to show *here* and which of them are
 * mandatory *here*, and `resolveProfileFieldForCountry` — a pure function in
 * `@jeiger/contracts` — is the single answer both this and P18's validator use.
 * Two implementations of "is Opening Moves required" would eventually put a
 * form and its own submit handler in disagreement.
 *
 * **The country comes from the request, not from a parameter.** It is read off
 * `request.geo`, which `GeoContextMiddleware` writes; a caller who could name
 * their own country could ask for the field set of a jurisdiction that offers
 * more, which is exactly what a region rule exists to stop.
 *
 * **Nothing here creates a field.** `key` and `type` fix what a stored answer
 * *means*, so the catalogue is seeded from `PROFILE_FIELDS` and edited
 * afterwards — `POST /admin/profile-fields` does not exist. Adding a field is a
 * catalogue entry and a review, like a config key or a notification template.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  isSensitiveProfileField,
  resolveProfileFieldForCountry,
  type ProfileField,
  type ProfileFieldUpdate,
  type ResolvedProfileField,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ProfileFieldRow } from '../entities/profile-field.entity.js';
import { PROFILE_AUDIT_ACTIONS, PROFILE_ENTITY_TYPES } from '../profile.constants.js';

export class ProfileFieldNotFoundError extends Error {
  constructor(idOrKey: string) {
    super(`No profile field ${idOrKey}.`);
    this.name = 'ProfileFieldNotFoundError';
  }
}

/**
 * A field plus what its region rules say for one caller.
 *
 * `required` is `ResolvedProfileField`'s, not the catalogue's: the point of the
 * resolution is that a field optional everywhere may be mandatory here, and
 * returning both would leave a client to guess which one the form obeys.
 */
export interface ProfileFieldForCountry
  extends Omit<ProfileField, 'required'>, ResolvedProfileField {}

@Injectable()
export class ProfileFieldService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly audit: AuditService,
  ) {}

  /** Every field, in catalogue order — the console's list. */
  async list(): Promise<ProfileField[]> {
    const rows = await this.dataSource
      .getRepository(ProfileFieldRow)
      .find({ order: { position: 'ASC', key: 'ASC' } });
    return rows.map((row) => toField(row));
  }

  async get(id: string): Promise<ProfileField> {
    const row = await this.dataSource.getRepository(ProfileFieldRow).findOne({ where: { id } });
    if (row === null) throw new ProfileFieldNotFoundError(id);
    return toField(row);
  }

  /**
   * One field by its catalogue key.
   *
   * The lookup P18 uses to validate an answer: a value arrives keyed by
   * `birthdate`, not by a uuid the client would have to have fetched first.
   */
  async byKey(key: string): Promise<ProfileField> {
    const row = await this.dataSource.getRepository(ProfileFieldRow).findOne({ where: { key } });
    if (row === null) throw new ProfileFieldNotFoundError(key);
    return toField(row);
  }

  /**
   * The fields this caller is offered, and which of them they must answer.
   *
   * Hidden fields are **omitted rather than flagged**: a client that received
   * them would have to be trusted to leave them out, and a field a jurisdiction
   * forbids collecting is not a field to send over the wire with a boolean
   * beside it.
   */
  async forCountry(country: string | undefined): Promise<ProfileFieldForCountry[]> {
    const fields = await this.list();

    return fields.flatMap((field) => {
      const resolved = resolveProfileFieldForCountry(field, country);
      return resolved.visible ? [{ ...field, ...resolved }] : [];
    });
  }

  /**
   * Edit one field's catalogue entry.
   *
   * Everything `PROF-3` lists is editable — options, visibility,
   * required/optional, region availability, premium and filterable — and
   * nothing else is. `key` and `type` are absent from `ProfileFieldUpdateSchema`
   * because a stored `value_json` is shaped by the type.
   */
  async update(
    id: string,
    input: ProfileFieldUpdate,
    actorId: string | null,
  ): Promise<ProfileField> {
    const repository = this.dataSource.getRepository(ProfileFieldRow);
    const existing = await repository.findOne({ where: { id } });
    if (existing === null) throw new ProfileFieldNotFoundError(id);

    const saved = await this.dataSource.transaction(async (manager) => {
      const scoped = manager.getRepository(ProfileFieldRow);

      const changes: Partial<ProfileFieldRow> = { updatedBy: actorId };
      if (input.label !== undefined) changes.label = input.label;
      if (input.section !== undefined) changes.section = input.section;
      if (input.required !== undefined) changes.required = input.required;
      if (input.filterable !== undefined) changes.filterable = input.filterable;
      if (input.premium !== undefined) changes.premium = input.premium;
      if (input.recSignal !== undefined) changes.recSignal = input.recSignal;
      if (input.visibilityDefault !== undefined) {
        changes.visibilityDefault = input.visibilityDefault;
      }
      if (input.maxSelections !== undefined) changes.maxSelections = input.maxSelections ?? null;
      if (input.unit !== undefined) changes.unit = input.unit ?? null;
      if (input.options !== undefined) changes.options = input.options;
      if (input.regionRules !== undefined) changes.regionRules = input.regionRules;
      if (input.position !== undefined) changes.position = input.position;
      if (input.status !== undefined) changes.status = input.status;

      await scoped.update({ id }, changes);
      const row = await scoped.findOne({ where: { id } });
      if (row === null) throw new ProfileFieldNotFoundError(id);

      await this.audit.record(
        {
          actorId,
          action: PROFILE_AUDIT_ACTIONS.fieldUpdate,
          entityType: PROFILE_ENTITY_TYPES.profileField,
          entityId: id,
          before: toField(existing),
          after: toField(row),
        },
        manager,
      );

      return row;
    });

    return toField(saved);
  }
}

export function toField(row: ProfileFieldRow): ProfileField {
  return {
    id: row.id,
    key: row.key,
    type: row.type,
    label: row.label,
    section: row.section,
    required: row.required,
    filterable: row.filterable,
    premium: row.premium,
    recSignal: row.recSignal,
    // Derived from the key, never a column — see `SENSITIVE_PROFILE_FIELD_KEYS`.
    // A stored `rec_signal` or `visibility_default` that disagreed with the
    // list would be a row an administrator wrote before the rule existed; the
    // P18 migration corrects those, and this is what a client reads.
    sensitive: isSensitiveProfileField(row.key),
    visibilityDefault: row.visibilityDefault,
    maxSelections: row.maxSelections,
    unit: row.unit,
    options: row.options,
    regionRules: row.regionRules,
    position: row.position,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
