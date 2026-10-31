/**
 * `GroupContextGuard` and `NetworkContextGuard` write the organizer who holds
 * the plan (ADR-177, TASK-217), the way the business and organization guards
 * write the owner: one read, never a refusal, `null` for an unknown subject or
 * one with no organizer, and absent when the store cannot answer.
 */

import { describe, expect, it } from 'vitest';

import {
  GroupContextGuard,
  NetworkContextGuard,
} from '../../../src/modules/group/organizer-context.guard.js';

const GROUP = '33333333-2222-4333-8444-555555555555';
const NETWORK = '44444444-2222-4333-8444-555555555555';
const PRIMARY = '11111111-2222-4333-8444-555555555555';
const FOUNDER = '22222222-2222-4333-8444-555555555555';

class FakeOrganizers {
  reads = 0;
  fails = false;
  known = true;
  holder: string | null = PRIMARY;

  async primaryOrganizerOf(): Promise<string | null | undefined> {
    return this.read();
  }

  async founderOf(): Promise<string | null | undefined> {
    return this.read();
  }

  private read(): string | null | undefined {
    this.reads += 1;
    if (this.fails) throw new Error('connection refused');
    return this.known ? this.holder : undefined;
  }
}

function contextOf(request: Record<string, unknown>) {
  return { switchToHttp: () => ({ getRequest: () => request }) } as never;
}

describe('GroupContextGuard', () => {
  it('writes the Primary Organizer as an organizer holder, in one read', async () => {
    const organizers = new FakeOrganizers();
    const request: Record<string, unknown> = { params: { groupId: GROUP } };

    expect(await new GroupContextGuard(organizers).canActivate(contextOf(request))).toBe(true);
    expect(request['planHolder']).toEqual({ userId: PRIMARY, audience: 'organizer' });
    expect(organizers.reads).toBe(1);
  });

  it('writes a null holder for an unknown group, and still allows through', async () => {
    const organizers = new FakeOrganizers();
    organizers.known = false;
    const request: Record<string, unknown> = { params: { groupId: GROUP } };

    expect(await new GroupContextGuard(organizers).canActivate(contextOf(request))).toBe(true);
    expect(request['planHolder']).toEqual({ userId: null, audience: 'organizer' });
  });

  it('writes a null holder for a group with no Primary Organizer', async () => {
    const organizers = new FakeOrganizers();
    organizers.holder = null;
    const request: Record<string, unknown> = { params: { groupId: GROUP } };

    await new GroupContextGuard(organizers).canActivate(contextOf(request));
    expect(request['planHolder']).toEqual({ userId: null, audience: 'organizer' });
  });

  it('leaves the holder absent when the store cannot answer', async () => {
    const organizers = new FakeOrganizers();
    organizers.fails = true;
    const request: Record<string, unknown> = { params: { groupId: GROUP } };

    expect(await new GroupContextGuard(organizers).canActivate(contextOf(request))).toBe(true);
    expect(request['planHolder']).toBeUndefined();
  });

  it('reads nothing on a route without the parameter', async () => {
    const organizers = new FakeOrganizers();
    const request: Record<string, unknown> = { params: {} };

    await new GroupContextGuard(organizers).canActivate(contextOf(request));
    expect(request['planHolder']).toBeUndefined();
    expect(organizers.reads).toBe(0);
  });

  it('reads once when attached twice', async () => {
    const organizers = new FakeOrganizers();
    const request: Record<string, unknown> = { params: { groupId: GROUP } };
    const guard = new GroupContextGuard(organizers);

    await guard.canActivate(contextOf(request));
    await guard.canActivate(contextOf(request));
    expect(organizers.reads).toBe(1);
  });

  it('takes the holder from the store, never from the query or the body', async () => {
    const organizers = new FakeOrganizers();
    const request: Record<string, unknown> = {
      params: { groupId: GROUP },
      query: { planHolder: 'someone-else' },
      body: { planHolder: { userId: 'someone-else', audience: 'organizer' } },
    };

    await new GroupContextGuard(organizers).canActivate(contextOf(request));
    expect(request['planHolder']).toEqual({ userId: PRIMARY, audience: 'organizer' });
  });
});

describe('NetworkContextGuard', () => {
  it('writes the founder as an organizer holder, in one read', async () => {
    const organizers = new FakeOrganizers();
    organizers.holder = FOUNDER;
    const request: Record<string, unknown> = { params: { networkId: NETWORK } };

    expect(await new NetworkContextGuard(organizers).canActivate(contextOf(request))).toBe(true);
    expect(request['planHolder']).toEqual({ userId: FOUNDER, audience: 'organizer' });
    expect(organizers.reads).toBe(1);
  });

  it('writes a null holder once the founder is erased', async () => {
    const organizers = new FakeOrganizers();
    organizers.holder = null;
    const request: Record<string, unknown> = { params: { networkId: NETWORK } };

    await new NetworkContextGuard(organizers).canActivate(contextOf(request));
    expect(request['planHolder']).toEqual({ userId: null, audience: 'organizer' });
  });

  it('leaves the holder absent when the store cannot answer', async () => {
    const organizers = new FakeOrganizers();
    organizers.fails = true;
    const request: Record<string, unknown> = { params: { networkId: NETWORK } };

    await new NetworkContextGuard(organizers).canActivate(contextOf(request));
    expect(request['planHolder']).toBeUndefined();
  });

  it('reads the network parameter, not a group one on the same path', async () => {
    const organizers = new FakeOrganizers();
    const request: Record<string, unknown> = { params: { groupId: GROUP } };

    await new NetworkContextGuard(organizers).canActivate(contextOf(request));
    expect(request['planHolder']).toBeUndefined();
    expect(organizers.reads).toBe(0);
  });
});
