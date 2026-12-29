/**
 * Receptionist call minutes as a plan quota (TASK-334 · `AIP-1`, `PLAN-2`).
 *
 * The count itself is `QuotaService`'s, tested there. Here: what each answer
 * of `can('receptionist.minutes')` means for a business's phone.
 */

import { allow, deny, receptionistMinutesOf } from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import { ReceptionistAccess } from '../../../../src/modules/ai/receptionist/receptionist-access.service.js';
import { turnJson } from './support/receptionist-fakes.js';
import { CALLER, receptionistHarness as setup, types } from './support/receptionist-harness.js';

const FACTS = {
  businessId: '11111111-1111-4111-8111-111111111111',
  name: 'Luigi’s',
  published: true,
  ownerUserId: '22222222-2222-4222-8222-222222222222',
  categoryIds: [],
  coordinates: null,
  country: 'US',
  timezone: null,
};
const RESETS = '2027-01-01T00:00:00.000Z';

function access(can: (options: { consume?: boolean }) => unknown) {
  const resolver = {
    can: vi.fn(async (_c: unknown, _k: string, o: { consume?: boolean }) => can(o)),
  };
  const service = new ReceptionistAccess(
    { describe: async () => new Map() } as never,
    resolver as never,
    { rolesOf: async () => [] } as never,
  );
  return { service, resolver };
}

describe('minutes a call spends', () => {
  it('is every started minute, and none for no time at all', () => {
    expect([0, 1, 59, 60, 61, 600].map((s) => receptionistMinutesOf(s))).toEqual([
      0, 1, 1, 1, 2, 10,
    ]);
    expect(receptionistMinutesOf(null)).toBe(0);
    expect(receptionistMinutesOf(-5)).toBe(0);
    expect(receptionistMinutesOf(Number.NaN)).toBe(0);
    // A provider reporting a day-long call does not empty a month.
    expect(receptionistMinutesOf(86_400)).toBe(240);
  });
});

describe('reading the minutes', () => {
  it('is a count when the plan sets a limit with some left', async () => {
    const { service, resolver } = access(() =>
      allow({ limit: 100, remaining: 40, resetsAt: RESETS }),
    );
    expect(await service.minutes(FACTS)).toEqual({
      metered: true,
      limit: 100,
      remaining: 40,
      resetsAt: RESETS,
      over: false,
    });
    // A read never spends.
    expect(resolver.can).toHaveBeenCalledWith(expect.anything(), 'receptionist.minutes', {
      consume: false,
    });
  });

  it('is over when the limit is reached, with the day it resets', async () => {
    const { service } = access(() => deny('quota', { resetsAt: RESETS }));
    expect(await service.minutes(FACTS)).toEqual({
      metered: true,
      limit: null,
      remaining: 0,
      resetsAt: RESETS,
      over: true,
    });
  });

  it('is not metered when the plan has no cell, an unlimited one, or no owner', async () => {
    const unmetered = { metered: false, limit: null, remaining: null, resetsAt: null, over: false };
    expect(await access(() => deny('plan')).service.minutes(FACTS)).toEqual(unmetered);
    expect(
      await access(() => allow({ limit: null, remaining: null, resetsAt: null })).service.minutes(
        FACTS,
      ),
    ).toEqual(unmetered);
    expect(await access(() => allow()).service.minutes({ ...FACTS, ownerUserId: null })).toEqual(
      unmetered,
    );
    expect(await access(() => allow()).service.minutes(undefined)).toEqual(unmetered);
  });

  it('does not stop the phone when the count cannot be read', async () => {
    // The resolver's own fail-closed answer for an unreadable counter: `quota`, no reset.
    expect((await access(() => deny('quota')).service.minutes(FACTS)).over).toBe(false);
    const thrown = access(() => {
      throw new Error('redis is down');
    });
    expect((await thrown.service.minutes(FACTS)).over).toBe(false);
  });
});

describe('spending a finished call', () => {
  it('counts one unit per started minute', async () => {
    const { service, resolver } = access(() =>
      allow({ limit: 100, remaining: 10, resetsAt: RESETS }),
    );
    expect(await service.spendMinutes(FACTS, 125)).toBe(3);
    expect(resolver.can).toHaveBeenCalledTimes(3);
    expect(resolver.can).toHaveBeenLastCalledWith(expect.anything(), 'receptionist.minutes', {
      consume: true,
    });
  });

  it('stops at the limit: the call was answered, the rest is not owed', async () => {
    let left = 2;
    const { service } = access(() => {
      if (left === 0) return deny('quota', { resetsAt: RESETS });
      left -= 1;
      return allow({ limit: 100, remaining: left, resetsAt: RESETS });
    });
    expect(await service.spendMinutes(FACTS, 600)).toBe(2);
  });

  it('counts nothing with no cell, no time, or a counter that throws', async () => {
    const none = access(() => deny('plan'));
    expect(await none.service.spendMinutes(FACTS, 300)).toBe(0);
    expect(none.resolver.can).toHaveBeenCalledTimes(1);

    const unlimited = access(() => allow({ limit: null, remaining: null, resetsAt: null }));
    expect(await unlimited.service.spendMinutes(FACTS, 300)).toBe(0);

    const idle = access(() => allow({ limit: 5, remaining: 5, resetsAt: RESETS }));
    expect(await idle.service.spendMinutes(FACTS, 0)).toBe(0);
    expect(idle.resolver.can).not.toHaveBeenCalled();

    const broken = access(() => {
      throw new Error('redis is down');
    });
    expect(await broken.service.spendMinutes(FACTS, 300)).toBe(0);
  });
});

describe('a call, with minutes metered', () => {
  it('is not answered when the period’s minutes are used up, and no model is asked', async () => {
    const h = setup();
    h.access.minutes.mockResolvedValue({
      metered: true,
      limit: null,
      remaining: 0,
      resetsAt: RESETS,
      over: true,
    } as never);
    expect(types(await h.ring())).toEqual(['say', 'hangup']);
    expect(h.store.calls[0]).toMatchObject({
      status: 'completed',
      outcome: 'refused',
      state: null,
    });
    expect(h.provider.callCount).toBe(0);
  });

  it('spends a worked call’s length once, however often its end is delivered', async () => {
    const h = setup({
      script: [turnJson({ reply: 'Yes — a free lot behind the building.', action: 'answer' })],
    });
    const greeting = await h.ring(CALLER, 'CA-min');
    await h.say(greeting.callId as string, 'Is there any parking nearby?');
    await h.end('CA-min');
    await h.end('CA-min');
    expect(h.access.spendMinutes).toHaveBeenCalledTimes(1);
    expect(h.access.spendMinutes).toHaveBeenCalledWith(expect.anything(), 95);
  });

  it('spends nothing for a call the receptionist never worked', async () => {
    const h = setup();
    await h.ring(CALLER, 'CA-idle');
    await h.end('CA-idle');
    expect(h.access.spendMinutes).not.toHaveBeenCalled();
  });
});
