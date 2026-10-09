/**
 * `listAllPartners` — the brand and SDK licence pickers offer every partner of
 * the kind, not the first page of a registry keyed on a random uuid (TASK-108).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const readApi = vi.fn();

vi.mock('server-only', () => ({}));
vi.mock('@/lib/server/read', async (original) => ({
  ...(await original<typeof import('@/lib/server/read')>()),
  readApi: (...args: unknown[]) => readApi(...args),
}));

const { listAllPartners, PICKER_MAX_PAGES } = await import('@/lib/server/partners');

let serial = 0;
function partner(): Record<string, unknown> {
  serial += 1;
  const id = `00000000-0000-4000-8000-${String(serial).padStart(12, '0')}`;
  return {
    id,
    kind: 'brand',
    name: `Partner ${serial}`,
    country: 'CA',
    businessId: null,
    userId: null,
    website: null,
    notes: null,
    state: 'active',
    stateReason: null,
    orderingProvider: null,
    contract: null,
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  };
}

function page(size: number, last: boolean): { ok: true; data: unknown } {
  const items = Array.from({ length: size }, partner);
  return {
    ok: true,
    data: { items, nextAfter: last ? null : (items.at(-1)?.['id'] as string) },
  };
}

describe('listAllPartners', () => {
  beforeEach(() => {
    readApi.mockReset();
    serial = 0;
  });

  it('walks every page, asking the API maximum and the cursor the last page named', async () => {
    readApi
      .mockResolvedValueOnce(page(100, false))
      .mockResolvedValueOnce(page(100, false))
      .mockResolvedValueOnce(page(7, true));

    const result = await listAllPartners({ kind: 'brand' });

    expect(result.ok).toBe(true);
    expect(result.ok && result.data.items).toHaveLength(207);
    expect(result.ok && result.data.nextAfter).toBeNull();
    expect(readApi).toHaveBeenCalledTimes(3);
    const paths = readApi.mock.calls.map(([path]) => String(path));
    expect(paths[0]).toContain('kind=brand');
    expect(paths[0]).toContain('limit=100');
    expect(paths[0]).not.toContain('after=');
    expect(paths[1]).toContain(`after=00000000-0000-4000-8000-${'100'.padStart(12, '0')}`);
    expect(paths[2]).toContain(`after=00000000-0000-4000-8000-${'200'.padStart(12, '0')}`);
  });

  it('stops at the bound and says where it stopped', async () => {
    readApi.mockImplementation(async () => page(100, false));

    const result = await listAllPartners({ kind: 'integration' });

    expect(readApi).toHaveBeenCalledTimes(PICKER_MAX_PAGES);
    expect(result.ok && result.data.items).toHaveLength(PICKER_MAX_PAGES * 100);
    expect(result.ok && result.data.nextAfter).not.toBeNull();
  });

  it('answers a failed page as the failure, not as a short list', async () => {
    readApi
      .mockResolvedValueOnce(page(100, false))
      .mockResolvedValueOnce({ ok: false, reason: 'forbidden' });

    expect(await listAllPartners({ kind: 'brand' })).toEqual({ ok: false, reason: 'forbidden' });
  });
});
