/**
 * `CONTACT_VAULT`, implemented over `PiiCipher` and `BlindIndex`.
 *
 * Nothing new is done here, and that is the point: the same envelope, the same
 * keys and the same normalisation `users.email` and `users.phone` use, reached
 * through a port whose field list is closed. See `contact-vault.port.ts` for why
 * the port exists rather than an export of the cipher.
 */

import { Injectable } from '@nestjs/common';

import { BlindIndex } from './blind-index.js';
import type { ContactField, ContactVault, SealedContact } from './contact-vault.port.js';
import { PiiCipher } from './pii-cipher.js';

@Injectable()
export class ContactVaultService implements ContactVault {
  constructor(
    private readonly cipher: PiiCipher,
    private readonly blindIndex: BlindIndex,
  ) {}

  seal(field: ContactField, value: string): SealedContact {
    const trimmed = value.trim();
    return {
      envelope: this.cipher.encrypt(field, trimmed),
      index: isEmailField(field)
        ? this.blindIndex.forEmail(trimmed)
        : this.blindIndex.forPhone(trimmed),
    };
  }

  open(field: ContactField, envelope: Buffer): string {
    return this.cipher.decrypt(field, envelope);
  }
}

/** `….email` and P76's `gifts.recipient_email` are addresses; the rest are numbers. */
function isEmailField(field: ContactField): boolean {
  return field.endsWith('email');
}
