/**
 * `AdNetworkRegistry` — the port third-party ad networks plug into (P106e ·
 * `MON-3`; feature map §39 "third-party network integrations"; ADR-166 §1).
 *
 * **No adapter ships.** Which networks JEIGER integrates with, under which
 * terms, is a commercial decision no document makes (PRD §12 q1125); the
 * integration is this interface, and a network row naming an adapter nobody
 * registered cannot be activated. A module that adds one registers it in its
 * own `onModuleInit`, the `AudienceRuleRegistry` shape: the registry is a
 * dependency-free provider of the `@Global()` ads module, exported, so an
 * adapter module needs nothing else.
 *
 * ## The adapter's contract
 *
 * - `upsert` is **idempotent per campaign id**: the sweep may call it again
 *   for a campaign the network already has (a worker that died after the call
 *   and before the row was written), and must get the same reference back.
 * - `withdraw` is idempotent too: withdrawing a withdrawn reference is a no-op.
 * - `report` answers one UTC day's delivery for the references asked about.
 *   Its rows are **parsed** (`AdNetworkDeliveryRowSchema`) and a reference
 *   nobody asked about is ignored — a vendor's answer is untrusted input.
 * - A throw is a failure the sweep records and retries; it never reaches a
 *   request.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { AdCta, AdSubject } from '@jeiger/contracts';

/** What a network is told about one campaign. */
export interface SyndicatedCampaign {
  readonly campaignId: string;
  readonly subject: AdSubject;
  readonly headline: string;
  readonly body: string | null;
  readonly cta: AdCta;
  /** The subject's page on JEIGER — a syndicated click lands on JEIGER too (q503). */
  readonly destinationUrl: string;
  /** The campaign's own daily budget: the most the network may spend in a day. */
  readonly dailyBudgetMinor: number;
  readonly currency: string;
  /** ISO-3166-1 alpha-2, the campaign's country, when it has one. */
  readonly region: string | null;
  readonly endsAt: Date | null;
}

export interface AdNetworkAdapter {
  /** The key a network row's `adapter` names. */
  readonly key: string;
  upsert(campaign: SyndicatedCampaign): Promise<{ readonly externalRef: string }>;
  withdraw(externalRef: string): Promise<void>;
  /** One UTC day (`YYYY-MM-DD`) of delivery for these references. Parsed by the caller. */
  report(day: string, externalRefs: readonly string[]): Promise<readonly unknown[]>;
}

@Injectable()
export class AdNetworkRegistry {
  private readonly logger = new Logger(AdNetworkRegistry.name);
  private readonly adapters = new Map<string, AdNetworkAdapter>();

  /** A second adapter under one key replaces the first, with a warning (the P89a posture). */
  register(adapter: AdNetworkAdapter): void {
    if (this.adapters.has(adapter.key)) {
      this.logger.warn(`ad network adapter "${adapter.key}" registered twice; keeping the last`);
    }
    this.adapters.set(adapter.key, adapter);
  }

  get(key: string): AdNetworkAdapter | undefined {
    return this.adapters.get(key);
  }

  has(key: string): boolean {
    return this.adapters.has(key);
  }

  keys(): string[] {
    return [...this.adapters.keys()].toSorted();
  }
}
