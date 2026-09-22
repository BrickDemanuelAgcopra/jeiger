/**
 * Opening a guest's sealed contact for one booking (P81 · `RST-1`, extracted
 * at P85d).
 *
 * Two things now tell a guest something about a visit — the reservation's own
 * notices and the guest experience survey — and "which columns are opened, with
 * which AAD, and what happens when one of them will not open" is exactly the
 * kind of decision a second copy could make differently. So it is written once
 * here (the P56 rule) and both callers use it.
 *
 * A damaged envelope is **logged and treated as absent**, never raised: a
 * number that cannot be decrypted must not stop the other channel, and must
 * certainly not fail the booking the message is about.
 */

import type { Logger } from '@nestjs/common';

import type { ContactVault } from '../identity/crypto/contact-vault.port.js';
import type { GuestContact } from './restaurant.announcer.js';

/** Just enough of a reservation row to reach its guest. */
export interface SealedGuestContact {
  readonly id: string;
  readonly userId: string | null;
  readonly guestPhoneEncrypted: Buffer | null;
  readonly guestEmailEncrypted: Buffer | null;
}

export function openGuestContact(
  vault: ContactVault,
  row: SealedGuestContact,
  logger: Logger,
): GuestContact {
  return {
    userId: row.userId,
    phone: open(vault, 'reservations.guest_phone', row.guestPhoneEncrypted, row.id, logger),
    email: open(vault, 'reservations.guest_email', row.guestEmailEncrypted, row.id, logger),
  };
}

function open(
  vault: ContactVault,
  field: 'reservations.guest_phone' | 'reservations.guest_email',
  envelope: Buffer | null,
  id: string,
  logger: Logger,
): string | null {
  if (envelope === null) return null;
  try {
    return vault.open(field, envelope);
  } catch (error) {
    logger.error(
      `could not open ${field} for reservation ${id}; nothing sent on that channel: ` +
        (error instanceof Error ? error.message : 'unknown error'),
    );
    return null;
  }
}
