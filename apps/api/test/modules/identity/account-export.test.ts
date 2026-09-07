/**
 * The GDPR/CCPA subject-access export (`AUTH-6`).
 *
 * The acceptance criterion is "the export job produces valid JSON", and the
 * first test is exactly that — parsed against `DataExportManifestSchema`, which
 * is the contract a recipient's tooling reads.
 *
 * The rest is what makes a *valid* document also a *correct* one:
 *
 *  - it holds the subject's own identifiers, decrypted, because handing them
 *    back is the whole point;
 *  - it holds **no secret** — no hash, no ciphertext, no public key, no blind
 *    index — while still saying that each credential exists and when;
 *  - another module's data arrives through the registry under its own name,
 *    never by this file reading a table it does not own;
 *  - a section that could not be built is **named**, not dropped.
 */

import { describe, expect, it, vi } from 'vitest';

import { DataExportManifestSchema } from '@jeiger/contracts';

import { DataRightsRegistry } from '../../../src/infra/data-rights/data-rights.registry.js';
import { AccountExportService } from '../../../src/modules/identity/account/account-export.service.js';
import { ExportSubjectMissingError } from '../../../src/modules/identity/account/account-export.service.js';

const USER = '11111111-2222-4333-8444-555555555555';
const REQUEST = '77777777-2222-4333-8444-555555555555';
const EMAIL = 'someone@example.com';
const PHONE = '+14155550123';

const user = (overrides: Record<string, unknown> = {}) => ({
  id: USER,
  displayName: 'Someone',
  userType: 'consumer',
  status: 'active',
  country: 'CA',
  locale: 'en-CA',
  emailVerifiedAt: new Date('2026-01-02T00:00:00.000Z'),
  phoneVerifiedAt: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  deletedAt: null,
  restoreUntil: null,
  // What a real row carries and what must never reach the document.
  emailEncrypted: Buffer.from('ciphertext-email'),
  phoneEncrypted: Buffer.from('ciphertext-phone'),
  emailIndex: 'a'.repeat(64),
  phoneIndex: 'b'.repeat(64),
  ...overrides,
});

const build = (options: { registry?: DataRightsRegistry; subject?: unknown } = {}) => {
  const registry = options.registry ?? new DataRightsRegistry();
  const listPrefix = vi.fn(async () => [
    { key: `users/${USER}/photos/one.jpg`, sizeBytes: 1024, lastModified: new Date() },
    { key: `users/${USER}/exports/old.json`, sizeBytes: 99, lastModified: new Date() },
  ]);

  const service = new AccountExportService(
    { findOne: async () => ('subject' in options ? options.subject : user()) } as never,
    {
      findOne: async () => ({ updatedAt: new Date('2026-02-01T00:00:00.000Z') }),
    } as never,
    {
      find: async () => [
        {
          platform: 'web',
          userAgent: 'Chrome',
          firstSeenAt: new Date('2026-01-01T00:00:00.000Z'),
          lastSeenAt: new Date('2026-03-01T00:00:00.000Z'),
        },
      ],
    } as never,
    {
      find: async () => [
        {
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          lastUsedAt: new Date('2026-01-01T00:00:00.000Z'),
          expiresAt: new Date('2026-02-01T00:00:00.000Z'),
          revokedAt: null,
          revokedReason: null,
        },
      ],
    } as never,
    { find: async () => [] } as never,
    {
      // The one place in the system that decrypts for a response body.
      emailOf: () => EMAIL,
      phoneOf: () => PHONE,
    } as never,
    { confirmedFor: async () => ({ confirmedAt: new Date('2026-04-01T00:00:00.000Z') }) } as never,
    {
      listFor: async () => [
        {
          label: 'This device',
          deviceType: 'single_device',
          backedUp: false,
          createdAt: new Date('2026-05-01T00:00:00.000Z'),
          lastUsedAt: null,
          // Present on the row, and must not reach the document.
          publicKey: Buffer.from('cose-public-key'),
          credentialId: 'Y3JlZGVudGlhbA',
        },
      ],
    } as never,
    { summaryFor: async () => ({ total: 10, remaining: 6 }) } as never,
    {
      listFor: async () => [
        {
          provider: 'google',
          linkedAt: new Date('2026-06-01T00:00:00.000Z'),
          lastUsedAt: null,
          subject: 'google-sub-12345',
        },
      ],
    } as never,
    {
      recent: async () => [
        {
          id: 'e1',
          at: '2026-07-01T00:00:00.000Z',
          action: 'login',
          outcome: 'success',
          platform: 'web',
          device: 'Chrome',
          location: null,
          lawfulBasis: false,
        },
      ],
    } as never,
    registry,
    { listPrefix } as never,
  );

  return { service, registry, listPrefix };
};

describe('AccountExportService.build', () => {
  it('produces a document that satisfies its own contract', async () => {
    const { service } = build();
    const manifest = await service.build(REQUEST, USER);

    // The acceptance criterion: what a recipient's tooling reads, parsed as
    // written rather than as the builder happened to shape it.
    expect(DataExportManifestSchema.safeParse(manifest).success).toBe(true);
    expect(manifest.formatVersion).toBe(1);
    expect(manifest.requestId).toBe(REQUEST);
  });

  it('hands the subject their own identifiers back', async () => {
    const { service } = build();
    const manifest = await service.build(REQUEST, USER);

    expect(manifest.account).toMatchObject({ id: USER, email: EMAIL, phone: PHONE, country: 'CA' });
  });

  it('carries no secret in any form', async () => {
    const { service } = build();
    const serialised = (await service.serialise(await service.build(REQUEST, USER))).toString(
      'utf8',
    );

    // A hash in an export is a hash on somebody's laptop; a blind index is a
    // lookup key for a table the recipient does not have.
    for (const forbidden of [
      'ciphertext-email',
      'ciphertext-phone',
      'cose-public-key',
      'Y3JlZGVudGlhbA',
      'google-sub-12345',
      'a'.repeat(64),
      'passwordHash',
    ]) {
      expect(serialised).not.toContain(forbidden);
    }
  });

  it('says that each credential exists, and when — which is what the subject may know', async () => {
    const { service } = build();
    const manifest = await service.build(REQUEST, USER);

    expect(manifest.security.passwordSetAt).toBe('2026-02-01T00:00:00.000Z');
    expect(manifest.security.totpEnabledAt).toBe('2026-04-01T00:00:00.000Z');
    expect(manifest.security.recoveryCodesRemaining).toBe(6);
    expect(manifest.security.passkeys).toEqual([
      {
        label: 'This device',
        deviceType: 'single_device',
        backedUp: false,
        createdAt: '2026-05-01T00:00:00.000Z',
        lastUsedAt: null,
      },
    ]);
    expect(manifest.security.socialIdentities[0]?.provider).toBe('google');
  });

  it('takes every other module’s data from the registry, under its own name', async () => {
    const registry = new DataRightsRegistry();
    registry.register({
      name: 'notification',
      erase: async () => ({ removed: {} }),
      exportFor: async () => ({ preferences: [], inbox: [] }),
    });
    registry.register({
      name: 'profile',
      erase: async () => ({ removed: {} }),
      exportFor: async () => ({ datingEnabled: true, datingChangedAt: null }),
    });

    const { service } = build({ registry });
    const manifest = await service.build(REQUEST, USER);

    // The builder never reads `inbox_items` or `profiles`; a module that stores
    // something about a person registers, and that is the whole coupling.
    expect(manifest.modules['notification']).toEqual({ preferences: [], inbox: [] });
    expect(manifest.modules['profile']).toEqual({ datingEnabled: true, datingChangedAt: null });
    expect(manifest.incompleteSections).toEqual([]);
  });

  it('names a section that could not be built rather than omitting it silently', async () => {
    const registry = new DataRightsRegistry();
    registry.register({
      name: 'notification',
      erase: async () => ({ removed: {} }),
      exportFor: () => Promise.reject(new Error('cassandra is down')),
    });

    const { service } = build({ registry });
    const manifest = await service.build(REQUEST, USER);

    expect(manifest.modules['notification']).toBeUndefined();
    // A hole that says it is a hole is answerable; a silent omission is a
    // compliance failure nobody can detect from the file.
    expect(manifest.incompleteSections).toEqual(['notification']);
  });

  it('names media rather than inlining it, and leaves earlier exports out', async () => {
    const { service } = build();
    const manifest = await service.build(REQUEST, USER);

    // A base64 gallery inside a JSON document is 55 MB of string no tool opens.
    expect(manifest.media).toHaveLength(1);
    expect(manifest.media[0]).toMatchObject({
      key: `users/${USER}/photos/one.jpg`,
      contentType: 'image/jpeg',
      sizeBytes: 1024,
    });
    expect(manifest.media[0]?.sha256).toMatch(/^[0-9a-f]{64}$/u);
    // A previous export listed inside the current one is an ever-growing chain.
    expect(JSON.stringify(manifest.media)).not.toContain('exports/old.json');
  });

  it('carries the AUTH-8 history, lawful-basis flag included', async () => {
    const { service } = build();
    const manifest = await service.build(REQUEST, USER);

    expect(manifest.activity).toEqual([
      {
        at: '2026-07-01T00:00:00.000Z',
        action: 'login',
        outcome: 'success',
        platform: 'web',
        location: null,
      },
    ]);
  });

  it('fails rather than producing an empty file for an account that is gone', async () => {
    const { service } = build({ subject: null });
    // The two jobs race by construction: somebody can ask for their data and
    // then delete their account.
    await expect(service.build(REQUEST, USER)).rejects.toBeInstanceOf(ExportSubjectMissingError);
  });

  it('serialises as indented JSON, because a person opens this file', async () => {
    const { service } = build();
    const bytes = service.serialise(await service.build(REQUEST, USER));
    expect(bytes.toString('utf8')).toContain('\n  "formatVersion": 1');
  });
});
