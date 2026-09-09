/**
 * `BadgeService` — grant, revoke, and the audit row that goes with each
 * (`PROF-5`, feature map §2 "Badge manager", §16 "approve/revoke").
 *
 * Three properties:
 *
 * 1. **Every decision writes `admin_audit`**, inside the same transaction, with
 *    the row before and after. CLAUDE.md requires it and a grant that committed
 *    without its audit row would be a badge nobody can explain.
 * 2. **A revocation keeps the row.** "Did this account ever hold Elite?" is the
 *    question an appeal asks, and §16 offers revocation rather than deletion.
 * 3. **A public profile carries the badge and not the paperwork.** No reason,
 *    no operator id, and no revoked badges.
 */

import { describe, expect, it } from 'vitest';

import {
  BadgeNotHeldError,
  BadgeService,
} from '../../../src/modules/profile/badges/badge.service.js';
import { ProfileEvents } from '../../../src/modules/profile/profile.events.js';
import { PROFILE_AUDIT_ACTIONS } from '../../../src/modules/profile/profile.constants.js';
import {
  ADMIN,
  FakeAudit,
  FakeEventBus,
  FakeProfileStore,
  USER,
  fakeDataSource,
} from './support/fakes.js';

const REASON = 'ticket 4471 — 2026 Elite cohort';
const OTHER_REASON = 'appeal 8871 — cohort corrected';

function build() {
  const store = new FakeProfileStore();
  const audit = new FakeAudit();
  const bus = new FakeEventBus();
  const badges = new BadgeService(
    fakeDataSource(),
    store as never,
    audit as never,
    new ProfileEvents(bus as never),
  );
  return { store, audit, bus, badges };
}

describe('granting', () => {
  it('creates the badge and records who did it and why', async () => {
    const { badges } = build();
    const granted = await badges.grant(USER, 'elite_gold', REASON, ADMIN);

    expect(granted).toMatchObject({
      badgeKey: 'elite_gold',
      // The label comes from the catalogue, not the row: renaming "Elite" is a
      // reviewed code change rather than an UPDATE across every holder.
      label: 'Elite',
      status: 'active',
      grantedBy: ADMIN,
      reason: REASON,
      revokedAt: null,
    });
  });

  it('writes an audit row with the before and the after', async () => {
    const { audit, badges } = build();
    await badges.grant(USER, 'elite_gold', REASON, ADMIN);

    expect(audit.records).toHaveLength(1);
    expect(audit.records[0]).toMatchObject({
      action: PROFILE_AUDIT_ACTIONS.badgeGrant,
      // The entity is the *account*, so "what happened to this account" is one
      // query and `after.badgeKey` says which badge moved.
      entityId: USER,
      before: null,
    });
    expect(audit.records[0]?.after).toMatchObject({ badgeKey: 'elite_gold', status: 'active' });
  });

  it('is idempotent: granting twice is one row with the newer reason', async () => {
    const { store, badges } = build();

    await badges.grant(USER, 'elite_gold', REASON, ADMIN);
    await badges.grant(USER, 'elite_gold', OTHER_REASON, ADMIN);

    const rows = await store.badges(USER);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.['reason']).toBe(OTHER_REASON);
  });

  it('publishes `profile.updated` with the badge key and no more', async () => {
    const { bus, badges } = build();
    await badges.grant(USER, 'elite_gold', REASON, ADMIN);

    expect(bus.published[0]).toEqual({
      name: 'profile.updated',
      payload: { userId: USER, change: 'badge', key: 'elite_gold' },
    });
    // The reason is in the audit row and on the console; it is not a fact for
    // a search indexer to carry.
    expect(JSON.stringify(bus.published)).not.toContain('4471');
  });
});

describe('revoking', () => {
  it('keeps the row, marks it revoked, and records the reason', async () => {
    const { badges } = build();
    await badges.grant(USER, 'elite_gold', REASON, ADMIN);

    const revoked = await badges.revoke(USER, 'elite_gold', OTHER_REASON, ADMIN);

    expect(revoked).toMatchObject({
      status: 'revoked',
      revokedBy: ADMIN,
      reason: OTHER_REASON,
    });
    expect(revoked.revokedAt).not.toBeNull();
    // Still there — which is what makes "did this account ever hold Elite?"
    // answerable after an appeal.
    expect(await badges.allFor(USER)).toHaveLength(1);
  });

  it('refuses when the account does not hold the badge', async () => {
    const { badges } = build();
    await expect(badges.revoke(USER, 'elite_gold', REASON, ADMIN)).rejects.toBeInstanceOf(
      BadgeNotHeldError,
    );
  });

  it('refuses a second revocation, so no audit row claims a change that did not happen', async () => {
    const { audit, badges } = build();
    await badges.grant(USER, 'elite_gold', REASON, ADMIN);
    await badges.revoke(USER, 'elite_gold', OTHER_REASON, ADMIN);

    await expect(badges.revoke(USER, 'elite_gold', OTHER_REASON, ADMIN)).rejects.toBeInstanceOf(
      BadgeNotHeldError,
    );
    expect(
      audit.records.filter((row) => row.action === PROFILE_AUDIT_ACTIONS.badgeRevoke),
    ).toHaveLength(1);
  });

  it('lets a revoked badge be granted again, on the same row', async () => {
    const { store, badges } = build();
    await badges.grant(USER, 'elite_gold', REASON, ADMIN);
    await badges.revoke(USER, 'elite_gold', OTHER_REASON, ADMIN);

    const regranted = await badges.grant(USER, 'elite_gold', REASON, ADMIN);

    // The upsert clears the revocation, which the table's CHECK requires of an
    // active row: a badge cannot be held and revoked at once.
    expect(regranted).toMatchObject({ status: 'active', revokedAt: null, revokedBy: null });
    expect(await store.badges(USER)).toHaveLength(1);
  });
});

describe('what a profile shows', () => {
  it('carries active badges only, with no reason and no operator', async () => {
    const { badges } = build();
    await badges.grant(USER, 'elite_gold', REASON, ADMIN);
    await badges.grant(USER, 'meetup_plus', REASON, ADMIN);
    await badges.revoke(USER, 'meetup_plus', OTHER_REASON, ADMIN);

    const shown = await badges.activeFor(USER);

    expect(shown.map((badge) => badge.badgeKey)).toEqual(['elite_gold']);
    expect(Object.keys(shown[0]!).toSorted()).toEqual([
      'badgeKey',
      'grantedAt',
      'label',
      'revokedAt',
      'status',
    ]);
  });

  it('the console sees everything, including revoked badges and their reasons', async () => {
    const { badges } = build();
    await badges.grant(USER, 'meetup_plus', REASON, ADMIN);
    await badges.revoke(USER, 'meetup_plus', OTHER_REASON, ADMIN);

    const all = await badges.allFor(USER);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ status: 'revoked', reason: OTHER_REASON, revokedBy: ADMIN });
  });
});
