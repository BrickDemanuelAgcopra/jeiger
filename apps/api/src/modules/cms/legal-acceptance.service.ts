/**
 * Recording that an account accepted a legal document (P90 · `CMS-1`;
 * ADR-116 §5 — the acceptance half of "legal acceptance recorded").
 *
 * **Only the current version can be accepted.** A client that shows the terms,
 * waits while a new version is published, and then posts "accept version 3"
 * is told `409 version_not_current` with the version that is live, rather
 * than recording agreement to text that is no longer the platform's terms.
 * The check is made **under a shared lock on the document**, so it cannot
 * race a publish, and many accounts accepting at once do not queue behind
 * one another (`CmsStore.lockShared`).
 *
 * **Accepting twice is one row.** The unique `(user, kind, version)` makes a
 * retry return the first acceptance, and only a new row is announced.
 *
 * **What is recorded**: the account, the kind, the version, the language the
 * text was read in, the platform — never an address or a device.
 *
 * **What it does not do**: block anything. Whether an account that has not
 * accepted new terms may keep using the API is not stated anywhere (PRD §12
 * q728); `GET /me/legal` answers `needsAcceptance` and a surface asks.
 */

import { Injectable } from '@nestjs/common';
import type { FlagPlatform, LegalAcceptance, LegalDocumentKind } from '@jeiger/contracts';

import { CmsAnnouncer } from './cms.announcer.js';
import { CmsRejectedError } from './cms-errors.js';
import { CmsStore } from './cms.store.js';

export interface AcceptInput {
  readonly userId: string;
  readonly kind: LegalDocumentKind;
  readonly version: number;
  readonly locale: string | null;
  readonly platform: FlagPlatform | null;
}

@Injectable()
export class LegalAcceptanceService {
  constructor(
    private readonly store: CmsStore,
    private readonly announcer: CmsAnnouncer,
  ) {}

  async accept(input: AcceptInput, now: Date = new Date()): Promise<LegalAcceptance> {
    const { acceptance, created } = await this.store.transaction(async (manager) => {
      const found = await this.store.findByKey('legal', input.kind, manager);
      const document =
        found === undefined ? undefined : await this.store.lockShared(found.id, manager);
      const current = document?.status === 'published' ? document.publishedVersion : null;
      if (current !== input.version) {
        throw new CmsRejectedError(
          'version_not_current',
          current === null
            ? 'That document is not published.'
            : `Version ${String(input.version)} is not the current version.`,
          { currentVersion: current },
        );
      }
      return this.store.accept(input, now, manager);
    });

    if (created) await this.announcer.accepted(acceptance, input.kind, input.version);
    return {
      kind: acceptance.kind,
      version: acceptance.version,
      acceptedAt: acceptance.acceptedAt.toISOString(),
    };
  }
}
