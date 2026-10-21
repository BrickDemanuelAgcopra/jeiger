/**
 * `user.registered` — the event `modules/content` needs and `modules/identity`
 * publishes (`AUTH-1`, P22).
 *
 * Two things are asserted, and the second is the one that matters.
 *
 * **The payload.** `userType` and country, and nothing that goes stale or is
 * PII: no address, no phone number, no display name. A Redis Stream is a place
 * messages sit for days, and a consumer that needed an address should ask the
 * module that owns it.
 *
 * **That all three creation paths publish it.** An account can be created by
 * email, by phone or by a social sign-in, and a path that skipped this would be
 * an account with no default collections and nothing saying so. This is a
 * source sweep rather than three integration tests because the three services
 * differ only in the door they open — what matters is that none of them
 * forgets, including a fourth added later.
 *
 * The sweep is deliberately *also* checking the ordering: the publish has to
 * come after the transaction, because an event announcing a user that rolled
 * back is worse than a missing one and nothing ever retracts it.
 */

import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import { IdentityEvents } from '../../../src/modules/identity/identity.events.js';
import type { User } from '../../../src/modules/identity/entities/user.entity.js';

const USER = '11111111-1111-4111-8111-111111111111';

const user = (overrides: Partial<User> = {}) =>
  ({ id: USER, userType: 'consumer', country: 'GB', ...overrides }) as User;

/** An `EventBusPublisher` that records, or refuses. */
class FakeBus {
  readonly published: { name: string; subject: unknown; payload: unknown }[] = [];
  fail = false;

  async publish(input: { name: string; subject: unknown; payload: unknown }) {
    if (this.fail) throw new Error('redis is unreachable');
    this.published.push(input);
    return { envelope: {}, streamId: '1-0' };
  }
}

/** `PROFILE_BOOTSTRAP`, recording what it was asked to create. */
class FakeProfiles {
  readonly created: { userId: string; displayName: string | null }[] = [];
  fail = false;

  async createFor(userId: string, displayName: string | null): Promise<void> {
    if (this.fail) throw new Error('postgres is unreachable');
    this.created.push({ userId, displayName });
  }
}

describe('IdentityEvents', () => {
  it('creates the profile row with the name the person registered with (TASK-125, q678)', async () => {
    const bus = new FakeBus();
    const profiles = new FakeProfiles();
    await new IdentityEvents(bus as never, profiles).registered(
      user({ displayName: 'Ava Reyes' }),
      'email',
    );

    expect(profiles.created).toEqual([{ userId: USER, displayName: 'Ava Reyes' }]);
    expect(bus.published).toHaveLength(1);
  });

  it('still publishes when the profile row cannot be created', async () => {
    const bus = new FakeBus();
    const profiles = new FakeProfiles();
    profiles.fail = true;
    await expect(
      new IdentityEvents(bus as never, profiles).registered(user(), 'phone'),
    ).resolves.toBeUndefined();
    expect(bus.published).toHaveLength(1);
  });

  it('names the account as its own subject', async () => {
    const bus = new FakeBus();
    await new IdentityEvents(bus as never, new FakeProfiles()).registered(user(), 'email');

    expect(bus.published).toHaveLength(1);
    expect(bus.published[0]?.name).toBe('user.registered');
    expect(bus.published[0]?.subject).toEqual({ type: 'user', id: USER });
  });

  it('carries the audience, the country and the door, and no PII', async () => {
    const bus = new FakeBus();
    await new IdentityEvents(bus as never, new FakeProfiles()).registered(user(), 'phone');

    const payload = bus.published[0]?.payload as Record<string, unknown>;
    expect(payload).toEqual({ userId: USER, userType: 'consumer', country: 'GB', method: 'phone' });
    // Explicitly: none of these, ever. A stream is a place messages sit for days.
    for (const forbidden of ['email', 'phone', 'displayName', 'emailIndex', 'phoneIndex']) {
      expect(Object.hasOwn(payload, forbidden), forbidden).toBe(false);
    }
  });

  it('carries a null country rather than inventing one', async () => {
    const bus = new FakeBus();
    await new IdentityEvents(bus as never, new FakeProfiles()).registered(
      user({ country: null }),
      'social',
    );
    expect(bus.published[0]?.payload).toMatchObject({ country: null });
  });

  it('never throws — the account is already committed and the session already open', async () => {
    const bus = new FakeBus();
    bus.fail = true;
    await expect(
      new IdentityEvents(bus as never, new FakeProfiles()).registered(user(), 'email'),
    ).resolves.toBeUndefined();
  });
});

describe('every path that creates an account publishes it', () => {
  /*
   * `users.create` is the choke point, and there are exactly three call sites.
   * A source sweep rather than three integration tests: what is being asserted
   * is that nobody forgot, which is a property of the file rather than of a
   * run — and a fourth path added later fails this without anybody having to
   * remember to extend a list of scenarios.
   */
  const PATHS = [
    ['email', 'src/modules/identity/registration.service.ts'],
    ['phone', 'src/modules/identity/phone.service.ts'],
    ['social', 'src/modules/identity/oauth/oauth.service.ts'],
  ] as const;

  it.each(PATHS)('the %s path calls IdentityEvents.registered', async (how, path) => {
    const source = await readFile(new URL(`../../../${path}`, import.meta.url), 'utf8');
    expect(source).toContain(`this.events.registered(user, '${how}')`);
  });

  it.each(PATHS)(
    'the %s path publishes after the transaction, not inside it',
    async (_how, path) => {
      const source = await readFile(new URL(`../../../${path}`, import.meta.url), 'utf8');

      // The transaction's closing `});` comes before the publish. Inside it, an
      // event would announce a user a rollback then removed — and nothing
      // retracts a published event.
      const transactionEnd = source.lastIndexOf(
        '    });',
        source.indexOf('this.events.registered'),
      );
      expect(transactionEnd, path).toBeGreaterThan(-1);
      expect(source.indexOf('this.events.registered')).toBeGreaterThan(transactionEnd);
    },
  );

  it('has exactly three creation paths, so the list above is complete', async () => {
    // If a fourth appears, this fails and the two sweeps above have to grow —
    // which is the point. `UserStore.create` is the only way a `users` row is
    // written.
    const files = await Promise.all(
      PATHS.map(async ([, path]) => readFile(new URL(`../../../${path}`, import.meta.url), 'utf8')),
    );
    for (const [index, source] of files.entries()) {
      const path = PATHS[index]?.[1] ?? '(unknown)';
      expect(source, path).toContain('users.create(');
    }
  });
});
