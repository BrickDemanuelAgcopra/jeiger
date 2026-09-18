/**
 * Share Date (P69 · `DATE-6`) — the service, the change listener, the token
 * helpers and the manager, over an in-memory store with the migration's rules
 * (one live share per dater and event; contacts unique per share).
 *
 * The acceptance lines, as tests: **the link reflects a venue change** (the
 * page is read from the event as it is, so the second read names the new
 * venue) and **revoke works** (410 `share_revoked` at once, and a new link
 * revokes the old one).
 */

import { describe, expect, it, vi } from 'vitest';
import type { ShareDateFacts } from '@jeiger/contracts';

import { DatingRejectedError } from '../../../src/modules/dating/dating-errors.js';
import { AdminShareDateController } from '../../../src/modules/dating/share-date/admin-share-date.controller.js';
import type {
  DateShareContactRow,
  DateShareRow,
} from '../../../src/modules/dating/share-date/date-share.entity.js';
import { DateShareService } from '../../../src/modules/dating/share-date/date-share.service.js';
import type { NewDateShareContact } from '../../../src/modules/dating/share-date/date-share.store.js';
import {
  buildShareDateUrl,
  hashShareToken,
  isShareToken,
  mintShareToken,
} from '../../../src/modules/dating/share-date/date-share-token.js';
import { ShareDateChangeListener } from '../../../src/modules/dating/share-date/share-date-change.listener.js';
import { REQUIRES_KEY } from '../../../src/modules/entitlement/can/requires.guard.js';
import { ShareDateController } from '../../../src/modules/dating/share-date/share-date.controller.js';
import { fakeVault } from '../event/support/event-fakes.js';
import { FakeScopedConfig } from './support/swipe-fakes.js';

const ORGANIZER = '11111111-0000-4000-8000-000000000001';
const INVITEE = '11111111-0000-4000-8000-000000000002';
const STRANGER = '11111111-0000-4000-8000-000000000003';
const EVENT = '22222222-0000-4000-8000-000000000001';
const START = new Date('2026-10-02T19:00:00.000Z');
const BEFORE = new Date('2026-10-01T12:00:00.000Z');

/* ------------------------------------------------------------------ fakes */

class FakeShareStore {
  readonly shares = new Map<string, DateShareRow>();
  readonly contacts: DateShareContactRow[] = [];
  private next = 0;

  async lockOwner(): Promise<void> {}

  async revokeLive(eventId: string, createdBy: string): Promise<string | null> {
    for (const share of this.shares.values()) {
      if (share.eventId === eventId && share.createdBy === createdBy && share.revokedAt === null) {
        share.revokedAt = new Date();
        share.revokedBy = createdBy;
        return share.id;
      }
    }
    return null;
  }

  async insert(
    input: { eventId: string; createdBy: string; tokenHash: string },
    contacts: readonly NewDateShareContact[],
  ): Promise<{ share: DateShareRow; contacts: DateShareContactRow[] }> {
    this.next += 1;
    const share = {
      id: `33333333-0000-4000-8000-${String(this.next).padStart(12, '0')}`,
      ...input,
      revokedAt: null,
      revokedBy: null,
      revokedByAdmin: false,
      revokeReason: null,
      viewCount: 0,
      lastViewedAt: null,
      createdAt: new Date('2026-09-18T10:00:00.000Z'),
      updatedAt: new Date('2026-09-18T10:00:00.000Z'),
    } as DateShareRow;
    this.shares.set(share.id, share);
    const saved = contacts.map(
      (contact, index) =>
        ({
          id: `44444444-0000-4000-8000-${String(this.next * 100 + index).padStart(12, '0')}`,
          shareId: share.id,
          createdAt: new Date(),
          ...contact,
        }) as DateShareContactRow,
    );
    this.contacts.push(...saved);
    return { share, contacts: saved };
  }

  async findByTokenHash(tokenHash: string): Promise<DateShareRow | undefined> {
    return [...this.shares.values()].find((share) => share.tokenHash === tokenHash);
  }

  async findById(id: string): Promise<DateShareRow | undefined> {
    return this.shares.get(id);
  }

  async findLive(eventId: string, createdBy: string): Promise<DateShareRow | undefined> {
    return [...this.shares.values()].find(
      (share) =>
        share.eventId === eventId && share.createdBy === createdBy && share.revokedAt === null,
    );
  }

  async liveForEvent(eventId: string): Promise<DateShareRow[]> {
    return [...this.shares.values()].filter(
      (share) => share.eventId === eventId && share.revokedAt === null,
    );
  }

  async contactsOf(shareIds: readonly string[]): Promise<DateShareContactRow[]> {
    return this.contacts.filter((contact) => shareIds.includes(contact.shareId));
  }

  async recordView(id: string): Promise<void> {
    const share = this.shares.get(id);
    if (share !== undefined) {
      share.viewCount += 1;
      share.lastViewedAt = new Date();
    }
  }

  async revokeByAdmin(id: string, adminId: string, reason: string): Promise<boolean> {
    const share = this.shares.get(id);
    if (share === undefined || share.revokedAt !== null) return false;
    Object.assign(share, {
      revokedAt: new Date(),
      revokedBy: adminId,
      revokedByAdmin: true,
      revokeReason: reason,
    });
    return true;
  }

  async counts(): Promise<{ active: number; revoked: number }> {
    const all = [...this.shares.values()];
    return {
      active: all.filter((share) => share.revokedAt === null).length,
      revoked: all.filter((share) => share.revokedAt !== null).length,
    };
  }

  async page(): Promise<{ row: DateShareRow; contactCount: number }[]> {
    return [...this.shares.values()].map((row) => ({
      row,
      contactCount: this.contacts.filter((contact) => contact.shareId === row.id).length,
    }));
  }
}

function facts(overrides: Partial<ShareDateFacts> = {}): ShareDateFacts {
  return {
    eventId: EVENT,
    type: 'date',
    status: 'published',
    state: 'Confirmed',
    title: 'Dinner',
    organizerUserId: ORGANIZER,
    participants: [{ userId: INVITEE, name: 'Sam (typed)', status: 'Accepted' }],
    startsAt: START,
    durationMin: 120,
    timezone: 'Europe/Berlin',
    online: false,
    address: null,
    venue: {
      name: 'Café Luna',
      address: { line1: 'Torstraße 1', locality: 'Berlin', postalCode: '10119', country: 'DE' },
    },
    updatedAt: START,
    ...overrides,
  };
}

function build(options: { flagOn?: boolean; facts?: ShareDateFacts | undefined } = {}) {
  const store = new FakeShareStore();
  const config = new FakeScopedConfig();
  const flags = { isOn: vi.fn(async () => options.flagOn ?? true) };
  const notifications = { trigger: vi.fn(async () => ({ notificationId: 'n' })) };
  let current: ShareDateFacts | undefined = 'facts' in options ? options.facts : facts();
  const events = { factsFor: vi.fn(async () => current) };
  const names = {
    displayNamesOf: vi.fn(
      async () =>
        new Map([
          [ORGANIZER, 'Alex'],
          [INVITEE, 'Sam'],
        ]),
    ),
  };
  const dataSource = {
    transaction: vi.fn(async (work: (manager: unknown) => unknown) => work({})),
  };
  const service = new DateShareService(
    dataSource as never,
    store as never,
    config as never,
    flags as never,
    notifications as never,
    events as never,
    fakeVault() as never,
    names as never,
  );
  return {
    service,
    store,
    config,
    flags,
    notifications,
    events,
    setFacts: (next: ShareDateFacts | undefined) => {
      current = next;
    },
  };
}

const actor = (userId: string) => ({ userId, entitlement: { userId, country: 'DE' } });
const tokenOf = (url: string) => new URL(url).searchParams.get('t') ?? '';

/* ----------------------------------------------------------------- tokens */

describe('the Share Date token', () => {
  it('is 256 bits of base64url, stored only as its SHA-256', () => {
    const minted = mintShareToken();
    expect(minted.token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(minted.hash).toBe(hashShareToken(minted.token));
    expect(minted.hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(mintShareToken().token).not.toBe(minted.token);
  });

  it('builds a link from a minted token and the configured origin only', () => {
    const { token } = mintShareToken();
    expect(buildShareDateUrl('https://jeiger.app', token)).toBe(
      `https://jeiger.app/share/date?t=${token}`,
    );
    expect(() => buildShareDateUrl('https://jeiger.app', 'x"><script>')).toThrow(TypeError);
    expect(() => buildShareDateUrl('javascript:alert(1)//', token)).toThrow(TypeError);
    expect(isShareToken('short')).toBe(false);
  });
});

/* ---------------------------------------------------------------- service */

describe('DateShareService.create', () => {
  it('mints a link for either dater, sealed contacts notified once each with the link', async () => {
    const { service, store, notifications } = build();

    const created = await service.create(actor(INVITEE), EVENT, {
      contacts: [
        { name: 'Kim', email: 'kim@example.com' },
        { name: 'Lee', phone: '+4915112345678' },
      ],
    });

    expect(created.url).toMatch(/^https:\/\/jeiger\.app\/share\/date\?t=[A-Za-z0-9_-]{43}$/u);
    expect(created.share.expiresAt).toBe('2026-10-03T21:00:00.000Z');
    expect(created.share.contacts.map((contact) => contact.channel)).toEqual(['email', 'sms']);
    // Only the hash is stored, and the contacts are ciphertext.
    const [row] = store.shares.values();
    expect(row?.tokenHash).toBe(hashShareToken(tokenOf(created.url)));
    expect(store.contacts[0]?.emailEncrypted?.toString()).toContain('date_share_contacts.email');

    expect(notifications.trigger).toHaveBeenCalledTimes(2);
    expect(notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        templateKey: 'dating.share_date',
        recipients: [{ email: 'kim@example.com' }],
        variables: expect.objectContaining({ sharerName: 'Sam', shareUrl: created.url }),
        idempotencyKey: expect.stringMatching(/^share-date:/u),
      }),
    );
    expect(notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({ recipients: [{ phone: '+4915112345678' }] }),
    );
  });

  it('is refused with the pipeline’s `flag` reason while the flag is off', async () => {
    const { service } = build({ flagOn: false });
    await expect(service.create(actor(ORGANIZER), EVENT, {})).rejects.toMatchObject({
      reason: 'capability',
      details: { reason: 'flag' },
    });
  });

  it('answers a stranger and a Meetup 404, and a dater of an unconfirmed date 409', async () => {
    await expect(build().service.create(actor(STRANGER), EVENT, {})).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(
      build({ facts: facts({ type: 'standard' }) }).service.create(actor(ORGANIZER), EVENT, {}),
    ).rejects.toMatchObject({ reason: 'not_found' });
    await expect(
      build({ facts: facts({ state: 'Sent' }) }).service.create(actor(ORGANIZER), EVENT, {}),
    ).rejects.toMatchObject({ reason: 'conflict', details: { reason: 'not_confirmed' } });
    await expect(
      build({ facts: undefined }).service.create(actor(ORGANIZER), EVENT, {}),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('caps the contacts at share_date.max_contacts and refuses the same one twice', async () => {
    const { service, config } = build();
    config.set('share_date.max_contacts', 'global', 1);
    await expect(
      service.create(actor(ORGANIZER), EVENT, {
        contacts: [
          { name: 'A', email: 'a@example.com' },
          { name: 'B', email: 'b@example.com' },
        ],
      }),
    ).rejects.toMatchObject({ reason: 'invalid', details: { max: 1 } });

    config.set('share_date.max_contacts', 'global', 5);
    await expect(
      service.create(actor(ORGANIZER), EVENT, {
        contacts: [
          { name: 'A', email: 'a@example.com' },
          { name: 'A again', email: 'A@example.com ' },
        ],
      }),
    ).rejects.toBeInstanceOf(DatingRejectedError);
  });

  it('revokes the previous link when a dater mints another', async () => {
    const { service } = build();
    const first = await service.create(actor(ORGANIZER), EVENT, {});
    const second = await service.create(actor(ORGANIZER), EVENT, {});

    await expect(service.view(tokenOf(first.url), BEFORE)).rejects.toMatchObject({
      reason: 'gone',
      details: { reason: 'share_revoked' },
    });
    await expect(service.view(tokenOf(second.url), BEFORE)).resolves.toMatchObject({
      status: 'confirmed',
    });
  });
});

describe('DateShareService.view (the link)', () => {
  it('shows the time, the place and the match, from the event as it is now', async () => {
    const { service } = build();
    const { url } = await service.create(actor(ORGANIZER), EVENT, {});

    const view = await service.view(tokenOf(url), BEFORE);

    expect(view).toEqual({
      status: 'confirmed',
      title: 'Dinner',
      sharerName: 'Alex',
      matchName: 'Sam',
      startsAt: START.toISOString(),
      durationMin: 120,
      timezone: 'Europe/Berlin',
      online: false,
      venue: { name: 'Café Luna', address: 'Torstraße 1, 10119 Berlin, DE' },
      address: null,
      updatedAt: START.toISOString(),
      expiresAt: '2026-10-03T21:00:00.000Z',
    });
  });

  it('reflects a venue change on the next read (acceptance)', async () => {
    const { service, setFacts } = build();
    const { url } = await service.create(actor(ORGANIZER), EVENT, {});
    expect((await service.view(tokenOf(url), BEFORE)).venue?.name).toBe('Café Luna');

    setFacts(facts({ venue: { name: 'Bar Nova', address: null }, updatedAt: BEFORE }));

    const after = await service.view(tokenOf(url), BEFORE);
    expect(after.venue).toEqual({ name: 'Bar Nova', address: null });
  });

  it('turns off at once when revoked (acceptance), and a cancelled date says so', async () => {
    const { service, setFacts } = build();
    const { url } = await service.create(actor(ORGANIZER), EVENT, {});

    setFacts(facts({ status: 'cancelled', state: 'Cancelled' }));
    expect((await service.view(tokenOf(url), BEFORE)).status).toBe('cancelled');

    await service.revoke(ORGANIZER, EVENT);
    await expect(service.view(tokenOf(url), BEFORE)).rejects.toMatchObject({
      reason: 'gone',
      details: { reason: 'share_revoked' },
    });
    // Idempotent.
    await expect(service.revoke(ORGANIZER, EVENT)).resolves.toBeUndefined();
  });

  it('expires after the date ends, and moves with a reschedule', async () => {
    const { service, setFacts } = build();
    const { url } = await service.create(actor(ORGANIZER), EVENT, {});
    const lateNight = new Date('2026-10-03T22:00:00.000Z');

    await expect(service.view(tokenOf(url), lateNight)).rejects.toMatchObject({
      details: { reason: 'share_expired' },
    });
    setFacts(facts({ startsAt: new Date('2026-10-03T19:00:00.000Z') }));
    await expect(service.view(tokenOf(url), lateNight)).resolves.toMatchObject({
      expiresAt: '2026-10-04T21:00:00.000Z',
    });
  });

  it('answers a forged, malformed or unknown token 404 without a lookup to learn from', async () => {
    const { service } = build();
    await expect(service.view('nope')).rejects.toMatchObject({
      reason: 'not_found',
      details: { reason: 'share_not_found' },
    });
    await expect(service.view(mintShareToken().token)).rejects.toMatchObject({
      details: { reason: 'share_not_found' },
    });
  });

  it('counts views, and a count that fails does not fail the page', async () => {
    const { service, store } = build();
    const { url } = await service.create(actor(ORGANIZER), EVENT, {});
    await service.view(tokenOf(url), BEFORE);
    expect([...store.shares.values()][0]?.viewCount).toBe(1);

    store.recordView = async () => {
      throw new Error('db blip');
    };
    await expect(service.view(tokenOf(url), BEFORE)).resolves.toMatchObject({
      status: 'confirmed',
    });
  });

  it('never carries the online link, only that the date is online', async () => {
    const { service, setFacts } = build();
    const { url } = await service.create(actor(ORGANIZER), EVENT, {});
    setFacts(facts({ online: true, venue: null }));
    const view = await service.view(tokenOf(url), BEFORE);
    expect(view.online).toBe(true);
    expect(JSON.stringify(view)).not.toMatch(/https?:\/\//u);
  });
});

describe('DateShareService.mine', () => {
  it('shows the live share without its link, and 404 when there is none', async () => {
    const { service } = build();
    await service.create(actor(ORGANIZER), EVENT, {
      contacts: [{ name: 'Kim', email: 'k@example.com' }],
    });

    const mine = await service.mine(ORGANIZER, EVENT);
    expect(mine.contacts).toEqual([expect.objectContaining({ name: 'Kim', channel: 'email' })]);
    expect(JSON.stringify(mine)).not.toContain('share/date');

    await expect(service.mine(INVITEE, EVENT)).rejects.toMatchObject({ reason: 'not_found' });
  });
});

/* --------------------------------------------------------------- listener */

describe('ShareDateChangeListener', () => {
  const envelope = (name: string, payload: Record<string, unknown>) =>
    ({
      id: 'env-1',
      name,
      subject: { type: 'event', id: EVENT },
      payload,
    }) as never;

  it('tells each contact of a live share about a venue change, without the link', async () => {
    const { service, notifications } = build();
    await service.create(actor(ORGANIZER), EVENT, {
      contacts: [
        { name: 'Kim', email: 'kim@example.com' },
        { name: 'Lee', phone: '+4915112345678' },
      ],
    });
    notifications.trigger.mockClear();
    vi.useFakeTimers({ now: BEFORE, toFake: ['Date'] });

    await new ShareDateChangeListener(service).onUpdated(
      envelope('event.updated', { change: 'details' }),
    );
    vi.useRealTimers();

    expect(notifications.trigger).toHaveBeenCalledTimes(2);
    expect(notifications.trigger).toHaveBeenCalledWith({
      templateKey: 'dating.share_date_updated',
      recipients: [{ email: 'kim@example.com' }],
      variables: { sharerName: 'Alex', changeText: 'The details of the date have changed.' },
      idempotencyKey: expect.stringMatching(/^share-date-update:env-1:/u),
    });
    for (const [call] of notifications.trigger.mock.calls as unknown as [{ variables: object }][]) {
      expect(JSON.stringify(call.variables)).not.toContain('share/date');
    }
  });

  it('says cancelled on event.cancelled, and ignores participant, theme and host changes', async () => {
    const { service, notifications } = build();
    await service.create(actor(ORGANIZER), EVENT, {
      contacts: [{ name: 'Kim', email: 'k@example.com' }],
    });
    notifications.trigger.mockClear();
    vi.useFakeTimers({ now: BEFORE, toFake: ['Date'] });
    const listener = new ShareDateChangeListener(service);

    await Promise.all(
      ['participants', 'themes', 'hosts', 'status'].map(async (change) =>
        listener.onUpdated(envelope('event.updated', { change })),
      ),
    );
    expect(notifications.trigger).not.toHaveBeenCalled();

    await listener.onCancelled(envelope('event.cancelled', {}));
    vi.useRealTimers();
    expect(notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        variables: expect.objectContaining({ changeText: 'The date has been cancelled.' }),
      }),
    );
  });

  it('tells nobody once the link has expired or was revoked, and never throws', async () => {
    const { service, notifications, events } = build();
    await service.create(actor(ORGANIZER), EVENT, {
      contacts: [{ name: 'Kim', email: 'k@example.com' }],
    });
    notifications.trigger.mockClear();
    const listener = new ShareDateChangeListener(service);

    vi.useFakeTimers({ now: new Date('2026-10-05T00:00:00.000Z'), toFake: ['Date'] });
    await listener.onUpdated(envelope('event.updated', { change: 'schedule' }));
    vi.useRealTimers();
    expect(notifications.trigger).not.toHaveBeenCalled();

    events.factsFor.mockRejectedValueOnce(new Error('db down'));
    await expect(
      listener.onUpdated(envelope('event.updated', { change: 'schedule' })),
    ).resolves.toBeUndefined();
  });
});

/* ------------------------------------------------------------ controllers */

describe('the Share Date routes', () => {
  it('carry no @Requires — a safety feature sold in no tier — and the sweep waives them', () => {
    for (const handler of [
      ShareDateController.prototype.create,
      ShareDateController.prototype.revoke,
    ]) {
      expect(Reflect.getMetadata(REQUIRES_KEY, handler)).toBeUndefined();
    }
  });
});

describe('AdminShareDateController', () => {
  function admin() {
    const { service, store, config } = build();
    const audit = { record: vi.fn(async () => undefined) };
    const dataSource = {
      transaction: vi.fn(async (work: (manager: unknown) => unknown) => work({})),
    };
    const controller = new AdminShareDateController(
      dataSource as never,
      store as never,
      config as never,
      audit as never,
    );
    return { service, store, audit, controller };
  }

  it('explains the rules and counts, and names where each is edited', async () => {
    const { service, controller } = admin();
    await service.create(actor(ORGANIZER), EVENT, {});
    await expect(controller.rules()).resolves.toEqual({
      flag: { key: 'share_date', editor: '/admin/flags' },
      suggestFlag: { key: 'suggest_a_date', editor: '/admin/flags' },
      expiryHoursAfterEnd: 24,
      maxContacts: 5,
      requireMatch: true,
      counts: { active: 1, revoked: 0 },
      editor: '/admin/config',
    });
  });

  it('lists links with no name, contact or hash, and revokes one with an audited reason', async () => {
    const { service, controller, audit } = admin();
    const { url } = await service.create(actor(ORGANIZER), EVENT, {
      contacts: [{ name: 'Kim', email: 'kim@example.com' }],
    });

    const page = await controller.list({});
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({ contactCount: 1, revokedAt: null });
    expect(JSON.stringify(page)).not.toMatch(/kim|Kim|tokenHash|[0-9a-f]{64}/u);

    const shareId = page.items[0]?.id ?? '';
    await controller.revoke({ id: STRANGER } as never, { shareId }, { reason: 'reported' });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'dating.share_date.revoke',
        entityId: shareId,
        after: { eventId: EVENT, reason: 'reported' },
      }),
      expect.anything(),
    );
    await expect(service.view(tokenOf(url), BEFORE)).rejects.toMatchObject({
      details: { reason: 'share_revoked' },
    });

    // A second revoke changes and audits nothing; an unknown id is a 404.
    await controller.revoke({ id: STRANGER } as never, { shareId }, { reason: 'again' });
    expect(audit.record).toHaveBeenCalledTimes(1);
    await expect(
      controller.revoke(
        { id: STRANGER } as never,
        { shareId: '99999999-0000-4000-8000-000000000000' },
        { reason: 'x' },
      ),
    ).rejects.toMatchObject({ status: 404 });
  });
});
