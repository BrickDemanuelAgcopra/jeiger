/**
 * §38's support console "verification … status" panel (P70 · `VER-1`).
 *
 * TASK-025 shipped the panel with `selfie: null` and `governmentId: null`
 * named and waiting; P70 fills them from `VERIFICATION_BADGES` — whether the
 * account holds each badge now — without reading `profile`'s table.
 */

import { describe, expect, it, vi } from 'vitest';

import { IdentitySupportContributor } from '../../../src/modules/identity/admin/identity-support.contributor.js';

const USER = '11111111-2222-4333-8444-555555555555';

describe('the support console verification panel', () => {
  it('reports the identifier verifications and whether each verification badge is held', async () => {
    const panels = new Map<string, (userId: string) => Promise<unknown>>();
    const registry = {
      register: (panel: { section: string; load: (userId: string) => Promise<unknown> }) =>
        panels.set(panel.section, panel.load),
    };
    const users = {
      findById: async () => ({ id: USER }),
      summarise: async () => ({ emailVerified: true, phoneVerified: false }),
    };
    const holds = vi.fn(async (_userId: string, badge: string) => badge === 'photo_verified');

    new IdentitySupportContributor(
      registry as never,
      users as never,
      {} as never,
      {} as never,
      {} as never,
      { holds } as never,
    ).onModuleInit();

    await expect(panels.get('verification')?.(USER)).resolves.toEqual({
      emailVerified: true,
      phoneVerified: false,
      selfie: { verified: true },
      governmentId: { verified: false },
    });
    expect(holds).toHaveBeenCalledWith(USER, 'id_verified');
  });
});
