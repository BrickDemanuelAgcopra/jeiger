/**
 * Date Mode (`AUTH-5`) — the toggle, its `AUTH-2` precondition, and the
 * `can()` hook it registers.
 *
 * The acceptance criterion this file exists for: **Date Mode cannot be enabled
 * without a verified phone, and the refusal is a 403 with `reason: 'mode'`.**
 * Both halves are asserted — the domain error from the service, and the status
 * and body `auth-error.mapper.ts` turns it into, because a client branches on
 * the second.
 */

import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { ModeEligibilityRegistry } from '../../../src/modules/entitlement/mode/mode-eligibility.registry.js';
import { toHttpException } from '../../../src/modules/identity/auth-error.mapper.js';
import { ModeUnavailableError } from '../../../src/modules/identity/identity.types.js';
import { DatingModeService } from '../../../src/modules/profile/dating-mode.service.js';
import { MeDatingModeController } from '../../../src/modules/profile/me-dating-mode.controller.js';
import {
  DATE_MODE_GATED_KEYS,
  DatingModeHook,
} from '../../../src/modules/profile/mode/dating-mode.hook.js';
import { FakeConfig } from '../identity/support/fakes.js';

const USER = '11111111-2222-4333-8444-555555555555';

/**
 * The slice of `Repository<Profile>` the service uses, over one optional row.
 *
 * The insert path is a query builder rather than `save`, because the row is
 * created lazily and two concurrent first toggles must not make two profiles.
 * The fake records the values it was handed so the test can assert what was
 * written without a database.
 */
class FakeProfiles {
  row: { userId: string; datingEnabled: boolean; datingChangedAt: Date | null } | undefined;
  readonly writes: { datingEnabled: boolean }[] = [];

  async findOne(): Promise<typeof this.row> {
    return this.row;
  }

  createQueryBuilder() {
    const builder = {
      insert: () => builder,
      into: () => builder,
      values: (row: { userId: string; datingEnabled: boolean; datingChangedAt: Date }) => {
        this.writes.push({ datingEnabled: row.datingEnabled });
        this.row = row;
        return builder;
      },
      orUpdate: () => builder,
      execute: () => Promise.resolve({}),
    };
    return builder;
  }
}

function build(options: { enabled?: boolean; publishFails?: boolean } = {}) {
  const profiles = new FakeProfiles();
  if (options.enabled !== undefined) {
    profiles.row = { userId: USER, datingEnabled: options.enabled, datingChangedAt: new Date() };
  }

  const publish = vi.fn((_event: { name: string; payload?: unknown }) =>
    options.publishFails === true
      ? Promise.reject(new Error('redis is down'))
      : Promise.resolve({ envelope: {}, streamId: '1-0' }),
  );

  const service = new DatingModeService(
    profiles as never,
    new FakeConfig() as never,
    { publish } as never,
  );
  return { service, profiles, publish };
}

const verified = { userId: USER, phoneVerified: true };
const unverified = { userId: USER, phoneVerified: false };

describe('the AUTH-2 precondition', () => {
  it('refuses to enable Date Mode without a verified phone', async () => {
    const { service, profiles } = build();

    await expect(service.set(unverified, true)).rejects.toBeInstanceOf(ModeUnavailableError);
    expect(profiles.writes).toEqual([]);
  });

  it('answers 403 with reason "mode" — the PDD §6 deny reason', async () => {
    // A client that already renders `can()` decisions handles this with no new
    // branch; `blockedReason` says which precondition is missing.
    const refusal = await build()
      .service.set(unverified, true)
      .catch((error: unknown) => error);

    const mapped = toHttpException(refusal);
    expect(mapped).toBeInstanceOf(ForbiddenException);
    expect(mapped?.getStatus()).toBe(403);
    expect(mapped?.getResponse()).toMatchObject({
      reason: 'mode',
      mode: 'dating',
      blockedReason: 'phone_unverified',
    });
  });

  it('never blocks turning it off', async () => {
    // A user whose number stopped being verified must still be able to leave.
    // A toggle that can be entered but not left is not a toggle.
    const { service, profiles } = build({ enabled: true });

    await expect(service.set(unverified, false)).resolves.toMatchObject({ enabled: false });
    expect(profiles.writes).toEqual([{ datingEnabled: false }]);
  });

  it('tells a settings screen why the toggle cannot move, before it is pressed', async () => {
    const { service } = build();

    expect(await service.describe(unverified)).toMatchObject({
      enabled: false,
      canEnable: false,
      blockedReason: 'phone_unverified',
    });
    expect(await service.describe(verified)).toMatchObject({
      canEnable: true,
      blockedReason: null,
    });
  });
});

describe('the toggle', () => {
  it('creates the profile row on the first write, not at registration', async () => {
    // Registration is `identity`'s, and a module writing another module's table
    // is what CLAUDE.md forbids.
    const { service, profiles } = build();
    expect(profiles.row).toBeUndefined();
    expect(await service.isEnabled(USER)).toBe(false);

    await service.set(verified, true);
    expect(profiles.row).toMatchObject({ userId: USER, datingEnabled: true });
  });

  it('is idempotent: setting what is already set writes nothing and announces nothing', async () => {
    const { service, profiles, publish } = build({ enabled: true });

    await expect(service.set(verified, true)).resolves.toMatchObject({ enabled: true });
    expect(profiles.writes).toEqual([]);
    expect(publish).not.toHaveBeenCalled();
  });

  it('announces a real change as user.mode_changed', async () => {
    const { service, publish } = build();
    await service.set(verified, true);

    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[0]?.[0]).toMatchObject({
      name: 'user.mode_changed',
      actor: { type: 'user', id: USER },
      subject: { type: 'user', id: USER },
      payload: { userId: USER, mode: 'dating', enabled: true },
    });
  });

  it('still sets the toggle when the announcement fails', async () => {
    // The write is already committed; refusing the request would leave the user
    // unable to see the change they just made. A missed event costs a stale
    // search document until the next reindex.
    const { service, profiles } = build({ publishFails: true });

    await expect(service.set(verified, true)).resolves.toMatchObject({ enabled: true });
    expect(profiles.writes).toEqual([{ datingEnabled: true }]);
  });

  it('serves the off-effects from config rather than from a constant', async () => {
    const { service } = build();
    expect((await service.describe(verified)).offEffects).toEqual({
      hiddenFromCandidates: true,
      pauseMatchTimers: true,
      chatsReadable: true,
      chatsWritable: false,
    });
  });
});

describe('the can() hook', () => {
  it('gates every dating capability, plus Date Events and RPS challenges', () => {
    // The P11 prompt, read literally. `dating.*` is derived by prefix so a
    // capability P65 or P68 catalogues is gated the day it exists.
    expect(DATE_MODE_GATED_KEYS).toContain('event.create.date');
    expect(DATE_MODE_GATED_KEYS).toContain('rps.challenge');
    expect(DATE_MODE_GATED_KEYS).toContain('dating.superswipe');
    expect(DATE_MODE_GATED_KEYS.filter((key) => key.startsWith('dating.')).length).toBeGreaterThan(
      5,
    );
    // …and nothing beyond it: a plan capability is not a mode capability.
    expect(DATE_MODE_GATED_KEYS).not.toContain('gift.send');
  });

  it('registers itself into the pipeline at boot', () => {
    const registry = new ModeEligibilityRegistry();
    new DatingModeHook(registry, {} as never).onModuleInit();
    expect(registry.modesGating('event.create.date')).toEqual(['dating']);
  });

  it('denies every gated key while the mode is off, and allows them while it is on', async () => {
    const registry = new ModeEligibilityRegistry();
    const { service } = build({ enabled: false });
    new DatingModeHook(registry, service).onModuleInit();

    expect(await registry.eligible('event.create.date', { userId: USER })).toEqual({
      eligible: false,
      mode: 'dating',
    });

    await service.set(verified, true);
    expect(await registry.eligible('event.create.date', { userId: USER })).toEqual({
      eligible: true,
    });
    expect(await registry.eligible('rps.challenge', { userId: USER })).toEqual({ eligible: true });
  });

  it('denies an anonymous caller — a mode is a property of an account', async () => {
    // `can()` answers for logged-out visitors too. Treating "no user" as
    // eligible would make the gate something anyone could pass by not signing in.
    const registry = new ModeEligibilityRegistry();
    const { service } = build({ enabled: true });
    new DatingModeHook(registry, service).onModuleInit();

    expect(await registry.eligible('event.create.date', {})).toMatchObject({ eligible: false });
  });
});

describe('the /me/mode/dating controller', () => {
  const principal = (phoneVerified: boolean) =>
    ({
      id: USER,
      userType: 'consumer',
      status: 'active',
      emailVerified: true,
      phoneVerified,
      sessionId: 's',
      roles: [],
    }) as never;

  it('maps the domain refusal to a 403 rather than leaking a 500', async () => {
    const controller = new MeDatingModeController(build().service);
    await expect(controller.update(principal(false), { enabled: true })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('reads the precondition off the principal, never out of `users`', async () => {
    // The `profile` module must not read identity's tables (CLAUDE.md).
    const controller = new MeDatingModeController(build().service);
    expect(await controller.read(principal(true))).toMatchObject({ canEnable: true });
    expect(await controller.read(principal(false))).toMatchObject({ canEnable: false });
  });
});
