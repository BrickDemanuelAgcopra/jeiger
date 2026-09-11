/**
 * `AuditService.record()` — the shape of the row every later admin mutation
 * will write (`CFG-2`, PRD §8 Auditability).
 *
 * The immutability guarantee itself is a database trigger, asserted in
 * `test/integration/config.integration.test.ts`; what is checked here is the
 * contract callers depend on: the row carries both sides of the diff, a
 * system-originated change is recorded as such rather than attributed to
 * someone, and the write joins the caller's transaction when one is passed.
 */

import type { DataSource, EntityManager } from 'typeorm';
import { describe, expect, it } from 'vitest';

import { AuditService } from '../../../src/modules/config/audit.service.js';
import { AdminAudit } from '../../../src/modules/config/entities/admin-audit.entity.js';

function serviceWith(): {
  service: AuditService;
  saved: { manager: 'default' | 'transaction'; row: AdminAudit }[];
} {
  const saved: { manager: 'default' | 'transaction'; row: AdminAudit }[] = [];

  const makeManager = (label: 'default' | 'transaction'): EntityManager =>
    ({
      save: async (_entity: unknown, row: AdminAudit) => {
        saved.push({ manager: label, row });
        return row;
      },
    }) as unknown as EntityManager;

  const dataSource = { manager: makeManager('default') } as unknown as DataSource;
  return { service: new AuditService(dataSource), saved };
}

describe('AuditService.record', () => {
  it('writes both sides of the diff', async () => {
    const { service, saved } = serviceWith();

    await service.record({
      actorId: 'a2f1c9d4-0000-4000-8000-000000000001',
      action: 'config.set',
      entityType: 'config',
      entityId: 'rps.best_of@global',
      before: 3,
      after: 5,
    });

    const row = saved[0]?.row;
    expect(row).toBeInstanceOf(AdminAudit);
    expect(row?.actorId).toBe('a2f1c9d4-0000-4000-8000-000000000001');
    expect(row?.action).toBe('config.set');
    expect(row?.beforeJson).toBe(3);
    expect(row?.afterJson).toBe(5);
    // The id is left unset so the column default fills it — which is also what
    // makes `save` an insert rather than an update, the only operation the
    // append-only trigger permits.
    expect(row?.id).toBeUndefined();
  });

  it('stores null rather than omitting an absent side', async () => {
    const { service, saved } = serviceWith();

    await service.record({
      actorId: null,
      action: 'config.delete',
      entityType: 'config',
      entityId: 'rps.best_of@region:US',
      before: 5,
    });

    // "No after state" is a fact worth storing; an omitted column would be a
    // database default and would read as "we did not record it".
    expect(saved[0]?.row.afterJson).toBeNull();
  });

  it('records a system-originated change as having no actor', async () => {
    const { service, saved } = serviceWith();
    await service.record({
      actorId: null,
      action: 'config.set',
      entityType: 'config',
      entityId: 'x',
    });
    // Rather than attributing it to whichever user id was convenient.
    expect(saved[0]?.row.actorId).toBeNull();
  });

  it('joins the caller’s transaction when one is passed', async () => {
    const { service, saved } = serviceWith();
    const transactionManager = {
      save: async (_entity: unknown, row: AdminAudit) => {
        saved.push({ manager: 'transaction', row });
        return row;
      },
    } as unknown as EntityManager;

    await service.record(
      { actorId: null, action: 'config.set', entityType: 'config', entityId: 'x' },
      transactionManager,
    );

    // The audit row and the change it describes must commit together, or the
    // case where they disagree is exactly the case someone is auditing.
    expect(saved[0]?.manager).toBe('transaction');
  });

  it('falls back to the default manager when there is no transaction to join', async () => {
    const { service, saved } = serviceWith();
    await service.record({
      actorId: null,
      action: 'user.impersonate',
      entityType: 'user',
      entityId: 'u',
    });
    expect(saved[0]?.manager).toBe('default');
  });

  it('exposes no way to change or remove a row', () => {
    /*
     * The whole surface, enumerated rather than a search for forbidden verbs —
     * so *any* addition fails here and has to be justified in the diff.
     *
     * `page` is P31's, and it is a read: feature map §40 puts an Audit Logs
     * console in the System section and a log nobody can read is not one. The
     * database trigger is the actual guarantee against a write; these absent
     * methods are so nobody writes code that discovers it at runtime.
     *
     * If this fails, the question to answer is whether the new method *mutates*.
     * If it does, it does not belong on this service at all.
     */
    const methods = Object.getOwnPropertyNames(AuditService.prototype);
    expect(methods.toSorted()).toEqual(['constructor', 'page', 'record']);
  });
});
