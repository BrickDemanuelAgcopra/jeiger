/**
 * `AuditService.page()` — the Audit Logs console's read (`CFG-2`, feature map
 * §38, §40).
 *
 * Three properties, and the first is the one that matters:
 *
 * 1. **Keyset, not offset.** `admin_audit` only ever grows at the head, so an
 *    offset into it skips rows as new ones arrive — and an audit log that
 *    silently omits a row while somebody pages through it is the one kind of
 *    log that must not. Asserted through the SQL the builder emits.
 * 2. **The filters are the two indexes the table carries**, so both questions
 *    an auditor asks are index scans rather than a scan over the one table
 *    nobody may truncate.
 * 3. **The page size is bounded**, because this is a cost ceiling on one query
 *    rather than a product rule anybody would tune per region.
 */

import type { DataSource } from 'typeorm';
import { describe, expect, it } from 'vitest';

import {
  AuditService,
  DEFAULT_AUDIT_PAGE,
  MAX_AUDIT_PAGE,
  decodeAuditCursor,
  encodeAuditCursor,
} from '../../../src/modules/config/audit.service.js';
import { AdminAudit } from '../../../src/modules/config/entities/admin-audit.entity.js';

/** What the builder was asked for, so the SQL can be asserted without a database. */
interface Recorded {
  readonly wheres: { clause: string; params: Record<string, unknown> }[];
  readonly orders: [string, string][];
  take?: number;
}

function serviceWith(rows: AdminAudit[]): { service: AuditService; recorded: Recorded } {
  const recorded: Recorded = { wheres: [], orders: [] };

  const builder = {
    orderBy(column: string, direction: string) {
      recorded.orders.push([column, direction]);
      return this;
    },
    addOrderBy(column: string, direction: string) {
      recorded.orders.push([column, direction]);
      return this;
    },
    take(count: number) {
      recorded.take = count;
      return this;
    },
    andWhere(clause: string, params: Record<string, unknown>) {
      recorded.wheres.push({ clause, params });
      return this;
    },
    async getMany() {
      return rows;
    },
  };

  const dataSource = {
    getRepository: () => ({ createQueryBuilder: () => builder }),
  } as unknown as DataSource;

  return { service: new AuditService(dataSource), recorded };
}

function row(id: string, at: string): AdminAudit {
  const entry = new AdminAudit();
  entry.id = id;
  entry.actorId = null;
  entry.action = 'config.set';
  entry.entityType = 'config';
  entry.entityId = 'rps.best_of@global';
  entry.beforeJson = 3;
  entry.afterJson = 5;
  entry.at = new Date(at);
  return entry;
}

const AT = '2026-09-11T10:00:00.000Z';

describe('AuditService.page', () => {
  it('orders newest first, by instant then id', async () => {
    // The tie-breaker is not decoration: two rows written in the same
    // transaction share an instant, and an ordering that stopped at `at` would
    // let the cursor skip one of them or return it twice.
    const { service, recorded } = serviceWith([]);
    await service.page({});

    expect(recorded.orders).toEqual([
      ['audit.at', 'DESC'],
      ['audit.id', 'DESC'],
    ]);
  });

  it('pages by keyset, never by offset', async () => {
    const { service, recorded } = serviceWith([]);
    const cursor = encodeAuditCursor({ at: AT, id: '11111111-1111-4111-8111-111111111111' });

    await service.page({ cursor });

    const keyset = recorded.wheres.find((entry) => entry.clause.includes('cursorAt'));
    expect(keyset?.clause, 'a row-value comparison, so the two columns are one ordering').toBe(
      '(audit.at, audit.id) < (:cursorAt, :cursorId)',
    );
    expect(keyset?.params['cursorId']).toBe('11111111-1111-4111-8111-111111111111');
  });

  it('ignores a malformed cursor rather than throwing', async () => {
    // The worst a bad cursor should do is start the list again: a 500 on a
    // hand-edited query string would be a console that breaks on a stale link.
    const { service, recorded } = serviceWith([]);
    await service.page({ cursor: 'not-a-cursor' });

    expect(recorded.wheres.some((entry) => entry.clause.includes('cursorAt'))).toBe(false);
  });

  it('filters on the two indexes the table carries', async () => {
    const { service, recorded } = serviceWith([]);

    await service.page({
      entityType: 'config',
      entityId: 'rps.best_of@global',
      actorId: '22222222-2222-4222-8222-222222222222',
      action: 'config.set',
    });

    const clauses = recorded.wheres.map((entry) => entry.clause);
    expect(clauses).toContain('audit.entity_type = :entityType');
    expect(clauses).toContain('audit.entity_id = :entityId');
    expect(clauses).toContain('audit.actor_id = :actorId');
    expect(clauses).toContain('audit.action = :action');
  });

  it('adds no clause for a filter nobody asked for', async () => {
    const { service, recorded } = serviceWith([]);
    await service.page({ entityType: 'config' });

    expect(recorded.wheres).toHaveLength(1);
  });

  it('reads one more row than asked for, to answer "is there another page"', async () => {
    // Rather than a second `COUNT(*)` over a table that only grows.
    const { service, recorded } = serviceWith([]);
    await service.page({ limit: 10 });

    expect(recorded.take).toBe(11);
  });

  it('caps the page size, and floors it', async () => {
    const capped = serviceWith([]);
    await capped.service.page({ limit: 10_000 });
    expect(capped.recorded.take).toBe(MAX_AUDIT_PAGE + 1);

    const floored = serviceWith([]);
    await floored.service.page({ limit: 0 });
    expect(floored.recorded.take).toBe(2);

    const defaulted = serviceWith([]);
    await defaulted.service.page({});
    expect(defaulted.recorded.take).toBe(DEFAULT_AUDIT_PAGE + 1);
  });

  it('returns the page without the extra row, and a cursor when there is more', async () => {
    const rows = [
      row('11111111-1111-4111-8111-111111111111', '2026-09-11T10:00:02.000Z'),
      row('22222222-2222-4222-8222-222222222222', '2026-09-11T10:00:01.000Z'),
      // The read-ahead row: proof there is another page, never returned.
      row('33333333-3333-4333-8333-333333333333', '2026-09-11T10:00:00.000Z'),
    ];
    const { service } = serviceWith(rows);

    const page = await service.page({ limit: 2 });

    expect(page.items.map((item) => item.id)).toEqual([
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    ]);
    expect(page.nextCursor).not.toBeNull();
    // The cursor names the last row *returned*, not the read-ahead one — the
    // next page starts below it, so nothing is skipped.
    expect(decodeAuditCursor(page.nextCursor ?? undefined)?.id).toBe(
      '22222222-2222-4222-8222-222222222222',
    );
  });

  it('answers a null cursor at the end of the log', async () => {
    const { service } = serviceWith([row('11111111-1111-4111-8111-111111111111', AT)]);
    const page = await service.page({ limit: 2 });

    expect(page.items).toHaveLength(1);
    expect(page.nextCursor).toBeNull();
  });

  it('carries both sides of the diff through untouched', async () => {
    // The console diffs them structurally and this service knows none of the
    // shapes — a config value, a flag's targeting and a role grant all land in
    // the same two columns.
    const entry = row('11111111-1111-4111-8111-111111111111', AT);
    entry.beforeJson = { state: 'disabled', targeting: {} };
    entry.afterJson = { state: 'rollout', targeting: { countries: ['GB'] } };

    const { service } = serviceWith([entry]);
    const page = await service.page({});

    expect(page.items[0]?.before).toEqual({ state: 'disabled', targeting: {} });
    expect(page.items[0]?.after).toEqual({ state: 'rollout', targeting: { countries: ['GB'] } });
    expect(page.items[0]?.at).toBe(AT);
  });
});

describe('the audit cursor', () => {
  it('round-trips an instant and an id', () => {
    const encoded = encodeAuditCursor({ at: AT, id: '11111111-1111-4111-8111-111111111111' });
    const decoded = decodeAuditCursor(encoded);

    expect(decoded?.at.toISOString()).toBe(AT);
    expect(decoded?.id).toBe('11111111-1111-4111-8111-111111111111');
  });

  it('is opaque — base64url, so it survives a query string unescaped', () => {
    const encoded = encodeAuditCursor({ at: AT, id: '11111111-1111-4111-8111-111111111111' });
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/u);
    expect(encoded).not.toContain(AT);
  });

  it('refuses every malformed shape rather than guessing', () => {
    expect(decodeAuditCursor(undefined)).toBeUndefined();
    expect(decodeAuditCursor('')).toBeUndefined();
    expect(decodeAuditCursor('bm8tc2VwYXJhdG9y')).toBeUndefined();
    // A separator with nothing after it names no row.
    expect(decodeAuditCursor(Buffer.from(`${AT}|`, 'utf8').toString('base64url'))).toBeUndefined();
    // An instant that is not one.
    expect(
      decodeAuditCursor(Buffer.from('never|abc', 'utf8').toString('base64url')),
    ).toBeUndefined();
  });
});

/**
 * `entityRefs` — several entities at once (`TASK-033`).
 *
 * The business dashboard's activity log is the caller: "what happened to this
 * listing" spans the `businesses` row and the products, submissions,
 * verifications, closures and grants hanging off it, which is six entity types
 * and not one.
 *
 * The empty case is the one that matters. A filter that vanished when the list
 * was empty would turn a business-scoped read into "every row in the table",
 * handed to whoever asked.
 */
describe('AuditService.page — entityRefs', () => {
  it('asks for the pairs as a row value, so the composite index is the one used', async () => {
    const { service, recorded } = serviceWith([]);
    await service.page({
      entityRefs: [
        { entityType: 'business', entityId: 'b1' },
        { entityType: 'product', entityId: 'p1' },
      ],
    });

    const clause = recorded.wheres.find((where) => where.clause.includes('entity_type'));
    expect(clause?.clause).toBe(
      '(audit.entity_type, audit.entity_id) IN ((:refType0, :refId0), (:refType1, :refId1))',
    );
    expect(clause?.params).toEqual({
      refType0: 'business',
      refId0: 'b1',
      refType1: 'product',
      refId1: 'p1',
    });
  });

  it('answers nothing for an empty list rather than dropping the filter', async () => {
    const { service, recorded } = serviceWith([]);
    await service.page({ entityRefs: [] });

    expect(recorded.wheres.map((where) => where.clause)).toEqual(['1 = 0']);
  });

  it('composes with the single-entity filters rather than replacing them', async () => {
    const { service, recorded } = serviceWith([]);
    await service.page({
      entityType: 'business',
      entityRefs: [{ entityType: 'business', entityId: 'b1' }],
    });

    expect(recorded.wheres).toHaveLength(2);
  });
});
