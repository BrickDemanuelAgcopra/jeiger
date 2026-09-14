/**
 * What an online or hybrid event must carry, and what an in-person one may not
 * (`EVT-8`; feature map §11 "meeting URL, password, instructions, hide link until
 * RSVP, provider whitelist").
 *
 * Asked by `EventService` wherever the format or an online field is written, and
 * at publish. Four rules:
 *
 * 1. **An in-person event carries no online bundle.** A password or instructions
 *    on an event nobody joins online would be shown to nobody and leaked by the
 *    first copy.
 * 2. **A meeting link is `https:` on a whitelisted provider's host**
 *    (`event.online_providers`), and the provider it matched is stored beside it.
 * 3. **Instructions and password have limits**: `event.online_instructions_max_length`
 *    and the platform's password ceiling.
 * 4. **An online or hybrid event is published with a link** (PRD §12 q275). A
 *    draft may wait for one — the organizer may be about to create the Zoom
 *    meeting — but an attendee who RSVPs to a link that does not exist has
 *    nowhere to go.
 */

import { Injectable } from '@nestjs/common';
import {
  ONLINE_PASSWORD_MAX_LENGTH,
  onlineProviderFor,
  type ConfigContext,
  type EventFormat,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventRejectedError } from '../event-errors.js';

/** The online fields as they will stand after a write. */
export interface OnlineFields {
  readonly format: EventFormat;
  readonly onlineUrl: string | null;
  readonly onlinePassword: string | null;
  readonly onlineInstructions: string | null;
}

@Injectable()
export class EventOnlineRules {
  constructor(private readonly config: ConfigStore) {}

  /**
   * Refuse an online bundle that breaks rules 1–3, and answer the provider the
   * link belongs to (`null` without a link).
   */
  async check(
    fields: OnlineFields,
    context: ConfigContext,
  ): Promise<{ onlineProvider: string | null }> {
    if (fields.format === 'in_person') {
      const carried = (
        [
          ['onlineUrl', fields.onlineUrl],
          ['onlinePassword', fields.onlinePassword],
          ['onlineInstructions', fields.onlineInstructions],
        ] as const
      ).find(([, value]) => value !== null);
      if (carried !== undefined) {
        throw new EventRejectedError(
          'invalid',
          'An in-person event has no meeting link, password or joining instructions.',
          { field: carried[0] },
        );
      }
      return { onlineProvider: null };
    }

    if (
      fields.onlinePassword !== null &&
      (fields.onlinePassword.length === 0 ||
        fields.onlinePassword.length > ONLINE_PASSWORD_MAX_LENGTH)
    ) {
      throw new EventRejectedError(
        'invalid',
        `A meeting password is 1 to ${ONLINE_PASSWORD_MAX_LENGTH} characters.`,
        { field: 'onlinePassword' },
      );
    }
    if (fields.onlineInstructions !== null) {
      const max = await this.config.get('event.online_instructions_max_length', context);
      if (fields.onlineInstructions.length > max) {
        throw new EventRejectedError(
          'invalid',
          `Joining instructions may be at most ${max} characters.`,
          { field: 'onlineInstructions' },
        );
      }
    }
    if (fields.onlineUrl === null) return { onlineProvider: null };

    const providers = await this.config.get('event.online_providers', context);
    const provider = onlineProviderFor(fields.onlineUrl, providers);
    if (provider === undefined) {
      throw new EventRejectedError(
        'invalid',
        'That meeting link is not on an allowed provider. Use an https link from ' +
          `${providers.map((rule) => rule.label).join(', ')}.`,
        { field: 'onlineUrl', allowedProviders: providers.map((rule) => rule.provider) },
      );
    }
    return { onlineProvider: provider };
  }

  /** Rule 4. */
  assertPublishable(event: Pick<EventRow, 'format' | 'onlineUrl'>): void {
    if (event.format !== 'in_person' && event.onlineUrl === null) {
      throw new EventRejectedError(
        'incomplete',
        'An online or hybrid event needs a meeting link before it is published.',
        { missing: ['onlineUrl'] },
      );
    }
  }
}
