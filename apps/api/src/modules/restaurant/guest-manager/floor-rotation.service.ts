/**
 * Whose turn it is on the floor (TASK-331 · `RST-8`).
 *
 * The rotation is a **read over what already happened**: each section's
 * seatings in the venue's own day, ordered by the rule the venue chose
 * (`rotationOrder` in contracts). Nothing is stored about "the queue", so
 * seating a party — at any table, the suggested one or not — is the whole
 * update: the next read sees that seating and orders accordingly.
 *
 * Two small writes: the rule (a setting, so it is the add-on's to gate), and a
 * server on or off (working the floor, never gated — a venue whose plan lapsed
 * can still send a server home).
 *
 * The picker's list (`servers`) is the answer to PRD §12 q877: the floor could
 * not choose a section's server because the only people-read asked a team
 * permission and answered no names. This one asks the floor's own permission
 * and answers the people who may work it, by display name and nothing else.
 */

import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  DEFAULT_FLOOR_ROTATION_RULE,
  localDateOf,
  nextSectionId,
  rotationOrder,
  type FloorRotationRule,
  type FloorRotationView,
  type FloorServerOption,
  type FloorServerStanding,
} from '@jeiger/contracts';

import { permissionHoldersAt } from '../../config/rbac/permission-holders.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import { RestaurantCapabilities } from '../restaurant-capabilities.service.js';
import { RestaurantRejectedError } from '../restaurant.errors.js';
import { FloorRotationStore } from './floor-rotation.store.js';
import { dayWindow } from './to-go.service.js';

const RESERVATION_PERMISSION = 'permission.reservation.manage';

@Injectable()
export class FloorRotationService {
  constructor(
    private readonly store: FloorRotationStore,
    private readonly capabilities: RestaurantCapabilities,
    private readonly rbac: RbacService,
    // Optional: a root that composes the floor without the profile directory
    // still draws the rotation, with ids where names would be.
    @Optional() @Inject(PROFILE_NAMES) private readonly names?: ProfileNameLookup,
  ) {}

  /** The rotation now, in the venue's own day. Never gated. */
  async view(businessId: string, now = new Date()): Promise<FloorRotationView> {
    const timezone = await this.timezoneOf(businessId);
    const window = dayWindow(timezone, localDateOf(timezone, now));
    const [rule, rows] = await Promise.all([
      this.store.ruleOf(businessId),
      this.store.standings(businessId, window.from, window.to),
    ]);
    const named = await this.namesFor(rows.map((row) => row.staffUserId));
    const standings: FloorServerStanding[] = rows.map((row) => ({
      sectionId: row.sectionId,
      sectionName: row.sectionName,
      staffUserId: row.staffUserId,
      serverName: row.staffUserId === null ? null : (named.get(row.staffUserId) ?? null),
      onDuty: row.onDuty,
      lastSeatedAt: row.lastSeatedAt === null ? null : new Date(row.lastSeatedAt).toISOString(),
      currentCovers: row.currentCovers,
      totalCovers: row.totalCovers,
    }));
    const chosen = rule ?? DEFAULT_FLOOR_ROTATION_RULE;
    return {
      rule: chosen,
      nextSectionId: nextSectionId(standings, chosen),
      sections: rotationOrder(standings, chosen),
    };
  }

  async setRule(
    businessId: string,
    rule: FloorRotationRule,
    actorId: string,
    now = new Date(),
  ): Promise<FloorRotationView> {
    await this.store.setRule(businessId, rule, actorId);
    return this.view(businessId, now);
  }

  /** A server going off, or coming back. Another venue's section is the same 404 as none. */
  async setDuty(
    businessId: string,
    sectionId: string,
    onDuty: boolean,
    actorId: string,
    now = new Date(),
  ): Promise<FloorRotationView> {
    if (!(await this.store.ownsSection(businessId, sectionId))) {
      throw new RestaurantRejectedError('not_found', 'Not found.');
    }
    await this.store.setDuty(sectionId, onDuty, actorId);
    return this.view(businessId, now);
  }

  /** The people who may work this floor, for the section form's picker. */
  async servers(businessId: string): Promise<FloorServerOption[]> {
    const ids = await permissionHoldersAt(this.rbac, RESERVATION_PERMISSION, businessId);
    const named = await this.namesFor(ids);
    return ids
      .map((userId) => ({ userId, name: named.get(userId) ?? null }))
      .toSorted(
        (a, b) =>
          (a.name ?? '\uffff').localeCompare(b.name ?? '\uffff') ||
          a.userId.localeCompare(b.userId),
      );
  }

  private async namesFor(ids: readonly (string | null)[]): Promise<ReadonlyMap<string, string>> {
    const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
    if (wanted.length === 0 || this.names === undefined) return new Map();
    try {
      return await this.names.displayNamesOf(wanted);
    } catch {
      // A name is decoration: without it the floor says "a server", not nothing.
      return new Map();
    }
  }

  private async timezoneOf(businessId: string): Promise<string> {
    const facts = await this.capabilities.facts(businessId);
    if (facts === undefined) throw new RestaurantRejectedError('not_found', 'Not found.');
    if (facts.timezone === null) {
      throw new RestaurantRejectedError(
        'no_timezone',
        'This listing has no time zone, so its day cannot be drawn.',
      );
    }
    return facts.timezone;
  }
}
