/**
 * The POS port — feature map §22 row 3's Super Admin column, "POS
 * integrations" (P97b · `RST-2`; ADR-131 §6). The `reservation-partners`
 * shape (ADR-089 §5): the abstraction, and nothing behind it but `none`.
 *
 * No document names a POS, a protocol or what the floor should tell one, so no
 * real adapter ships (PRD §12 q871). What a till would need from the floor is
 * the two moments a check opens and closes — a party sat down at these tables,
 * the tables were cleared — so that is the whole port. An adapter registers
 * itself here, is switched on for the platform by adding its key to
 * `guest_manager.pos_providers`, and is chosen by a business in its Guest
 * Manager settings; `none` is registered at construction, is on by default,
 * and tells nobody anything.
 *
 * Best-effort, after commit, like every announcement: a till that fails is
 * logged and the seating stands. What a till is told names tables and a party
 * size — never a guest.
 */

import { Injectable, Logger } from '@nestjs/common';
import { NO_POS_PROVIDER, type SeatingPartyKind } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';

/** What a POS hears about one seating. */
export interface PosSeatingEvent {
  readonly businessId: string;
  readonly seatingId: string;
  readonly change: 'opened' | 'cleared';
  readonly partyKind: SeatingPartyKind;
  readonly partySize: number;
  readonly tableIds: readonly string[];
  readonly at: string;
}

export interface PosAdapter {
  /** The key `guest_manager.pos_providers` enables it by and a business chooses it by. */
  readonly key: string;
  seatingChanged(event: PosSeatingEvent): Promise<void>;
}

/** The adapter that ships: the floor works exactly as it would with no till at all. */
export class NoPosAdapter implements PosAdapter {
  readonly key = NO_POS_PROVIDER;

  async seatingChanged(): Promise<void> {
    // Deliberately nothing: `none` is the absence of a POS, as a port.
  }
}

@Injectable()
export class PosRegistry {
  private readonly logger = new Logger(PosRegistry.name);
  private readonly adapters = new Map<string, PosAdapter>();

  constructor(private readonly config: ConfigStore) {
    this.register(new NoPosAdapter());
  }

  register(adapter: PosAdapter): void {
    if (this.adapters.has(adapter.key)) {
      throw new Error(`POS adapter ${adapter.key} is already registered`);
    }
    this.adapters.set(adapter.key, adapter);
  }

  /** Registered **and** switched on for the platform — what a business may choose. */
  async available(): Promise<string[]> {
    const enabled = await this.config.get('guest_manager.pos_providers');
    return enabled.filter((key) => this.adapters.has(key));
  }

  /** Tell the business's chosen till. Never throws. */
  async seatingChanged(provider: string, event: PosSeatingEvent): Promise<void> {
    const adapter = this.adapters.get(provider);
    if (adapter === undefined) return;
    try {
      if (!(await this.config.get('guest_manager.pos_providers')).includes(provider)) return;
      await adapter.seatingChanged(event);
    } catch (error) {
      this.logger.warn(
        `POS ${provider} could not take ${event.change} for seating ${event.seatingId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
