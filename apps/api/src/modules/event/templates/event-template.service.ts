/**
 * Event templates: create, save a version, apply, delete (P87b · `EVT-10`,
 * feature map §11 row 13; ADR-107).
 *
 * ## Applying asks twice
 *
 * `POST /me/event-templates/:id/apply` carries
 * `@Requires('event.create.template')`, which is the capability §29 sells as
 * "Pro templates" and, through `event_templates`' `gates`, the flag as well.
 * That is **not** the capability to run a fundraiser. So the kind the blueprint
 * produces is asked a second time, service-side, with the pipeline's own reason
 * — `EventCapabilities.assertEventKind` — because a template must not be a way
 * round the gate on the kind it produces. It is the rule this module already
 * applies to a format and a price, one key further out.
 *
 * Both questions are asked **before** anything is locked (P60), and the create
 * that follows re-applies every substantive rule itself: the venue is verified,
 * the themes are live products, the topics are within the cap, the group is
 * approved and the text is inside the configured limits. A template is a set of
 * saved answers, never a set of saved permissions — a venue that stopped being
 * bookable in March refuses in September, at the act.
 *
 * ## Saving a version
 *
 * The lock, the bump and the insert are one transaction: `EventTemplateStore.lock`
 * takes `FOR UPDATE` on the parent, `bumpVersion` allocates the next number with
 * an `UPDATE … RETURNING` under it (P58's sequence rule — a count of children is
 * derivable and therefore raceable), and the body goes in beside it. Two tabs
 * saving at once get 2 and 3.
 *
 * ## What the cap counts
 *
 * `event.max_templates` bounds how many blueprints one account **keeps**. It is
 * counted inside the transaction that inserts, so two concurrent creates at the
 * ceiling cannot both pass; and it bounds nothing about applying, because
 * whether a template may be used at all is the entitlement and the flag.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  eventTemplateContent,
  eventTemplateEventFields,
  type CreatableEventType,
  type EventTemplate,
  type EventTemplateContent,
  type EventTemplateContentInput,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { AuditService } from '../../config/audit.service.js';
import { EVENT_AUDIT_ACTIONS, EVENT_ENTITY_TYPES } from '../event.constants.js';
import { EventRejectedError } from '../event-errors.js';
import { EventCapabilities } from '../gating/event-capabilities.service.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventService, type EventActor } from '../lifecycle/event.service.js';
import { EventTemplateStore } from './event-template.store.js';

/** A body an older build wrote that no longer matches the schema. */
function unreadable(): EventRejectedError {
  return new EventRejectedError(
    'invalid',
    'This template was saved by an older version of JEIGER and cannot be read. Save it again.',
  );
}

/** What the write routes hand in. */
export interface EventTemplateWrite {
  readonly name?: string;
  readonly content?: EventTemplateContentInput;
}

/** What applying a template takes beyond the blueprint itself. */
export interface ApplyEventTemplate {
  readonly startsAt?: string;
  readonly groupId?: string;
}

/** A page of one account's templates. */
export interface EventTemplatePageResult {
  readonly items: EventTemplate[];
  readonly total: number;
  readonly max: number;
}

@Injectable()
export class EventTemplateService {
  constructor(
    private readonly store: EventTemplateStore,
    private readonly events: EventService,
    private readonly capabilities: EventCapabilities,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  /* ------------------------------------------------------------------ reads */

  async list(
    ownerUserId: string,
    page: { readonly limit: number; readonly offset: number },
  ): Promise<EventTemplatePageResult> {
    const [{ rows, total }, max] = await Promise.all([
      this.store.listFor(ownerUserId, page),
      this.maxTemplates(),
    ]);
    const [counts, bodies] = await Promise.all([
      this.store.appliedCounts(rows.map((row) => row.id)),
      // One query for the page's bodies rather than one per row.
      this.store.currentVersionsOf(rows),
    ]);
    const items = rows.map((row) =>
      this.viewWith(row, counts.get(row.id) ?? 0, bodies.get(row.id)),
    );
    return { items, total, max };
  }

  /** One template and every version of it. A template that is not yours is a 404. */
  async read(ownerUserId: string, templateId: string): Promise<EventTemplate> {
    const row = await this.own(ownerUserId, templateId);
    const [versions, counts] = await Promise.all([
      this.store.versionsOf(templateId),
      this.store.appliedCounts([templateId]),
    ]);
    return {
      ...(await this.view(row, counts.get(templateId) ?? 0)),
      versions: versions.map((version) => ({
        version: version.version,
        content: version.content,
        createdAt: version.createdAt.toISOString(),
      })),
    };
  }

  /* ----------------------------------------------------------------- writes */

  async create(
    ownerUserId: string,
    input: {
      readonly name: string;
      readonly producesType: CreatableEventType;
      readonly content?: EventTemplateContentInput;
    },
  ): Promise<EventTemplate> {
    const max = await this.maxTemplates();
    const content = eventTemplateContent(input.content ?? {});

    const row = await this.dataSource.transaction(async (manager) => {
      // Counted inside the transaction, so two creates at the ceiling cannot both pass.
      const kept = await this.store.countFor(ownerUserId, manager);
      if (kept >= max) {
        throw new EventRejectedError(
          'too_many',
          `You may keep ${max} event templates. Delete one to make another.`,
          { limit: max },
        );
      }
      return this.store.insert(
        { ownerUserId, name: input.name.trim(), producesType: input.producesType },
        content,
        manager,
      );
    });

    // The body is in hand; reading it back would be a round trip for nothing.
    return this.viewWith(row, 0, content);
  }

  /**
   * Save the next version, the name, or both.
   *
   * A write that changes only the name still bumps the version: the version is
   * the identity of a saved state of the blueprint, and "Quiz night" renamed to
   * "Pub quiz" is a different saved state. A write that changes nothing is
   * refused rather than quietly writing an identical body.
   *
   * A rename carries the **current body** forward, so it needs one — and if the
   * current body no longer parses it is **refused**, with `apply`'s message.
   * Writing an empty blueprint as the next version would be a rename that
   * silently threw the template away; the escape hatch is to send a `content`,
   * which is what "save it again" means.
   */
  async save(
    ownerUserId: string,
    templateId: string,
    write: EventTemplateWrite,
  ): Promise<EventTemplate> {
    if (write.name === undefined && write.content === undefined) {
      throw new EventRejectedError('invalid', 'Send a name, content, or both.');
    }

    const saved = await this.dataSource.transaction(async (manager) => {
      const row = await this.store.lock(templateId, manager);
      if (row === undefined || row.ownerUserId !== ownerUserId) {
        throw new EventRejectedError('not_found', 'No such event template.');
      }

      let current: EventTemplateContent;
      if (write.content === undefined) {
        const carried = await this.store.versionOf(templateId, row.version, manager);
        if (carried === undefined) throw unreadable();
        current = carried;
      } else {
        current = eventTemplateContent(write.content);
      }

      const version = await this.store.bumpVersion(templateId, manager);
      await this.store.insertVersion(templateId, version, current, ownerUserId, manager);
      if (write.name !== undefined) {
        await this.store.rename(templateId, write.name.trim(), manager);
      }

      return { row: { ...row, version, name: write.name?.trim() ?? row.name }, content: current };
    });

    const counts = await this.store.appliedCounts([templateId]);
    return this.viewWith(saved.row, counts.get(templateId) ?? 0, saved.content);
  }

  async delete(ownerUserId: string, templateId: string): Promise<void> {
    await this.own(ownerUserId, templateId);
    await this.store.delete(templateId);
  }

  /* ------------------------------------------------------------------ apply */

  /**
   * Produce a draft event from the blueprint's current version.
   *
   * The kind's own capability is asked first — see the header — and the event
   * is then created through `EventService.create`, which is what keeps a
   * template from being a second create path with its own idea of the rules.
   * The provenance row is written afterwards and **never fails the create**:
   * the event is the substantive thing, and a missing application row costs a
   * figure on a console (P12's rule for `user_audit_trail`, which is the same
   * shape — a record of something that already happened).
   */
  async apply(actor: EventActor, templateId: string, input: ApplyEventTemplate): Promise<EventRow> {
    const row = await this.own(actor.userId, templateId);
    const content = await this.store.versionOf(templateId, row.version);
    if (content === undefined) throw unreadable();

    // Asked before anything is locked, and with the pipeline's own reason.
    await this.capabilities.assertEventKind(actor.entitlement, row.producesType);

    const created = await this.events.create(actor, {
      type: row.producesType,
      ...eventTemplateEventFields(content),
      ...(input.startsAt === undefined ? {} : { startsAt: input.startsAt }),
      ...(input.groupId === undefined ? {} : { groupId: input.groupId }),
    });

    try {
      await this.dataSource.transaction(async (manager) =>
        this.store.recordApplication(
          { templateId, version: row.version, eventId: created.id, appliedBy: actor.userId },
          manager,
        ),
      );
    } catch {
      // Best-effort: the event exists, and a history failure never fails the
      // thing it records. The count is recomputed from the rows that are there.
    }

    await this.audit.record({
      actorId: actor.userId,
      action: EVENT_AUDIT_ACTIONS.templateApply,
      entityType: EVENT_ENTITY_TYPES.eventTemplate,
      entityId: templateId,
      before: { version: row.version },
      after: { eventId: created.id },
    });

    return created;
  }

  /* --------------------------------------------------------------- internal */

  /** `event.max_templates`, resolved at the brand scope. */
  async maxTemplates(): Promise<number> {
    return this.config.get('event.max_templates', {});
  }

  private async own(
    ownerUserId: string,
    templateId: string,
  ): Promise<{
    id: string;
    ownerUserId: string | null;
    name: string;
    producesType: CreatableEventType;
    version: number;
    createdAt: Date;
    updatedAt: Date;
  }> {
    const row = await this.store.findById(templateId);
    // Somebody else's template does not exist, the way an event they may not
    // see does not (`EventAccess`).
    if (row === undefined || row.ownerUserId !== ownerUserId) {
      throw new EventRejectedError('not_found', 'No such event template.');
    }
    return row;
  }

  private async view(
    row: {
      id: string;
      name: string;
      producesType: CreatableEventType;
      version: number;
      createdAt: Date;
      updatedAt: Date;
    },
    appliedCount: number,
  ): Promise<EventTemplate> {
    return this.viewWith(row, appliedCount, await this.store.versionOf(row.id, row.version));
  }

  private viewWith(
    row: {
      id: string;
      name: string;
      producesType: CreatableEventType;
      version: number;
      createdAt: Date;
      updatedAt: Date;
    },
    appliedCount: number,
    content: EventTemplateContent | undefined,
  ): EventTemplate {
    return {
      id: row.id,
      name: row.name,
      producesType: row.producesType,
      version: row.version,
      // A body that no longer parses reads as an empty blueprint rather than
      // throwing the whole list away; `apply` is where it is refused.
      content: content ?? eventTemplateContent({}),
      appliedCount,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
