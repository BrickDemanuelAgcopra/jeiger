/**
 * §40 Enterprise & Networks ▸ Brands/Organizations, ▸ Locations, ▸ Bulk
 * (P101f · TASK-101f, `ADS-3`) at its seams: the queues cover every status,
 * the decisions a status offers are the contracts' source table's, the
 * redirect lands where the decision says, every switch and config row named is
 * catalogued and every enterprise row is shown somewhere, the nav nodes ask
 * the read key their routes ask — and the decision action refuses a stale page
 * before the API, asks `permission.enterprise.manage`, and posts the route.
 */

import {
  CONFIG_KEYS,
  FEATURE_KEYS,
  FLAG_KEYS,
  ORGANIZATION_DECISION_SOURCES,
  ORGANIZATION_DECISIONS,
  ORGANIZATION_STATUSES,
} from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const authorise = vi.fn();
const revalidatePath = vi.fn();
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('next/cache', () => ({ revalidatePath: (path: string) => revalidatePath(path) }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/actions/guard', () => ({ authorise: (...args: unknown[]) => authorise(...args) }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const consoles = await import('@/lib/organization-consoles');
const { navNodeAt } = await import('@/lib/nav');
const { decideOrganizationAction } = await import('@/actions/organizations.actions');

const ORG = 'eeeeeeee-0000-4000-8000-000000000101';

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue({});
  authorise.mockReset();
  authorise.mockResolvedValue({ ok: true, auth: { token: 'token' } });
  redirect.mockClear();
});

describe('the list', () => {
  it('gives every status a tab, the running ones first, and reads a hand-edited queue as that', () => {
    const statuses = consoles.ORGANIZATION_QUEUES.flatMap((queue) =>
      queue.status === undefined ? [] : [queue.status],
    );
    expect(statuses.toSorted()).toEqual([...ORGANIZATION_STATUSES].toSorted());
    expect(consoles.organizationQueueOf('nonsense').status).toBe('active');
    expect(consoles.organizationQueueOf('all').status).toBeUndefined();
  });

  it('explains every status', () => {
    for (const status of ORGANIZATION_STATUSES) {
      expect(consoles.ORGANIZATION_STATUS_MEANING[status].length, status).toBeGreaterThan(0);
    }
  });
});

describe('the decision', () => {
  it('offers exactly the decisions the contracts’ source table allows from each status', () => {
    for (const status of ORGANIZATION_STATUSES) {
      expect(consoles.organizationDecisionsFrom(status), status).toEqual(
        ORGANIZATION_DECISIONS.filter(
          (decision) => ORGANIZATION_DECISION_SOURCES[decision] === status,
        ),
      );
    }
    expect(consoles.organizationDecisionsFrom('closed')).toEqual([]);
  });

  it('reads back only a status a decision lands in, and redirects to the organization saying it', () => {
    expect(consoles.organizationDecidedOf('suspended')).toBe('suspended');
    expect(consoles.organizationDecidedOf('closed')).toBeUndefined();
    expect(consoles.organizationDecidedOf('<script>')).toBeUndefined();
    expect(consoles.organizationDecidedHref(ORG, 'suspend')).toBe(
      `/enterprise-networks/brands-organizations/${ORG}?decided=suspended`,
    );
  });

  it('asks permission.enterprise.manage, posts the decision with its note, and redirects', async () => {
    await expect(
      decideOrganizationAction(
        undefined,
        form({ organizationId: ORG, decision: 'suspend', from: 'active', note: ' Spam listings ' }),
      ),
    ).rejects.toThrow(
      `NEXT_REDIRECT /enterprise-networks/brands-organizations/${ORG}?decided=suspended`,
    );
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), 'permission.enterprise.manage');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/admin/organizations/${ORG}/decision`,
        body: { decision: 'suspend', note: 'Spam listings' },
      }),
    );
  });

  it('refuses a page that has moved on before asking the API, and without the permission at all', async () => {
    expect(
      await decideOrganizationAction(
        undefined,
        form({ organizationId: ORG, decision: 'suspend', from: 'suspended' }),
      ),
    ).toMatchObject({ ok: false, message: expect.stringMatching(/moved on/u) });
    authorise.mockResolvedValueOnce({
      ok: false,
      message: 'No.',
      fieldErrors: [],
      code: 'forbidden',
    });
    expect(
      await decideOrganizationAction(
        undefined,
        form({ organizationId: ORG, decision: 'suspend', from: 'active' }),
      ),
    ).toMatchObject({ ok: false, code: 'forbidden' });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('the switches and rows it explains', () => {
  const configKeys = new Set<string>(CONFIG_KEYS.map((entry) => entry.key));
  const flags = new Set<string>(FLAG_KEYS.map((entry) => entry.key));
  const features = new Set<string>(FEATURE_KEYS);

  it('names only catalogued rows, flags and plan cells', () => {
    for (const key of consoles.ENTERPRISE_CONFIG_KEYS) expect(configKeys.has(key), key).toBe(true);
    for (const { key } of consoles.ENTERPRISE_FLAGS) expect(flags.has(key), key).toBe(true);
    for (const { key } of consoles.ENTERPRISE_FEATURES) expect(features.has(key), key).toBe(true);
  });

  it('shows every `enterprise.*` config row, so none is unexplained', () => {
    const shown = new Set<string>(consoles.ENTERPRISE_CONFIG_KEYS);
    const catalogued = CONFIG_KEYS.filter((entry) => entry.key.startsWith('enterprise.')).map(
      (entry) => entry.key,
    );
    expect(catalogued.length).toBeGreaterThan(0);
    expect(catalogued.filter((key) => !shown.has(key))).toEqual([]);
  });

  it('explains every organization flag and plan cell the catalogue has', () => {
    const named = new Set<string>([
      ...consoles.ENTERPRISE_FLAGS.map((entry) => entry.key),
      ...consoles.ENTERPRISE_FEATURES.map((entry) => entry.key),
    ]);
    const catalogued = [
      ...FLAG_KEYS.map((entry) => entry.key as string).filter(
        (key) => key.startsWith('enterprise_') && key !== 'enterprise_ads',
      ),
      ...FEATURE_KEYS.filter((key) => key.startsWith('enterprise.') && key !== 'enterprise.ads'),
    ];
    expect(catalogued.filter((key) => !named.has(key))).toEqual([]);
  });
});

describe('the navigation', () => {
  it('builds the three nodes at the paths the pages use, each asking the read key its routes ask', () => {
    for (const path of [consoles.ORGANIZATIONS_PATH, consoles.LOCATIONS_PATH, consoles.BULK_PATH]) {
      const node = navNodeAt(path);
      expect(node?.built, path).toBe(true);
      expect(node?.permission, path).toBe('permission.enterprise.read');
    }
    expect(consoles.forOrganization(consoles.BULK_PATH, ORG)).toBe(
      `/enterprise-networks/bulk?organizationId=${ORG}`,
    );
  });
});
