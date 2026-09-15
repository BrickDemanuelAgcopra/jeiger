/**
 * Who may attach media to what.
 *
 * `content` may not read `businesses`, `products`, `groups`, `events` or
 * `reviews` — CLAUDE.md's module rule is explicit, and a media service that
 * knew every entity's ownership model would be the one place every future
 * module has to be edited. So this is the same contributor pattern the codebase
 * already uses three times (`ModeEligibilityRegistry`, `GeoEligibilityRegistry`,
 * `DataRightsRegistry`): the module that owns the entity registers a
 * contributor in its own `onModuleInit`, and answers two questions about its
 * own rows.
 *
 * **An owner type nobody has claimed denies every write**, exactly as an
 * unregistered mode key is ineligible and an unregistered data-rights module
 * exports nothing. That is what makes P19 forgetting to register `business` a
 * 403 rather than a business page anyone can upload to.
 *
 * Reads are a separate question and are not asked here: a gallery is as public
 * as the entity it hangs off, so a contributor answers `visibility` once and
 * this registry does not re-derive it per request.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { MediaOwnerType } from '@jeiger/contracts';

import type { Principal } from '../../../identity/identity.types.js';

/** What one module tells the registry about the entity it owns. */
export interface MediaOwnerContributor {
  readonly ownerType: MediaOwnerType;
  /**
   * May this principal add, edit, reorder or delete media on this entity?
   *
   * The contributor decides, because it is the only code that knows what
   * "manage" means for its entity — the profile's own user, a business team
   * member with the right role, a review's author.
   *
   * A contributor that cannot answer must **throw**; the registry turns that
   * into a denial. Returning `true` on an error is how an outage in one module
   * becomes an upload path in another.
   */
  canManage(principal: Principal, ownerId: string): Promise<boolean>;
  /**
   * Does the entity exist and is it visible to this viewer?
   *
   * `principal` is `null` for a logged-out gallery read. A contributor that
   * answers `false` makes the gallery a 404, which is the right answer for a
   * private group's photos as well as for an id that was never real.
   */
  isVisible(principal: Principal | null, ownerId: string): Promise<boolean>;
  /**
   * P50 · May this principal *add* media, and change or delete only what they
   * added, without managing the gallery?
   *
   * Optional, and absent means no: every owner before P50 has one audience that
   * uploads and manages. An event's album has two — feature map §11 gives
   * attendees "Post" and the organizer "Moderate" — so its contributor answers
   * this for the attendees and `canManage` for the organizer. A manager may
   * always contribute; reordering and moderating another person's upload stay
   * `canManage`'s.
   */
  canContribute?(principal: Principal, ownerId: string): Promise<boolean>;
}

@Injectable()
export class MediaOwnerRegistry {
  private readonly logger = new Logger(MediaOwnerRegistry.name);
  private readonly contributors = new Map<MediaOwnerType, MediaOwnerContributor>();

  /**
   * Called by an owning module in its own `onModuleInit`.
   *
   * Registering twice is a wiring mistake — two modules each believing they own
   * `business` would silently give one of them the last word — so it throws
   * rather than overwriting.
   */
  register(contributor: MediaOwnerContributor): void {
    const existing = this.contributors.get(contributor.ownerType);
    if (existing) {
      throw new Error(
        `Media owner type "${contributor.ownerType}" is already claimed. Two modules cannot own one entity's media.`,
      );
    }
    this.contributors.set(contributor.ownerType, contributor);
    this.logger.log(`Registered media owner "${contributor.ownerType}"`);
  }

  /** Which owner types are claimed. Read by the tests and by `/health`-adjacent tooling. */
  claimed(): MediaOwnerType[] {
    return [...this.contributors.keys()].toSorted();
  }

  /** Fails closed: unclaimed, or a contributor that threw, is a denial. */
  async canManage(
    ownerType: MediaOwnerType,
    ownerId: string,
    principal: Principal,
  ): Promise<boolean> {
    const contributor = this.contributors.get(ownerType);
    if (!contributor) {
      this.logger.warn(
        `No module has claimed media owner type "${ownerType}"; denying. The module that owns the entity registers it in its own onModuleInit.`,
      );
      return false;
    }

    try {
      return await contributor.canManage(principal, ownerId);
    } catch (error) {
      this.logger.error(
        `The "${ownerType}" media owner could not answer canManage: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }

  /**
   * P50 · Manage, or contribute where the owner allows contributors. Fails
   * closed: unclaimed, or a contributor that threw, is a denial.
   */
  async canContribute(
    ownerType: MediaOwnerType,
    ownerId: string,
    principal: Principal,
  ): Promise<boolean> {
    if (await this.canManage(ownerType, ownerId, principal)) return true;
    const contributor = this.contributors.get(ownerType);
    if (contributor?.canContribute === undefined) return false;

    try {
      return await contributor.canContribute(principal, ownerId);
    } catch (error) {
      this.logger.error(
        `The "${ownerType}" media owner could not answer canContribute: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }

  /** Fails closed for the same reason, so an outage hides a gallery rather than opening one. */
  async isVisible(
    ownerType: MediaOwnerType,
    ownerId: string,
    principal: Principal | null,
  ): Promise<boolean> {
    const contributor = this.contributors.get(ownerType);
    if (!contributor) return false;

    try {
      return await contributor.isVisible(principal, ownerId);
    } catch (error) {
      this.logger.error(
        `The "${ownerType}" media owner could not answer isVisible: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }
}
