/**
 * A brand's domains, and proving control of one (TASK-107a · `MON-4`; feature
 * map §39 "domain"; ADR-011 §3).
 *
 * A hostname is claimed `pending` with a random token; whoever controls its DNS
 * publishes `jeiger-verify=<token>` as a TXT record at `_jeiger-verify.<host>`,
 * and verifying looks it up. Nobody — an administrator included — can mark a
 * name verified any other way: the lookup is the only proof that the brand may
 * answer for that name, and the directory routes requests by it. A hostname is
 * one brand's (`UNIQUE`), and removing it frees it.
 */

import { randomBytes } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import {
  brandDomainChallengeMet,
  brandDomainChallengeName,
  brandDomainChallengeValue,
  type BrandDomain,
  type BrandDomainList,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { BrandDirectory } from './brand-directory.service.js';
import { BRAND_AUDIT, BRAND_AUDIT_ENTITY, BRAND_DOMAIN_TOKEN_BYTES } from './brands.constants.js';
import { BrandsService } from './brands.service.js';
import { BrandsStore } from './brands.store.js';
import {
  BrandRejectedError,
  DOMAIN_TXT_RESOLVER,
  type BrandDomainRow,
  type BrandRow,
  type DomainTxtResolver,
} from './brands.types.js';

export function toBrandDomain(row: BrandDomainRow): BrandDomain {
  return {
    id: row.id,
    brandId: row.brandId,
    hostname: row.hostname,
    state: row.state,
    challengeName: brandDomainChallengeName(row.hostname),
    challengeValue: brandDomainChallengeValue(row.token),
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class BrandDomainsService {
  constructor(
    private readonly store: BrandsStore,
    private readonly brands: BrandsService,
    private readonly directory: BrandDirectory,
    private readonly audit: AuditService,
    @Inject(DOMAIN_TXT_RESOLVER) private readonly dns: DomainTxtResolver,
  ) {}

  async list(brand: BrandRow): Promise<BrandDomainList> {
    return { items: (await this.store.domainsOf(brand.id)).map(toBrandDomain) };
  }

  async add(brand: BrandRow, hostname: string, actorId: string): Promise<BrandDomain> {
    await this.brands.requireSwitchedOn();
    if (brand.state === 'retired') {
      throw new BrandRejectedError('invalid_transition', 'A retired brand claims no domain.');
    }
    const token = randomBytes(BRAND_DOMAIN_TOKEN_BYTES).toString('base64url');

    const row = await this.store.transaction(async (manager) => {
      const inserted = await this.store.insertDomain(manager, {
        brandId: brand.id,
        hostname,
        token,
      });
      if (inserted === null) {
        throw new BrandRejectedError('hostname_taken', 'That hostname is already claimed.');
      }
      await this.audit.record(
        {
          actorId,
          action: BRAND_AUDIT.domainAdd,
          entityType: BRAND_AUDIT_ENTITY.domain,
          entityId: inserted.id,
          before: null,
          after: { brandId: brand.id, hostname },
        },
        manager,
      );
      return inserted;
    });
    // Pending, so nothing resolves by it yet; no directory change.
    return toBrandDomain(row);
  }

  async verify(brand: BrandRow, domainId: string, actorId: string): Promise<BrandDomain> {
    const domain = await this.domainOf(brand, domainId);
    if (domain.state === 'verified') return toBrandDomain(domain);

    // Asked outside the transaction: a DNS lookup must not hold a row lock.
    const met = await this.challengeMet(domain);
    if (!met) {
      throw new BrandRejectedError(
        'not_verified',
        `No TXT record ${brandDomainChallengeValue(domain.token)} at ${brandDomainChallengeName(domain.hostname)} yet.`,
      );
    }

    const verified = await this.store.transaction(async (manager) => {
      const locked = await this.store.domain(domain.id, manager, true);
      if (locked === null) throw new BrandRejectedError('not_found', 'No such domain.');
      if (locked.state === 'verified') return locked;
      const after = await this.store.markVerified(manager, locked.id, new Date());
      await this.audit.record(
        {
          actorId,
          action: BRAND_AUDIT.domainVerify,
          entityType: BRAND_AUDIT_ENTITY.domain,
          entityId: locked.id,
          before: { state: locked.state },
          after: { state: after.state, verifiedAt: after.verifiedAt?.toISOString() ?? null },
        },
        manager,
      );
      return after;
    });
    await this.directory.invalidate();
    return toBrandDomain(verified);
  }

  async remove(brand: BrandRow, domainId: string, actorId: string): Promise<void> {
    const domain = await this.domainOf(brand, domainId);
    await this.store.transaction(async (manager) => {
      await this.store.deleteDomain(manager, domain.id);
      await this.audit.record(
        {
          actorId,
          action: BRAND_AUDIT.domainRemove,
          entityType: BRAND_AUDIT_ENTITY.domain,
          entityId: domain.id,
          before: { brandId: brand.id, hostname: domain.hostname, state: domain.state },
          after: null,
        },
        manager,
      );
    });
    await this.directory.invalidate();
  }

  /** A domain of **this** brand; another brand's is `not_found` (ADR-011 §6). */
  private async domainOf(brand: BrandRow, domainId: string): Promise<BrandDomainRow> {
    const domain = await this.store.domain(domainId);
    if (domain?.brandId !== brand.id) {
      throw new BrandRejectedError('not_found', 'No such domain.');
    }
    return domain;
  }

  private async challengeMet(domain: BrandDomainRow): Promise<boolean> {
    try {
      const records = await this.dns.resolveTxt(brandDomainChallengeName(domain.hostname));
      return brandDomainChallengeMet(records, domain.token);
    } catch {
      // No record (`ENOTFOUND`, `ENODATA`) and a failed lookup alike prove
      // nothing, and nothing is not a verification.
      return false;
    }
  }
}
