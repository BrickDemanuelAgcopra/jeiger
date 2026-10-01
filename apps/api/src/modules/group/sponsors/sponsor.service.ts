/* oxlint-disable no-await-in-loop -- the reorder writes run one at a time on
 * purpose: they are inside one transaction, which is one connection, and
 * `Promise.all` over a single `EntityManager` interleaves statements on it. */
/**
 * Sponsors (P82 · `PAGE-1`; feature map §25 row 5; ADR-090 §5).
 *
 * > "Sponsors (group / network / global): logo, name, URL, description, order,
 * > remove | See | Add/reorder | Approve, file validation, URL policy,
 * > visibility rules"
 *
 * Two parties write here and they are not the same party. An **organizer** adds
 * and reorders sponsors on their own group; an **administrator** approves,
 * rejects and removes any of them, and is the only one who can write a
 * `global` sponsor. The transition machine (`sponsorTransitionAllowed`) is
 * shared, so an organizer's edit and an administrator's decision cannot reach
 * states the other would refuse.
 *
 * ## Why an edit un-approves
 *
 * `approved → pending` is the one transition that looks odd and is the most
 * important: a sponsor is a logo and a link on a page other people's members
 * read, so an approved row that could be edited in place would let anybody who
 * runs a group swap an approved logo for an unapproved one. Editing therefore
 * costs a second look, and the organizer is told so.
 *
 * ## The link is checked by the product's own rule
 *
 * `isProductUrlAllowed` against `sponsor.url_policy`. One URL implementation,
 * two policies — the argument that function's own header makes.
 */

import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  isProductUrlAllowed,
  sponsorScopeViolations,
  sponsorTransitionAllowed,
  type ConfigContext,
  type SponsorScope,
  type SponsorStatus,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { SponsorRow } from './sponsor.entity.js';
import { SponsorStore } from './sponsor.store.js';

/** What a write proposes. */
export interface SponsorWrite {
  readonly name: string;
  readonly logoMediaId: string;
  readonly url: string | null;
  readonly description: string | null;
}

@Injectable()
export class SponsorService {
  constructor(
    private readonly store: SponsorStore,
    private readonly config: ConfigStore,
    private readonly dataSource: DataSource,
  ) {}

  /* ------------------------------------------------------------------ write */

  async create(
    scope: SponsorScope,
    scopeId: string | null,
    write: SponsorWrite,
    actorId: string,
    context: ConfigContext = {},
  ): Promise<SponsorRow> {
    const scopeErrors = sponsorScopeViolations(scope, scopeId);
    if (scopeErrors.length > 0) {
      throw new BadRequestException({
        message: 'That sponsor names the wrong scope.',
        fieldErrors: scopeErrors,
      });
    }
    await this.assertUrlAllowed(write.url, context);

    return this.dataSource.transaction(async (manager) => {
      await this.lockScope(scope, scopeId, manager);
      const maxSponsors = await this.config.get('sponsor.max_per_scope', context);
      if ((await this.store.countLive(scope, scopeId, manager)) >= maxSponsors) {
        throw new ConflictException({
          message: `That page already holds ${String(maxSponsors)} sponsors.`,
          code: 'sponsors_max',
        });
      }

      return this.store.insert(
        {
          scope,
          scopeId,
          name: write.name,
          logoMediaId: write.logoMediaId,
          url: write.url,
          description: write.description,
          // Always `pending`: §25 gives the Super Admin "Approve", and a
          // sponsor that appeared the moment somebody typed it would make that
          // column decorative.
          status: 'pending',
          position: await this.store.countLive(scope, scopeId, manager),
          createdBy: actorId,
        },
        manager,
      );
    });
  }

  /** Edit a sponsor. An approved one goes back into the queue — see the header. */
  async update(
    sponsorId: string,
    write: SponsorWrite,
    context: ConfigContext = {},
  ): Promise<SponsorRow> {
    await this.assertUrlAllowed(write.url, context);

    const updated = await this.dataSource.transaction(async (manager) => {
      const locked = await this.store.lock(sponsorId, manager);
      if (locked === null) throw new NotFoundException('No such sponsor.');
      if (locked.status === 'removed') {
        throw new ConflictException({
          message: 'That sponsor was removed.',
          code: 'sponsor_removed',
        });
      }

      const status: SponsorStatus =
        locked.status === 'approved' && this.changesWhatWasApproved(locked, write)
          ? 'pending'
          : locked.status;

      await this.store.update(
        sponsorId,
        {
          name: write.name,
          logoMediaId: write.logoMediaId,
          url: write.url,
          description: write.description,
          status,
          ...(status === 'pending' && locked.status === 'approved'
            ? { decidedBy: null, decidedAt: null, decisionNote: null }
            : {}),
        },
        manager,
      );
      return this.store.find(sponsorId, manager);
    });

    if (updated === null) throw new NotFoundException('No such sponsor.');
    return updated;
  }

  /**
   * The Super Admin's decision, and the organizer's removal.
   *
   * Only an approval or a rejection is a **decision**, and only a decision says
   * who made it and when — `sponsors_decided_check` holds the row to exactly
   * that. A removal (the owner taking a sponsor down) clears both, as an edit
   * that re-queues one does; stamping it made every removal a 500 until P100i's
   * network screen pressed the button (a group's too, since P82b).
   */
  async decide(
    sponsorId: string,
    to: SponsorStatus,
    note: string | null,
    actorId: string,
  ): Promise<SponsorRow> {
    const decided = await this.dataSource.transaction(async (manager) => {
      const locked = await this.store.lock(sponsorId, manager);
      if (locked === null) throw new NotFoundException('No such sponsor.');
      if (!sponsorTransitionAllowed(locked.status, to)) {
        throw new ConflictException({
          message: `A ${locked.status} sponsor cannot become ${to}.`,
          code: 'sponsor_transition',
        });
      }

      const decision = to === 'approved' || to === 'rejected';
      await this.store.update(
        sponsorId,
        decision
          ? { status: to, decisionNote: note, decidedBy: actorId, decidedAt: new Date() }
          : { status: to, decisionNote: note, decidedBy: null, decidedAt: null },
        manager,
      );
      return this.store.find(sponsorId, manager);
    });

    if (decided === null) throw new NotFoundException('No such sponsor.');
    return decided;
  }

  /**
   * Reorder a page's sponsors.
   *
   * The whole order at once, for the reason `PortfolioService.reorder` gives: a
   * position is only meaningful relative to its siblings.
   */
  async reorder(
    scope: SponsorScope,
    scopeId: string | null,
    sponsorIds: readonly string[],
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await this.lockScope(scope, scopeId, manager);
      const live = await this.store.listForScope(scope, scopeId, [
        'pending',
        'approved',
        'rejected',
      ]);
      const known = new Set(live.map((row) => row.id));
      if (sponsorIds.length !== known.size || sponsorIds.some((id) => !known.has(id))) {
        throw new BadRequestException({
          message: 'Reordering needs every sponsor of this page, exactly once.',
          code: 'reorder_incomplete',
        });
      }
      for (const [index, id] of sponsorIds.entries()) {
        await this.store.update(id, { position: index }, manager);
      }
    });
  }

  /* ------------------------------------------------------------------ reads */

  /** What a viewer sees: approved only, in the owner's order. */
  listPublic(scope: SponsorScope, scopeId: string | null): Promise<SponsorRow[]> {
    return this.store.listForScope(scope, scopeId, ['approved']);
  }

  /** What the organizer sees: everything but the tombstones. */
  listForOwner(scope: SponsorScope, scopeId: string | null): Promise<SponsorRow[]> {
    return this.store.listForScope(scope, scopeId, ['pending', 'approved', 'rejected']);
  }

  async require(sponsorId: string): Promise<SponsorRow> {
    const row = await this.store.find(sponsorId);
    if (row === null) throw new NotFoundException('No such sponsor.');
    return row;
  }

  /** The Super Admin's approval queue. */
  listForReview(
    status: SponsorStatus,
    page: { limit: number; offset: number },
  ): Promise<{ items: SponsorRow[]; total: number }> {
    return this.store.listForReview(status, page);
  }

  /**
   * A sponsor under another group's id is the same 404 as one that never
   * existed — the reason `BusinessPostService.assertBelongsTo` exists: the
   * permission is scoped to `:groupId`, and a child route that never checks the
   * child belongs to the parent undoes that scope.
   */
  async assertBelongsTo(
    sponsorId: string,
    scope: SponsorScope,
    scopeId: string | null,
  ): Promise<void> {
    const row = await this.store.find(sponsorId);
    if (row === null || row.scope !== scope || row.scopeId !== scopeId) {
      throw new NotFoundException('No such sponsor.');
    }
  }

  /* ----------------------------------------------------------------- helpers */

  /** Only the three things a reader sees put a sponsor back in the queue. */
  private changesWhatWasApproved(row: SponsorRow, write: SponsorWrite): boolean {
    return (
      row.name !== write.name || row.logoMediaId !== write.logoMediaId || row.url !== write.url
    );
  }

  private async assertUrlAllowed(url: string | null, context: ConfigContext): Promise<void> {
    if (url === null) return;
    const policy = await this.config.get('sponsor.url_policy', context);
    if (!isProductUrlAllowed(url, policy)) {
      throw new BadRequestException({
        message: 'That link is not allowed.',
        fieldErrors: [
          { path: 'url', code: 'url_not_allowed', message: 'That link is not allowed.' },
        ],
      });
    }
  }

  /**
   * The page's advisory lock — what makes `sponsor.max_per_scope` and the order
   * real. A sum and an ordering across rows cannot be protected by a row lock on
   * one of them (P44).
   */
  private async lockScope(
    scope: SponsorScope,
    scopeId: string | null,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `sponsors:${scope}:${scopeId ?? 'global'}`,
    ]);
  }
}
