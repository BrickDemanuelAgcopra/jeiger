/**
 * Steps 2 and 5 of PDD §12: template lookup and localization, plus the
 * admin CRUD behind `/admin/notifications/templates`.
 *
 * **Lookup is a locale ladder, not an exact match.** A recipient on `fr-CA`
 * resolves in this order: `fr-CA`, then `fr`, then whatever
 * `notification.default_locale` says (`en` as shipped). That is the whole of
 * localization — three lookups against a primary key — and it is here rather
 * than in the caller so a partially translated catalogue degrades to English
 * per *template* instead of per deployment.
 *
 * A **disabled** template resolves to nothing, and so does one with an empty
 * body. Both are the shipped state of every placeholder in the catalogue, and
 * both mean the same thing to the pipeline: this channel has no message, log it
 * as `no_template` and move on.
 *
 * **Rows are re-validated on read.** They are administrator-supplied, so
 * `NotificationTemplateRecordSchema` runs on the way out as well as on the way
 * in (CLAUDE.md: validate every boundary). A row whose `delay_policy` no longer
 * parses — a shape that changed under a row written months ago — is logged at
 * `error` and treated as absent, so one bad row costs one template rather than
 * every send in the system.
 *
 * **Every admin write is audited inside its own transaction** and bumps
 * `version`, which is what the renderer's compiled-template cache is keyed by:
 * an edit is visible on the next send, in every replica, with no invalidation
 * message to lose.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import {
  NotificationTemplateRecordSchema,
  type NotificationChannel,
  type NotificationTemplateRecord,
} from '@jeiger/contracts';

import { AuditService } from '../config/audit.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import { NotificationTemplate } from './entities/notification-template.entity.js';
import { TEMPLATE_AUDIT_ACTIONS, TEMPLATE_AUDIT_ENTITY_TYPE } from './notification.constants.js';
import type { TemplateRow } from './notification.types.js';

/** A resolved template, with the identity the renderer and the log need. */
export interface ResolvedTemplate extends NotificationTemplateRecord {
  readonly key: string;
  readonly channel: NotificationChannel;
  /** The locale the row was actually found at — not the one that was asked for. */
  readonly locale: string;
  readonly version: number;
}

@Injectable()
export class TemplateStore {
  private readonly logger = new Logger(TemplateStore.name);

  constructor(
    @InjectRepository(NotificationTemplate)
    private readonly templates: Repository<NotificationTemplate>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
  ) {}

  /**
   * The locale ladder for one requested locale.
   *
   * Exported behaviour rather than an implementation detail: the admin console
   * shows "this recipient would receive the `en` row", and a test asserts the
   * ladder rather than inferring it from three database rows.
   */
  async localeChain(requested: string | undefined): Promise<readonly string[]> {
    const fallback = await this.config.get('notification.default_locale');
    const chain: string[] = [];

    if (requested !== undefined && requested.length > 0) {
      chain.push(requested);
      const language = requested.split('-')[0];
      if (language !== undefined && language !== requested) chain.push(language);
    }
    if (!chain.includes(fallback)) chain.push(fallback);
    return chain;
  }

  /**
   * Find the template that will actually be used, or `undefined`.
   *
   * One query for the whole ladder rather than one per rung: three round-trips
   * per channel per recipient is what turns a fan-out to fifty people into a
   * hundred and fifty queries.
   */
  async resolve(
    key: string,
    channel: NotificationChannel,
    requestedLocale: string | undefined,
  ): Promise<ResolvedTemplate | undefined> {
    const chain = await this.localeChain(requestedLocale);
    const rows = await this.templates.find({
      where: chain.map((locale) => ({ key, channel, locale })),
    });
    const byLocale = new Map(rows.map((row) => [row.locale, row]));

    for (const locale of chain) {
      const row = byLocale.get(locale);
      if (row === undefined) continue;

      const record = this.recordOf(row);
      if (record === undefined) continue;
      // A disabled template, or one whose copy has not been written, is not a
      // fallback candidate — the ladder keeps looking, so an English row can
      // serve a locale whose translation is still a placeholder.
      if (!record.enabled || record.body.trim().length === 0) continue;

      return {
        key: row.key,
        channel: row.channel,
        locale: row.locale,
        version: row.version,
        ...record,
      };
    }
    return undefined;
  }

  /** Every stored row for one key, for the admin console. */
  async rowsFor(key: string): Promise<TemplateRow[]> {
    const rows = await this.templates.find({
      where: { key },
      order: { channel: 'ASC', locale: 'ASC' },
    });
    return rows.flatMap((row) => {
      const record = this.recordOf(row);
      return record === undefined ? [] : [toTemplateRow(row, record)];
    });
  }

  /** One stored row, or `undefined`. */
  async rowFor(
    key: string,
    channel: NotificationChannel,
    locale: string,
  ): Promise<TemplateRow | undefined> {
    const row = await this.templates.findOne({ where: { key, channel, locale } });
    if (row === null) return undefined;
    const record = this.recordOf(row);
    return record === undefined ? undefined : toTemplateRow(row, record);
  }

  /** Every stored row, for the console's initial load. */
  async allRows(): Promise<TemplateRow[]> {
    const rows = await this.templates.find({
      order: { key: 'ASC', channel: 'ASC', locale: 'ASC' },
    });
    return rows.flatMap((row) => {
      const record = this.recordOf(row);
      return record === undefined ? [] : [toTemplateRow(row, record)];
    });
  }

  /**
   * Write one template and audit it.
   *
   * Returns the previous record so the caller can report the diff without a
   * second read; `undefined` means the row is new.
   */
  async set(
    address: { key: string; channel: NotificationChannel; locale: string },
    record: NotificationTemplateRecord,
    actorId: string | null,
  ): Promise<{ before?: NotificationTemplateRecord; version: number }> {
    return this.dataSource.transaction(async (manager) => {
      // `FOR UPDATE`, as `ConfigStore.set` and `FlagsService.set` do: two
      // administrators saving the same template at once must produce two
      // truthful audit rows and one monotonic version, not two rows both
      // claiming to be version 4.
      const existing = await manager.findOne(NotificationTemplate, {
        where: address,
        lock: { mode: 'pessimistic_write' },
      });
      const previous = existing === null ? undefined : this.recordOf(existing);
      const version = (existing?.version ?? 0) + 1;

      // Parameterised SQL rather than the query builder, for the reason
      // `ConfigStore.set` gives: three of these columns hold arbitrary JSON that
      // `QueryDeepPartialEntity` cannot type, and the upsert has to be one
      // statement or two concurrent writes lose one of the changes.
      await manager.query(
        `INSERT INTO notification_templates
           (key, channel, locale, subject, body, deep_link_tpl, enabled, sender,
            delay_policy, audience_rule, frequency_cap, throttle_json, version, updated_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb, $11::jsonb, $12::jsonb, $13, $14, now())
         ON CONFLICT (key, channel, locale)
         DO UPDATE SET subject = EXCLUDED.subject,
                       body = EXCLUDED.body,
                       deep_link_tpl = EXCLUDED.deep_link_tpl,
                       enabled = EXCLUDED.enabled,
                       sender = EXCLUDED.sender,
                       delay_policy = EXCLUDED.delay_policy,
                       audience_rule = EXCLUDED.audience_rule,
                       frequency_cap = EXCLUDED.frequency_cap,
                       throttle_json = EXCLUDED.throttle_json,
                       version = notification_templates.version + 1,
                       updated_by = EXCLUDED.updated_by,
                       updated_at = now()`,
        [
          address.key,
          address.channel,
          address.locale,
          record.subject,
          record.body,
          record.deepLinkTpl,
          record.enabled,
          record.sender,
          JSON.stringify(record.delayPolicy),
          JSON.stringify(record.audienceRule),
          record.frequencyCap === null ? null : JSON.stringify(record.frequencyCap),
          record.throttle === null ? null : JSON.stringify(record.throttle),
          version,
          actorId,
        ],
      );

      await this.audit.record(
        {
          actorId,
          action: TEMPLATE_AUDIT_ACTIONS.set,
          entityType: TEMPLATE_AUDIT_ENTITY_TYPE,
          entityId: auditEntityId(address),
          before: previous ?? null,
          after: { ...record, version },
        },
        manager,
      );

      return previous === undefined ? { version } : { before: previous, version };
    });
  }

  /**
   * Remove one row and audit it.
   *
   * The template stays *catalogued* — the key is code — so deleting a row means
   * "this channel/locale has no copy", and the next send falls back down the
   * locale ladder or logs `no_template`. Returns `false` when there was no row,
   * which the controller turns into a 404 rather than a silent success.
   */
  async remove(
    address: { key: string; channel: NotificationChannel; locale: string },
    actorId: string | null,
  ): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const existing = await manager.findOne(NotificationTemplate, {
        where: address,
        lock: { mode: 'pessimistic_write' },
      });
      if (existing === null) return false;

      await manager.delete(NotificationTemplate, address);
      await this.audit.record(
        {
          actorId,
          action: TEMPLATE_AUDIT_ACTIONS.delete,
          entityType: TEMPLATE_AUDIT_ENTITY_TYPE,
          entityId: auditEntityId(address),
          before: this.recordOf(existing) ?? null,
          after: null,
        },
        manager,
      );
      return true;
    });
  }

  /**
   * A stored row as a validated record, or `undefined` when it no longer parses.
   *
   * Logged at `error` and treated as absent rather than thrown, for the reason
   * `FlagsService.recordOf` gives: failing the request instead would let one bad
   * row take down every send that touches it.
   */
  private recordOf(row: NotificationTemplate): NotificationTemplateRecord | undefined {
    const parsed = NotificationTemplateRecordSchema.safeParse({
      subject: row.subject,
      body: row.body,
      deepLinkTpl: row.deepLinkTpl,
      enabled: row.enabled,
      sender: row.sender,
      delayPolicy: row.delayPolicy,
      audienceRule: row.audienceRule,
      frequencyCap: row.frequencyCap,
      throttle: row.throttle,
    });
    if (parsed.success) return parsed.data;

    this.logger.error(
      `notification_templates row ${row.key}/${row.channel}/${row.locale} no longer satisfies ` +
        `its schema and is treated as unset: ` +
        parsed.error.issues.map((issue) => issue.message).join('; '),
    );
    return undefined;
  }
}

/** `<key>@<channel>/<locale>` — `admin_audit.entity_id` for a template row. */
export function auditEntityId(address: { key: string; channel: string; locale: string }): string {
  return `${address.key}@${address.channel}/${address.locale}`;
}

function toTemplateRow(row: NotificationTemplate, record: NotificationTemplateRecord): TemplateRow {
  return {
    key: row.key,
    channel: row.channel,
    locale: row.locale,
    version: row.version,
    updatedBy: row.updatedBy,
    updatedAt: row.updatedAt.toISOString(),
    ...record,
  };
}
