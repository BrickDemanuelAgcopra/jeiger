/**
 * The two registries, the policy scan and the `trust.action` listeners —
 * feature map §31 row 5 and §38 (P25 · TASK-025).
 *
 * These are the seams rather than the domain, and each has one property worth
 * pinning:
 *
 * - **`ModerationQueueRegistry`** narrows by permission before it asks for a
 *   count, because a backlog is a disclosure of how much work exists on a desk
 *   somebody has no business looking at — and reports a *failure* rather than a
 *   zero, because a to-do list that silently omits work is worse than one that
 *   says a section is broken.
 * - **`SupportConsoleRegistry`** answers `unclaimed`, `forbidden` and `failed`
 *   as three different things, because a support agent must not confuse "this
 *   person has no subscription" with "the subscription module did not answer".
 * - **`PolicyScanService`** annotates and never blocks.
 * - The two **listeners** are idempotent and never rethrow, because a throw
 *   leaves a Redis Streams message unacknowledged and redelivered for ever
 *   behind a failure that will not change (ADR-003).
 */

import { describe, expect, it, vi } from 'vitest';

import { UserStatusRejectedError } from '../../../src/modules/identity/admin/admin-users.service.js';
import { TrustEnforcementListener } from '../../../src/modules/identity/admin/trust-enforcement.listener.js';
import { BadgeNotHeldError } from '../../../src/modules/profile/badges/badge.service.js';
import { TrustBadgeListener } from '../../../src/modules/profile/badges/trust-badge.listener.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import { PolicyScanService } from '../../../src/modules/trust/policy/policy-scan.service.js';
import { ModerationQueueRegistry } from '../../../src/modules/trust/queues/moderation-queue.registry.js';
import { SupportConsoleRegistry } from '../../../src/modules/trust/support/support-console.registry.js';
import { BADGE_KEYS } from '@jeiger/contracts';

import { CAROL, MODERATOR } from './support/trust-fakes.js';

/** A `trust.action` envelope, as the bus delivers it. */
const envelope = (payload: Record<string, unknown>) =>
  ({
    id: 'e1',
    version: 1,
    occurredAt: new Date().toISOString(),
    name: 'trust.action',
    actor: { type: 'admin', id: MODERATOR },
    subject: { type: 'user', id: CAROL },
    payload,
  }) as never;

/** A permission check that lets everything through. */
const always = async (): Promise<boolean> => true;

describe('ModerationQueueRegistry', () => {
  it('refuses two claims on one queue', () => {
    const registry = new ModerationQueueRegistry();
    const contributor = {
      queue: 'business_submissions',
      label: 'Business submissions',
      permission: 'permission.business.verify',
      path: '/admin/business-submissions',
      pending: async () => 3,
    };

    registry.register(contributor);
    // Two modules each believing they own the submission queue would give one
    // of them the last word, silently.
    expect(() => registry.register(contributor)).toThrow(/already claimed/u);
  });

  it('shows a claimed queue with its backlog', async () => {
    const registry = new ModerationQueueRegistry();
    registry.register({
      queue: 'business_submissions',
      label: 'Business submissions',
      permission: 'permission.business.verify',
      path: '/admin/business-submissions',
      pending: async () => 3,
    });

    expect(await registry.board(always)).toEqual([
      {
        queue: 'business_submissions',
        label: 'Business submissions',
        path: '/admin/business-submissions',
        pending: 3,
        error: null,
      },
    ]);
  });

  it('omits a queue the caller may not work, without asking for its count', async () => {
    const registry = new ModerationQueueRegistry();
    const pending = vi.fn(async () => 3);
    registry.register({
      queue: 'business_submissions',
      label: 'Business submissions',
      permission: 'permission.business.verify',
      path: '/admin/business-submissions',
      pending,
    });

    expect(await registry.board(async () => false)).toEqual([]);
    // A count is a disclosure, so the permission is checked *before* the count
    // is taken.
    expect(pending).not.toHaveBeenCalled();
  });

  it('reports a failing contributor rather than a zero', async () => {
    const registry = new ModerationQueueRegistry();
    registry.register({
      queue: 'group_approvals',
      label: 'Group approvals',
      permission: 'permission.community.manage',
      path: '/admin/groups',
      pending: async () => {
        throw new Error('database unavailable');
      },
    });

    expect(await registry.board(always)).toEqual([
      {
        queue: 'group_approvals',
        label: 'Group approvals',
        path: '/admin/groups',
        pending: null,
        error: 'unavailable',
      },
    ]);
  });

  it('is empty when nothing has claimed anything', async () => {
    expect(await new ModerationQueueRegistry().board(always)).toEqual([]);
  });
});

describe('SupportConsoleRegistry', () => {
  it('tells `unclaimed`, `forbidden` and `failed` apart', async () => {
    const registry = new SupportConsoleRegistry();
    registry.register({
      section: 'account',
      permission: 'permission.user.read',
      load: async () => ({ status: 'active' }),
    });
    registry.register({
      section: 'devices',
      permission: 'permission.user.impersonate',
      load: async () => [],
    });
    registry.register({
      section: 'refunds',
      permission: 'permission.user.read',
      load: async () => {
        throw new Error('ledger unavailable');
      },
    });

    const panels = await registry.load(
      CAROL,
      ['account', 'devices', 'refunds', 'subscription'],
      async (permission) => permission === 'permission.user.read',
    );

    expect(panels).toEqual([
      { section: 'account', available: true, reason: null, data: { status: 'active' } },
      { section: 'devices', available: false, reason: 'forbidden', data: null },
      { section: 'refunds', available: false, reason: 'failed', data: null },
      // Nothing has claimed it — which is a different fact from an empty one.
      { section: 'subscription', available: false, reason: 'unclaimed', data: null },
    ]);
  });

  it('refuses two claims on one panel', () => {
    const registry = new SupportConsoleRegistry();
    const contributor = {
      section: 'account' as const,
      permission: 'permission.user.read',
      load: async () => ({}),
    };
    registry.register(contributor);
    expect(() => registry.register(contributor)).toThrow(/already claimed/u);
  });

  it('loads only the sections it was asked for', async () => {
    const registry = new SupportConsoleRegistry();
    const load = vi.fn(async () => ({}));
    registry.register({ section: 'account', permission: 'permission.user.read', load });
    registry.register({ section: 'devices', permission: 'permission.user.read', load });

    await registry.load(CAROL, ['account'], always);

    // A page that only needs moderation history does not wake five modules.
    expect(load).toHaveBeenCalledTimes(1);
  });
});

/**
 * A `PolicyScanService` whose `moderation.prohibited_terms` is this list.
 *
 * P42 gave the scan a `ConfigStore`, for §10's "flagged keywords". A fake with
 * one method rather than the real store: the point of a port-shaped dependency
 * is that a unit test supplies four lines, and every case below except the
 * prohibited-term ones wants an empty list.
 */
const withTerms = (terms: readonly string[]): PolicyScanService =>
  new PolicyScanService({ get: async () => terms } as unknown as ConfigStore);

describe('PolicyScanService', () => {
  const scan = withTerms([]);

  it('finds contact details a submission tried to route around us', async () => {
    const result = await scan.scan({
      surface: 'business_submission',
      fields: { description: 'Call us on +44 20 7946 0958 or email hi@example.test' },
    });

    expect(result.findings.map((finding) => finding.kind).toSorted()).toEqual([
      'contact_details',
      'contact_details',
    ]);
    expect(result.score).toBe(1);
  });

  it('flags an external link without objecting to it', async () => {
    const result = await scan.scan({
      surface: 'business_submission',
      fields: { website: 'See https://example.test/menu for more' },
    });

    // Not wrong, and not a refusal — a reviewer wants to know before they click.
    expect(result.findings[0]).toMatchObject({ kind: 'external_link', field: 'website' });
  });

  it('says nothing about clean text, and nothing about empty fields', async () => {
    expect(
      (
        await scan.scan({
          surface: 'group',
          fields: { name: 'Tuesday Bakers', description: null, blurb: '   ' },
        })
      ).findings,
    ).toEqual([]);
  });

  it('never returns the whole field, only an excerpt', async () => {
    const result = await scan.scan({
      surface: 'business_submission',
      fields: { description: `Contact ${'a'.repeat(300)}@example.test today` },
    });

    expect(result.findings[0]?.excerpt.length).toBeLessThanOrEqual(120);
  });

  /*
   * P42 · feature map §10 ("approval workflow … flagged keywords"). The rule
   * ships with an empty list, so these four cases are what make it real rather
   * than dormant.
   */
  it('finds a prohibited term, whatever case it was written in', async () => {
    const result = await withTerms(['scam']).scan({
      surface: 'group',
      fields: { description: 'This is a SCAM, obviously' },
    });

    expect(result.findings[0]).toMatchObject({
      kind: 'prohibited_term',
      field: 'description',
      excerpt: 'SCAM',
    });
  });

  it('matches on a word boundary, so a term is a word rather than a substring', async () => {
    // An operator adding `scam` should not thereby flag every listing that
    // mentions Scampston Hall.
    const result = await withTerms(['scam']).scan({
      surface: 'group',
      fields: { description: 'We walk to Scampston Hall every August' },
    });

    expect(result.findings).toEqual([]);
  });

  it('takes a hyphenated phrase, which `u`-mode makes the awkward case', async () => {
    // `\-` is an *invalid escape* under the `u` flag, so escaping the hyphen
    // would turn an administrator's wordlist into a SyntaxError that took the
    // whole scan down.
    const result = await withTerms(['get-rich']).scan({
      surface: 'group',
      fields: { description: 'A get-rich scheme' },
    });

    expect(result.findings[0]).toMatchObject({ kind: 'prohibited_term', excerpt: 'get-rich' });
  });

  it('treats a term as text, not as a pattern', async () => {
    const result = await withTerms(['a(b']).scan({
      surface: 'group',
      fields: { name: 'try a(b now', other: 'anything at all' },
    });

    // One finding, from the field that literally contains it — not every field,
    // which is what an unescaped `.*` or a thrown SyntaxError would produce.
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({ field: 'name', excerpt: 'a(b' });
  });

  it('finds nothing at all while the list is empty, which is how it ships', async () => {
    const result = await scan.scan({
      surface: 'group',
      fields: { description: 'Whatever anybody might want to say about anything' },
    });

    expect(result.findings.filter((f) => f.kind === 'prohibited_term')).toEqual([]);
  });
});

/** An `AdminUsersService` that records what it was asked to do. */
const users = () => ({ changeStatus: vi.fn(async () => ({})) });

describe('TrustEnforcementListener', () => {
  it('applies suspend and ban and ignores every other action', async () => {
    const service = users();
    const listener = new TrustEnforcementListener(service as never);

    await listener.handle(
      envelope({
        caseId: 'c1',
        action: 'suspend_user',
        targetType: 'user',
        targetId: CAROL,
        actorId: MODERATOR,
        reason: 'Harassment.',
      }),
    );
    await listener.handle(
      envelope({ action: 'warn', targetType: 'user', targetId: CAROL, actorId: MODERATOR }),
    );

    expect(service.changeStatus).toHaveBeenCalledTimes(1);
    expect(service.changeStatus).toHaveBeenCalledWith({
      actorId: MODERATOR,
      userId: CAROL,
      action: 'suspend',
      reason: 'Harassment.',
    });
  });

  it('swallows a redelivery that finds the account already in that state', async () => {
    const service = {
      changeStatus: vi.fn(async () => {
        throw new UserStatusRejectedError('already', 'That account is already suspended.');
      }),
    };
    const listener = new TrustEnforcementListener(service as never);

    // Redis Streams are at-least-once, so a handler that has already run may
    // run again.
    await expect(
      listener.handle(
        envelope({
          action: 'ban_user',
          targetType: 'user',
          targetId: CAROL,
          actorId: MODERATOR,
          reason: 'Scams.',
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it('never rethrows a refusal that will fail identically for ever', async () => {
    const service = {
      changeStatus: vi.fn(async () => {
        throw new UserStatusRejectedError('deleted', 'That account is scheduled for deletion.');
      }),
    };
    const listener = new TrustEnforcementListener(service as never);

    // A throw would leave the message unacknowledged and block the consumer
    // group behind it.
    await expect(
      listener.handle(
        envelope({
          action: 'ban_user',
          targetType: 'user',
          targetId: CAROL,
          actorId: MODERATOR,
          reason: 'Scams.',
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it('refuses to act on an event naming no actor or a non-account target', async () => {
    const service = users();
    const listener = new TrustEnforcementListener(service as never);

    await listener.handle(
      envelope({ action: 'ban_user', targetType: 'user', targetId: CAROL, actorId: null }),
    );
    await listener.handle(
      envelope({ action: 'ban_user', targetType: 'media', targetId: CAROL, actorId: MODERATOR }),
    );

    // A suspension attributed to nobody is a suspension nobody is answerable for.
    expect(service.changeStatus).not.toHaveBeenCalled();
  });
});

describe('TrustBadgeListener', () => {
  it('revokes every badge the account actually holds', async () => {
    const revoke = vi.fn(async (_userId: string, badgeKey: string) => {
      if (badgeKey !== 'elite_gold') throw new BadgeNotHeldError(badgeKey as never);
      return {};
    });
    const listener = new TrustBadgeListener({ revoke } as never);

    await listener.handle(
      envelope({
        action: 'revoke_badges',
        targetType: 'user',
        targetId: CAROL,
        actorId: MODERATOR,
        reason: 'Under investigation.',
      }),
    );

    // Every catalogued badge is attempted; the ones not held are the common
    // case and are not an error.
    expect(revoke).toHaveBeenCalledWith(CAROL, 'elite_gold', 'Under investigation.', MODERATOR);
    expect(revoke).toHaveBeenCalledTimes(BADGE_KEYS.length);
  });

  it('ignores every other action', async () => {
    const revoke = vi.fn(async () => ({}));
    const listener = new TrustBadgeListener({ revoke } as never);

    await listener.handle(
      envelope({ action: 'warn', targetType: 'user', targetId: CAROL, actorId: MODERATOR }),
    );

    expect(revoke).not.toHaveBeenCalled();
  });
});
