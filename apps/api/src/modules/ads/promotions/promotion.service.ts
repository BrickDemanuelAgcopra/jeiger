/**
 * `ADS-2`'s promotion SKUs — Event Boost and Featured masonry placement —
 * bought outright (P79; feature map §26 "Event Boost, Spotlight (profile
 * boost), Featured placement in masonry … Buy"; ADR-087 §5).
 *
 * The consumable-pack order, applied to a package:
 *
 * 1. the package must be on sale and **priced where the business is** — its
 *    country's row, else the global row, else 404 `not_sold_here`;
 * 2. the subject must be the business's own and of the kind the package
 *    promotes (`PROMOTION_RULES`), the image its own, and its listing not
 *    filed under a category that may not advertise (TASK-319);
 * 3. the campaign is written `awaiting_payment` with the price **fixed at
 *    sale**, then the buyer's on-session checkout (`AD_BILLING`, ledger type
 *    `boost`) — the row first, so a payment can never arrive for nothing;
 * 4. it enters review when the money has arrived — synchronously for a saved
 *    card, otherwise on `ad.payment.updated` — and its window starts when it
 *    is approved (`promotionWindow`). A cancelled payment cancels it; a
 *    declined card leaves it waiting for another (see `paymentSettled`).
 *
 * Served ahead of the auction in its placements — feature map §26's "ranking
 * override" — so a promotion buys a slot, not a bid (q502).
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  PROMOTION_RULES,
  isPersonalPromotionKind,
  isTimeZone,
  packagePriceFor,
  type AdEventBoostPurchase,
  type AdPromotionPurchase,
  type AdPromotionPurchaseResult,
  type FlagContext,
  type TransactionStatus,
} from '@jeiger/contracts';

import { AD_BILLING, type AdBillingPort } from '../../commerce/ad-billing/ad-billing.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { AdsAnnouncer } from '../ads.announcer.js';
import { AdsRejectedError } from '../ads.errors.js';
import { AdsStore } from '../ads.store.js';
import { assertAllowedToAdvertise } from '../campaigns/ad-policy.js';
import { AdSubjectsService, keyOf } from '../campaigns/ad-subjects.service.js';
import type { AdCampaignRow } from '../entities/ads.entities.js';

@Injectable()
export class PromotionService {
  constructor(
    private readonly store: AdsStore,
    private readonly subjects: AdSubjectsService,
    private readonly announcer: AdsAnnouncer,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    @Inject(AD_BILLING) private readonly billing: AdBillingPort,
  ) {}

  async purchase(args: {
    readonly businessId: string;
    readonly buyerId: string;
    readonly request: AdPromotionPurchase;
    readonly idempotencyKey?: string | undefined;
  }): Promise<AdPromotionPurchaseResult> {
    const { businessId, buyerId, request } = args;

    // 1.
    const found = await this.store.findPackage(request.packageId);
    if (found === null) throw new AdsRejectedError('not_found', 'There is no such package.');
    if (!found.row.active)
      throw new AdsRejectedError('package_inactive', 'That package is not on sale.');
    const place = await this.subjects.placeOf(businessId);
    const price = packagePriceFor(
      found.prices.map((row) => ({
        country: row.country,
        currency: row.currency as AdPromotionPurchaseResult['currency'],
        amountMinor: Number(row.amountMinor),
      })),
      place.region ?? undefined,
    );
    if (price === null) {
      throw new AdsRejectedError(
        'not_sold_here',
        'That package is not sold where the business is.',
      );
    }

    // 2.
    const rule = PROMOTION_RULES[found.row.kind];
    if (request.subject.type !== rule.subject) {
      throw new AdsRejectedError(
        'placement_not_sold',
        `This package promotes a ${rule.subject}, not a ${request.subject.type}.`,
      );
    }
    await this.subjects.assertOwned(businessId, request.subject);
    await this.subjects.assertImage(
      businessId,
      request.subject,
      request.creative.imageMediaId ?? null,
    );
    // TASK-319 · the rule an auction campaign meets at submission, met here
    // before the row is written or a card is asked: nothing is charged for a
    // promotion that may not run.
    await assertAllowedToAdvertise(this.config, this.subjects, request.subject);

    // 3.
    const campaign = await this.store.transaction(async (manager) => {
      await this.store.ensureAdvertiser(manager, businessId);
      return this.store.insertCampaign(
        manager,
        {
          businessId,
          organizerUserId: null,
          organizationId: null,
          contractLineId: null,
          enterpriseProduct: null,
          kind: found.row.kind,
          status: 'awaiting_payment',
          name: found.row.name,
          objective: rule.subject === 'event' ? 'conversions' : 'awareness',
          subjectType: request.subject.type,
          subjectId: request.subject.id,
          placements: [...rule.placements],
          targeting: {
            countries: request.targeting?.countries ?? [],
            locationIds: request.targeting?.locationIds ?? [],
            keywords: [],
            categoryIds: [],
            interests: [],
            platforms: request.targeting?.platforms ?? [],
          },
          bidModel: null,
          bidMinor: null,
          dailyBudgetMinor: null,
          monthlyBudgetMinor: null,
          pacing: 'asap',
          impressionsPerDay: null,
          clicksPerDay: null,
          currency: price.currency,
          timezone: isTimeZone(place.timezone) ? place.timezone : 'UTC',
          region: place.region,
          startsAt: null,
          endsAt: null,
          packageId: found.row.id,
          priceMinor: String(price.amountMinor),
          durationDays: found.row.durationDays,
          headline: request.creative.headline,
          body: request.creative.body ?? null,
          imageMediaId: request.creative.imageMediaId ?? null,
          cta: request.creative.cta,
          createdBy: buyerId,
        },
        { type: 'advertiser', id: buyerId },
      );
    });

    let checkout;
    try {
      checkout = await this.billing.checkout({
        type: 'boost',
        payerUserId: buyerId,
        businessId,
        amount: price.amountMinor,
        currency: price.currency,
        region: place.region,
        reference: campaign.id,
        paymentMethodId: request.paymentMethodId,
        idempotencyKey: args.idempotencyKey ?? `ad-promotion:${campaign.id}`,
        metadata: { package: found.row.code, kind: found.row.kind },
      });
    } catch (error) {
      // No intent exists, so nothing will ever pay for this campaign.
      await this.closeUnpaid(campaign.id, 'the payment could not be started');
      throw error;
    }
    await this.store.transaction((manager) =>
      this.store.patchCampaign(manager, campaign.id, {
        paymentTransactionId: checkout.transactionId,
      }),
    );
    await this.announcer.changed(campaign, 'created', { type: 'user', id: buyerId });

    if (checkout.status === 'succeeded' || checkout.status === 'cancelled') {
      await this.paymentSettled(checkout.transactionId, checkout.status);
    }

    return {
      campaignId: campaign.id,
      transactionId: checkout.transactionId,
      status: checkout.status,
      clientSecret: checkout.clientSecret,
      amountMinor: price.amountMinor,
      currency: price.currency,
    };
  }

  /**
   * An **organizer** buying a boost of their own event (P87a · `EVT-10`;
   * feature map §11 "Event promotion / Boost"; ADR-106).
   *
   * The same four steps in the same order, with four differences, each of which
   * is the thing that makes the buyer a person rather than a business:
   *
   * 1. **priced where the buyer is**, not where a business is. There is no
   *    listing to take a country from, so the request's own country — the one
   *    the edge supplied — is what `packagePriceFor` resolves against, which is
   *    the rule every other consumer purchase already follows (P76). The
   *    campaign's *clock* still comes from the event, because a campaign day
   *    is a day where the thing being advertised happens.
   * 2. **ownership is "is this your event?"**, not "is it at your venue?".
   * 3. **no `advertisers` row.** That table is the postpaid auction's: a
   *    billing member, a daily invoice, a `past_due` state. An organizer's
   *    boost is prepaid on-session and none of it applies.
   * 4. **a cap.** `ads.organizer_boosts_max` bounds how many one person may
   *    have in flight, counted under the same read every time. It is an
   *    anti-spam bound rather than a commercial one, which is why it ships with
   *    a value where `ads.weights` does not.
   *
   * The flag is asked here rather than on the route: §29's matrix sells no tier
   * of "may boost an event", so a feature key would refuse everybody at
   * `can()`'s `plan` step (q543), and `ads.campaigns` is `audience:
   * ['business']`. Both `ads` and `event_boost` must be on, and a flag that
   * cannot be read resolves **off**.
   */
  async purchaseAsOrganizer(args: {
    readonly buyerId: string;
    readonly flags: FlagContext;
    readonly country: string | null;
    readonly request: AdEventBoostPurchase;
    readonly idempotencyKey?: string | undefined;
  }): Promise<AdPromotionPurchaseResult> {
    const { buyerId, request } = args;
    if (!(await this.boostsOn(args.flags))) {
      throw new AdsRejectedError('boost_unavailable', 'Event Boost is not available.');
    }

    // 1.
    const found = await this.store.findPackage(request.packageId);
    if (found === null) throw new AdsRejectedError('not_found', 'There is no such package.');
    if (!found.row.active)
      throw new AdsRejectedError('package_inactive', 'That package is not on sale.');
    if (!isPersonalPromotionKind(found.row.kind)) {
      throw new AdsRejectedError(
        'placement_not_sold',
        'That package is not one an organizer can buy.',
      );
    }
    const price = packagePriceFor(
      found.prices.map((row) => ({
        country: row.country,
        currency: row.currency as AdPromotionPurchaseResult['currency'],
        amountMinor: Number(row.amountMinor),
      })),
      args.country ?? undefined,
    );
    if (price === null) {
      throw new AdsRejectedError('not_sold_here', 'That package is not sold where you are.');
    }

    // 2.
    const facts = await this.subjects.assertOrganizerOwned(buyerId, request.eventId);
    const subject = { type: 'event', id: request.eventId } as const;
    if (!(await this.subjects.liveSubjects([subject], new Date())).has(keyOf(subject))) {
      throw new AdsRejectedError(
        'subject_not_live',
        'Only a published event that is still to come can be boosted.',
      );
    }
    // A creative's picture must be one the *business* or the promoted product
    // owns, and an organizer has neither — so a boost carries no image. The
    // schema still accepts one, and refusing it here is the honest answer.
    if (request.creative.imageMediaId != null) {
      throw new AdsRejectedError(
        'image_not_owned',
        'An Event Boost uses the event’s own cover picture; it carries no separate image.',
      );
    }

    const max = await this.config.get(
      'ads.organizer_boosts_max',
      args.country === null ? {} : { region: args.country },
    );
    if ((await this.store.liveBoostCount(buyerId)) >= max) {
      throw new AdsRejectedError(
        'too_many_boosts',
        `You can have ${String(max)} boosts running or waiting at once.`,
      );
    }

    // 3.
    const rule = PROMOTION_RULES[found.row.kind];
    const campaign = await this.store.transaction((manager) =>
      this.store.insertCampaign(
        manager,
        {
          businessId: null,
          organizerUserId: buyerId,
          organizationId: null,
          contractLineId: null,
          enterpriseProduct: null,
          kind: found.row.kind,
          status: 'awaiting_payment',
          name: found.row.name,
          objective: 'conversions',
          subjectType: 'event',
          subjectId: request.eventId,
          placements: [...rule.placements],
          targeting: {
            countries: request.targeting?.countries ?? [],
            locationIds: request.targeting?.locationIds ?? [],
            keywords: [],
            categoryIds: [],
            interests: request.targeting?.interests ?? [],
            platforms: request.targeting?.platforms ?? [],
          },
          bidModel: null,
          bidMinor: null,
          dailyBudgetMinor: null,
          monthlyBudgetMinor: null,
          pacing: 'asap',
          impressionsPerDay: null,
          clicksPerDay: null,
          currency: price.currency,
          timezone: facts.timezone !== null && isTimeZone(facts.timezone) ? facts.timezone : 'UTC',
          region: args.country,
          startsAt: null,
          endsAt: null,
          packageId: found.row.id,
          priceMinor: String(price.amountMinor),
          durationDays: found.row.durationDays,
          headline: request.creative.headline,
          body: request.creative.body ?? null,
          imageMediaId: null,
          cta: request.creative.cta,
          createdBy: buyerId,
        },
        { type: 'advertiser', id: buyerId },
      ),
    );

    let checkout;
    try {
      checkout = await this.billing.checkout({
        type: 'boost',
        payerUserId: buyerId,
        businessId: null,
        amount: price.amountMinor,
        currency: price.currency,
        region: args.country,
        reference: campaign.id,
        paymentMethodId: request.paymentMethodId,
        idempotencyKey: args.idempotencyKey ?? `ad-promotion:${campaign.id}`,
        metadata: { package: found.row.code, kind: found.row.kind },
      });
    } catch (error) {
      await this.closeUnpaid(campaign.id, 'the payment could not be started');
      throw error;
    }
    await this.store.transaction((manager) =>
      this.store.patchCampaign(manager, campaign.id, {
        paymentTransactionId: checkout.transactionId,
      }),
    );
    await this.announcer.changed(campaign, 'created', { type: 'user', id: buyerId });

    // 4.
    if (checkout.status === 'succeeded' || checkout.status === 'cancelled') {
      await this.paymentSettled(checkout.transactionId, checkout.status);
    }

    return {
      campaignId: campaign.id,
      transactionId: checkout.transactionId,
      status: checkout.status,
      clientSecret: checkout.clientSecret,
      amountMinor: price.amountMinor,
      currency: price.currency,
    };
  }

  /** One organizer's boosts. Never flag-gated: a switch off must not hide what somebody bought. */
  async boostsOf(organizerUserId: string): Promise<AdCampaignRow[]> {
    return this.store.campaignsOfOrganizer(organizerUserId);
  }

  /**
   * Both flags, either failure resolving off (the `FlagsService` rule).
   *
   * `event_boost` sits on top of `ads` rather than beside it: a boost *is*
   * advertising, and an operator who has turned advertising off has not asked
   * for one half of it to keep selling.
   */
  private async boostsOn(flags: FlagContext): Promise<boolean> {
    try {
      const [ads, boost] = await Promise.all([
        this.flags.isOn('ads', flags),
        this.flags.isOn('event_boost', flags),
      ]);
      return ads && boost;
    } catch {
      return false;
    }
  }

  /**
   * A promotion's payment settled. Idempotent on the campaign's status: only
   * an `awaiting_payment` campaign moves, so a redelivery or a synchronous
   * answer followed by the webhook moves it once.
   *
   * Two rules from P77 (ADR-085 §4, PRD §12 q489):
   *
   * - **a declined card is not the end of an on-session payment** — the buyer's
   *   browser may confirm the same intent with another card, so `failed`
   *   leaves the promotion waiting; only a *cancelled* intent closes it;
   * - **money that arrives for something no longer open is refunded** — a
   *   promotion its buyer cancelled while the payment was still pending is
   *   not kept.
   */
  async paymentSettled(transactionId: string, status: TransactionStatus): Promise<void> {
    const auto = (await this.config.get('ads.review_mode')) === 'auto';
    let refund = false;
    const moved = await this.store.transaction(async (manager) => {
      const campaign = await this.store.lockCampaignByPayment(manager, transactionId);
      if (campaign === null) return null;
      if (campaign.status !== 'awaiting_payment') {
        refund = status === 'succeeded' && campaign.status === 'cancelled';
        return null;
      }
      if (status === 'succeeded') {
        await this.store.transition(
          manager,
          campaign,
          'in_review',
          { type: 'system', id: null },
          'paid',
        );
        if (auto && campaign.durationDays !== null) {
          const reread = await this.store.lockCampaign(manager, campaign.id);
          if (reread !== null) {
            const now = new Date();
            await this.store.transition(
              manager,
              reread,
              'active',
              { type: 'system', id: null },
              'auto review',
              {
                reviewStatus: 'approved',
                startsAt: now,
                endsAt: new Date(now.getTime() + campaign.durationDays * 86_400_000),
              },
            );
          }
        }
        return { campaign, change: 'paid' as const };
      }
      if (status === 'cancelled') {
        await this.store.transition(
          manager,
          campaign,
          'cancelled',
          { type: 'system', id: null },
          `payment ${status}`,
        );
        return { campaign, change: 'cancelled' as const };
      }
      return null;
    });
    if (moved !== null) {
      await this.announcer.changed(moved.campaign, moved.change, { type: 'system', id: null });
    }
    if (refund) {
      // Idempotent on the transaction: a redelivery finds nothing left to refund.
      await this.billing.refund(transactionId, null).catch((error: unknown) => {
        if ((error as { reason?: unknown }).reason !== 'too_large') throw error;
      });
    }
  }

  private async closeUnpaid(campaignId: string, note: string): Promise<void> {
    await this.store.transaction(async (manager) => {
      const campaign = await this.store.lockCampaign(manager, campaignId);
      if (campaign?.status !== 'awaiting_payment') return;
      await this.store.transition(
        manager,
        campaign,
        'cancelled',
        { type: 'system', id: null },
        note,
      );
    });
  }
}
