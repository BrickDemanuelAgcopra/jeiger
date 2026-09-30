/**
 * Which subjects sit above a subject — the lookup that lets a network grant
 * reach the network's groups (P100a · `NET-1`; ADR-135).
 *
 * `RbacService.can(userId, permission, groupId)` matches a grant's scope id
 * exactly, and a Network Admin's grant names the network, so without this the
 * role the catalogue has carried since P13 answered no at every group. The
 * group module owns `network_groups` — a table this module may never read — so
 * it registers a **contributor** in its own `onModuleInit`, the
 * `DataRightsRegistry` shape, and this registry asks every contributor.
 *
 * **Fails closed.** A contributor that throws makes the whole lookup throw,
 * and `RbacService.can` answers `false`: a parent grants power, and a store
 * that cannot be read must not hand any out. A subject no contributor knows has
 * no parents, which is the answer for a business, a group outside every network
 * and an id that was never real.
 *
 * A provider of `ConfigModule` with no dependencies, so every composition root
 * that builds `RbacService` resolves it; a root without the group module
 * simply has no parents.
 */

import { Injectable, Logger } from '@nestjs/common';

export interface RbacScopeParentContributor {
  /** A name for the logs. */
  readonly name: string;
  /** Every subject id directly above `scopeId`. Empty when it has none. */
  parentsOf(scopeId: string): Promise<readonly string[]>;
}

@Injectable()
export class RbacScopeParentRegistry {
  private readonly logger = new Logger(RbacScopeParentRegistry.name);
  private readonly contributors = new Map<string, RbacScopeParentContributor>();

  /** Warns and replaces on a duplicate name: a module built twice in one root must not take it down (q717). */
  register(contributor: RbacScopeParentContributor): void {
    if (this.contributors.has(contributor.name)) {
      this.logger.warn(
        `Scope-parent contributor "${contributor.name}" registered twice; replacing.`,
      );
    }
    this.contributors.set(contributor.name, contributor);
  }

  /** The union of every contributor's answer. Throws when any contributor throws. */
  async parentsOf(scopeId: string): Promise<readonly string[]> {
    const answers = await Promise.all(
      [...this.contributors.values()].map((contributor) => contributor.parentsOf(scopeId)),
    );
    return [...new Set(answers.flat())];
  }

  /** The registered names, for the tests. */
  registeredNames(): readonly string[] {
    return [...this.contributors.keys()].toSorted();
  }
}
