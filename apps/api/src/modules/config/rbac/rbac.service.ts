/**
 * `RbacService` — who holds which role, and what that lets them do (`CFG-2`).
 *
 * Everything about roles goes through here. No other module reads `roles`,
 * `role_permissions` or `user_roles`; the exported port (`RbacReader`) answers
 * *which roles* and *may this person do this*, and nothing else. A module that
 * could read the matrix would eventually branch on a role name inside itself,
 * which is the same prohibition CLAUDE.md states for plan names.
 *
 * **The matrix is not stored twice.** `roles` and `role_permissions` are seeded
 * from `@jeiger/contracts` and read by the admin console, but the *resolution* —
 * "what does `business.manager` grant" — runs against the catalogue in memory,
 * because it is a pure function over a constant and a query per request to
 * rediscover a compile-time fact is a query nobody needs. The tables exist so
 * that an auditor with `psql` and no TypeScript can answer the same question,
 * and an integration test asserts the two agree.
 *
 * **Only the grants are read from the database**, and they are cached: one
 * `GET` on the hot path, a tombstone for the overwhelming majority of accounts
 * that hold nothing, and one `DEL` on every write. See `rbac-cache.ts`.
 *
 * **A lookup that fails resolves to no roles.** That is fail-*closed* here,
 * unlike the session revocation cache which fails open: a role grants power, so
 * an unreachable store must not hand any out. The cost is that an internal
 * operator sees 403s during a database outage, which is the right way round.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  BUSINESS_MODULES,
  ROLES,
  SUPER_ADMIN_ROLE,
  grantsAllow,
  grantsReachingChildren,
  rbacAllows,
  roleDefinition,
  rolesHavePermission,
  type FeatureKey,
  type PermissionKey,
  type RoleAssignment,
  type RoleGrant,
  type RoleScope,
} from '@jeiger/contracts';
import { DataSource, QueryFailedError, Repository, type EntityManager } from 'typeorm';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { AuditService } from '../audit.service.js';
import { Role } from './entities/role.entity.js';
import { RbacScopeParentRegistry } from './rbac-scope-parent.registry.js';
import { UserRole } from './entities/user-role.entity.js';
import {
  RBAC_AUDIT_ACTIONS,
  RBAC_AUDIT_ENTITY_TYPE,
  RBAC_CACHE_TTL_SECONDS,
  decodeRbacEntry,
  encodeRbacEntry,
  rbacCacheKey,
  type CachedGrant,
} from './rbac-cache.js';
import { BootstrapRefusedError, RoleGrantRejectedError, type RbacReader } from './rbac.types.js';

/** PostgreSQL's `unique_violation` — two operators granting the same role at once. */
const UNIQUE_VIOLATION = '23505';

/**
 * The roles whose holder may grant roles. A bootstrap is refused while anybody
 * holds one, whatever the scope: the console is then the way in.
 */
const ROLE_GRANTING_ROLES: readonly string[] = ROLES.filter((role) =>
  rolesHavePermission([role.key], 'permission.role.assign'),
).map((role) => role.key);

/** One lock for every bootstrap, so two at once cannot both find nobody. */
const BOOTSTRAP_LOCK_KEY = 'rbac.bootstrap-super-admin';

/** A bootstrap's own audit fields, beside the grant's (R2). */
interface GrantContext {
  readonly bootstrapNote: string;
}

/** What a caller asks for when granting. */
export interface GrantInput {
  readonly userId: string;
  readonly role: string;
  /** The business, group or network. Absent for an internal role, required otherwise. */
  readonly scopeId?: string | undefined;
  readonly jobTitle?: string | undefined;
  readonly locationIds?: readonly string[] | undefined;
  readonly modules?: readonly string[] | undefined;
}

/** The shape the grant query selects. */
interface GrantRow {
  readonly id: string;
  readonly user_id: string;
  readonly role: string;
  readonly scope: RoleScope;
  readonly scope_id: string | null;
  readonly job_title: string | null;
  readonly location_ids: string[] | null;
  readonly modules: string[] | null;
  readonly granted_by: string | null;
  readonly granted_at: Date;
}

@Injectable()
export class RbacService implements RbacReader {
  private readonly logger = new Logger(RbacService.name);

  constructor(
    @InjectRepository(UserRole) private readonly userRoles: Repository<UserRole>,
    @InjectRepository(Role) private readonly roles: Repository<Role>,
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRedis('cache') private readonly cache: RedisKeyValue,
    private readonly audit: AuditService,
    private readonly parents: RbacScopeParentRegistry,
  ) {}

  /* ------------------------------------------------------------------ reads */

  /**
   * The role keys this account holds. What lands on `Principal.roles`.
   *
   * Duplicates are collapsed: holding `business.owner` on three businesses is
   * one role key on the principal, because the principal answers "who is this"
   * and not "where". The scoped question is `can(userId, permission, scopeId)`.
   */
  async rolesOf(userId: string): Promise<readonly string[]> {
    const grants = await this.grantsOf(userId);
    return [...new Set(grants.map((grant) => grant.role))];
  }

  /** Every grant, with its scope and its module narrowing. Cached. */
  async grantsOf(userId: string): Promise<readonly RoleGrant[]> {
    const key = rbacCacheKey(userId);

    const cached = decodeRbacEntry(await this.readCache(key));
    if (cached !== undefined) return cached.grants;

    const rows = await this.grantRows(userId);
    const grants: CachedGrant[] = rows.map((row) => ({
      role: row.role,
      scopeId: row.scope_id,
      modules: row.modules ?? [],
    }));

    await this.writeCache(key, encodeRbacEntry({ grants }));
    return grants;
  }

  /**
   * Does this account hold this permission, here?
   *
   * `scopeId` names the business, group or network the caller is acting on.
   * Omitting it asks the platform-wide question, which only a `scope_id NULL`
   * grant answers — so an internal role reaches an admin console and a business
   * role does not.
   */
  async can(userId: string, permission: PermissionKey, scopeId?: string): Promise<boolean> {
    const grants = await this.grantsOf(userId);
    if (grantsAllow(grants, permission, scopeId)) return true;
    if (scopeId === undefined) return false;

    /*
     * P100a · ADR-135: a grant at a network reaches the network's groups. The
     * parent lookup is a query, so it runs only for an account holding a
     * network grant that carries this permission — nobody else pays for it.
     * A lookup that fails answers no, like every other failure here.
     */
    const reaching = grantsReachingChildren(grants, permission);
    if (reaching.length === 0) return false;
    let parents: readonly string[];
    try {
      parents = await this.parents.parentsOf(scopeId);
    } catch (error) {
      this.logger.warn(
        `a scope-parent lookup failed, denying: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return false;
    }
    return reaching.some((grant) => grant.scopeId !== null && parents.includes(grant.scopeId));
  }

  /** PDD §6 step 5. Pure — see `rbacAllows` in `@jeiger/contracts`. */
  allows(roleKeys: readonly string[], featureKey: FeatureKey): boolean {
    return rbacAllows(roleKeys, featureKey);
  }

  /** Every grant as the admin console renders it. Not cached: it is a console. */
  async assignmentsFor(userId: string): Promise<RoleAssignment[]> {
    return (await this.grantRows(userId)).map((row) => toAssignment(row));
  }

  /** Every grant on one subject — a business's team, a group's organizers. */
  async assignmentsAt(scopeId: string): Promise<RoleAssignment[]> {
    return (await this.grantRows(undefined, scopeId)).map((row) => toAssignment(row));
  }

  /** The seeded catalogue, for `/admin/roles`. Reads the tables, not the constant. */
  async storedRoles(): Promise<Role[]> {
    return this.roles.find({ order: { scope: 'ASC', key: 'ASC' } });
  }

  /* ----------------------------------------------------------------- writes */

  /**
   * Grant a role.
   *
   * Validation is against the catalogue rather than the table, so a role key
   * that does not exist is refused before a query runs, and the reason names
   * which rule it broke — the operator is trusted and a console that can only
   * say "no" is a console nobody can use.
   *
   * The insert and its `admin_audit` row are one transaction (CLAUDE.md), and
   * the cache is invalidated **after** the commit: deleting the entry first
   * would let a concurrent read repopulate it from the pre-commit state.
   */
  /**
   * The first Super Admin (prod operator ruling R2, 2026-10-17; ADR-048). A
   * production database has no staging seed, so nobody holds a role that can
   * grant one. This is `grant` itself, under a lock, after checking that
   * nobody holds any role carrying `permission.role.assign`; the one
   * `admin_audit` row names no person (`actorId` null) and carries
   * `actor: "bootstrap"` and the operator's note.
   */
  async bootstrapSuperAdmin(userId: string, note: string): Promise<RoleAssignment> {
    const trimmed = note.trim();
    if (trimmed.length === 0) {
      throw new BootstrapRefusedError('A bootstrap needs a note saying who ran it and why.');
    }
    return this.grant({ userId, role: SUPER_ADMIN_ROLE }, null, { bootstrapNote: trimmed });
  }

  async grant(
    input: GrantInput,
    actorId: string | null,
    context?: GrantContext,
  ): Promise<RoleAssignment> {
    const definition = roleDefinition(input.role);
    if (definition === undefined) {
      throw new RoleGrantRejectedError('unknown_role', `No such role: ${input.role}.`);
    }

    if (definition.scope === 'internal' && input.scopeId !== undefined) {
      throw new RoleGrantRejectedError(
        'scope_not_allowed',
        'An internal role is held platform-wide and names no subject.',
      );
    }
    if (definition.scope !== 'internal' && input.scopeId === undefined) {
      throw new RoleGrantRejectedError(
        'scope_required',
        `A ${definition.scope} role must name the ${definition.scope} it is granted on.`,
      );
    }

    const modules = [...(input.modules ?? [])];
    if (modules.length > 0) {
      if (definition.scope !== 'business') {
        throw new RoleGrantRejectedError(
          'unknown_module',
          'Per-module access applies to a business team member only.',
        );
      }
      const unknown = modules.find((module) => !BUSINESS_MODULES.includes(module as never));
      if (unknown !== undefined) {
        throw new RoleGrantRejectedError('unknown_module', `No such module: ${unknown}.`);
      }
    }

    const role = await this.roles.findOne({ where: { key: definition.key } });
    if (role === null) {
      // The seeder has not run, or has run against a different catalogue. Not
      // an operator error, so it is logged loudly rather than reported as one.
      this.logger.error(`role "${definition.key}" is catalogued but absent from the roles table`);
      throw new RoleGrantRejectedError('unknown_role', `No such role: ${input.role}.`);
    }

    const assignment = await this.dataSource
      .transaction(async (manager) => {
        if (context !== undefined) await assertNobodyGrantsRoles(manager);
        const row = manager.create(UserRole, {
          userId: input.userId,
          roleId: role.id,
          scopeId: input.scopeId ?? null,
          jobTitle: input.jobTitle ?? null,
          locationIds: [...(input.locationIds ?? [])],
          modules,
          grantedBy: actorId,
          grantedAt: new Date(),
        });
        const saved = await manager.save(UserRole, row);

        await this.audit.record(
          {
            actorId,
            action: RBAC_AUDIT_ACTIONS.grant,
            entityType: RBAC_AUDIT_ENTITY_TYPE,
            entityId: saved.id,
            before: null,
            after: {
              userId: input.userId,
              role: definition.key,
              scope: definition.scope,
              scopeId: saved.scopeId,
              jobTitle: saved.jobTitle,
              modules: saved.modules,
              ...(context === undefined
                ? {}
                : { bootstrap: { actor: 'bootstrap', note: context.bootstrapNote } }),
            },
          },
          manager,
        );

        return saved;
      })
      .catch((error: unknown) => {
        rethrowDuplicateGrant(error);
      });

    await this.invalidate(input.userId);

    return toAssignment({
      id: assignment.id,
      user_id: assignment.userId,
      role: definition.key,
      scope: definition.scope,
      scope_id: assignment.scopeId,
      job_title: assignment.jobTitle,
      location_ids: assignment.locationIds,
      modules: assignment.modules,
      granted_by: assignment.grantedBy,
      granted_at: assignment.grantedAt,
    });
  }

  /**
   * Revoke one grant by its id.
   *
   * `scopeId`, when given, is a *guard* rather than a lookup key: a business's
   * team route may only remove grants on that business, and passing the id
   * alone would let one business's manager delete another's by guessing a uuid.
   */
  async revoke(
    assignmentId: string,
    actorId: string | null,
    scopeId?: string,
  ): Promise<RoleAssignment> {
    const [existing] = await this.grantRows(undefined, undefined, assignmentId);
    if (existing === undefined || (scopeId !== undefined && existing.scope_id !== scopeId)) {
      throw new RoleGrantRejectedError('not_found', 'No such role assignment.');
    }

    await this.dataSource.transaction(async (manager) => {
      await manager.delete(UserRole, { id: assignmentId });
      await this.audit.record(
        {
          actorId,
          action: RBAC_AUDIT_ACTIONS.revoke,
          entityType: RBAC_AUDIT_ENTITY_TYPE,
          entityId: assignmentId,
          before: {
            userId: existing.user_id,
            role: existing.role,
            scope: existing.scope,
            scopeId: existing.scope_id,
            jobTitle: existing.job_title,
            modules: existing.modules ?? [],
          },
          after: null,
        },
        manager,
      );
    });

    await this.invalidate(existing.user_id);
    return toAssignment(existing);
  }

  /**
   * Remove every grant an account holds, in the caller's transaction.
   *
   * `AUTH-6` erasure: the account's rows have to go, and they have to go inside
   * the same transaction as the rest of the PostgreSQL deletion so a half-erased
   * account is never left holding a role.
   */
  async deleteAllFor(userId: string, manager: EntityManager): Promise<number> {
    const result = await manager.delete(UserRole, { userId });
    return result.affected ?? 0;
  }

  /** Drop the cached entry. Public so an erasure can call it after it commits. */
  async invalidate(userId: string): Promise<void> {
    try {
      await this.cache.del(rbacCacheKey(userId));
    } catch (error) {
      // A failed invalidation heals within `RBAC_CACHE_TTL_SECONDS`. Logged at
      // `error` because a role that stayed live for a minute after revocation is
      // something an operator responding to an incident needs to know.
      this.logger.error(
        `could not invalidate the role cache for ${userId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /* ---------------------------------------------------------------- private */

  /**
   * The grant rows, joined to `roles` for the key and the scope.
   *
   * One query with an indexed predicate and a join against a table of a few
   * dozen seeded rows. The alternative — caching the role table in the process
   * — would be a second copy of the catalogue that can disagree with it.
   */
  private async grantRows(
    userId?: string,
    scopeId?: string,
    assignmentId?: string,
  ): Promise<GrantRow[]> {
    const query = this.userRoles
      .createQueryBuilder('ur')
      .innerJoin(Role, 'r', 'r.id = ur.role_id')
      .select('ur.id', 'id')
      .addSelect('ur.user_id', 'user_id')
      .addSelect('r.key', 'role')
      .addSelect('r.scope', 'scope')
      .addSelect('ur.scope_id', 'scope_id')
      .addSelect('ur.job_title', 'job_title')
      .addSelect('ur.location_ids', 'location_ids')
      .addSelect('ur.modules', 'modules')
      .addSelect('ur.granted_by', 'granted_by')
      .addSelect('ur.granted_at', 'granted_at')
      .orderBy('ur.granted_at', 'ASC');

    if (userId !== undefined) query.andWhere('ur.user_id = :userId', { userId });
    if (scopeId !== undefined) query.andWhere('ur.scope_id = :scopeId', { scopeId });
    if (assignmentId !== undefined) query.andWhere('ur.id = :assignmentId', { assignmentId });

    return query.getRawMany<GrantRow>();
  }

  private async readCache(key: string): Promise<string | null> {
    try {
      return await this.cache.get(key);
    } catch (error) {
      this.logger.warn(
        `the role cache could not be read, falling back to PostgreSQL: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return null;
    }
  }

  private async writeCache(key: string, value: string): Promise<void> {
    try {
      await this.cache.set(key, value, 'EX', RBAC_CACHE_TTL_SECONDS);
    } catch {
      // A cache that cannot be written is a slower request, not a failed one.
    }
  }
}

function toAssignment(row: GrantRow): RoleAssignment {
  return {
    id: row.id,
    userId: row.user_id,
    role: row.role as RoleAssignment['role'],
    scope: row.scope,
    scopeId: row.scope_id,
    jobTitle: row.job_title,
    locationIds: row.location_ids ?? [],
    modules: row.modules ?? [],
    grantedBy: row.granted_by,
    grantedAt: new Date(row.granted_at).toISOString(),
  };
}

/**
 * Rethrow a write failure, naming the duplicate grant.
 *
 * `user_roles` is UNIQUE on `(user_id, role_id, scope_id)` with NULLS NOT
 * DISTINCT, so granting the same internal role twice collides rather than
 * silently creating a second row that a revocation would only half remove.
 */
function rethrowDuplicateGrant(error: unknown): never {
  if (error instanceof QueryFailedError) {
    const driver = error.driverError as { code?: string } | undefined;
    if (driver?.code === UNIQUE_VIOLATION) {
      throw new RoleGrantRejectedError(
        'already_granted',
        'That account already holds this role here.',
      );
    }
  }
  throw error;
}

/**
 * Inside the grant's transaction: take the bootstrap lock, then refuse if any
 * role that carries `permission.role.assign` is held by anybody.
 */
async function assertNobodyGrantsRoles(manager: EntityManager): Promise<void> {
  await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [BOOTSTRAP_LOCK_KEY]);
  const rows: { holders: number }[] = await manager.query(
    `SELECT count(*)::int AS holders
       FROM user_roles ur
       JOIN roles r ON r.id = ur.role_id
      WHERE r.key = ANY($1)`,
    [ROLE_GRANTING_ROLES],
  );
  const holders = rows[0]?.holders ?? 0;
  if (holders > 0) {
    throw new BootstrapRefusedError(
      `Refused: ${String(holders)} grant(s) of a role carrying permission.role.assign already exist. ` +
        'Grant roles through the admin console.',
    );
  }
}
