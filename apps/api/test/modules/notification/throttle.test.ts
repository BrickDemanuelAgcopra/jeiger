import { describe, expect, it } from 'vitest';

import {
  frequencyCapKey,
  ThrottleGate,
  throttleKey,
} from '../../../src/modules/notification/pipeline/throttle.js';
import { windowStart } from '../../../src/modules/notification/pipeline/delay-policy.js';
import { FakeCounter } from './support/fakes.js';

const NOW = Date.UTC(2026, 8, 7, 10, 20, 0);

describe('ThrottleGate.allowTemplate', () => {
  it('lets everything through when the template states no throttle', async () => {
    const redis = new FakeCounter();
    const gate = new ThrottleGate(redis);

    const decision = await gate.allowTemplate(null, { templateKey: 't', channel: 'email' }, NOW);

    expect(decision.allowed).toBe(true);
    // Not a Redis round-trip either: the common case must not cost one.
    expect(redis.counts.size).toBe(0);
  });

  it('allows exactly the limit and then refuses', async () => {
    const gate = new ThrottleGate(new FakeCounter());
    const rule = { maxPerWindow: 2, windowMinutes: 60 };
    const parts = { templateKey: 't', channel: 'email' };

    expect((await gate.allowTemplate(rule, parts, NOW)).allowed).toBe(true);
    expect((await gate.allowTemplate(rule, parts, NOW)).allowed).toBe(true);
    expect((await gate.allowTemplate(rule, parts, NOW)).allowed).toBe(false);
  });

  it('counts per template and per channel, not globally', async () => {
    const gate = new ThrottleGate(new FakeCounter());
    const rule = { maxPerWindow: 1, windowMinutes: 60 };

    expect(
      (await gate.allowTemplate(rule, { templateKey: 'a', channel: 'email' }, NOW)).allowed,
    ).toBe(true);
    expect(
      (await gate.allowTemplate(rule, { templateKey: 'b', channel: 'email' }, NOW)).allowed,
    ).toBe(true);
    expect(
      (await gate.allowTemplate(rule, { templateKey: 'a', channel: 'sms' }, NOW)).allowed,
    ).toBe(true);
    expect(
      (await gate.allowTemplate(rule, { templateKey: 'a', channel: 'email' }, NOW)).allowed,
    ).toBe(false);
  });

  it('resets at the window boundary', async () => {
    const gate = new ThrottleGate(new FakeCounter());
    const rule = { maxPerWindow: 1, windowMinutes: 60 };
    const parts = { templateKey: 't', channel: 'email' };

    expect((await gate.allowTemplate(rule, parts, NOW)).allowed).toBe(true);
    expect((await gate.allowTemplate(rule, parts, NOW)).allowed).toBe(false);
    // The next window is a different key, so the counter starts again.
    expect((await gate.allowTemplate(rule, parts, NOW + 3_600_000)).allowed).toBe(true);
  });

  it('sets the TTL once, on the first increment of a window', async () => {
    const redis = new FakeCounter();
    const gate = new ThrottleGate(redis);
    const rule = { maxPerWindow: 5, windowMinutes: 10 };
    const parts = { templateKey: 't', channel: 'email' };
    const key = throttleKey('t', 'email', windowStart(NOW, 10));

    await gate.allowTemplate(rule, parts, NOW);
    // One window plus a minute of slack, so a key set a millisecond before the
    // boundary cannot expire while its window is still open.
    expect(redis.ttls.get(key)).toBe(10 * 60 + 60);

    redis.ttls.delete(key);
    await gate.allowTemplate(rule, parts, NOW);
    // Not refreshed: a long burst must not turn a fixed window into a rolling
    // one that never resets.
    expect(redis.ttls.has(key)).toBe(false);
  });

  it('lets the message through when Redis is down', async () => {
    // The opposite of the flags module, and deliberately: failing a throttle
    // closed would let a Redis blip stop every verification email in the system.
    const redis = new FakeCounter();
    redis.failing = true;
    const gate = new ThrottleGate(redis);

    const decision = await gate.allowTemplate(
      { maxPerWindow: 1, windowMinutes: 60 },
      { templateKey: 't', channel: 'email' },
      NOW,
    );
    expect(decision).toEqual({ allowed: true });
  });
});

describe('ThrottleGate.allowRecipient', () => {
  const parts = { templateKey: 't', channel: 'push', recipientKey: 'u1' };

  it('is uncapped when the template states no cap', async () => {
    const gate = new ThrottleGate(new FakeCounter());
    expect((await gate.allowRecipient(null, parts, NOW)).allowed).toBe(true);
  });

  it('caps one recipient without affecting another', async () => {
    // The reason both counters exist: a throttle of 1 000/hour still lets one
    // unlucky user receive a thousand of them.
    const gate = new ThrottleGate(new FakeCounter());
    const cap = { max: 1, windowMinutes: 1_440 };

    expect((await gate.allowRecipient(cap, parts, NOW)).allowed).toBe(true);
    expect((await gate.allowRecipient(cap, parts, NOW)).allowed).toBe(false);
    expect((await gate.allowRecipient(cap, { ...parts, recipientKey: 'u2' }, NOW)).allowed).toBe(
      true,
    );
  });

  it('reports the count so a caller can log how far over the cap it is', async () => {
    const gate = new ThrottleGate(new FakeCounter());
    const cap = { max: 1, windowMinutes: 60 };
    await gate.allowRecipient(cap, parts, NOW);
    expect((await gate.allowRecipient(cap, parts, NOW)).count).toBe(2);
  });
});

describe('key shapes', () => {
  it('versions the prefixes, so an entry-format change can be rolled forward', () => {
    expect(throttleKey('t', 'email', 0)).toMatch(/^notif:throttle:v1:/u);
    expect(frequencyCapKey('t', 'email', 'u1', 0)).toMatch(/^notif:cap:v1:/u);
  });

  it('keeps the two namespaces apart, so a cap cannot consume a throttle', () => {
    expect(throttleKey('t', 'email', 0)).not.toBe(frequencyCapKey('t', 'email', 'u1', 0));
  });
});
