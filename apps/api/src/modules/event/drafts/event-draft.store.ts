/**
 * Every statement that touches `event_drafts`.
 *
 * The `ProductStore` arrangement and its four rules, unchanged: the repository
 * where the ORM has an expression for it, explicit SQL where it does not, every
 * value a bind parameter, and an optional `EntityManager` per call so P43 can
 * convert a draft inside the transaction that writes the `events` and
 * `event_themes` rows — which is the reason the parameter is here before
 * anything in this prompt needs it.
 *
 * One method uses raw SQL and it is the one that has to: `findOpen` selects on
 * `converted_event_id IS NULL`, which is the same predicate the partial unique
 * index carries, and writing it through the query builder would make it easy
 * for the two to drift into a `SELECT` that does not match the constraint it is
 * anticipating.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type { EventDraftType } from '@jeiger/contracts';

import { EventDraftRow } from '../entities/event-draft.entity.js';

/** What a new draft is built from. Every field derived by the service. */
export interface NewEventDraft {
  readonly createdBy: string;
  readonly type: EventDraftType;
  readonly fromProductId: string | null;
  readonly themeProductIds: readonly string[];
  readonly venueBusinessId: string | null;
  readonly categoryId: string | null;
  readonly currency: string;
  /** P69. Both set on a *Suggest a Date* draft, both null otherwise. */
  readonly matchId?: string | null;
  readonly inviteeUserId?: string | null;
}

@Injectable()
export class EventDraftStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  async findById(id: string, manager?: EntityManager): Promise<EventDraftRow | undefined> {
    return (
      (await this.manager(manager).getRepository(EventDraftRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  /**
   * The open draft for one person, source and type — the partial index's row.
   *
   * "Open" is `converted_event_id IS NULL`, exactly as `event_drafts_open_unique`
   * defines it, and the source is `(from_product_id, match_id)` compared with
   * `IS NOT DISTINCT FROM` because the index is `NULLS NOT DISTINCT` (P69) — so
   * this returns the row the index would refuse a duplicate of and never one
   * P43 has already turned into an event.
   */
  async findOpen(
    createdBy: string,
    source: { readonly fromProductId: string | null; readonly matchId: string | null },
    type: EventDraftType,
    manager?: EntityManager,
  ): Promise<EventDraftRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(EventDraftRow)
        .createQueryBuilder('d')
        .where('d.created_by = :createdBy', { createdBy })
        .andWhere('d.from_product_id IS NOT DISTINCT FROM CAST(:fromProductId AS uuid)', {
          fromProductId: source.fromProductId,
        })
        .andWhere('d.match_id IS NOT DISTINCT FROM CAST(:matchId AS uuid)', {
          matchId: source.matchId,
        })
        .andWhere('d.type = :type', { type })
        .andWhere('d.converted_event_id IS NULL')
        .getOne()) ?? undefined
    );
  }

  /*
   * TASK-294 · the combination a Create Event press named. Raw SQL by column
   * name: `EventDraftRow` maps neither column, so the suites that load it keep
   * their schema.
   */

  async setFromVariant(
    draftId: string,
    variant: { readonly id: string; readonly label: string },
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager).query(
      `UPDATE event_drafts SET from_variant_id = $2, from_variant_label = $3 WHERE id = $1`,
      [draftId, variant.id, variant.label],
    );
  }

  async fromVariantOf(
    draftId: string,
    manager?: EntityManager,
  ): Promise<{ id: string; label: string } | null> {
    const rows = (await this.manager(manager).query(
      `SELECT from_variant_id, from_variant_label FROM event_drafts
        WHERE id = $1 AND from_variant_id IS NOT NULL`,
      [draftId],
    )) as { from_variant_id: string; from_variant_label: string }[];
    const row = rows[0];
    return row === undefined ? null : { id: row.from_variant_id, label: row.from_variant_label };
  }

  async insert(draft: NewEventDraft, manager?: EntityManager): Promise<EventDraftRow> {
    const repository = this.manager(manager).getRepository(EventDraftRow);
    return repository.save(
      repository.create({
        createdBy: draft.createdBy,
        type: draft.type,
        fromProductId: draft.fromProductId,
        themeProductIds: [...draft.themeProductIds],
        venueBusinessId: draft.venueBusinessId,
        categoryId: draft.categoryId,
        currency: draft.currency,
        matchId: draft.matchId ?? null,
        inviteeUserId: draft.inviteeUserId ?? null,
      }),
    );
  }

  /** One account's open drafts, newest first. The index answers the order. */
  async listForUser(
    createdBy: string,
    limit: number,
    manager?: EntityManager,
  ): Promise<EventDraftRow[]> {
    return this.manager(manager)
      .getRepository(EventDraftRow)
      .createQueryBuilder('d')
      .where('d.created_by = :createdBy', { createdBy })
      .andWhere('d.converted_event_id IS NULL')
      .orderBy('d.created_at', 'DESC')
      .addOrderBy('d.id', 'DESC')
      .limit(limit)
      .getMany();
  }

  /** P43. Point an open draft at a different venue the caller preselected. */
  async setVenue(id: string, venueBusinessId: string, manager?: EntityManager): Promise<void> {
    await this.manager(manager).getRepository(EventDraftRow).update({ id }, { venueBusinessId });
  }

  /**
   * P43. Stamp a draft as converted, in the transaction that wrote the event.
   *
   * Conditional on the draft still being open, and reports whether it was: two
   * submits of one form race, and the loser must not produce a second event
   * from a draft the winner already consumed.
   */
  async markConverted(id: string, eventId: string, manager: EntityManager): Promise<boolean> {
    const result = await manager
      .getRepository(EventDraftRow)
      .createQueryBuilder()
      .update()
      .set({ convertedEventId: eventId })
      .where('id = :id', { id })
      .andWhere('converted_event_id IS NULL')
      .execute();
    return (result.affected ?? 0) === 1;
  }

  async remove(id: string, manager?: EntityManager): Promise<void> {
    await this.manager(manager).getRepository(EventDraftRow).delete({ id });
  }

  /**
   * Every draft of one account — `AUTH-6` erasure and export.
   *
   * Converted drafts included, unlike every other read here: an erasure removes
   * what a person left behind whether or not they finished with it, and the
   * export is "everything JEIGER holds about me".
   */
  async allForUser(createdBy: string, manager?: EntityManager): Promise<EventDraftRow[]> {
    return this.manager(manager)
      .getRepository(EventDraftRow)
      .find({ where: { createdBy }, order: { createdAt: 'ASC' } });
  }

  /** `AUTH-6` erasure. Returns how many rows went, so the audit receipt can say. */
  async deleteForUser(createdBy: string, manager?: EntityManager): Promise<number> {
    const result = await this.manager(manager).getRepository(EventDraftRow).delete({ createdBy });
    return result.affected ?? 0;
  }
}
