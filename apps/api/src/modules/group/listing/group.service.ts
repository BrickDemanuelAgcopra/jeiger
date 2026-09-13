/**
 * The group aggregate: create, edit, privacy, topics, close/restore/delete and
 * transfer (`GRP-1`, `GRP-3`; feature map §10 rows 1, 3 and 5).
 *
 * Six rules carry this file, and each is here rather than in a controller
 * because more than one route depends on it.
 *
 * ## 1. A group's URL is *chosen*, and that changes the whole slug story
 *
 * `BusinessService.uniqueSlug` derives a slug from the name and appends a
 * number on collision, because nobody ever types a business URL. §10 gives a
 * group a "custom URL", so the organizer supplies one and this service
 * *validates* it against `group.slug_rules` — length, shape and the reserved
 * list — and refuses a collision instead of silently making
 * `berlin-bouldering-2`. Somebody who asked for a URL and got a different one
 * would put the first in their flyer.
 *
 * A group created without one falls back to `slugify(name)` with a numeric
 * suffix, because a group must have a URL and the create form may not ask for
 * one.
 *
 * ## 2. `groups.max` is a **limit**, counted inside the transaction
 *
 * The `masonry.featured.buy` shape exactly: the route carries
 * `@Requires('groups.max')`, reads the resolved ceiling off the guard's own
 * decision with `@Entitlement()`, and passes it here — so nothing resolves the
 * capability twice. The count happens inside the transaction that inserts, or
 * two concurrent creates both see "one below the limit". `null` is an unmetered
 * grant and the check is skipped rather than treated as zero.
 *
 * **A consequence worth stating out loud: `groups.max` is an `organizer`-audience
 * key, and `can()` resolves plans by `Principal.userType`. So a `consumer`
 * account is refused with reason `plan`, whatever an administrator puts in the
 * matrix.** That matches feature map §10, whose Consumer column for "Create
 * group" reads "Join, browse" — but it is the same class of trap PRD §12 q216
 * records for business routes, so the module README says it and the staging
 * sweep asserts it.
 *
 * ## 3. Privacy narrows once, and the check is in three places on purpose
 *
 * §10 calls the change to private permanent. {@link setPrivacy} refuses the
 * transition here, `groups_privacy_lock_check` refuses the row in the database,
 * and `groupVisibilityFor` is what actually decides who sees what. Three layers
 * for one rule because the consequence of getting it wrong is a private group's
 * member list becoming public — which is not a thing an apology fixes.
 *
 * ## 4. Every status move goes through `canTransitionGroup`
 *
 * Close, restore, delete, suspend and the approval decision all land on
 * {@link setStatus}, which asks the contracts table. A service that wrote
 * `status = 'closed'` directly would be a seventh place the machine is
 * expressed, and the one that drifts.
 *
 * ## 5. A transfer moves the role, not just the column — and grants before it revokes
 *
 * `primary_organizer_id` and the `group.primary_organizer` grant in `user_roles`
 * are two records of one fact, so both move. A transfer that moved only the
 * column would leave the previous organizer holding every group permission and
 * the new one holding none.
 *
 * They cannot move *atomically*: `RbacService.grant` and `revoke` each open a
 * transaction of their own to write their `admin_audit` row and invalidate the
 * RBAC cache after committing — the arrangement `SubmissionService.grantOwner`
 * records, and the reason it calls them as their own unit. Given that, the
 * ordering picks which failure is survivable, and grant-then-revoke is the one
 * that leaves two organizers rather than none.
 *
 * ## 6. Deleting is soft, and the slug stays taken
 *
 * `status = 'deleted'` with the row intact. Handing
 * `/groups/berlin-bouldering` to somebody else is how a link in a two-year-old
 * email quietly starts pointing at strangers, and `admin_audit` names group ids
 * that must still resolve to something. The rows go for real only when an
 * account erasure takes the memberships and an operator takes the group.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  canTransitionGroup,
  groupSlugProblem,
  isGroupLinkAllowed,
  PRIMARY_ORGANIZER_ROLE,
  type ConfigContext,
  type GroupHiddenSection,
  type GroupMembershipPolicy,
  type GroupSocialLink,
  type GroupStatus,
  type GroupVisibility,
  type Topic,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { RoleGrantRejectedError } from '../../config/rbac/rbac.types.js';
import { LocationService } from '../../geo/locations/location.service.js';
import { CategoryService } from '../../taxonomy/categories/category.service.js';
import { TopicService } from '../../taxonomy/topics/topic.service.js';
import { GROUP_AUDIT_ACTIONS, GROUP_ENTITY_TYPES } from '../group.constants.js';
import { GroupEvents } from '../group.events.js';
import { GroupStore } from '../group.store.js';
import type { GroupRow } from '../entities/group.entity.js';

/** Lower case, unaccented, hyphenated — the fallback when no URL was chosen. */
export function slugifyGroupName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/['’]+/gu, '')
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
}

export class GroupRejectedError extends Error {
  constructor(
    readonly reason:
      | 'not_found'
      | 'slug_taken'
      | 'slug_invalid'
      | 'invalid'
      | 'too_many'
      | 'privacy_locked'
      | 'illegal_transition'
      | 'link_refused'
      | 'not_organizer',
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'GroupRejectedError';
  }
}

/** What the create form supplies. Everything but the name has a default. */
export interface CreateGroupInput {
  readonly name: string;
  readonly slug?: string | undefined;
  readonly description?: string | undefined;
  readonly categoryId?: string | undefined;
  readonly locationId?: string | undefined;
  readonly currency?: string | undefined;
  readonly coverMediaId?: string | undefined;
  readonly socialLinks?: readonly GroupSocialLink[] | undefined;
  readonly topicIds?: readonly string[] | undefined;
  readonly membershipPolicy?: GroupMembershipPolicy | undefined;
  readonly photoRequired?: boolean | undefined;
}

/** What an organizer may change afterwards. Privacy and status are their own routes. */
export interface UpdateGroupInput {
  readonly name?: string | undefined;
  readonly slug?: string | undefined;
  readonly description?: string | null | undefined;
  readonly categoryId?: string | null | undefined;
  readonly locationId?: string | null | undefined;
  readonly currency?: string | undefined;
  readonly coverMediaId?: string | null | undefined;
  readonly socialLinks?: readonly GroupSocialLink[] | undefined;
  readonly membershipPolicy?: GroupMembershipPolicy | undefined;
  readonly photoRequired?: boolean | undefined;
}

export interface PrivacyInput {
  readonly visibility: GroupVisibility;
  readonly hidden: readonly GroupHiddenSection[];
}

/** The default currency when neither the group's location nor the caller names one. */
const FALLBACK_CURRENCY = 'USD';

@Injectable()
export class GroupService {
  private readonly logger = new Logger(GroupService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: GroupStore,
    private readonly config: ConfigStore,
    private readonly rbac: RbacService,
    private readonly audit: AuditService,
    private readonly events: GroupEvents,
    private readonly categories: CategoryService,
    private readonly topics: TopicService,
    private readonly locations: LocationService,
  ) {}

  /*
   * -------------------------------------------------------------------- read
   */

  async get(id: string): Promise<GroupRow> {
    const row = await this.store.findById(id);
    if (row === undefined) throw new GroupRejectedError('not_found', 'No such group.');
    return row;
  }

  async findByIdOrSlug(idOrSlug: string): Promise<GroupRow | undefined> {
    return isUuid(idOrSlug)
      ? this.store.findById(idOrSlug)
      : this.store.findBySlug(idOrSlug.toLowerCase());
  }

  /** The topics attached to a group, through the module that owns them. */
  async topicsOf(groupId: string): Promise<Topic[]> {
    return this.topics.assignedTo('group', groupId);
  }

  /**
   * The config scope a group's rules resolve at.
   *
   * A group's country, from its location's ancestors — the same lookup
   * `BusinessService.configContext` makes, and it fails soft for the same
   * reason: answering with the global default is a better failure than a 500 on
   * a group page.
   */
  async configContext(locationId: string | null): Promise<ConfigContext> {
    if (locationId === null) return {};
    try {
      const ancestors = await this.locations.ancestors(locationId);
      const country = ancestors.find((node) => node.kind === 'country');
      return country?.code == null ? {} : { region: country.code };
    } catch {
      return {};
    }
  }

  /*
   * ------------------------------------------------------------------ create
   */

  /**
   * Create a group.
   *
   * @param limit the `groups.max` ceiling the `can()` pipeline resolved, read
   * off the guard's own decision with `@Entitlement()`. `null` is unmetered.
   * @param status what the group starts as — `pending` or, where
   * `group.approval_required` is off, `approved`. Decided by
   * `GroupApprovalService`, which also writes the reviewer's evidence.
   */
  async create(
    input: CreateGroupInput,
    createdBy: string,
    limit: number | null,
    status: GroupStatus,
    manager?: EntityManager,
  ): Promise<GroupRow> {
    const context = await this.configContext(input.locationId ?? null);
    await this.assertLengths(input.name, input.description, context);
    const socialLinks = await this.assertLinks(input.socialLinks ?? [], context);
    if (input.categoryId !== undefined) await this.categories.get(input.categoryId);

    const currency = input.currency ?? (await this.currencyFor(input.locationId ?? null));

    const run = async (entityManager: EntityManager): Promise<GroupRow> => {
      // Counted inside the transaction that inserts. Outside it, two concurrent
      // creates would both read "one below the limit".
      if (limit !== null) {
        const owned = await this.store.countOwned(createdBy, entityManager);
        if (owned >= limit) {
          throw new GroupRejectedError(
            'too_many',
            `This plan allows ${limit} group${limit === 1 ? '' : 's'} at a time.`,
            { limit, owned },
          );
        }
      }

      const slug = await this.resolveSlug(
        input.slug,
        input.name,
        undefined,
        context,
        entityManager,
      );

      const row = await this.store.insert(
        {
          slug,
          name: input.name,
          description: input.description ?? null,
          categoryId: input.categoryId ?? null,
          locationId: input.locationId ?? null,
          coverMediaId: input.coverMediaId ?? null,
          currency,
          socialLinks: [...socialLinks],
          membershipPolicy: input.membershipPolicy ?? 'open',
          photoRequired: input.photoRequired ?? false,
          status,
          createdBy,
          primaryOrganizerId: createdBy,
        },
        entityManager,
      );

      await this.audit.record(
        {
          actorId: createdBy,
          action: GROUP_AUDIT_ACTIONS.create,
          entityType: GROUP_ENTITY_TYPES.group,
          entityId: row.id,
          before: null,
          after: projectForAudit(row),
        },
        entityManager,
      );

      return row;
    };

    const created =
      manager === undefined ? await this.dataSource.transaction(run) : await run(manager);

    /*
     * The creator becomes the Primary Organizer — as its own unit, after the
     * commit, for the reason `SubmissionService.grantOwner` records:
     * `RbacService.grant` opens a transaction of its own to write its
     * `admin_audit` row and invalidates the RBAC cache *after* committing, and
     * a cache cleared before this insert commits could be refilled from the
     * pre-commit state.
     *
     * The failure mode that leaves is a group whose creator holds no organizer
     * role. Unlike a business, there is no `/team` route to repair it from — so
     * the recovery is `POST /admin/groups/:groupId/transfer`, which exists for
     * §10's "force transfer" and does exactly this job. Logged as an error
     * rather than a warning, because it needs somebody to act.
     */
    await this.grantPrimaryOrganizer(created.id, createdBy, createdBy);

    if (input.topicIds !== undefined && input.topicIds.length > 0) {
      // Outside the transaction: `TopicService.assign` opens its own, and the
      // group is already a valid row without topics. A failure here is a group
      // with no topics rather than a create that rolled back.
      await this.topics.assign('group', created.id, input.topicIds);
    }
    await this.events.updated({ groupId: created.id, change: 'group', actorId: createdBy });
    return created;
  }

  /*
   * ------------------------------------------------------------------ update
   */

  async update(groupId: string, patch: UpdateGroupInput, actorId: string): Promise<GroupRow> {
    const existing = await this.get(groupId);
    const context = await this.configContext(patch.locationId ?? existing.locationId);

    await this.assertLengths(
      patch.name ?? existing.name,
      patch.description === undefined ? existing.description : patch.description,
      context,
    );
    if (patch.categoryId != null) await this.categories.get(patch.categoryId);

    const row: Partial<GroupRow> = {};
    if (patch.name !== undefined) row.name = patch.name;
    if (patch.description !== undefined) row.description = patch.description ?? null;
    if (patch.categoryId !== undefined) row.categoryId = patch.categoryId ?? null;
    if (patch.locationId !== undefined) row.locationId = patch.locationId ?? null;
    if (patch.coverMediaId !== undefined) row.coverMediaId = patch.coverMediaId ?? null;
    if (patch.currency !== undefined) row.currency = patch.currency;
    if (patch.membershipPolicy !== undefined) row.membershipPolicy = patch.membershipPolicy;
    if (patch.photoRequired !== undefined) row.photoRequired = patch.photoRequired;
    if (patch.socialLinks !== undefined) {
      row.socialLinks = [...(await this.assertLinks(patch.socialLinks, context))];
    }
    if (patch.slug !== undefined) {
      row.slug = await this.resolveSlug(patch.slug, existing.name, groupId, context);
    }

    const updated = await this.dataSource.transaction(async (manager) => {
      const saved = await this.store.update(groupId, row, manager);
      if (saved === undefined) throw new GroupRejectedError('not_found', 'No such group.');

      await this.audit.record(
        {
          actorId,
          action: GROUP_AUDIT_ACTIONS.update,
          entityType: GROUP_ENTITY_TYPES.group,
          entityId: groupId,
          before: projectForAudit(existing),
          after: projectForAudit(saved),
        },
        manager,
      );
      return saved;
    });

    await this.events.updated({ groupId, change: 'group', actorId });
    return updated;
  }

  /** Replace the group's topics, enforcing `taxonomy.max_topics_per_group`. */
  async setTopics(groupId: string, topicIds: readonly string[], actorId: string): Promise<Topic[]> {
    const existing = await this.get(groupId);
    const before = await this.topics.assignedTo('group', groupId);

    const assigned = await this.topics.assign('group', groupId, topicIds);

    await this.audit.record({
      actorId,
      action: GROUP_AUDIT_ACTIONS.topicsSet,
      entityType: GROUP_ENTITY_TYPES.group,
      entityId: existing.id,
      before: { topicIds: before.map((topic) => topic.id) },
      after: { topicIds: assigned.map((topic) => topic.id) },
    });
    await this.events.updated({ groupId, change: 'topics', actorId });
    return assigned;
  }

  /*
   * ----------------------------------------------------------------- privacy
   */

  /**
   * Set visibility and the hide options (`GRP-2`).
   *
   * **Going private is one-way.** §10 calls the change permanent, so a group
   * whose `privacy_locked` is set is refused a move back to `public` — and the
   * database refuses the row as well, because the consequence of a bug here is
   * a private group's member list becoming public.
   *
   * The hide options may be changed freely in either direction: they are the
   * *settings* of privacy, not privacy itself, and §10 makes only the
   * public→private step permanent.
   */
  async setPrivacy(groupId: string, input: PrivacyInput, actorId: string): Promise<GroupRow> {
    const existing = await this.get(groupId);

    if (existing.privacyLocked && input.visibility === 'public') {
      throw new GroupRejectedError(
        'privacy_locked',
        'This group was made private, and feature map §10 makes that permanent. It cannot be made public again.',
      );
    }

    const locked = existing.privacyLocked || input.visibility === 'private';

    const updated = await this.dataSource.transaction(async (manager) => {
      const saved = await this.store.update(
        groupId,
        { visibility: input.visibility, hiddenSections: [...input.hidden], privacyLocked: locked },
        manager,
      );
      if (saved === undefined) throw new GroupRejectedError('not_found', 'No such group.');

      await this.audit.record(
        {
          actorId,
          action: GROUP_AUDIT_ACTIONS.privacySet,
          entityType: GROUP_ENTITY_TYPES.group,
          entityId: groupId,
          before: {
            visibility: existing.visibility,
            hidden: existing.hiddenSections,
            locked: existing.privacyLocked,
          },
          after: {
            visibility: saved.visibility,
            hidden: saved.hiddenSections,
            locked: saved.privacyLocked,
          },
        },
        manager,
      );
      return saved;
    });

    // Publishes so the indexer removes the document. A private group that stayed
    // in `group_index` until the next full reindex would be the whole failure
    // this setting exists to prevent.
    await this.events.updated({ groupId, change: 'privacy', actorId });
    return updated;
  }

  /*
   * ------------------------------------------------------------------ status
   */

  /**
   * Move a group through its lifecycle — the single door every status change
   * uses.
   *
   * Close, restore, delete, suspend and the approval decision all arrive here,
   * and every one of them is checked against `canTransitionGroup`. A service
   * that wrote `status` directly would be a second place the machine is
   * expressed, and the one that drifts.
   */
  async setStatus(
    groupId: string,
    to: GroupStatus,
    actorId: string | null,
    options: { readonly note?: string | null; readonly byAdmin?: boolean } = {},
    manager?: EntityManager,
  ): Promise<GroupRow> {
    const existing = await this.store.findById(groupId, manager);
    if (existing === undefined) throw new GroupRejectedError('not_found', 'No such group.');

    if (!canTransitionGroup(existing.status, to)) {
      throw new GroupRejectedError(
        'illegal_transition',
        `A ${existing.status} group cannot become ${to}.`,
        { from: existing.status, to },
      );
    }

    const patch: Partial<GroupRow> = { status: to };
    if (options.note !== undefined) patch.decisionNote = options.note;
    if (actorId !== null) {
      patch.decidedBy = actorId;
      patch.decidedAt = new Date();
    }

    const run = async (entityManager: EntityManager): Promise<GroupRow> => {
      const saved = await this.store.update(groupId, patch, entityManager);
      if (saved === undefined) throw new GroupRejectedError('not_found', 'No such group.');

      await this.audit.record(
        {
          actorId,
          action: GROUP_AUDIT_ACTIONS.statusChange,
          entityType: GROUP_ENTITY_TYPES.group,
          entityId: groupId,
          before: { status: existing.status },
          after: { status: saved.status, note: saved.decisionNote },
        },
        entityManager,
      );
      return saved;
    };

    const updated =
      manager === undefined ? await this.dataSource.transaction(run) : await run(manager);

    await this.events.updated({
      groupId,
      change: 'status',
      actorId,
      ...(options.byAdmin === undefined ? {} : { byAdmin: options.byAdmin }),
    });
    return updated;
  }

  /*
   * ---------------------------------------------------------------- transfer
   */

  /**
   * Hand primary organizership to somebody else (`permission.group.transfer`).
   *
   * The column and the `user_roles` grant are two records of one fact, so they
   * move in one transaction. A transfer that moved only the column would leave
   * the previous organizer holding every group permission and the new one
   * holding none — and nobody would notice until the new organizer tried to
   * change something.
   *
   * The outgoing organizer is **not** demoted to Co-Organizer. §10 says
   * "transfer", and quietly leaving somebody a lesser grant they did not ask
   * for is a decision the product has not made; a new Primary Organizer can
   * grant one in a second call. PRD §12 carries the question.
   */
  async transfer(
    groupId: string,
    toUserId: string,
    actorId: string,
    byAdmin: boolean,
  ): Promise<GroupRow> {
    const existing = await this.get(groupId);
    if (existing.primaryOrganizerId === toUserId) return existing;

    /*
     * Grant first, revoke last, and the *order* is the design.
     *
     * `RbacService.grant` and `revoke` each open a transaction of their own
     * (see `create` for why they are not folded into this one), so the three
     * steps cannot be atomic. Given that, the ordering picks which failure is
     * survivable: grant-then-revoke leaves **two** Primary Organizers if the
     * middle step fails, which is visible on the group's own organizer list and
     * fixable in one call; revoke-then-grant would leave **none**, which is a
     * group nobody can administer.
     */
    await this.grantPrimaryOrganizer(groupId, toUserId, actorId);

    const updated = await this.dataSource.transaction(async (manager) => {
      const saved = await this.store.update(groupId, { primaryOrganizerId: toUserId }, manager);
      if (saved === undefined) throw new GroupRejectedError('not_found', 'No such group.');

      await this.audit.record(
        {
          actorId,
          action: GROUP_AUDIT_ACTIONS.transfer,
          entityType: GROUP_ENTITY_TYPES.group,
          entityId: groupId,
          before: { primaryOrganizerId: existing.primaryOrganizerId },
          after: { primaryOrganizerId: toUserId, byAdmin },
        },
        manager,
      );
      return saved;
    });

    if (existing.primaryOrganizerId !== null) {
      const held = await this.rbac.assignmentsAt(groupId);
      const outgoing = held.find(
        (assignment) =>
          assignment.userId === existing.primaryOrganizerId &&
          assignment.role === PRIMARY_ORGANIZER_ROLE,
      );
      if (outgoing !== undefined) {
        try {
          await this.rbac.revoke(outgoing.id, actorId, groupId);
        } catch (error) {
          this.logger.error(
            `group ${groupId} transferred to ${toUserId} but the outgoing grant ` +
              `${outgoing.id} was not revoked; it now has two Primary Organizers: ` +
              (error instanceof Error ? error.message : 'unknown error'),
          );
        }
      }
    }

    await this.events.updated({ groupId, change: 'organizers', actorId, byAdmin });
    return updated;
  }

  /**
   * Make somebody the Primary Organizer, tolerating a redelivery.
   *
   * `already_granted` is a legitimate outcome — a transfer back to a previous
   * organizer, a retried create — and must not fail the thing that asked for
   * it. Anything else is logged at error level, because the recovery needs a
   * person: `POST /admin/groups/:groupId/transfer`.
   */
  private async grantPrimaryOrganizer(
    groupId: string,
    userId: string,
    actorId: string,
  ): Promise<void> {
    try {
      await this.rbac.grant({ userId, role: PRIMARY_ORGANIZER_ROLE, scopeId: groupId }, actorId);
    } catch (error) {
      if (error instanceof RoleGrantRejectedError && error.reason === 'already_granted') return;
      this.logger.error(
        `primary organizer grant on group ${groupId} for ${userId} failed; ` +
          'the group has no administrator until somebody force-transfers it: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /*
   * ----------------------------------------------------------------- helpers
   */

  /**
   * The URL a group will live at.
   *
   * A chosen slug is validated and a collision is *refused*, because somebody
   * who asked for `berlin-bouldering` and silently got `berlin-bouldering-2`
   * would put the first one in their flyer. Only the derived fallback — for a
   * create form that did not ask — takes a numeric suffix.
   */
  private async resolveSlug(
    chosen: string | undefined,
    name: string,
    exceptId: string | undefined,
    context: ConfigContext,
    manager?: EntityManager,
  ): Promise<string> {
    const rules = await this.config.get('group.slug_rules', context);

    if (chosen !== undefined) {
      const candidate = chosen.trim().toLowerCase();
      const problem = groupSlugProblem(candidate, rules);
      if (problem !== undefined) {
        throw new GroupRejectedError('slug_invalid', slugMessage(problem, rules), { problem });
      }
      if (await this.store.slugTaken(candidate, exceptId, manager)) {
        throw new GroupRejectedError('slug_taken', 'That URL is already in use.');
      }
      return candidate;
    }

    const base = slugifyGroupName(name).slice(0, rules.maxLength) || 'group';
    for (let suffix = 0; suffix < 100; suffix += 1) {
      const candidate = suffix === 0 ? base : `${base.slice(0, rules.maxLength - 4)}-${suffix + 1}`;
      // Sequential by nature: each candidate depends on the previous answer.
      // oxlint-disable-next-line no-await-in-loop
      if (!(await this.store.slugTaken(candidate, exceptId, manager))) return candidate;
    }
    throw new GroupRejectedError(
      'slug_taken',
      'That name is already taken too many times to derive a URL from. Choose one.',
    );
  }

  private async assertLengths(
    name: string,
    description: string | null | undefined,
    context: ConfigContext,
  ): Promise<void> {
    const [maxName, maxDescription] = await Promise.all([
      this.config.get('group.name_max_length', context),
      this.config.get('group.description_max_length', context),
    ]);

    if (name.trim().length === 0) {
      throw new GroupRejectedError('invalid', 'A group needs a name.');
    }
    if (name.length > maxName) {
      throw new GroupRejectedError('invalid', `A group name may be at most ${maxName} characters.`);
    }
    if (description != null && description.length > maxDescription) {
      throw new GroupRejectedError(
        'invalid',
        `A group description may be at most ${maxDescription} characters.`,
      );
    }
  }

  /**
   * §10's "allowed domains", applied.
   *
   * Refused rather than stripped: a link an organizer typed and cannot see on
   * their own page is a bug report, and the error names the host so they can
   * fix it.
   */
  private async assertLinks(
    links: readonly GroupSocialLink[],
    context: ConfigContext,
  ): Promise<readonly GroupSocialLink[]> {
    const [max, policy] = await Promise.all([
      this.config.get('group.max_social_links', context),
      this.config.get('group.allowed_domains', context),
    ]);

    if (links.length > max) {
      throw new GroupRejectedError('invalid', `A group may publish at most ${max} links.`);
    }
    for (const link of links) {
      if (!isGroupLinkAllowed(link.url, policy)) {
        throw new GroupRejectedError('link_refused', `${link.url} is not an allowed link here.`, {
          url: link.url,
        });
      }
    }
    return links;
  }

  /**
   * A group's currency, from its location, falling back to the platform default.
   *
   * **Nearest place first.** `ancestors` runs country → … → city, and a city
   * that overrides its country's currency is the case the override exists for,
   * so the walk is reversed. All of them are fetched at once rather than one at
   * a time: a location path is three or four nodes, and a sequential walk would
   * be three round trips to answer a question the first one usually settles.
   */
  private async currencyFor(locationId: string | null): Promise<string> {
    if (locationId === null) return FALLBACK_CURRENCY;
    try {
      const ancestors = await this.locations.ancestors(locationId);
      const resolved = await Promise.all(
        ancestors.toReversed().map(async (node) => this.locations.get(node.id)),
      );
      for (const place of resolved) {
        if (place.currency != null) return place.currency;
      }
    } catch (error) {
      this.logger.warn(
        `could not resolve a currency for location ${locationId}; using ${FALLBACK_CURRENCY}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
    return FALLBACK_CURRENCY;
  }
}

function slugMessage(
  problem: NonNullable<ReturnType<typeof groupSlugProblem>>,
  rules: { minLength: number; maxLength: number },
): string {
  switch (problem) {
    case 'malformed':
      return 'A group URL may contain lower-case letters, digits and hyphens, and must start with a letter or digit.';
    case 'too_short':
      return `A group URL must be at least ${rules.minLength} characters.`;
    case 'too_long':
      return `A group URL may be at most ${rules.maxLength} characters.`;
    case 'reserved':
      return 'That URL is reserved.';
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function isUuid(value: string): boolean {
  return UUID.test(value);
}

/**
 * What an edit records.
 *
 * Not the whole row: `admin_audit` is append-only and read by people, and a
 * diff of twenty columns hides the two that changed. These are the fields §10
 * puts under "Create/edit".
 */
function projectForAudit(row: GroupRow): Record<string, unknown> {
  return {
    name: row.name,
    slug: row.slug,
    description: row.description,
    categoryId: row.categoryId,
    locationId: row.locationId,
    currency: row.currency,
    coverMediaId: row.coverMediaId,
    socialLinks: row.socialLinks,
    membershipPolicy: row.membershipPolicy,
    photoRequired: row.photoRequired,
    status: row.status,
  };
}
