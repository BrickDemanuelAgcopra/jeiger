/**
 * `CredentialService` — the OAuth half and the refusals `portal.test.ts` does
 * not reach (P91 · `MON-3`).
 *
 * A client secret, like a key, is shown once and stored as a hash; a
 * suspended application gets no new credential (checked before the lock and
 * again under it); a tier that has gone sells no scope; and an
 * administrator's revoke finds the credential by id whichever kind it is,
 * audited, where the owner's is not.
 */

import { describe, expect, it, vi } from 'vitest';
import { API_CLIENT_ID_PREFIX, API_CLIENT_SECRET_PREFIX } from '@jeiger/contracts';

import { CredentialService } from '../../../../src/modules/monetization/public-api/credentials/credential.service.js';
import { PublicApiRejectedError } from '../../../../src/modules/monetization/public-api/public-api.errors.js';
import {
  ACTOR,
  APPLICATION,
  BUSINESS,
  DEFAULT_CONFIG,
  applicationRow,
  fakeConfig,
  planRow,
} from './support/public-api-fakes.js';
import { argOf } from '../support/mock-args.js';
import { businessOwner } from '../../../../src/modules/monetization/public-api/public-api.owner.js';

const AT = new Date('2026-09-01T00:00:00.000Z');

const CLIENT = {
  id: 'client-1',
  applicationId: APPLICATION,
  name: 'oauth',
  clientId: 'jc_abc',
  secretHash: 'hash',
  scopes: ['places:read' as const],
  status: 'active' as const,
  createdBy: ACTOR,
  createdAt: AT,
  revokedAt: null,
};

function build() {
  const manager = {};
  const store = {
    keysOf: vi.fn(async () => []),
    clientsOf: vi.fn(async () => [CLIENT]),
    findPlan: vi.fn(async () => planRow() as ReturnType<typeof planRow> | null),
    transaction: vi.fn(async (work: (m: object) => Promise<unknown>) => work(manager)),
    lockApplication: vi.fn(
      async () => applicationRow() as ReturnType<typeof applicationRow> | null,
    ),
    countLiveCredentials: vi.fn(async () => 0),
    insertClient: vi.fn(async (values: { clientId: string; secretHash: string }) => ({
      ...CLIENT,
      clientId: values.clientId,
      secretHash: values.secretHash,
    })),
    findKey: vi.fn(async () => null as { applicationId: string } | null),
    findClient: vi.fn(async () => CLIENT as { applicationId: string } | null),
    revoke: vi.fn(async () => true),
  };
  const applications = {
    owned: vi.fn(async () => applicationRow()),
    assertAccess: vi.fn(async () => undefined),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const service = new CredentialService(
    store as never,
    applications as never,
    fakeConfig({ ...DEFAULT_CONFIG }),
    audit as never,
  );
  return { service, store, applications, audit, manager };
}

async function reasonOf(work: Promise<unknown>): Promise<string> {
  const error = await work.catch((caught: unknown) => caught);
  if (error instanceof PublicApiRejectedError) return error.reason;
  throw new Error(`expected a refusal, got ${String(error)}`);
}

const CLIENT_INPUT = { name: 'oauth', scopes: ['places:read' as const, 'places:read' as const] };

describe('CredentialService — OAuth clients', () => {
  it('lists an owned application’s clients', async () => {
    const h = build();
    expect((await h.service.clients(businessOwner(BUSINESS), APPLICATION))[0]?.clientId).toBe(
      'jc_abc',
    );
    expect(h.applications.owned).toHaveBeenCalledWith(businessOwner(BUSINESS), APPLICATION);
  });

  it('creates a client, showing the secret once and storing its hash with deduplicated scopes', async () => {
    const h = build();
    const created = await h.service.createClient(
      businessOwner(BUSINESS),
      APPLICATION,
      CLIENT_INPUT,
      ACTOR,
    );
    expect(created.clientSecret.startsWith(API_CLIENT_SECRET_PREFIX)).toBe(true);
    expect(created.client.clientId.startsWith(API_CLIENT_ID_PREFIX)).toBe(true);
    const inserted = argOf(h.store.insertClient, 0) as {
      secretHash: string;
      scopes: string[];
    };
    expect(inserted.secretHash).not.toContain(created.clientSecret);
    expect(inserted.scopes).toEqual(['places:read']);
  });

  it('refuses an input the contracts schema rejects', async () => {
    const h = build();
    expect(
      await reasonOf(
        h.service.createClient(
          businessOwner(BUSINESS),
          APPLICATION,
          { name: '', scopes: [] },
          ACTOR,
        ),
      ),
    ).toBe('invalid');
  });
});

describe('CredentialService — refusals', () => {
  it('gives a suspended application nothing, before and under the lock', async () => {
    const h = build();
    h.applications.owned.mockResolvedValueOnce(applicationRow({ status: 'suspended' }));
    expect(
      await reasonOf(
        h.service.createClient(businessOwner(BUSINESS), APPLICATION, CLIENT_INPUT, ACTOR),
      ),
    ).toBe('wrong_state');
    h.store.lockApplication.mockResolvedValueOnce(applicationRow({ status: 'suspended' }));
    expect(
      await reasonOf(
        h.service.createClient(businessOwner(BUSINESS), APPLICATION, CLIENT_INPUT, ACTOR),
      ),
    ).toBe('wrong_state');
    h.store.lockApplication.mockResolvedValueOnce(null);
    expect(
      await reasonOf(
        h.service.createClient(businessOwner(BUSINESS), APPLICATION, CLIENT_INPUT, ACTOR),
      ),
    ).toBe('wrong_state');
    expect(h.store.insertClient).not.toHaveBeenCalled();
  });

  it('refuses every scope when the application’s tier is gone', async () => {
    const h = build();
    h.store.findPlan.mockResolvedValueOnce(null);
    const error = await h.service
      .createClient(
        businessOwner(BUSINESS),
        APPLICATION,
        { name: 'x', scopes: ['places:read'] },
        ACTOR,
      )
      .catch((caught: unknown) => caught);
    expect((error as PublicApiRejectedError).details).toMatchObject({
      fieldErrors: [{ field: 'scopes.0', code: 'not_in_plan' }],
    });
  });

  it('refuses at the cap', async () => {
    const h = build();
    h.store.countLiveCredentials.mockResolvedValueOnce(2);
    expect(
      await reasonOf(
        h.service.createClient(businessOwner(BUSINESS), APPLICATION, CLIENT_INPUT, ACTOR),
      ),
    ).toBe('limit_reached');
  });
});

describe('CredentialService — revocation', () => {
  it('revokes an owner’s client without an audit row', async () => {
    const h = build();
    await h.service.revoke('client', businessOwner(BUSINESS), APPLICATION, 'client-1', ACTOR, AT);
    expect(h.store.revoke).toHaveBeenCalledWith(
      'api_oauth_clients',
      'client-1',
      ACTOR,
      AT,
      h.manager,
    );
    expect(h.audit.record).not.toHaveBeenCalled();
  });

  it('answers a credential of another application as not found', async () => {
    const h = build();
    h.store.findClient.mockResolvedValueOnce({ applicationId: 'other' });
    expect(
      await reasonOf(
        h.service.revoke('client', businessOwner(BUSINESS), APPLICATION, 'client-1', ACTOR),
      ),
    ).toBe('not_found');
  });

  it('has an administrator revoke a client, audited as a client', async () => {
    const h = build();
    await h.service.adminRevoke('client', 'client-1', ACTOR, AT);
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ entityId: 'client-1', after: { status: 'revoked' } }),
      h.manager,
    );
  });

  it('answers an administrator’s revoke of a missing credential as not found', async () => {
    const h = build();
    expect(await reasonOf(h.service.adminRevoke('key', 'nope', ACTOR))).toBe('not_found');
    h.store.findClient.mockResolvedValueOnce(null);
    expect(await reasonOf(h.service.adminRevoke('client', 'nope', ACTOR))).toBe('not_found');
  });

  it('refuses a second revoke as a conflict', async () => {
    const h = build();
    h.store.revoke.mockResolvedValueOnce(false);
    expect(await reasonOf(h.service.adminRevoke('client', 'client-1', ACTOR))).toBe('wrong_state');
  });
});
