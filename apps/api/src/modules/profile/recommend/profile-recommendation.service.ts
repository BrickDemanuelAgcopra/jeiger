/**
 * Recommend a profile to a friend — the rules applied (P87d · `PROF-6`;
 * feature map §2 row 22; ADR-109).
 *
 * ## Four acts, and what each one asks
 *
 * **Minting** is Alice saying "look at this person". It asks the
 * `profile_recommendations` flag, that Alice may see the profile at all
 * (`ProfilePrivacyService.canView`, which is where a block lives), the
 * subject's own `allowProfileSharing`, and the live-link cap — the last under
 * the sender's advisory lock, because a cap read and then raced past is not a
 * cap. The link comes back in the answer and exists nowhere else.
 *
 * **Reading** is the recipient opening it. It asks nothing about a capability:
 * a link somebody is already holding must not stop working because an
 * administrator turned the feature off, and a read must not be the thing that
 * spends it — a messaging app's link preview, a double tap and a backgrounded
 * browser are all ordinary. So the read is idempotent, and it answers **two
 * display names and an expiry**: no account id, no photograph, no bio. A
 * profile is signed-in only on purpose (PRD §12 q51), and this is what keeps
 * the link honestly app-only — the web page has nothing to draw but an
 * invitation to open the app.
 *
 * **Accepting** is the answer, and the answer spends it. It asks the flag
 * again (accepting is where a new relationship begins), then the whole refusal
 * order **again under the row's own lock**, then claims the row with
 * `UPDATE … WHERE accepted_at IS NULL AND revoked_at IS NULL`. Two people
 * answering one link serialise there and exactly one of them wins. Only now
 * does the account id leave the building.
 *
 * **Revoking** is Alice changing her mind, and it is never gated: turning a
 * capability off must stop new introductions, not strip somebody of the
 * ability to withdraw one they already made (P69's rule, restated).
 *
 * ## A link is not for the people it is about
 *
 * Alice tapping her own link to see what it looks like must not burn it, and
 * the subject following a link to their own profile is not a referral. Both
 * are `409 recommendation_own_link` **before** the claim, and a CHECK on the
 * table is the backstop that means no row can exist saying otherwise.
 *
 * ## The steps are the analytics
 *
 * Every act records one closed step through {@link ReferralRecorder}, which
 * never throws — a link that was minted and then answered 500 because a metric
 * failed would be minted twice. The figures a console reports are recomputed
 * from the rows, not read off those counters.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  buildRecommendationLinks,
  looksLikeRecommendationToken,
  recommendationExpiresAt,
  referralInsights,
  type AdminRecommendationRules,
  type ProfileRecommendation,
  type ProfileRecommendationAccepted,
  type ProfileRecommendationCreated,
  type ProfileRecommendationRules,
  type ProfileRecommendationView,
  type ReferralInsights,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { PROFILE_NAMES, type ProfileNameLookup } from '../directory/profile-names.port.js';
import { ProfilePrivacyService } from '../privacy/profile-privacy.service.js';
import { ProfileStore } from '../profile.store.js';
import type { ProfileRecommendationRow } from './profile-recommendation.entity.js';
import { ProfileRecommendationStore } from './profile-recommendation.store.js';
import {
  recommendationConfigContextOf,
  recommendationFlagContextOf,
  type RecommendationActor,
} from './profile-recommendation.types.js';
import {
  linkExpired,
  linkNotFound,
  linkRevoked,
  linkUsed,
  mintRefused,
  ownLink,
  recommendationsOff,
} from './recommendation-errors.js';
import { hashRecommendationToken, mintRecommendationToken } from './recommendation.token.js';
import { ReferralRecorder } from './referral.recorder.js';

/** How far back the console's figures look. Not administered — see `insights`. */
export const REFERRAL_INSIGHTS_WINDOW_DAYS = 30;

/** How many of a sender's own links `GET /me/recommendations` answers. */
const OWN_LINKS_LIMIT = 100;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

@Injectable()
export class ProfileRecommendationService {
  private readonly logger = new Logger(ProfileRecommendationService.name);

  constructor(
    private readonly store: ProfileRecommendationStore,
    private readonly profiles: ProfileStore,
    private readonly privacy: ProfilePrivacyService,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly referrals: ReferralRecorder,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
  ) {}

  /* ---------------------------------------------------------- the sender */

  /**
   * Mint a link recommending `subjectUserId`, replacing nothing.
   *
   * Deliberately **not** ADR-054's rotation, which every other bearer
   * credential on this platform uses. A date share is one public page and a
   * dating code is one thing being shown on one screen, so replacing the last
   * is what "show it again" means. A recommendation is a message to a
   * particular friend: minting a second one for a second friend must not kill
   * the first, or the feature's own name stops being true. What bounds it
   * instead is the cap and the expiry (PRD §12 q673).
   */
  async mint(
    actor: RecommendationActor,
    subjectUserId: string,
    now = new Date(),
  ): Promise<ProfileRecommendationCreated> {
    await this.assertOn(actor);

    // A block, a deleted account and an id that never existed are one 404 —
    // `ProfilesController`'s position, for its reason.
    if (!(await this.privacy.canView(actor.userId, subjectUserId))) throw linkNotFound();

    /*
     * Only a decision refuses. An account that has never edited anything has
     * no `profiles` row at all, and that is not "no" — it is nobody having
     * said anything, which the shipped default answers (the argument
     * `LeaderboardProfilesService` makes about `hideFromLeaderboard`). A
     * missing row must not make a person unrecommendable, and `canView` has
     * already decided whether this account may be looked at.
     */
    const subject = await this.profiles.find(subjectUserId);
    if (!this.privacy.settingsOf(subject?.privacy).allowProfileSharing) {
      throw mintRefused('sharing_off');
    }

    const rules = await this.rulesFor(actor);
    const minted = mintRecommendationToken();
    const row = await this.store.transaction(async (manager) => {
      await this.store.lockSender(actor.userId, manager);
      if ((await this.store.countLive(actor.userId, now, manager)) >= rules.maxLive) {
        throw mintRefused('too_many_live');
      }
      return this.store.insert(
        {
          subjectUserId,
          senderUserId: actor.userId,
          tokenHash: minted.hash,
          expiresAt: recommendationExpiresAt(now, rules),
        },
        manager,
      );
    });

    await this.record('recommended', row.id, actor);
    const links = buildRecommendationLinks(
      minted.token,
      await this.config.get('notification.deep_link_scheme', {}),
      await this.config.get('notification.web_base_url', {}),
    );
    return {
      recommendation: await this.view(row),
      url: links.url,
      appUrl: links.appUrl,
    };
  }

  /** This sender's own links, newest first. The token is in none of them. */
  async listOwn(actor: RecommendationActor): Promise<ProfileRecommendation[]> {
    const rows = await this.store.listForSender(actor.userId, OWN_LINKS_LIMIT);
    return this.viewAll(rows);
  }

  /**
   * Turn a link off.
   *
   * Never behind the flag, and idempotent: a second revoke, or one of a link
   * somebody has already accepted, changes nothing and answers the row as it
   * stands. A link that was never this sender's is a 404.
   */
  async revoke(
    actor: RecommendationActor,
    id: string,
    now = new Date(),
  ): Promise<ProfileRecommendation> {
    const existing = await this.store.findOwn(id, actor.userId);
    if (existing === undefined) throw linkNotFound();

    if (await this.store.revoke(id, actor.userId, now)) {
      await this.record('revoked', id, actor);
    }
    const after = await this.store.findOwn(id, actor.userId);
    return this.view(after ?? existing);
  }

  /* -------------------------------------------------------- the recipient */

  /**
   * Read a link. **Never spends it**, and asks no capability.
   *
   * The first read is stamped and counted; every later one is the same person
   * looking again, and counting it would make the open rate a measure of how
   * often people refresh. The stamp is best-effort — a link that could not be
   * counted still opens.
   */
  async read(
    actor: RecommendationActor,
    token: string,
    now = new Date(),
  ): Promise<ProfileRecommendationView> {
    const row = await this.resolve(token, now);
    if (row.acceptedAt !== null && row.acceptedBy !== actor.userId) throw linkUsed();

    if (await this.markOpened(row.id, now)) await this.record('opened', row.id, actor);

    const names = await this.names.displayNamesOf([row.senderUserId, row.subjectUserId]);
    return {
      recommendedBy: names.get(row.senderUserId) ?? null,
      subjectDisplayName: names.get(row.subjectUserId) ?? null,
      expiresAt: row.expiresAt.toISOString(),
      acceptedByYou: row.acceptedBy === actor.userId,
    };
  }

  /**
   * Accept a link — the answer, which spends it and is the only thing that
   * says which account it names.
   *
   * The refusal order is asked here **again**, under the row's own lock, where
   * the spent marker is written: a link read a moment ago and accepted now may
   * have been revoked, may have expired, and may have been answered by
   * somebody else in between.
   */
  async accept(
    actor: RecommendationActor,
    token: string,
    now = new Date(),
  ): Promise<ProfileRecommendationAccepted> {
    await this.assertOn(actor);
    // Cheap rejections first, so the transaction is only opened for a link
    // that looked answerable a moment ago.
    await this.resolve(token, now);

    const claimed = await this.store.transaction(async (manager) => {
      const row = await this.store.lockByHash(hashRecommendationToken(token), manager);
      if (row === undefined) throw linkNotFound();
      this.assertNotAParty(row, actor.userId);
      if (row.acceptedBy === actor.userId) return { row, accepted: false };
      if (row.acceptedAt !== null) throw linkUsed();
      if (row.revokedAt !== null) throw linkRevoked();
      if (row.expiresAt.getTime() <= now.getTime()) throw linkExpired();

      // The claim is the single-use guarantee; a `false` here means somebody
      // else won the row between the lock and this statement, which cannot
      // happen while the lock is held and is asserted rather than assumed.
      if (!(await this.store.accept(manager, row.id, actor.userId, now))) throw linkUsed();
      return { row, accepted: true };
    });

    if (claimed.accepted) await this.record('accepted', claimed.row.id, actor);
    return { userId: claimed.row.subjectUserId, accepted: claimed.accepted };
  }

  /* ------------------------------------------------------------ the admin */

  /**
   * §2's Super Admin column, as one explained view: is the feature on, what
   * are its rules, and what have the links done.
   *
   * The window is a constant rather than a config row or a parameter. A
   * console asking "how is this going" wants one comparable figure, and a key
   * nobody would ever change is a key that only makes the screen harder to
   * read (P85e's posture on an explained console).
   */
  async insights(now = new Date()): Promise<AdminRecommendationRules> {
    const since = new Date(now.getTime() - REFERRAL_INSIGHTS_WINDOW_DAYS * 86_400_000);
    const [enabled, rules, tallies] = await Promise.all([
      this.flags.isOn('profile_recommendations', {}),
      this.config.get('profile.recommendation_rules', {}),
      this.store.tallies(since),
    ]);
    return {
      enabled,
      rules,
      insights: this.insightsOf(tallies),
    };
  }

  private insightsOf(tallies: {
    recommended: number;
    opened: number;
    accepted: number;
    revoked: number;
  }): ReferralInsights {
    return referralInsights(tallies, REFERRAL_INSIGHTS_WINDOW_DAYS);
  }

  /* ------------------------------------------------------------- internals */

  /**
   * The three ends of a link, in the order ADR-054 fixed: shape, then
   * existence, then revoked, then expired.
   *
   * The shape is checked before any lookup, so a scanner or a crawler pointed
   * at `/r` costs a regular expression rather than a query.
   */
  private async resolve(token: string, now: Date): Promise<ProfileRecommendationRow> {
    if (!looksLikeRecommendationToken(token)) throw linkNotFound();
    const row = await this.store.findByHash(hashRecommendationToken(token));
    if (row === undefined) throw linkNotFound();
    if (row.revokedAt !== null) throw linkRevoked();
    if (row.expiresAt.getTime() <= now.getTime()) throw linkExpired();
    return row;
  }

  private assertNotAParty(row: ProfileRecommendationRow, userId: string): void {
    if (row.senderUserId === userId || row.subjectUserId === userId) throw ownLink();
  }

  private async assertOn(actor: RecommendationActor): Promise<void> {
    if (!(await this.flagOn(actor))) throw recommendationsOff();
  }

  /** Every failure resolves the flag off — `FlagsService`'s own posture. */
  private async flagOn(actor: RecommendationActor): Promise<boolean> {
    try {
      return await this.flags.isOn('profile_recommendations', recommendationFlagContextOf(actor));
    } catch (error) {
      this.logger.warn(`could not resolve profile_recommendations: ${messageOf(error)}`);
      return false;
    }
  }

  private async rulesFor(actor: RecommendationActor): Promise<ProfileRecommendationRules> {
    return this.config.get('profile.recommendation_rules', recommendationConfigContextOf(actor));
  }

  /** Best-effort: a link that could not be counted still opens. */
  private async markOpened(id: string, now: Date): Promise<boolean> {
    try {
      return await this.store.markOpened(id, now);
    } catch (error) {
      this.logger.warn(`could not stamp a recommendation as opened: ${messageOf(error)}`);
      return false;
    }
  }

  private async record(
    step: 'recommended' | 'opened' | 'accepted' | 'revoked',
    recommendationId: string,
    actor: RecommendationActor,
  ): Promise<void> {
    await this.referrals.record(step, {
      recommendationId,
      region: actor.entitlement.country ?? null,
    });
  }

  private async view(row: ProfileRecommendationRow): Promise<ProfileRecommendation> {
    return (await this.viewAll([row]))[0] as ProfileRecommendation;
  }

  private async viewAll(
    rows: readonly ProfileRecommendationRow[],
  ): Promise<ProfileRecommendation[]> {
    const names =
      rows.length === 0
        ? new Map<string, string>()
        : await this.names.displayNamesOf(rows.map((row) => row.subjectUserId));
    return rows.map((row) => ({
      id: row.id,
      subjectUserId: row.subjectUserId,
      subjectDisplayName: names.get(row.subjectUserId) ?? null,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      openedAt: row.openedAt?.toISOString() ?? null,
      acceptedAt: row.acceptedAt?.toISOString() ?? null,
      revokedAt: row.revokedAt?.toISOString() ?? null,
    }));
  }
}
