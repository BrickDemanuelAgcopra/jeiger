/**
 * What `identity` contributes to the support console (feature map §38,
 * `AUTH-7`, `AUTH-8`).
 *
 * Five of §38's nine panels are this module's rows — "account …
 * status", "verification … status", "device/login/location history" and "data
 * requests" — and they are contributed rather than read, because
 * `modules/trust` owns the console and may not read `users`, `user_sessions`,
 * `user_devices`, `user_audit_trail` or `data_requests`.
 *
 * ## Each panel names the narrowest permission that fits it
 *
 * `account` and `verification` are `permission.user.read`, which is what
 * `/admin/users/:id` already needs and is the floor for the whole console.
 * `devices`, `logins` and `locations` come from the same rows and are three
 * panels rather than one because §38 lists them as three and because a console
 * renders them separately — but all three are `permission.user.read` too: they
 * are the same "where is this account signed in" a user sees about themselves.
 * `data_requests` is `permission.user.data_request`, which Customer Support
 * holds and which is what P12's own console already asks for.
 *
 * ## No panel here decrypts an identifier
 *
 * `AdminUserSummary`'s rule — *"the console never renders an identifier it was
 * not given"* — holds through this contributor. `hasEmail`/`hasPhone` say
 * whether an account has one; the address itself is only ever echoed back to an
 * operator who already typed it into the search box.
 *
 * ## `locations` is region-gated and says so
 *
 * `privacy.location_history_lawful_basis` decides whether a location was stored
 * at all, and the decision is written on every `user_audit_trail` row. The
 * panel reports what the rows carry; where the basis was off, the rows carry no
 * location and the panel is honestly empty rather than silently so — every
 * entry says which it is.
 *
 * ## The registry is injected `@Optional()`
 *
 * `TrustModule` is in `api-core` and `api-worker` and **not** in `indexer`,
 * which holds no console and serves no HTTP. A required dependency would make
 * that process fail to boot for want of a panel it could never render. The
 * absence is not silent: `SupportConsoleRegistry` answers `unclaimed` for a
 * section nothing has claimed, which is exactly the signal a console needs, and
 * this class logs once at start-up when it finds no registry.
 *
 * This is deliberately *weaker* than `DataRightsRegistry`'s posture, and the
 * difference is what is at stake: a missing erasure contributor leaves personal
 * data behind, and a missing support panel is a panel that says so.
 */

import { Inject, Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';

import {
  VERIFICATION_BADGES,
  type VerificationBadgesPort,
} from '../../profile/badges/verification-badges.port.js';
import { SupportConsoleRegistry } from '../../trust/support/support-console.registry.js';
import { ActivityTrailService } from '../activity/activity-trail.service.js';
import { DataRequestService } from '../account/data-request.service.js';
import { SessionService } from '../session/session.service.js';
import { AdminUsersService } from './admin-users.service.js';

/** How much history a panel shows. A console page, not an export. */
const HISTORY_LIMIT = 50;

@Injectable()
export class IdentitySupportContributor implements OnModuleInit {
  private readonly logger = new Logger(IdentitySupportContributor.name);

  constructor(
    @Optional() private readonly registry: SupportConsoleRegistry | undefined,
    private readonly users: AdminUsersService,
    private readonly sessions: SessionService,
    private readonly activity: ActivityTrailService,
    private readonly requests: DataRequestService,
    // P70. Whether the account holds the two verification badges — `profile`'s
    // table, asked through its port rather than read.
    @Inject(VERIFICATION_BADGES) private readonly verificationBadges: VerificationBadgesPort,
  ) {}

  onModuleInit(): void {
    if (this.registry === undefined) {
      this.logger.log('No support console in this process; contributing no panels.');
      return;
    }

    this.registry.register({
      section: 'account',
      permission: 'permission.user.read',
      load: async (userId) => this.account(userId),
    });

    this.registry.register({
      section: 'verification',
      permission: 'permission.user.read',
      load: async (userId) => this.verification(userId),
    });

    this.registry.register({
      section: 'devices',
      permission: 'permission.user.read',
      load: async (userId) => this.devices(userId),
    });

    this.registry.register({
      section: 'logins',
      permission: 'permission.user.read',
      load: async (userId) => this.activityOf(userId),
    });

    this.registry.register({
      section: 'locations',
      permission: 'permission.user.read',
      load: async (userId) => this.locations(userId),
    });

    this.registry.register({
      section: 'data_requests',
      permission: 'permission.user.data_request',
      load: async (userId) => this.dataRequests(userId),
    });
  }

  private async account(userId: string): Promise<unknown> {
    const user = await this.users.findById(userId);
    if (user === null) return null;
    return this.users.summarise(user);
  }

  /**
   * The two identifier verifications `AUTH-1` and `AUTH-2` produce, and
   * `VER-1`'s two badges (P70): whether the account holds `photo_verified`
   * and `id_verified` now. The attempts behind them — statuses, refusals,
   * the evidence — are `/admin/verification/users/:userId`, behind
   * `permission.verification.read`, which is where a support agent who holds
   * it reads the why.
   *
   * Returned as its own panel rather than folded into `account`, because §38
   * lists it separately.
   */
  private async verification(userId: string): Promise<unknown> {
    const user = await this.users.findById(userId);
    if (user === null) return null;
    const [summary, photo, id] = await Promise.all([
      this.users.summarise(user),
      this.verificationBadges.holds(userId, 'photo_verified'),
      this.verificationBadges.holds(userId, 'id_verified'),
    ]);

    return {
      emailVerified: summary.emailVerified,
      phoneVerified: summary.phoneVerified,
      selfie: { verified: photo },
      governmentId: { verified: id },
    };
  }

  private async devices(userId: string): Promise<unknown> {
    const sessions = await this.sessions.listActive(userId);
    return sessions.map(({ session, device }) => ({
      sessionId: session.id,
      lastUsedAt: session.lastUsedAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(),
      device:
        device === null
          ? null
          : {
              id: device.id,
              platform: device.platform,
              // The user agent, not the device hash: an operator needs
              // "iPhone, Safari", and the hash is how the row is *found*
              // rather than something a console should render.
              userAgent: device.userAgent,
              firstSeenAt: device.firstSeenAt.toISOString(),
              lastSeenAt: device.lastSeenAt.toISOString(),
            },
    }));
  }

  private async activityOf(userId: string): Promise<unknown> {
    const events = await this.activity.recent(userId, HISTORY_LIMIT);
    return events.map((event) => ({
      action: event.action,
      outcome: event.outcome,
      at: event.at,
      // Never an IP address, in any form — `AUTH-8`'s rule, and the trail does
      // not store one. `device` is a recognisable name, not a fingerprint.
      platform: event.platform,
      device: event.device,
    }));
  }

  /**
   * The location half of the same rows, separated because §38 separates it and
   * because it is the half a lawful basis governs.
   */
  private async locations(userId: string): Promise<unknown> {
    const events = await this.activity.recent(userId, HISTORY_LIMIT);
    return events.map((event) => ({
      at: event.at,
      location: event.location,
      /*
       * The decision `privacy.location_history_lawful_basis` reached when the
       * row was written, carried on the row itself. A panel that showed an
       * empty location without saying whether it was never collected or simply
       * unknown would be unanswerable in exactly the conversation it exists for.
       */
      lawfulBasis: event.lawfulBasis,
    }));
  }

  private async dataRequests(userId: string): Promise<unknown> {
    const rows = await this.requests.listFor(userId);
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      status: row.status,
      requestedAt: row.requestedAt,
      completedAt: row.completedAt,
    }));
  }
}
