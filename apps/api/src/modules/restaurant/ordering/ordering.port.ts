/**
 * The ordering integration registry — delivery, takeout and catering providers
 * a restaurant links (P98a · `RST-3`; feature map §22 row 5's Super Admin
 * column "ordering integration registry"; ADR-132).
 *
 * The `PosRegistry` / `ReservationPartnerRegistry` shape: an adapter registers
 * itself, and one is **available** when it is registered **and** listed in
 * `ordering.providers` — so a platform operator can stop offering a provider
 * without a deploy, and a key nobody wrote code for can never be switched on.
 *
 * An adapter answers three questions:
 *
 * - **Is this reference one of mine?** (`validateRef`) — what a restaurant
 *   typed when it linked the provider.
 * - **Where does a guest go?** (`orderUrl`) — given the reference and the
 *   JEIGER referral id, which a reporting provider carries back.
 * - **What orders happened?** (`verifyCallback`, optional) — the provider's
 *   own signature scheme, over the raw body. An adapter **without** one
 *   reports nothing, and an order JEIGER never hears of earns nothing.
 *
 * Only **`direct`** ships: the restaurant's own https ordering page, opened as
 * it is. No delivery provider's API is documented anywhere JEIGER's documents
 * reach (PRD §12 q883), and an adapter written against a guessed API would be
 * a commission computed on numbers nobody verified.
 */

import { Injectable } from '@nestjs/common';
import {
  DIRECT_ORDERING_PROVIDER,
  ORDERING_MODES,
  type OrderingCallbackEvent,
  type OrderingMode,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ConfigStore } from '../../config/config-store.service.js';

/** A callback whose signature or shape an adapter refused. Nothing about why is echoed. */
export class OrderingCallbackRefusedError extends Error {
  constructor(
    readonly provider: string,
    reason: string,
  ) {
    super(`Refused a ${provider} ordering callback: ${reason}`);
    this.name = 'OrderingCallbackRefusedError';
  }
}

export interface OrderingProvider {
  /** The key `ordering.providers` enables it by and a link names it by. */
  readonly key: string;
  readonly modes: readonly OrderingMode[];
  /** `null` when the reference is acceptable, else what is wrong with it (shown to the restaurant). */
  validateRef(externalRef: string): string | null;
  /** An `https:` URL the guest is sent to. */
  orderUrl(input: {
    readonly externalRef: string;
    readonly referralId: string;
    readonly mode: OrderingMode;
  }): string;
  /**
   * The orders one callback reports, after verifying it.
   *
   * @throws OrderingCallbackRefusedError when the signature or shape is wrong.
   */
  verifyCallback?(
    rawBody: Buffer,
    headers: Readonly<Record<string, string | string[] | undefined>>,
  ): Promise<readonly OrderingCallbackEvent[]>;
}

const HttpsUrlSchema = z.url({ protocol: /^https$/u, hostname: z.regexes.domain }).max(500);

/**
 * The restaurant's own ordering page. It reports nothing back, so an order
 * placed there is never credited to JEIGER — the referral is still counted,
 * which is §22's "traffic attribution" and nothing more.
 */
export class DirectOrderingProvider implements OrderingProvider {
  readonly key = DIRECT_ORDERING_PROVIDER;
  readonly modes = ORDERING_MODES;

  validateRef(externalRef: string): string | null {
    return HttpsUrlSchema.safeParse(externalRef).success
      ? null
      : 'Enter the https:// address of your own ordering page.';
  }

  orderUrl(input: { readonly externalRef: string }): string {
    return input.externalRef;
  }
}

@Injectable()
export class OrderingRegistry {
  private readonly providers = new Map<string, OrderingProvider>();

  constructor(private readonly config: ConfigStore) {
    this.register(new DirectOrderingProvider());
  }

  register(provider: OrderingProvider): void {
    if (this.providers.has(provider.key)) {
      throw new Error(`Ordering provider ${provider.key} is already registered`);
    }
    this.providers.set(provider.key, provider);
  }

  /** Registered **and** switched on for the platform — what a restaurant may link. */
  async available(): Promise<OrderingProvider[]> {
    const enabled = await this.config.get('ordering.providers');
    return enabled.flatMap((key) => {
      const provider = this.providers.get(key);
      return provider === undefined ? [] : [provider];
    });
  }

  /**
   * The available providers as a restaurant's link form and the admin console
   * read them (P98c): what each offers and whether it reports orders back —
   * which is what makes a link able to earn `commission_ordering` at all.
   */
  async catalogue(): Promise<{ key: string; modes: OrderingMode[]; reportsOrders: boolean }[]> {
    return (await this.available()).map((provider) => ({
      key: provider.key,
      modes: [...provider.modes],
      reportsOrders: provider.verifyCallback !== undefined,
    }));
  }

  /** One available provider, or `undefined`. */
  async get(key: string): Promise<OrderingProvider | undefined> {
    return (await this.available()).find((provider) => provider.key === key);
  }

  /** A registered provider whatever `ordering.providers` says — for callbacks on orders already referred. */
  registered(key: string): OrderingProvider | undefined {
    return this.providers.get(key);
  }
}
