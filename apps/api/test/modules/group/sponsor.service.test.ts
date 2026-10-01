/* oxlint-disable no-await-in-loop -- each case runs in turn against one fake. */
/**
 * Sponsors (P82 · `PAGE-1`) — `SponsorService` over the real `SponsorStore`,
 * with a recording manager in place of PostgreSQL.
 *
 * What the service guarantees and this file pins: a scope mismatch and a link
 * the policy refuses are 400s before any lock; the page lock is taken before
 * the limit is counted; a new sponsor is always `pending`; an edit to what a
 * reader sees un-approves (and clears the decision), while a description-only
 * edit does not; a decision follows the shared transition table; a reorder
 * needs every live sponsor exactly once; and a sponsor under another scope is
 * the same 404 as none.
 */

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { FindOperator } from 'typeorm';

import { SponsorRow } from '../../../src/modules/group/sponsors/sponsor.entity.js';
import {
  SponsorService,
  type SponsorWrite,
} from '../../../src/modules/group/sponsors/sponsor.service.js';
import { SponsorStore } from '../../../src/modules/group/sponsors/sponsor.store.js';
import { GROUP, ORGANIZER, fakeConfig } from './support/group-fakes.js';
import { recordingManager, type RecordingOptions } from '../business/support/recording-manager.js';

const SPONSOR = 'ffffffff-0000-4000-8000-000000000001';
const LOGO = 'ffffffff-0000-4000-8000-000000000002';

function sponsorRow(overrides: Partial<SponsorRow> = {}): SponsorRow {
  return {
    id: SPONSOR,
    scope: 'group',
    scopeId: GROUP,
    name: 'Acme',
    logoMediaId: LOGO,
    url: 'https://acme.test/',
    description: 'Bread.',
    position: 0,
    status: 'pending',
    decisionNote: null,
    decidedBy: null,
    decidedAt: null,
    createdBy: ORGANIZER,
    createdAt: new Date('2026-09-01T00:00:00Z'),
    updatedAt: new Date('2026-09-01T00:00:00Z'),
    ...overrides,
  } as SponsorRow;
}

const write: SponsorWrite = {
  name: 'Acme',
  logoMediaId: LOGO,
  url: 'https://acme.test/',
  description: 'Bread.',
};

function service(options: RecordingOptions = {}, config: Record<string, unknown> = {}) {
  const harness = recordingManager(options);
  const store = new SponsorStore(harness.manager.getRepository(SponsorRow), harness.dataSource);
  return {
    ...harness,
    service: new SponsorService(
      store,
      fakeConfig({
        'sponsor.max_per_scope': 2,
        'sponsor.url_policy': { allowedSchemes: ['https'], blockedHosts: ['blocked.test'] },
        ...config,
      }),
      harness.dataSource,
    ),
    store,
  };
}

describe('creating a sponsor', () => {
  it('refuses a scope that names the wrong id, before anything else', async () => {
    const h = service();
    await expect(h.service.create('group', null, write, ORGANIZER)).rejects.toThrow(
      BadRequestException,
    );
    await expect(h.service.create('global', GROUP, write, ORGANIZER)).rejects.toThrow(
      BadRequestException,
    );
    expect(h.calls).toEqual([]);
  });

  it('refuses a link the policy blocks', async () => {
    const h = service();
    const refusal = await h.service
      .create('group', GROUP, { ...write, url: 'https://shop.blocked.test/' }, ORGANIZER)
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(BadRequestException);
    expect((refusal as BadRequestException).getResponse()).toMatchObject({
      fieldErrors: [{ path: 'url', code: 'url_not_allowed' }],
    });
  });

  it('refuses a page already at the limit', async () => {
    const h = service({ answers: { countBy: 2 } });
    const refusal = await h.service
      .create('group', GROUP, write, ORGANIZER)
      .catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(ConflictException);
    expect((refusal as ConflictException).getResponse()).toMatchObject({ code: 'sponsors_max' });
  });

  it('locks the page, then inserts a pending sponsor at the end', async () => {
    const h = service({ answers: { countBy: 1 } });
    const created = await h.service.create('group', GROUP, write, ORGANIZER, { region: 'GB' });

    expect(created).toMatchObject({ status: 'pending', position: 1, createdBy: ORGANIZER });
    expect(h.callsOf('query')[0]?.args[1]).toEqual([`sponsors:group:${GROUP}`]);
    // …and the lock came before the count it protects.
    expect(h.calls.findIndex((call) => call.method === 'query')).toBeLessThan(
      h.calls.findIndex((call) => call.method === 'countBy'),
    );
  });

  it('keys a platform sponsor’s lock as global, and needs no link', async () => {
    const h = service();
    await h.service.create('global', null, { ...write, url: null }, ORGANIZER);
    expect(h.callsOf('query')[0]?.args[1]).toEqual(['sponsors:global:global']);
    const counted = h.callsOf('countBy')[0]?.args[0] as { scopeId: unknown };
    expect(counted.scopeId).toBeInstanceOf(FindOperator);
  });
});

const byLock =
  (locked: SponsorRow | null, after: SponsorRow | null) =>
  (options: { lock?: unknown }): SponsorRow | null =>
    options.lock === undefined ? after : locked;

describe('editing a sponsor', () => {
  it('is a 404 for a sponsor that is not there, or vanished under the lock', async () => {
    await expect(
      service({ answers: { findOne: null } }).service.update(SPONSOR, write),
    ).rejects.toThrow(NotFoundException);
    await expect(
      service({ answers: { findOne: byLock(sponsorRow(), null) } }).service.update(SPONSOR, write),
    ).rejects.toThrow(NotFoundException);
  });

  it('refuses to edit a removed sponsor', async () => {
    const h = service({ answers: { findOne: sponsorRow({ status: 'removed' }) } });
    await expect(h.service.update(SPONSOR, write)).rejects.toThrow(ConflictException);
  });

  it('un-approves an approved sponsor whose logo, name or link changed', async () => {
    const approved = sponsorRow({ status: 'approved', decidedBy: ORGANIZER });
    for (const change of [{ name: 'Other' }, { logoMediaId: SPONSOR }, { url: null }]) {
      const h = service({ answers: { findOne: byLock(approved, approved) } });
      await h.service.update(SPONSOR, { ...write, ...change });
      expect(h.callsOf('update')[0]?.args[1]).toMatchObject({
        status: 'pending',
        decidedBy: null,
        decidedAt: null,
        decisionNote: null,
      });
    }
  });

  it('keeps an approval through a description-only edit, and a pending one pending', async () => {
    const approved = sponsorRow({ status: 'approved' });
    const h = service({ answers: { findOne: approved } });
    await h.service.update(SPONSOR, { ...write, description: 'New words.' });
    const patch = h.callsOf('update')[0]?.args[1] as Record<string, unknown>;
    expect(patch['status']).toBe('approved');
    expect(patch).not.toHaveProperty('decidedBy');

    const rejected = service({ answers: { findOne: sponsorRow({ status: 'rejected' }) } });
    expect(await rejected.service.update(SPONSOR, { ...write, name: 'N' })).toMatchObject({
      status: 'rejected',
    });
  });
});

describe('deciding a sponsor', () => {
  it('is a 404 when there is nothing to decide', async () => {
    await expect(
      service({ answers: { findOne: null } }).service.decide(SPONSOR, 'approved', null, ORGANIZER),
    ).rejects.toThrow(NotFoundException);
  });

  it('refuses a transition the table does not allow', async () => {
    const h = service({ answers: { findOne: sponsorRow({ status: 'removed' }) } });
    await expect(h.service.decide(SPONSOR, 'approved', null, ORGANIZER)).rejects.toThrow(
      ConflictException,
    );
  });

  it('stamps who and when on a decision alone, as sponsors_decided_check requires', async () => {
    for (const status of ['pending', 'approved'] as const) {
      const h = service({ answers: { findOne: sponsorRow({ status, decidedBy: ORGANIZER }) } });
      await h.service.decide(SPONSOR, 'removed', null, ORGANIZER);
      expect(h.callsOf('update')[0]?.args[1], status).toEqual({
        status: 'removed',
        decisionNote: null,
        decidedBy: null,
        decidedAt: null,
      });
    }
  });

  it('records who decided, and why', async () => {
    const h = service({ answers: { findOne: sponsorRow() } });
    await h.service.decide(SPONSOR, 'rejected', 'Blurry logo.', ORGANIZER);
    expect(h.callsOf('update')[0]?.args[1]).toMatchObject({
      status: 'rejected',
      decisionNote: 'Blurry logo.',
      decidedBy: ORGANIZER,
    });
  });

  it('is a 404 if the row is gone after the write', async () => {
    const h = service({
      answers: {
        findOne: (options: { lock?: unknown }) =>
          options.lock === undefined ? null : sponsorRow(),
      },
    });
    await expect(h.service.decide(SPONSOR, 'approved', null, ORGANIZER)).rejects.toThrow(
      NotFoundException,
    );
  });
});

describe('reordering', () => {
  const live = [sponsorRow({ id: 'a' }), sponsorRow({ id: 'b' })];

  it('needs every live sponsor exactly once', async () => {
    for (const ids of [['a'], ['a', 'c'], ['a', 'b', 'b']]) {
      const h = service({ answers: { find: live } });
      await expect(h.service.reorder('group', GROUP, ids)).rejects.toThrow(BadRequestException);
    }
  });

  it('writes each position in the order given', async () => {
    const h = service({ answers: { find: live } });
    await h.service.reorder('group', GROUP, ['b', 'a']);
    expect(h.callsOf('update').map((call) => call.args)).toEqual([
      [{ id: 'b' }, { position: 0 }],
      [{ id: 'a' }, { position: 1 }],
    ]);
  });
});

describe('reads', () => {
  it('lists approved sponsors for readers and every live one for the owner', async () => {
    const h = service();
    await h.service.listPublic('group', GROUP);
    await h.service.listForOwner('group', GROUP);
    const statuses = h
      .callsOf('find')
      .map(
        (call) =>
          (call.args[0] as { where: { status: FindOperator<string[]> } }).where.status.value,
      );
    expect(statuses).toEqual([['approved'], ['pending', 'approved', 'rejected']]);
  });

  it('requires a sponsor, and checks it belongs to the scope asked about', async () => {
    const miss = service();
    await expect(miss.service.require(SPONSOR)).rejects.toThrow(NotFoundException);
    await expect(miss.service.assertBelongsTo(SPONSOR, 'group', GROUP)).rejects.toThrow(
      NotFoundException,
    );

    const h = service({ answers: { findOne: sponsorRow() } });
    expect(await h.service.require(SPONSOR)).toMatchObject({ id: SPONSOR });
    await expect(h.service.assertBelongsTo(SPONSOR, 'group', GROUP)).resolves.toBeUndefined();
    await expect(h.service.assertBelongsTo(SPONSOR, 'network', GROUP)).rejects.toThrow(
      NotFoundException,
    );
    await expect(h.service.assertBelongsTo(SPONSOR, 'group', SPONSOR)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('pages the review queue', async () => {
    const h = service({ answers: { findAndCount: [[sponsorRow()], 1] } });
    expect(await h.service.listForReview('pending', { limit: 5, offset: 0 })).toMatchObject({
      total: 1,
    });
  });

  it('deletes a scope’s sponsors and counts what went', async () => {
    const h = service({ answers: { delete: { affected: 3 } } });
    expect(await h.store.deleteForScope('group', GROUP, h.manager)).toBe(3);
    const none = service({ answers: { delete: {} } });
    expect(await none.store.deleteForScope('group', GROUP, none.manager)).toBe(0);
  });
});
