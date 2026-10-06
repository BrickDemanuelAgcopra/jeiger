/**
 * Affiliate links and their tracking codes (TASK-106c · `MON-4`; feature map
 * §39 "affiliate links on products/venues", "Affiliate link generation for
 * businesses", "tracking codes").
 *
 * A link is a tracking code pointing at a public product or a published
 * listing. Making one is asked at the act: the `affiliates` flag in the
 * partner's country, an `active` partner of a kind that links, a contract in
 * force, a target that exists and is public, and a target that is **not the
 * partner's own** — a business earning a commission on its own sale is the
 * self-referral the attribution would refuse anyway, so it is refused here,
 * where the partner can still be told why.
 *
 * A code is drawn from a CSPRNG (`affiliateCodeFromBytes`) and its uniqueness
 * is the database's: a collision draws again.
 *
 * Every link is answered with the absolute `url` a partner shares, on the
 * consumer origin `notification.web_base_url` (TASK-106p, the booking link's
 * precedent): `/a/<code>` on the web records the click.
 */

import { randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import {
  LINKING_PARTNER_KINDS,
  partnerContractInForce,
  affiliateCodeFromBytes,
  affiliateLinkUrl,
  type AffiliateLink,
  type AffiliateLinkInput,
} from '@jeiger/contracts';

import { BusinessService } from '../../business/listing/business.service.js';
import { ProductService } from '../../business/products/product.service.js';
import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { AFFILIATE_AUDIT_ACTIONS, AFFILIATE_AUDIT_ENTITY_TYPES } from './affiliates.constants.js';
import {
  AffiliatesStore,
  LINK_CODE_CONSTRAINT,
  type LinkRow,
  type PartnerRow,
} from './affiliates.store.js';
import { AffiliateRejectedError } from './affiliates.types.js';

/** Draws before a collision is a fault rather than bad luck (30¹⁰ codes). */
const CODE_ATTEMPTS = 5;

@Injectable()
export class AffiliateLinksService {
  constructor(
    private readonly store: AffiliatesStore,
    private readonly audit: AuditService,
    private readonly flags: FlagsService,
    private readonly businesses: BusinessService,
    private readonly products: ProductService,
    private readonly config: ConfigStore,
  ) {}

  /**
   * Make a link for `partner`. `audited` when an administrator makes it on a
   * partner's behalf (the admin rule); a business making its own is not an
   * admin act.
   */
  async create(
    partner: PartnerRow,
    input: AffiliateLinkInput,
    actorId: string,
    options: { readonly audited: boolean },
    now = new Date(),
  ): Promise<AffiliateLink> {
    if (!LINKING_PARTNER_KINDS.includes(partner.kind)) {
      throw new AffiliateRejectedError('not_linking', `An ${partner.kind} partner makes no links.`);
    }
    if (!(await this.flags.isOn('affiliates', { country: partner.country }))) {
      throw new AffiliateRejectedError('switched_off', 'The affiliate program is not open here.');
    }
    const businessId = await this.ownerOfTarget(input);
    if (partner.businessId !== null && partner.businessId === businessId) {
      throw new AffiliateRejectedError(
        'own_target',
        'A partner cannot earn on its own products or venue.',
      );
    }

    const webBaseUrl = await this.webBaseUrl();
    for (let attempt = 1; ; attempt += 1) {
      const code = mintCode();
      try {
        // oxlint-disable-next-line no-await-in-loop -- a collision draws again.
        const link = await this.store.transaction(async (manager) => {
          const current = await this.store.partner(partner.id, manager, true);
          if (current?.state !== 'active') {
            throw new AffiliateRejectedError('not_active', 'This partner is not active.');
          }
          const [contract] = await this.store.activeContractsOf([partner.id], manager);
          if (contract === undefined || !partnerContractInForce(contract, now)) {
            throw new AffiliateRejectedError(
              'not_active',
              'This partner has no contract in force.',
            );
          }
          const row = await this.store.insertLink(manager, {
            partnerId: partner.id,
            code,
            targetKind: input.targetKind,
            targetId: input.targetId,
            businessId,
            label: input.label,
            createdBy: actorId,
          });
          if (options.audited) {
            await this.audit.record(
              {
                actorId,
                action: AFFILIATE_AUDIT_ACTIONS.linkCreate,
                entityType: AFFILIATE_AUDIT_ENTITY_TYPES.link,
                entityId: row.id,
                before: null,
                after: {
                  partnerId: partner.id,
                  targetKind: row.targetKind,
                  targetId: row.targetId,
                },
              },
              manager,
            );
          }
          return row;
        });
        return linkView(link, webBaseUrl);
      } catch (error) {
        const constraint = (error as { constraint?: unknown }).constraint;
        if (constraint !== LINK_CODE_CONSTRAINT || attempt >= CODE_ATTEMPTS) throw error;
      }
    }
  }

  async list(
    partnerId: string,
    page: { readonly after: string | null; readonly limit: number },
  ): Promise<{ items: AffiliateLink[]; nextAfter: string | null }> {
    const rows = await this.store.links({ partnerId, ...page, limit: page.limit + 1 });
    const items = rows.slice(0, page.limit);
    const webBaseUrl = await this.webBaseUrl();
    return {
      items: items.map((row) => linkView(row, webBaseUrl)),
      nextAfter: rows.length > page.limit ? (items.at(-1)?.id ?? null) : null,
    };
  }

  /** Disable a link: it takes no more clicks; clicks it already took keep their windows. */
  async disable(
    partnerId: string,
    linkId: string,
    actorId: string,
    options: { readonly audited: boolean },
    now = new Date(),
  ): Promise<AffiliateLink> {
    const row = await this.store.transaction(async (manager) => {
      const link = await this.store.link(linkId, manager, true);
      if (link?.partnerId !== partnerId) {
        throw new AffiliateRejectedError('not_found', 'No such link.');
      }
      const disabled = await this.store.disableLink(manager, linkId, now);
      if (disabled !== null && options.audited) {
        await this.audit.record(
          {
            actorId,
            action: AFFILIATE_AUDIT_ACTIONS.linkDisable,
            entityType: AFFILIATE_AUDIT_ENTITY_TYPES.link,
            entityId: linkId,
            before: { disabledAt: null },
            after: { disabledAt: now.toISOString() },
          },
          manager,
        );
      }
      return disabled ?? link;
    });
    return linkView(row, await this.webBaseUrl());
  }

  /** The consumer origin every shared link is built on. */
  private async webBaseUrl(): Promise<string> {
    return this.config.get('notification.web_base_url');
  }

  /** The business a target belongs to; a product must be public and a venue published. */
  private async ownerOfTarget(input: AffiliateLinkInput): Promise<string> {
    if (input.targetKind === 'product') {
      try {
        return (await this.products.getPublic(input.targetId)).businessId;
      } catch {
        throw unknownTarget();
      }
    }
    try {
      const business = await this.businesses.get(input.targetId);
      if (business.status !== 'published') throw unknownTarget();
      return business.id;
    } catch {
      throw unknownTarget();
    }
  }
}

function mintCode(): string {
  for (;;) {
    const code = affiliateCodeFromBytes(randomBytes(32));
    if (code !== null) return code;
  }
}

function unknownTarget(): AffiliateRejectedError {
  return new AffiliateRejectedError('unknown_target', 'No such public product or listing.');
}

export function linkView(row: LinkRow, webBaseUrl: string): AffiliateLink {
  return {
    id: row.id,
    partnerId: row.partnerId,
    code: row.code,
    targetKind: row.targetKind,
    targetId: row.targetId,
    businessId: row.businessId,
    label: row.label,
    url: affiliateLinkUrl(webBaseUrl, row.code),
    createdAt: row.createdAt.toISOString(),
    disabledAt: row.disabledAt?.toISOString() ?? null,
  };
}
