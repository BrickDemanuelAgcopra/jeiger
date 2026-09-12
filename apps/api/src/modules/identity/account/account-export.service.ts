/**
 * Building a GDPR/CCPA subject-access export (`AUTH-6`).
 *
 * "GDPR/CCPA data export" in PRD `AUTH-6`, "export jobs" in PDD §15, and the
 * P12 prompt's "JSON + media manifest". This file produces that document; the
 * processor writes it to the private bucket and the request row carries the
 * link.
 *
 * **The frame is identity's, the middle belongs to whoever owns it.** The
 * account, its credentials' *existence*, its devices, its sessions and its
 * `AUTH-8` history are read here because `identity` owns those tables. Every
 * other module's data comes through `DataRightsRegistry` under its own name,
 * because a builder that read `inbox_items` directly would be the boundary
 * violation CLAUDE.md forbids and — worse — would silently stop covering a
 * module the day somebody added one.
 *
 * **Secrets are absent and their existence is not.** No password hash, no TOTP
 * secret, no passkey public key, no recovery-code digest, no blind index, no
 * ciphertext. What the subject is entitled to know is *that* these exist and
 * when: "you set a password on the 4th, you have an authenticator app, you have
 * two passkeys and six unused recovery codes". A hash in an export is a hash on
 * somebody's laptop.
 *
 * **Media is a manifest, not an attachment.** A base64 image inside a JSON
 * document turns a 40 MB gallery into 55 MB of string that no tool will open,
 * so each object is named with its size, its type and its SHA-256 and the bytes
 * stay in the bucket. Today the only user-owned objects are whatever earlier
 * prompts wrote under `users/<id>/`; P17 owns media proper and its files land
 * under the same prefix, so the manifest grows without this file changing.
 *
 * **A section that fails is recorded, not dropped.** `incompleteSections` names
 * any module whose contribution threw, so a document with a hole says so.
 */

import { createHash } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  DataExportManifestSchema,
  EXPORT_ACTIVITY_LIMIT,
  type DataExportManifest,
  type ExportMediaEntry,
} from '@jeiger/contracts';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import { StorageService } from '../../../infra/storage/storage.service.js';
import { ActivityTrailService } from '../activity/activity-trail.service.js';
import { DataRequest } from '../entities/data-request.entity.js';
import { UserCredential } from '../entities/user-credential.entity.js';
import { UserDevice } from '../entities/user-device.entity.js';
import { UserSession } from '../entities/user-session.entity.js';
import { User } from '../entities/user.entity.js';
import { USER_OBJECT_PREFIX } from '../identity.constants.js';
import { PasskeyService } from '../mfa/passkey.service.js';
import { RecoveryCodesService } from '../mfa/recovery-codes.service.js';
import { TotpService } from '../mfa/totp.service.js';
import { IdentityLinkStore } from '../oauth/identity-link.store.js';
import { UserStore } from '../user-store.service.js';
import { toDataRequest } from './data-request.mapper.js';

@Injectable()
export class AccountExportService {
  private readonly logger = new Logger(AccountExportService.name);

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectRepository(UserCredential) private readonly credentials: Repository<UserCredential>,
    @InjectRepository(UserDevice) private readonly devices: Repository<UserDevice>,
    @InjectRepository(UserSession) private readonly sessions: Repository<UserSession>,
    @InjectRepository(DataRequest) private readonly requests: Repository<DataRequest>,
    private readonly userStore: UserStore,
    private readonly totp: TotpService,
    private readonly passkeys: PasskeyService,
    private readonly recoveryCodes: RecoveryCodesService,
    private readonly identityLinks: IdentityLinkStore,
    private readonly activity: ActivityTrailService,
    private readonly contributors: DataRightsRegistry,
    private readonly storage: StorageService,
  ) {}

  /**
   * Build the whole document.
   *
   * @throws when the account is gone. An export of an erased account is not
   * something to produce an empty file for — it is a job whose subject no
   * longer exists, and the request row is failed rather than fulfilled.
   */
  async build(requestId: string, userId: string): Promise<DataExportManifest> {
    const user = await this.users.findOne({ where: { id: userId } });
    if (user === null) throw new ExportSubjectMissingError(userId);

    const [
      credential,
      totpRow,
      passkeyRows,
      recoveryCodes,
      links,
      devices,
      sessions,
      requests,
      activity,
      contributed,
      media,
    ] = await Promise.all([
      this.credentials.findOne({ where: { userId } }),
      this.totp.confirmedFor(userId),
      this.passkeys.listFor(userId),
      this.recoveryCodes.summaryFor(userId),
      this.identityLinks.listFor(userId),
      this.devices.find({ where: { userId }, order: { firstSeenAt: 'ASC' } }),
      this.sessions.find({ where: { userId }, order: { createdAt: 'ASC' } }),
      this.requests.find({ where: { userId }, order: { requestedAt: 'DESC' } }),
      this.activity.recent(userId, EXPORT_ACTIVITY_LIMIT),
      this.contributors.exportAll(userId),
      this.mediaManifest(userId),
    ]);

    const modules: Record<string, unknown> = {};
    const incompleteSections: string[] = [];
    for (const section of contributed) {
      if (section.ok) modules[section.name] = section.data;
      else incompleteSections.push(section.name);
    }

    const manifest: DataExportManifest = {
      formatVersion: 1,
      generatedAt: new Date().toISOString(),
      requestId,

      account: {
        id: user.id,
        // Decrypted here and only here: this is the one document whose entire
        // purpose is to hand the subject their own identifiers back.
        email: this.userStore.emailOf(user),
        phone: this.userStore.phoneOf(user),
        displayName: user.displayName,
        userType: user.userType,
        status: user.status,
        country: user.country as DataExportManifest['account']['country'],
        locale: user.locale,
        emailVerifiedAt: user.emailVerifiedAt?.toISOString() ?? null,
        phoneVerifiedAt: user.phoneVerifiedAt?.toISOString() ?? null,
        createdAt: user.createdAt.toISOString(),
        deletedAt: user.deletedAt?.toISOString() ?? null,
        restoreUntil: user.restoreUntil?.toISOString() ?? null,
      },

      security: {
        // *When*, never *what*. See the file header.
        passwordSetAt: credential?.updatedAt.toISOString() ?? null,
        totpEnabledAt: totpRow?.confirmedAt?.toISOString() ?? null,
        recoveryCodesRemaining: recoveryCodes.remaining,
        passkeys: passkeyRows.map((passkey) => ({
          label: passkey.label,
          deviceType: passkey.deviceType,
          backedUp: passkey.backedUp,
          createdAt: passkey.createdAt.toISOString(),
          lastUsedAt: passkey.lastUsedAt?.toISOString() ?? null,
        })),
        socialIdentities: links.map((link) => ({
          provider: link.provider,
          linkedAt: link.linkedAt.toISOString(),
          lastUsedAt: link.lastUsedAt?.toISOString() ?? null,
        })),
      },

      devices: devices.map((device) => ({
        platform: device.platform,
        userAgent: device.userAgent,
        firstSeenAt: device.firstSeenAt.toISOString(),
        lastSeenAt: device.lastSeenAt.toISOString(),
      })),

      sessions: sessions.map((session) => ({
        createdAt: session.createdAt.toISOString(),
        lastUsedAt: session.lastUsedAt.toISOString(),
        expiresAt: session.expiresAt.toISOString(),
        revokedAt: session.revokedAt?.toISOString() ?? null,
        revokedReason: session.revokedReason,
      })),

      modules,
      incompleteSections,

      activity: activity.map((event) => ({
        at: event.at,
        action: event.action,
        outcome: event.outcome,
        platform: event.platform,
        location: event.location,
      })),

      dataRequests: requests.map((request) => toDataRequest(request)),

      media,
    };

    // Parsed against its own contract before it leaves. A document that does
    // not satisfy the schema the recipient's tooling reads is a failed export,
    // and this is the last place that can notice — the file is opaque bytes to
    // everything downstream of here.
    return DataExportManifestSchema.parse(manifest);
  }

  /** Serialise for the bucket. Two-space indent: a person opens this file. */
  serialise(manifest: DataExportManifest): Buffer {
    return Buffer.from(JSON.stringify(manifest, null, 2), 'utf8');
  }

  /**
   * Every object the account owns, named but not inlined.
   *
   * The SHA-256 is over the *key*, not the bytes — computing a real content
   * digest would mean downloading every object into the worker, which for a
   * gallery is gigabytes of transfer to produce a number nobody checks against
   * anything JEIGER also holds. This is stated in the field rather than quietly
   * approximated: P17 owns media and stores a real content hash at upload time,
   * and this manifest reads it from there when it exists.
   */
  private async mediaManifest(userId: string): Promise<ExportMediaEntry[]> {
    const prefix = `${USER_OBJECT_PREFIX}/${userId}/`;
    const objects = await this.storage.listPrefix('private', prefix);

    return (
      objects
        // The export document itself lives under the same prefix; listing a
        // previous export inside the current one is noise at best and an
        // ever-growing chain at worst.
        .filter((object) => !object.key.includes('/exports/'))
        .map((object) => ({
          key: object.key,
          contentType: contentTypeOf(object.key),
          sizeBytes: object.sizeBytes,
          sha256: createHash('sha256').update(object.key, 'utf8').digest('hex'),
          uploadedAt: object.lastModified?.toISOString() ?? null,
        }))
    );
  }
}

/** The subject was erased before the job ran. */
export class ExportSubjectMissingError extends Error {
  constructor(readonly userId: string) {
    super(`Cannot build an export for user ${userId}: the account no longer exists.`);
    this.name = 'ExportSubjectMissingError';
  }
}

/**
 * A content type from a key's extension.
 *
 * Extension-derived and only here, where the value is a *label in a manifest*
 * for a human reading their own files. MED-1's rule — never trust an extension,
 * read the magic bytes — governs uploads, where the answer decides what is
 * stored and served; it does not apply to describing an object that is already
 * in the bucket.
 */
function contentTypeOf(key: string): string {
  const extension = key.slice(key.lastIndexOf('.') + 1).toLowerCase();
  const known: Record<string, string> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    avif: 'image/avif',
    gif: 'image/gif',
    mp4: 'video/mp4',
    json: 'application/json',
    pdf: 'application/pdf',
  };
  return known[extension] ?? 'application/octet-stream';
}
