/**
 * A licence's keys (TASK-107c · `MON-4`; feature map §39 "keys"; ADR-172 §3).
 *
 * **Shown once, stored as a hash.** A key is an ADR-054 bearer secret with the
 * visible prefix `jsk_` (`mintPrefixedSecret`): the answer to the mint is the
 * only time the secret exists outside the licensee's hands. It keeps its first
 * twelve characters so a person can tell two apart.
 *
 * **No scopes.** The licence's engines are what a key may call, read on every
 * call, so changing a licence's engines changes every key at once.
 *
 * Minting asks the `sdk_licensing` flag, refuses an ended licence and counts
 * live keys under the licence's row lock against `sdk.keys_max_per_licence`.
 * Revoking is never gated: a switch turned off must never strand a leaked key.
 */

import { Injectable } from '@nestjs/common';
import {
  SDK_KEY_PREFIX,
  type SdkKey,
  type SdkKeyCreated,
  type SdkKeyInput,
} from '@jeiger/contracts';

import { mintPrefixedSecret } from '../../../common/bearer-token.js';
import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { SDK_AUDIT, SDK_AUDIT_ENTITY, SDK_KEY_DISPLAY_PREFIX_LENGTH } from './sdk.constants.js';
import { SdkStore } from './sdk.store.js';
import { SdkRejectedError, type SdkKeyRow } from './sdk.types.js';

export function toSdkKey(row: SdkKeyRow): SdkKey {
  return {
    id: row.id,
    licenceId: row.licenceId,
    name: row.name,
    prefix: row.prefix,
    allowedCidrs: [...row.allowedCidrs],
    status: row.status,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

@Injectable()
export class SdkKeysService {
  constructor(
    private readonly store: SdkStore,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly audit: AuditService,
  ) {}

  async list(licenceId: string): Promise<SdkKey[]> {
    return (await this.store.keysOf(licenceId)).map(toSdkKey);
  }

  async mint(licenceId: string, input: SdkKeyInput, actorId: string): Promise<SdkKeyCreated> {
    if (!(await this.flags.isOn('sdk_licensing'))) {
      throw new SdkRejectedError('switched_off', 'SDK licensing is switched off.');
    }
    const cap = await this.config.get('sdk.keys_max_per_licence');
    const minted = mintPrefixedSecret(SDK_KEY_PREFIX);

    const row = await this.store.transaction(async (manager) => {
      const licence = await this.store.licence(licenceId, manager, true);
      if (licence === null) throw new SdkRejectedError('not_found', 'No such licence.');
      if (licence.state === 'ended') {
        throw new SdkRejectedError('licence_ended', 'An ended licence mints no key.');
      }
      if ((await this.store.countLiveKeys(licenceId, manager)) >= cap) {
        throw new SdkRejectedError(
          'too_many_keys',
          `A licence may hold ${String(cap)} live keys. Revoke one first.`,
        );
      }
      return this.store.insertKey(manager, {
        licenceId,
        name: input.name,
        keyHash: minted.hash,
        prefix: minted.token.slice(0, SDK_KEY_DISPLAY_PREFIX_LENGTH),
        allowedCidrs: [...new Set(input.allowedCidrs)],
        createdBy: actorId,
      });
    });
    return { key: toSdkKey(row), secret: minted.token };
  }

  /**
   * Revoke once; a second revoke is a 409, not a silent success. `audited` for
   * an administrator's revoke — the console's abuse control.
   */
  async revoke(
    licenceId: string,
    keyId: string,
    actorId: string,
    audited: boolean,
    now = new Date(),
  ): Promise<void> {
    await this.store.transaction(async (manager) => {
      const key = await this.store.key(keyId, manager);
      if (key?.licenceId !== licenceId) {
        throw new SdkRejectedError('not_found', 'No such key on this licence.');
      }
      if (!(await this.store.revokeKey(manager, keyId, actorId, now))) {
        throw new SdkRejectedError('already_revoked', 'That key is already revoked.');
      }
      if (audited) {
        await this.audit.record(
          {
            actorId,
            action: SDK_AUDIT.keyRevoke,
            entityType: SDK_AUDIT_ENTITY.key,
            entityId: keyId,
            before: { status: 'active', licenceId },
            after: { status: 'revoked' },
          },
          manager,
        );
      }
    });
  }
}
