/**
 * A Pro Network's own life (P100a · `NET-1`; feature map §27 row 2; ADR-135):
 * founding, the profile, closing, an administrator's decision, its admins and
 * its "local organizers".
 *
 * **Founding** is `@Requires('network.create')` at the route (flag
 * `pro_networks`, seeded off). The network starts `pending` — §27's Super
 * Admin column says "Approve/manage" — and the founder is granted
 * `network.admin` **after the commit**, `GroupService.grantPrimaryOrganizer`'s
 * reason: `RbacService.grant` opens its own transaction and clears the cache
 * after it commits.
 *
 * **The profile reuses the group's rules** (`group.slug_rules`,
 * `group.name_max_length`, `group.description_max_length`,
 * `group.max_social_links`, `group.allowed_domains`, and `sponsor.url_policy`
 * for the website), and the logo and header must be the network's own photos
 * (`MEDIA_LOOKUP`, the P82 rule).
 *
 * **Every write locks the network row first** (`NetworkStore.lock`), and every
 * write — an organizer's or an administrator's — records `admin_audit` inside
 * its transaction, the group module's posture.
 *
 * **Admins are `network.admin` grants.** Adding one is counted against
 * `network.admins_max` under the network's lock, which is held across
 * `RbacService.grant` (its own connection commits while this one waits), so two
 * concurrent grants cannot both read "one below the cap". The last admin
 * cannot be removed: a network nobody administers is one only a Super Admin
 * could ever change again.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  NETWORK_DECISION_SOURCES,
  NETWORK_DECISION_TARGETS,
  canTransitionNetwork,
  groupSlugProblem,
  isGroupLinkAllowed,
  isProductUrlAllowed,
  permissionsForRoles,
  roleDefinition,
  type AdminNetwork,
  type AdminNetworkAdminList,
  type AdminNetworkList,
  type GroupSocialLink,
  type MyNetworks,
  type Network,
  type NetworkCreateInput,
  type NetworkDecision,
  type NetworkGroupSummary,
  type NetworkLocalOrganizerList,
  type NetworkStatus,
  type NetworkUpdateInput,
  type RoleAssignment,
} from '@jeiger/contracts';
import { DataSource, QueryFailedError, type EntityManager } from 'typeorm';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { RoleGrantRejectedError } from '../../config/rbac/rbac.types.js';
import { MEDIA_LOOKUP, type MediaLookupPort } from '../../content/media/media-lookup.port.js';
import type { Principal } from '../../identity/identity.types.js';
import { toPublicSponsor } from '../../business/page/business-page.views.js';
import { GroupStore } from '../group.store.js';
import { slugifyGroupName } from '../listing/group.service.js';
import { GroupUpgradesService } from '../sponsors/group-upgrades.service.js';
import { SponsorService } from '../sponsors/sponsor.service.js';
import {
  NETWORK_ADMIN_ROLE,
  NETWORK_AUDIT_ACTIONS,
  NETWORK_ENTITY_TYPES,
  NETWORK_MANAGE,
} from './network.constants.js';
import type { NetworkRow } from './network.entity.js';
import { NetworkRejectedError } from './network.errors.js';
import { NetworkStore } from './network.store.js';

/** PostgreSQL's `unique_violation` — two founders racing for one slug. */
const UNIQUE_VIOLATION = '23505';

/** The statuses whose profile its admins may still change. */
const EDITABLE: ReadonlySet<NetworkStatus> = new Set(['pending', 'approved', 'suspended']);

@Injectable()
export class NetworkService {
  private readonly logger = new Logger(NetworkService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: NetworkStore,
    private readonly groups: GroupStore,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    private readonly rbac: RbacService,
    @Inject(MEDIA_LOOKUP) private readonly media: MediaLookupPort,
    private readonly upgrades: GroupUpgradesService,
    private readonly sponsors: SponsorService,
  ) {}

  /* ------------------------------------------------------------ founding */

  async create(input: NetworkCreateInput, actorId: string): Promise<Network> {
    await this.assertLengths(input.name, input.description);
    const socialLinks = await this.assertLinks(input.socialLinks ?? []);
    if (input.websiteUrl !== undefined) await this.assertWebsite(input.websiteUrl);

    let created: NetworkRow;
    try {
      created = await this.dataSource.transaction(async (manager) => {
        const slug = await this.resolveSlug(input.slug, input.name, undefined, manager);
        const row = await this.store.insert(
          {
            slug,
            name: input.name,
            description: input.description ?? null,
            websiteUrl: input.websiteUrl ?? null,
            socialLinks: [...socialLinks],
            ownerUserId: actorId,
            createdBy: actorId,
          },
          manager,
        );
        await this.record(actorId, NETWORK_AUDIT_ACTIONS.create, row.id, null, row, manager);
        return row;
      });
    } catch (error) {
      throw slugRace(error);
    }

    await this.grantAdmin(created.id, actorId, actorId);
    return this.view(created);
  }

  /* --------------------------------------------------------------- reads */

  /**
   * `GET /networks/:idOrSlug`. An approved network is public; any other status
   * is a 404 except to somebody who administers it (or reads Enterprise &
   * Networks platform-wide).
   */
  async read(idOrSlug: string, principal: Principal | null): Promise<Network> {
    const row = await this.find(idOrSlug);
    if (row === undefined) throw notFound();
    if (row.status !== 'approved' && !(await this.mayAdminister(principal, row.id))) {
      throw notFound();
    }
    return this.view(row);
  }

  /** `GET /me/networks` — every network the caller holds a network role at. */
  async mine(userId: string): Promise<MyNetworks> {
    const assignments = (await this.rbac.assignmentsFor(userId)).filter(
      (assignment) =>
        assignment.scopeId !== null && roleDefinition(assignment.role)?.scope === 'network',
    );
    const rolesByNetwork = new Map<string, string[]>();
    for (const assignment of assignments) {
      const networkId = assignment.scopeId ?? '';
      rolesByNetwork.set(networkId, [...(rolesByNetwork.get(networkId) ?? []), assignment.role]);
    }
    const ids = [...rolesByNetwork.keys()];
    const [rows, counts] = await Promise.all([
      this.store.findMany(ids),
      this.store.activeGroupCounts(ids),
    ]);
    return {
      items: ids
        .flatMap((id) => {
          const row = rows.get(id);
          if (row === undefined) return [];
          const roles = rolesByNetwork.get(id) ?? [];
          return [
            {
              id: row.id,
              slug: row.slug,
              name: row.name,
              status: row.status,
              activeGroupCount: counts.get(row.id) ?? 0,
              roles,
              permissions: [...permissionsForRoles(roles)],
            },
          ];
        })
        .toSorted((a, b) => a.name.localeCompare(b.name)),
    };
  }

  /* ------------------------------------------------------------- profile */

  async update(networkId: string, input: NetworkUpdateInput, actorId: string): Promise<Network> {
    await this.assertLengths(input.name, input.description);
    const socialLinks =
      input.socialLinks === undefined ? undefined : await this.assertLinks(input.socialLinks);
    if (input.websiteUrl != null) await this.assertWebsite(input.websiteUrl);
    await this.assertOwnMedia(networkId, 'logoMediaId', input.logoMediaId);
    await this.assertOwnMedia(networkId, 'headerMediaId', input.headerMediaId);

    try {
      const updated = await this.dataSource.transaction(async (manager) => {
        const before = await this.store.lock(networkId, manager);
        if (before === undefined) throw notFound();
        if (!EDITABLE.has(before.status)) {
          throw new NetworkRejectedError(
            'illegal_transition',
            `A ${before.status} network can no longer be changed.`,
          );
        }
        const slug =
          input.slug === undefined
            ? undefined
            : await this.resolveSlug(input.slug, before.name, networkId, manager);
        const after = await this.store.update(
          networkId,
          {
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(slug === undefined ? {} : { slug }),
            ...(input.description === undefined ? {} : { description: input.description }),
            ...(input.websiteUrl === undefined ? {} : { websiteUrl: input.websiteUrl }),
            ...(socialLinks === undefined ? {} : { socialLinks: [...socialLinks] }),
            ...(input.logoMediaId === undefined ? {} : { logoMediaId: input.logoMediaId }),
            ...(input.headerMediaId === undefined ? {} : { headerMediaId: input.headerMediaId }),
          },
          manager,
        );
        await this.record(actorId, NETWORK_AUDIT_ACTIONS.update, networkId, before, after, manager);
        return after;
      });
      return await this.view(updated);
    } catch (error) {
      throw slugRace(error);
    }
  }

  /**
   * Its admins end it. Every live membership ends with it — the groups go
   * back to being on their own, and the admins' reach goes with the status.
   */
  async close(networkId: string, actorId: string, now = new Date()): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const before = await this.store.lock(networkId, manager);
      if (before === undefined) throw notFound();
      if (!canTransitionNetwork(before.status, 'closed')) {
        throw new NetworkRejectedError(
          'illegal_transition',
          `A ${before.status} network cannot close.`,
        );
      }
      const after = await this.store.update(networkId, { status: 'closed' }, manager);
      await this.store.endLiveMemberships(networkId, actorId, now, manager);
      await this.record(actorId, NETWORK_AUDIT_ACTIONS.close, networkId, before, after, manager);
    });
  }

  /* -------------------------------------------------------- administrator */

  async adminList(
    status: NetworkStatus | undefined,
    cursor: string | undefined,
    limit: number,
  ): Promise<AdminNetworkList> {
    const page = await this.store.list(status, decodeCursor(cursor), limit);
    const counts = await this.store.activeGroupCounts(page.rows.map((row) => row.id));
    return {
      items: page.rows.map((row) => ({
        id: row.id,
        slug: row.slug,
        name: row.name,
        status: row.status,
        activeGroupCount: counts.get(row.id) ?? 0,
        createdAt: row.createdAt.toISOString(),
      })),
      nextCursor: page.nextCursor,
    };
  }

  async adminRead(networkId: string): Promise<AdminNetwork> {
    const row = await this.store.findById(networkId);
    if (row === undefined) throw notFound();
    return this.adminView(row);
  }

  /** The Network Admins for the console (P100g): ids and the grant, never an address. */
  async adminAdmins(networkId: string): Promise<AdminNetworkAdminList> {
    return {
      items: (await this.admins(networkId)).map((assignment) => ({
        assignmentId: assignment.id,
        userId: assignment.userId,
        grantedBy: assignment.grantedBy,
        grantedAt: assignment.grantedAt,
      })),
    };
  }

  /** §27 "Approve/manage": approve, reject, suspend or reinstate, audited in the transaction. */
  async decide(
    networkId: string,
    decision: NetworkDecision,
    note: string | undefined,
    staffId: string,
    now = new Date(),
  ): Promise<AdminNetwork> {
    const decided = await this.dataSource.transaction(async (manager) => {
      const before = await this.store.lock(networkId, manager);
      if (before === undefined) throw notFound();
      if (!NETWORK_DECISION_SOURCES[decision].includes(before.status)) {
        throw new NetworkRejectedError(
          'illegal_transition',
          `A ${before.status} network cannot be given "${decision}".`,
        );
      }
      const after = await this.store.update(
        networkId,
        {
          status: NETWORK_DECISION_TARGETS[decision],
          decidedBy: staffId,
          decidedAt: now,
          decisionNote: note ?? null,
        },
        manager,
      );
      await this.record(staffId, NETWORK_AUDIT_ACTIONS.decide, networkId, before, after, manager);
      return after;
    });
    return this.adminView(decided);
  }

  /* --------------------------------------------------------------- admins */

  async admins(networkId: string): Promise<RoleAssignment[]> {
    await this.require(networkId);
    return (await this.rbac.assignmentsAt(networkId)).filter(
      (assignment) => assignment.role === NETWORK_ADMIN_ROLE,
    );
  }

  /** Add a Network Admin, counted against `network.admins_max` under the network's lock. */
  async addAdmin(networkId: string, userId: string, actorId: string): Promise<RoleAssignment> {
    return this.dataSource.transaction(async (manager) => {
      const network = await this.store.lock(networkId, manager);
      if (network === undefined) throw notFound();
      if (!EDITABLE.has(network.status)) {
        throw new NetworkRejectedError(
          'illegal_transition',
          `A ${network.status} network takes no new admins.`,
        );
      }
      const [current, max] = await Promise.all([
        this.admins(networkId),
        this.config.get('network.admins_max', {}),
      ]);
      if (current.some((assignment) => assignment.userId === userId)) {
        throw new NetworkRejectedError(
          'already_admin',
          'That person already administers this network.',
        );
      }
      if (current.length >= max) {
        throw new NetworkRejectedError(
          'too_many_admins',
          `A network may have at most ${max} admins.`,
          { limit: max },
        );
      }
      try {
        return await this.rbac.grant(
          { userId, role: NETWORK_ADMIN_ROLE, scopeId: networkId },
          actorId,
        );
      } catch (error) {
        if (error instanceof RoleGrantRejectedError && error.reason === 'already_granted') {
          throw new NetworkRejectedError(
            'already_admin',
            'That person already administers this network.',
          );
        }
        throw error;
      }
    });
  }

  /** Take a Network Admin back — never the last one. */
  async removeAdmin(networkId: string, assignmentId: string, actorId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const network = await this.store.lock(networkId, manager);
      if (network === undefined) throw notFound();
      const current = await this.admins(networkId);
      if (!current.some((assignment) => assignment.id === assignmentId)) throw notFound();
      if (current.length <= 1) {
        throw new NetworkRejectedError(
          'last_admin',
          'A network needs at least one admin. Add another before removing this one.',
        );
      }
      await this.rbac.revoke(assignmentId, actorId, networkId);
    });
  }

  /**
   * §27's "local organizers" (q908): the organizer grants at each active
   * group, derived rather than a second role to keep in step.
   */
  async localOrganizers(networkId: string): Promise<NetworkLocalOrganizerList> {
    await this.require(networkId);
    const memberships = await this.store.membershipsOf(networkId, ['active']);
    const groups = await this.groups.findMany(memberships.map((row) => row.groupId));
    const perGroup = await Promise.all(
      memberships.map(async (membership) => ({
        groupId: membership.groupId,
        assignments: await this.rbac.assignmentsAt(membership.groupId),
      })),
    );
    return {
      items: perGroup.flatMap(({ groupId, assignments }) =>
        assignments
          .filter((assignment) => roleDefinition(assignment.role)?.scope === 'group')
          .map((assignment) => ({
            groupId,
            groupName: groups.get(groupId)?.name ?? '',
            userId: assignment.userId,
            role: assignment.role,
          })),
      ),
    };
  }

  /* -------------------------------------------------------------- shared */

  /** The row or a 404. Exposed for the membership service and the contributors. */
  async require(networkId: string, manager?: EntityManager): Promise<NetworkRow> {
    const row = await this.store.findById(networkId, manager);
    if (row === undefined) throw notFound();
    return row;
  }

  /** Whether this principal runs this network, or reads every network as staff. */
  async mayAdminister(principal: Principal | null, networkId: string): Promise<boolean> {
    if (principal === null) return false;
    const [admin, staff] = await Promise.all([
      this.rbac.can(principal.id, NETWORK_MANAGE, networkId),
      this.rbac.can(principal.id, 'permission.enterprise.read'),
    ]);
    return admin || staff;
  }

  private async find(idOrSlug: string): Promise<NetworkRow | undefined> {
    return UUID.test(idOrSlug)
      ? ((await this.store.findById(idOrSlug)) ?? (await this.store.findBySlug(idOrSlug)))
      : this.store.findBySlug(idOrSlug.toLowerCase());
  }

  private async view(row: NetworkRow): Promise<Network> {
    const [groups, sponsors] = await Promise.all([
      this.groupSummaries(row.id),
      this.sponsorStrip(row),
    ]);
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      status: row.status,
      websiteUrl: row.websiteUrl,
      socialLinks: row.socialLinks,
      logoMediaId: row.logoMediaId,
      headerMediaId: row.headerMediaId,
      groups,
      sponsors,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async adminView(row: NetworkRow): Promise<AdminNetwork> {
    const [base, counts, admins] = await Promise.all([
      this.view(row),
      this.store.activeGroupCounts([row.id]),
      this.admins(row.id),
    ]);
    return {
      ...base,
      ownerUserId: row.ownerUserId,
      decidedBy: row.decidedBy,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      decisionNote: row.decisionNote,
      activeGroupCount: counts.get(row.id) ?? 0,
      adminCount: admins.length,
    };
  }

  /**
   * P100b: the approved sponsors, in the admins' order, while the network's
   * founder holds `sponsors` — the group page's rule with the founder in the
   * Primary Organizer's place (PRD §12 q917). A lapsed plan hides them and
   * keeps the rows; a network whose founder's account was erased shows none.
   */
  private async sponsorStrip(row: NetworkRow): Promise<Network['sponsors']> {
    if (!(await this.upgrades.organizerHolds(row.ownerUserId, 'sponsors'))) return [];
    return (await this.sponsors.listPublic('network', row.id)).map(toPublicSponsor);
  }

  /** The network's active groups that are themselves approved — a pending or closed group is nobody's to list. */
  private async groupSummaries(networkId: string): Promise<NetworkGroupSummary[]> {
    const memberships = await this.store.membershipsOf(networkId, ['active']);
    const groups = await this.groups.findMany(memberships.map((row) => row.groupId));
    return memberships.flatMap((membership) => {
      const group = groups.get(membership.groupId);
      if (group?.status !== 'approved' || membership.joinedAt === null) return [];
      return [
        {
          groupId: group.id,
          slug: group.slug,
          name: group.name,
          visibility: group.visibility,
          joinedAt: membership.joinedAt.toISOString(),
        },
      ];
    });
  }

  private async grantAdmin(networkId: string, userId: string, actorId: string): Promise<void> {
    try {
      await this.rbac.grant({ userId, role: NETWORK_ADMIN_ROLE, scopeId: networkId }, actorId);
    } catch (error) {
      if (error instanceof RoleGrantRejectedError && error.reason === 'already_granted') return;
      // The recovery is a Super Admin granting the role at /admin/roles.
      this.logger.error(
        `network.admin grant on network ${networkId} for ${userId} failed; the network has no admin: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  private async record(
    actorId: string,
    action: string,
    networkId: string,
    before: NetworkRow | null,
    after: NetworkRow,
    manager: EntityManager,
  ): Promise<void> {
    await this.audit.record(
      {
        actorId,
        action,
        entityType: NETWORK_ENTITY_TYPES.network,
        entityId: networkId,
        before: before === null ? null : auditProjection(before),
        after: auditProjection(after),
      },
      manager,
    );
  }

  /* ---------------------------------------------------------- validation */

  private async resolveSlug(
    chosen: string | undefined,
    name: string,
    exceptId: string | undefined,
    manager: EntityManager,
  ): Promise<string> {
    const rules = await this.config.get('group.slug_rules', {});
    if (chosen !== undefined) {
      const candidate = chosen.trim().toLowerCase();
      const problem = groupSlugProblem(candidate, rules);
      if (problem !== undefined) {
        throw new NetworkRejectedError('slug_invalid', `That URL is not allowed (${problem}).`, {
          problem,
        });
      }
      if (await this.store.slugTaken(candidate, exceptId, manager)) {
        throw new NetworkRejectedError('slug_taken', 'That URL is already in use.');
      }
      return candidate;
    }
    const base = slugifyGroupName(name).slice(0, rules.maxLength) || 'network';
    for (let suffix = 0; suffix < 100; suffix += 1) {
      const candidate = suffix === 0 ? base : `${base.slice(0, rules.maxLength - 4)}-${suffix + 1}`;
      // Sequential by nature: each candidate depends on the previous answer.
      // oxlint-disable-next-line no-await-in-loop
      if (!(await this.store.slugTaken(candidate, exceptId, manager))) return candidate;
    }
    throw new NetworkRejectedError(
      'slug_taken',
      'That name is taken too many times. Choose a URL.',
    );
  }

  /** `undefined` leaves a field unchecked — an update that does not touch it. */
  private async assertLengths(
    name: string | undefined,
    description: string | null | undefined,
  ): Promise<void> {
    if (name === undefined && description == null) return;
    const [maxName, maxDescription] = await Promise.all([
      this.config.get('group.name_max_length', {}),
      this.config.get('group.description_max_length', {}),
    ]);
    if (name?.trim().length === 0)
      throw new NetworkRejectedError('invalid', 'A network needs a name.');
    if (name !== undefined && name.length > maxName) {
      throw new NetworkRejectedError(
        'invalid',
        `A network name may be at most ${maxName} characters.`,
      );
    }
    if (description != null && description.length > maxDescription) {
      throw new NetworkRejectedError(
        'invalid',
        `A network description may be at most ${maxDescription} characters.`,
      );
    }
  }

  private async assertLinks(
    links: readonly GroupSocialLink[],
  ): Promise<readonly GroupSocialLink[]> {
    const [max, policy] = await Promise.all([
      this.config.get('group.max_social_links', {}),
      this.config.get('group.allowed_domains', {}),
    ]);
    if (links.length > max) {
      throw new NetworkRejectedError('invalid', `A network may publish at most ${max} links.`);
    }
    for (const link of links) {
      if (!isGroupLinkAllowed(link.url, policy)) {
        throw new NetworkRejectedError('link_refused', `${link.url} is not an allowed link here.`, {
          url: link.url,
        });
      }
    }
    return links;
  }

  private async assertWebsite(url: string): Promise<void> {
    const policy = await this.config.get('sponsor.url_policy', {});
    if (!isProductUrlAllowed(url, policy)) {
      throw new NetworkRejectedError('link_refused', `${url} is not an allowed website here.`, {
        url,
      });
    }
  }

  private async assertOwnMedia(
    networkId: string,
    field: 'logoMediaId' | 'headerMediaId',
    mediaId: string | null | undefined,
  ): Promise<void> {
    if (mediaId == null) return;
    const owned = new Set(await this.media.mediaIdsFor('network', networkId, 'image'));
    if (!owned.has(mediaId)) {
      throw new NetworkRejectedError(
        'media_not_owned',
        'That photo does not belong to this network.',
        {
          fieldErrors: [
            {
              path: field,
              code: 'media_not_owned',
              message: 'Use one of this network’s own photos.',
            },
          ],
        },
      );
    }
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function notFound(): NetworkRejectedError {
  return new NetworkRejectedError('not_found', 'No such network.');
}

/** A slug taken between the check and the insert is the same refusal the check gives. */
function slugRace(error: unknown): unknown {
  if (
    error instanceof QueryFailedError &&
    (error.driverError as { code?: string } | undefined)?.code === UNIQUE_VIOLATION
  ) {
    return new NetworkRejectedError('slug_taken', 'That URL is already in use.');
  }
  return error;
}

function decodeCursor(cursor: string | undefined): { createdAt: Date; id: string } | null {
  if (cursor === undefined) return null;
  const [instant, id] = cursor.split('|');
  const createdAt = new Date(instant ?? '');
  if (id === undefined || !UUID.test(id) || Number.isNaN(createdAt.getTime())) {
    throw new NetworkRejectedError('invalid', 'That cursor is not one this list issued.');
  }
  return { createdAt, id };
}

/** What `admin_audit` keeps of a network — the profile and the status, never a person's data. */
function auditProjection(row: NetworkRow): Record<string, unknown> {
  return {
    slug: row.slug,
    name: row.name,
    status: row.status,
    websiteUrl: row.websiteUrl,
    socialLinks: row.socialLinks,
    logoMediaId: row.logoMediaId,
    headerMediaId: row.headerMediaId,
    decisionNote: row.decisionNote,
  };
}
