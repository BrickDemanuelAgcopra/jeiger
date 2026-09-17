/**
 * `TRUST_DETECTIONS` — a case opened by a rule (`TS-3`'s shape; P64 · TASK-064).
 *
 * The three things the port must do differently from a report: open with no
 * reporter, attach to an open case rather than open a second one, and record
 * the detector's sentence as evidence under the case's ceiling — and the one
 * thing it must not do, which is apply a reporter's rules (self-report, the
 * daily ceiling) to a job.
 */

import { describe, expect, it, vi } from 'vitest';
import type { CaseEvidence } from '@jeiger/contracts';

import { TrustDetectionsProvider } from '../../../src/modules/trust/detections/trust-detections.provider.js';
import type { CaseStore } from '../../../src/modules/trust/cases/case.store.js';
import type { CaseRoutingService } from '../../../src/modules/trust/cases/case-routing.service.js';
import type { ConfigStore } from '../../../src/modules/config/config-store.service.js';
import type { DataSource } from 'typeorm';

const USER = '9a444444-0000-4000-8000-000000000002';
const GAME = '9a111111-0000-4000-8000-000000000001';

function build(options: { existing?: boolean; evidenceMax?: number; held?: number } = {}) {
  const openOrAttach = vi.fn(async (input: Record<string, unknown>) => ({
    id: 'case-new',
    ...input,
  }));
  const findOpenFor = vi.fn(async () => (options.existing ? { id: 'case-open' } : null));
  const appendEvidence = vi.fn(
    async (_id: string, _evidence: readonly CaseEvidence[]) => undefined,
  );
  const evidenceCount = vi.fn(async () => options.held ?? 0);
  const cases = {
    openOrAttach,
    findOpenFor,
    appendEvidence,
    evidenceCount,
  } as unknown as CaseStore;
  const route = vi.fn(async () => ({ queue: 'trust_safety', priority: 'p2', tier: 1 }));
  const routing = { route } as unknown as CaseRoutingService;
  const config = { get: vi.fn(async () => options.evidenceMax ?? 20) } as unknown as ConfigStore;
  const dataSource = {
    transaction: async (work: (manager: unknown) => Promise<unknown>) => work({}),
  } as unknown as DataSource;
  const provider = new TrustDetectionsProvider(dataSource, cases, routing, config);
  return { provider, openOrAttach, findOpenFor, appendEvidence, route };
}

const input = {
  entityType: 'user' as const,
  entityId: USER,
  reason: 'rps_cheating',
  detector: 'rps.cheat_scan',
  note: 'mismatched reveal in game: 2 reveals did not match the commit.',
  evidence: [{ kind: 'text' as const, refId: GAME, value: `rps_game_log for game ${GAME}` }],
};

describe('TrustDetectionsProvider', () => {
  it('opens a case with no reporter, routed like a report would be', async () => {
    const { provider, openOrAttach, route, appendEvidence } = build();
    const filed = await provider.open(input);
    expect(filed).toStrictEqual({ caseId: 'case-new', opened: true });
    expect(route).toHaveBeenCalledWith({
      entityType: 'user',
      reason: 'rps_cheating',
      reportCount: 0,
    });
    expect(openOrAttach).toHaveBeenCalledWith(
      expect.objectContaining({
        entityType: 'user',
        entityId: USER,
        reporterId: null,
        reasonId: 'rps_cheating',
        queue: 'trust_safety',
      }),
      expect.anything(),
    );
    const [, evidence] = appendEvidence.mock.calls[0] as [string, CaseEvidence[]];
    expect(evidence).toHaveLength(2);
    expect(evidence[0]).toMatchObject({
      kind: 'text',
      addedBy: null,
      value: `[rps.cheat_scan] ${input.note}`,
    });
    expect(evidence[1]).toMatchObject({ kind: 'text', refId: GAME, addedBy: null });
  });

  it('attaches to the entity’s open case rather than opening a second one', async () => {
    const { provider, openOrAttach, appendEvidence } = build({ existing: true });
    const filed = await provider.open(input);
    expect(filed).toStrictEqual({ caseId: 'case-open', opened: false });
    expect(openOrAttach).not.toHaveBeenCalled();
    expect(appendEvidence).toHaveBeenCalledWith('case-open', expect.any(Array), expect.anything());
  });

  it('drops evidence over the case’s ceiling rather than refusing the finding', async () => {
    const { provider, appendEvidence } = build({ evidenceMax: 20, held: 19 });
    await provider.open(input);
    const [, evidence] = appendEvidence.mock.calls[0] as [string, CaseEvidence[]];
    expect(evidence).toHaveLength(1);
    const full = build({ evidenceMax: 20, held: 20 });
    await expect(full.provider.open(input)).resolves.toMatchObject({ caseId: 'case-new' });
    expect(full.appendEvidence).not.toHaveBeenCalled();
  });
});
