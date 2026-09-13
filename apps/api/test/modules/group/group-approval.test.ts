/**
 * P42's first acceptance criterion — **the approval state machine** (`GRP-1`,
 * feature map §10's approval-workflow row).
 *
 * The *table* is exhaustively walked in `packages/contracts/test/group.test.ts`,
 * where it is a pure function with no database. What this file pins is
 * everything around it, which is where the failures would actually be:
 *
 *  - **`GroupService.setStatus` is the only door**, and it asks the table. A
 *    service that wrote `status` directly would be a second place the machine
 *    is expressed, and the one that drifts — so the illegal transitions are
 *    asserted through the *service*, not through `canTransitionGroup`.
 *  - **The three annotations land on the row and refuse nothing.** §10 lists
 *    the policy scan, duplicate detection and flagged keywords beside "reviewer
 *    notes"; a scan that could block would refuse the wrong groups, and a
 *    duplicate detector that could would refuse the second running club in a
 *    city.
 *  - **`group.approval_required` decides whether there is a queue at all**, and
 *    a group approved because the switch is off records *no decider* — nobody
 *    decided it, and a decision nobody made would be a lie in an append-only
 *    log.
 *  - **A rejection needs a reason** and an approval does not, because "why not"
 *    is the thing the organizer is owed.
 *  - **The scan is optional**, because `TrustModule` is absent from the
 *    `indexer` root; a group submitted with no scan available is submitted, not
 *    refused.
 */

import { describe, expect, it, vi } from 'vitest';
import { GROUP_STATUSES, type GroupStatus } from '@jeiger/contracts';

import { GroupApprovalService } from '../../../src/modules/group/approval/group-approval.service.js';
import type { GroupRejectedError } from '../../../src/modules/group/listing/group.service.js';
import { GroupEvents } from '../../../src/modules/group/group.events.js';
import { GroupService } from '../../../src/modules/group/listing/group.service.js';
import {
  fakeAudit,
  fakeConfig,
  fakeDataSource,
  FakeGroupStore,
  GROUP,
  groupRow,
  ORGANIZER,
} from './support/group-fakes.js';

const REVIEWER = 'aaaaaaaa-0000-4000-8000-0000000000aa';

interface Options {
  readonly config?: Record<string, unknown>;
  /** `undefined` models a process with no `TrustModule` — the indexer. */
  readonly findings?:
    { kind: string; field: string; excerpt: string; confidence: number }[] | 'absent';
  readonly duplicate?: { groupId: string; groupName: string; score: { score: number } };
}

function build(store: FakeGroupStore, options: Options = {}) {
  const audit = fakeAudit();
  const rbac = {
    grant: vi.fn(async () => ({ id: 'g1' })),
    assignmentsAt: vi.fn(async () => []),
    revoke: vi.fn(),
  };
  const events = { updated: vi.fn(async () => undefined) } as unknown as GroupEvents;

  const groups = new GroupService(
    fakeDataSource(),
    store as never,
    fakeConfig(options.config) as never,
    rbac as never,
    audit as never,
    events,
    { get: vi.fn(async () => ({ id: 'c1' })) } as never,
    { assign: vi.fn(async () => []), assignedTo: vi.fn(async () => []) } as never,
    { ancestors: vi.fn(async () => []), get: vi.fn() } as never,
  );

  const policy =
    options.findings === 'absent'
      ? undefined
      : { scan: vi.fn(async () => ({ findings: options.findings ?? [], score: 0 })) };

  const duplicates = { check: vi.fn(async () => options.duplicate) };

  const approvals = new GroupApprovalService(
    store as never,
    groups,
    duplicates as never,
    fakeConfig(options.config) as never,
    audit as never,
    policy as never,
  );

  return { approvals, groups, audit, events, policy, duplicates, rbac };
}

async function reasonOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return (error as GroupRejectedError).reason;
  }
  throw new Error('expected a rejection');
}

const INPUT = { name: 'Tuesday Bakers', description: 'We bake on Tuesdays.' };

describe('submission (feature map §10)', () => {
  it('lands `pending` while `group.approval_required` is on', async () => {
    const { approvals } = build(new FakeGroupStore());
    expect((await approvals.submit(INPUT, ORGANIZER, null)).status).toBe('pending');
  });

  it('lands `approved` with no decider when the switch is off', async () => {
    // Nobody decided it, and recording a decision nobody made would be a lie in
    // an append-only log.
    const { approvals } = build(new FakeGroupStore(), {
      config: { 'group.approval_required': false },
    });

    const row = await approvals.submit(INPUT, ORGANIZER, null);
    expect(row.status).toBe('approved');
    expect(row.decidedBy).toBeNull();
    expect(row.decidedAt).toBeNull();
  });

  it('writes the policy findings onto the row without refusing anything', async () => {
    const { approvals } = build(new FakeGroupStore(), {
      findings: [{ kind: 'prohibited_term', field: 'description', excerpt: 'scam', confidence: 1 }],
    });

    const row = await approvals.submit(INPUT, ORGANIZER, null);
    // Created, and annotated. §10 lists the scan beside "reviewer notes".
    expect(row.status).toBe('pending');
    expect(row.policyFindings).toEqual([
      { kind: 'prohibited_term', field: 'description', excerpt: 'scam', confidence: 1 },
    ]);
  });

  it('hands the scan one field per thing somebody typed, so a finding can say where', async () => {
    const { approvals, policy } = build(new FakeGroupStore());

    await approvals.submit(
      {
        ...INPUT,
        socialLinks: [{ label: 'Site', url: 'https://example.test' }],
      },
      ORGANIZER,
      null,
    );

    expect(policy?.scan).toHaveBeenCalledWith(
      {
        surface: 'group',
        fields: {
          name: 'Tuesday Bakers',
          description: 'We bake on Tuesdays.',
          'socialLinks.0': 'https://example.test',
        },
      },
      {},
    );
  });

  it('records a duplicate without refusing the group', async () => {
    // Two similarly named running clubs in one city are two running clubs.
    // `GroupDuplicateThresholds` has no auto-reject field for this reason.
    const { approvals } = build(new FakeGroupStore(), {
      duplicate: { groupId: GROUP, groupName: 'Tuesday Bakers', score: { score: 0.95 } },
    });

    const row = await approvals.submit(INPUT, ORGANIZER, null);
    expect(row.status).toBe('pending');
    expect(row).toMatchObject({ duplicateOfId: GROUP, duplicateScore: 0.95 });
  });

  it('submits without a scan at all, which is what the indexer process has', async () => {
    const { approvals } = build(new FakeGroupStore(), { findings: 'absent' });

    const row = await approvals.submit(INPUT, ORGANIZER, null);
    expect(row.status).toBe('pending');
    expect(row.policyFindings).toEqual([]);
  });

  it('refuses one group over the `groups.max` ceiling the guard resolved', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ primaryOrganizerId: ORGANIZER }));
    const { approvals } = build(store);

    expect(await reasonOf(() => approvals.submit(INPUT, ORGANIZER, 1))).toBe('too_many');
  });

  it('counts a pending group against the ceiling', async () => {
    // Otherwise the limit is bypassed by creating ten and waiting.
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ primaryOrganizerId: ORGANIZER, status: 'pending' }));
    const { approvals } = build(store);

    expect(await reasonOf(() => approvals.submit(INPUT, ORGANIZER, 1))).toBe('too_many');
  });

  it('does not count a rejected or deleted one', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ id: 'b1', primaryOrganizerId: ORGANIZER, status: 'rejected' }));
    store.seedGroup(
      groupRow({ id: 'b2', slug: 'x', primaryOrganizerId: ORGANIZER, status: 'deleted' }),
    );
    const { approvals } = build(store);

    expect((await approvals.submit(INPUT, ORGANIZER, 1)).status).toBe('pending');
  });

  it('skips the check entirely for an unmetered grant', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ primaryOrganizerId: ORGANIZER }));
    const { approvals } = build(store);

    // `null` is unmetered, and must not be read as zero.
    expect((await approvals.submit(INPUT, ORGANIZER, null)).status).toBe('pending');
  });
});

describe('the decision (feature map §10)', () => {
  it('approves a pending group and records who and why', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ status: 'pending' }));
    const { approvals, audit } = build(store);

    const row = await approvals.decide(GROUP, 'approve', REVIEWER, 'Looks fine');

    expect(row).toMatchObject({
      status: 'approved',
      decidedBy: REVIEWER,
      decisionNote: 'Looks fine',
    });
    // One argument, not two: `group.decide` is written *after* the status
    // change commits, so it has no transaction to join. It is a second row
    // beside `group.status.change` on purpose — it is the one an auditor greps
    // for, and it carries the evidence the decision was made against.
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'group.decide',
        actorId: REVIEWER,
        before: expect.objectContaining({ status: 'pending' }),
        after: expect.objectContaining({ decision: 'approve', status: 'approved' }),
      }),
    );
  });

  it('rejects a pending group', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ status: 'pending' }));
    const { approvals } = build(store);

    expect((await approvals.decide(GROUP, 'reject', REVIEWER, 'Duplicate')).status).toBe(
      'rejected',
    );
  });

  it('needs a reason on a rejection and none on an approval', async () => {
    // "Why not" is the thing the organizer is owed; "why yes" is the absence of
    // a reason.
    const rejecting = new FakeGroupStore();
    rejecting.seedGroup(groupRow({ status: 'pending' }));
    expect(
      await reasonOf(() => build(rejecting).approvals.decide(GROUP, 'reject', REVIEWER, '  ')),
    ).toBe('invalid');

    const approving = new FakeGroupStore();
    approving.seedGroup(groupRow({ status: 'pending' }));
    expect((await build(approving).approvals.decide(GROUP, 'approve', REVIEWER, null)).status).toBe(
      'approved',
    );
  });

  it('decides only a pending group', async () => {
    for (const status of GROUP_STATUSES.filter((s) => s !== 'pending')) {
      const store = new FakeGroupStore();
      store.seedGroup(groupRow({ status }));
      const { approvals } = build(store);

      // oxlint-disable-next-line no-await-in-loop -- one case per status
      expect(await reasonOf(() => approvals.decide(GROUP, 'approve', REVIEWER, null))).toBe(
        'illegal_transition',
      );
    }
  });

  it('is a 404 for a group that does not exist', async () => {
    const { approvals } = build(new FakeGroupStore());
    expect(await reasonOf(() => approvals.decide(GROUP, 'approve', REVIEWER, null))).toBe(
      'not_found',
    );
  });

  it('counts what is waiting', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ id: 'b1', status: 'pending' }));
    store.seedGroup(groupRow({ id: 'b2', slug: 'x', status: 'pending' }));
    store.seedGroup(groupRow({ id: 'b3', slug: 'y', status: 'approved' }));

    expect(await build(store).approvals.pendingCount()).toBe(2);
  });
});

describe('setStatus is the only door, and it asks the table', () => {
  /** Every transition the contracts table forbids, refused through the service. */
  const FORBIDDEN: ReadonlyArray<readonly [GroupStatus, GroupStatus]> = [
    ['pending', 'closed'],
    ['pending', 'suspended'],
    ['approved', 'approved'],
    ['approved', 'pending'],
    ['approved', 'rejected'],
    ['rejected', 'approved'],
    ['rejected', 'closed'],
    ['closed', 'rejected'],
    ['suspended', 'closed'],
    ['deleted', 'approved'],
  ];

  it.each(FORBIDDEN)('refuses %s → %s', async (from, to) => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ status: from }));
    const { groups } = build(store);

    expect(await reasonOf(() => groups.setStatus(GROUP, to, REVIEWER))).toBe('illegal_transition');
  });

  const ALLOWED: ReadonlyArray<readonly [GroupStatus, GroupStatus]> = [
    ['pending', 'approved'],
    ['pending', 'rejected'],
    ['approved', 'closed'],
    ['approved', 'suspended'],
    ['approved', 'deleted'],
    ['closed', 'approved'],
    ['suspended', 'approved'],
  ];

  it.each(ALLOWED)('allows %s → %s and audits it', async (from, to) => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ status: from }));
    const { groups, audit } = build(store);

    expect((await groups.setStatus(GROUP, to, REVIEWER)).status).toBe(to);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'group.status.change' }),
      expect.anything(),
    );
  });

  it('publishes `group.updated` so the index drops a group that stopped being live', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ status: 'approved' }));
    const { groups, events } = build(store);

    await groups.setStatus(GROUP, 'closed', REVIEWER, { byAdmin: true });

    expect(events.updated).toHaveBeenCalledWith(
      expect.objectContaining({ groupId: GROUP, change: 'status', byAdmin: true }),
    );
  });

  it('records no decider for a system-originated change', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ status: 'approved' }));
    const { groups } = build(store);

    const row = await groups.setStatus(GROUP, 'closed', null);
    expect(row.decidedBy).toBeNull();
  });
});
