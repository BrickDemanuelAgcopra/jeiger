/**
 * `CREDENTIAL_VAULT`, implemented over `PiiCipher`. See `credential-vault.port.ts`.
 */

import { Injectable } from '@nestjs/common';

import type { CredentialField, CredentialVault } from './credential-vault.port.js';
import { PiiCipher } from './pii-cipher.js';

@Injectable()
export class CredentialVaultService implements CredentialVault {
  constructor(private readonly cipher: PiiCipher) {}

  seal(field: CredentialField, value: string): Buffer {
    return this.cipher.encrypt(field, value);
  }

  open(field: CredentialField, envelope: Buffer): string {
    return this.cipher.decrypt(field, envelope);
  }
}
