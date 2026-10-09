/**
 * Steps 2–8 of the pipeline, end to end for one trigger, with every store faked.
 *
 * The assertions worth reading are the refusals: each one has to produce a
 * `notification_log` line naming the reason and *no* channel job, because "why
 * did this user not get the email?" is the question the whole log exists to
 * answer.
 */

import { describe, expect, it } from 'vitest';

import type { EnvService } from '../../../src/env/env.service.js';
import { NotificationMetrics } from '../../../src/modules/notification/notification-metrics.js';
import type { ChannelJob } from '../../../src/modules/notification/notification.types.js';
import {
  channelsFor,
  deliveryIdempotency,
  DispatchProcessor,
} from '../../../src/modules/notification/processors/dispatch.processor.js';
import { clearTemplateCache } from '../../../src/modules/notification/pipeline/renderer.js';
import {
  FakeLog,
  FakeMeter,
  FakeQueues,
  FakeTemplateStore,
  resolvedTemplate,
} from './support/fakes.js';

const CONFIG: Record<string, string> = {
  'site.name': 'JEIGER',
  'notification.deep_link_scheme': 'jeiger',
  'notification.web_base_url': 'https://jeiger.com',
};

interface Harness {
  processor: DispatchProcessor;
  queues: FakeQueues;
  log: FakeLog;
  templates: FakeTemplateStore;
  meter: FakeMeter;
  preferences: { opted: Set<string> };
  suppression: { addresses: Set<string> };
  /** P34's device directory: `targetsFor` answers from this map. */
  devices: Map<string, readonly { token: string; platform: 'ios' | 'android' }[]>;
  disabled: { token: string; reason: string }[];
}

function harness(): Harness {
  clearTemplateCache();
  const queues = new FakeQueues();
  const log = new FakeLog();
  const templates = new FakeTemplateStore();
  const meter = new FakeMeter();
  const preferences = { opted: new Set<string>() };
  const suppression = { addresses: new Set<string>() };
  const devices = new Map<string, readonly { token: string; platform: 'ios' | 'android' }[]>();
  const disabled: { token: string; reason: string }[] = [];

  const processor = new DispatchProcessor(
    queues as never,
    templates as never,
    {
      allows: async (userId: string, category: string, channel: string) =>
        preferences.opted.has(`${userId}:${category}:${channel}`) ? 'opted_out' : 'allowed',
    } as never,
    {
      isSuppressed: async (_channel: string, address: string) => suppression.addresses.has(address),
    } as never,
    log as never,
    new NotificationMetrics(meter as never),
    { get: async (key: string) => CONFIG[key] } as never,
    { get: () => 'unsubscribe-secret' } as unknown as EnvService,
    {
      targetsFor: async (userId: string) => devices.get(userId) ?? [],
      disable: async (token: string, reason: string) => {
        disabled.push({ token, reason });
      },
    } as never,
  );

  return {
    processor,
    queues,
    log,
    templates,
    meter,
    preferences,
    suppression,
    devices,
    disabled,
  };
}

function job(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      notificationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
      trigger: {
        templateKey: 'account.registration',
        recipients: [{ userId: 'u1', email: 'ada@example.org', displayName: 'Ada' }],
        variables: { displayName: 'Ada' },
        ...overrides,
      },
    },
    attemptsMade: 0,
    opts: { attempts: 5 },
    name: 'dispatch',
    id: '1',
  } as never;
}

/** `handle` is protected; the processor's public entry point is `process`. */
async function run(harnessed: Harness, jobData: unknown): Promise<{ enqueued: number }> {
  return (await harnessed.processor.process(jobData as never)) as { enqueued: number };
}

describe('DispatchProcessor', () => {
  it('renders and enqueues one channel job per catalogued channel', async () => {
    const h = harness();
    h.templates.put(resolvedTemplate({ channel: 'email' }));
    h.templates.put(
      resolvedTemplate({ channel: 'inbox', subject: 'Welcome', body: 'Hi {{displayName}}' }),
    );

    const result = await run(h, job());

    expect(result.enqueued).toBe(2);
    expect(h.queues.added.map((entry) => entry.queue).toSorted()).toEqual([
      'notification-email',
      'notification-inbox',
    ]);
    const email = h.queues.added.find((entry) => entry.queue === 'notification-email')?.data as
      ChannelJob | undefined;
    expect(email?.subject).toBe('Hello Ada');
    expect(email?.body).toBe('Welcome, Ada.');
  });

  it('enqueues fully rendered text, so an edit cannot change a promised message', async () => {
    const h = harness();
    h.templates.put(resolvedTemplate({ channel: 'email' }));
    await run(h, job());

    const data = h.queues.added[0]?.data as ChannelJob | undefined;
    expect(data?.body).not.toContain('{{');
    expect(data?.templateVersion).toBe(1);
    expect(data?.locale).toBe('en');
  });

  it('narrows to the channels the caller asked for', async () => {
    const h = harness();
    h.templates.put(resolvedTemplate({ channel: 'email' }));
    h.templates.put(resolvedTemplate({ channel: 'inbox' }));

    const result = await run(h, job({ channels: ['inbox'] }));

    expect(result.enqueued).toBe(1);
    expect(h.queues.added[0]?.queue).toBe('notification-inbox');
  });

  it('logs `no_template` and enqueues nothing when the copy has not been written', async () => {
    const h = harness();
    const result = await run(h, job());

    expect(result.enqueued).toBe(0);
    expect(h.queues.added).toHaveLength(0);
    expect(h.log.outcomes()).toEqual(['no_template', 'no_template']);
  });

  it('logs `out_of_audience` when the template is gated to another country', async () => {
    const h = harness();
    h.templates.put(resolvedTemplate({ channel: 'email', audienceRule: { countries: ['CA'] } }));
    h.templates.put(resolvedTemplate({ channel: 'inbox', audienceRule: { countries: ['CA'] } }));

    const result = await run(h, job());

    expect(result.enqueued).toBe(0);
    expect(new Set(h.log.outcomes())).toEqual(new Set(['out_of_audience']));
  });

  it('logs `no_address` for a channel the recipient has no destination for', async () => {
    const h = harness();
    // `account.otp` is the catalogue entry that has an SMS row; the recipient
    // has no phone number.
    h.templates.put(resolvedTemplate({ key: 'account.otp', channel: 'sms', subject: '' }));

    const result = await run(
      h,
      job({
        templateKey: 'account.otp',
        recipients: [{ userId: 'u1', email: 'a@b.c' }],
        channels: ['sms'],
        variables: { code: '123456', expiresInMinutes: 5 },
      }),
    );

    expect(result.enqueued).toBe(0);
    expect(h.log.only().outcome).toBe('no_address');
  });

  it('logs `opted_out` when the user muted the family', async () => {
    const h = harness();
    h.templates.put(resolvedTemplate({ channel: 'email' }));
    h.preferences.opted.add('u1:account:email');

    const result = await run(h, job({ channels: ['email'] }));

    expect(result.enqueued).toBe(0);
    expect(h.log.only().outcome).toBe('opted_out');
  });

  it('skips the preference check for a recipient with no account', async () => {
    // There is no user to have a preference; only suppression applies.
    const h = harness();
    h.templates.put(resolvedTemplate({ channel: 'email' }));

    const result = await run(
      h,
      job({
        recipients: [{ email: 'guest@example.org', displayName: 'Guest' }],
        channels: ['email'],
      }),
    );

    expect(result.enqueued).toBe(1);
  });

  it('logs `suppressed`, and suppression beats everything else', async () => {
    const h = harness();
    h.templates.put(resolvedTemplate({ channel: 'email' }));
    h.suppression.addresses.add('ada@example.org');

    const result = await run(h, job({ channels: ['email'] }));

    expect(result.enqueued).toBe(0);
    expect(h.log.only().outcome).toBe('suppressed');
  });

  it('logs `failed` for one recipient and still sends to the others', async () => {
    // Throwing would retry the whole trigger and re-send everyone who succeeded.
    const h = harness();
    h.templates.put(resolvedTemplate({ channel: 'email', body: 'Hi {{missing}}' }));

    const result = await run(
      h,
      job({
        recipients: [
          { userId: 'u1', email: 'a@example.org' },
          { userId: 'u2', email: 'b@example.org' },
        ],
        channels: ['email'],
        variables: {},
      }),
    );

    expect(result.enqueued).toBe(0);
    expect(h.log.outcomes()).toEqual(['failed', 'failed']);
    expect(h.log.entries[0]?.error).toMatch(/missing/u);
  });

  it('builds both deep-link surfaces from one stored path', async () => {
    const h = harness();
    h.templates.put(
      resolvedTemplate({
        channel: 'email',
        deepLinkTpl: '/events/{{eventId}}',
        body: '{{deepLink}} {{deepLinkApp}}',
      }),
    );

    await run(h, job({ variables: { displayName: 'Ada', eventId: '42' }, channels: ['email'] }));

    const data = h.queues.added[0]?.data as ChannelJob | undefined;
    expect(data?.linkWeb).toBe('https://jeiger.com/events/42');
    expect(data?.linkApp).toBe('jeiger://events/42');
    expect(data?.body).toContain('https://jeiger.com/events/42');
  });

  it('logs `failed` when a variable turns a safe path into a traversal', async () => {
    const h = harness();
    h.templates.put(resolvedTemplate({ channel: 'email', deepLinkTpl: '/events/{{eventId}}' }));

    const result = await run(
      h,
      job({ variables: { displayName: 'Ada', eventId: '../../admin' }, channels: ['email'] }),
    );

    expect(result.enqueued).toBe(0);
    expect(h.log.only().outcome).toBe('failed');
  });

  it('gives a non-transactional template an unsubscribe link and a transactional one none', async () => {
    const h = harness();
    h.templates.put(
      resolvedTemplate({
        key: 'dating.profile_activity',
        channel: 'email',
        body: '[{{unsubscribeUrl}}]',
      }),
    );
    await run(
      h,
      job({ templateKey: 'dating.profile_activity', channels: ['email'], variables: {} }),
    );
    const marketing = h.queues.added[0]?.data as ChannelJob | undefined;
    expect(marketing?.body).toContain('https://jeiger.com/notifications/unsubscribe?token=');

    const transactional = harness();
    transactional.templates.put(
      resolvedTemplate({
        key: 'account.registration',
        channel: 'email',
        body: '[{{unsubscribeUrl}}]',
      }),
    );
    await run(transactional, job({ channels: ['email'] }));
    // "Unsubscribe from your own verification email" is a link that, followed,
    // breaks the account.
    const verification = transactional.queues.added[0]?.data as ChannelJob | undefined;
    expect(verification?.body).toBe('[]');
  });

  it('extends the trigger’s idempotency key per channel and recipient', async () => {
    const h = harness();
    h.templates.put(resolvedTemplate({ channel: 'email' }));
    h.templates.put(resolvedTemplate({ channel: 'inbox' }));

    await run(h, job({ idempotencyKey: 'registered:u1' }));

    expect(h.queues.added.map((entry) => entry.options.idempotencyKey).toSorted()).toEqual([
      'notif:registered:u1:email:u1',
      'notif:registered:u1:inbox:u1',
    ]);
  });

  it('delays a scheduled template and coalesces a batched one', async () => {
    const h = harness();
    h.templates.put(
      resolvedTemplate({ channel: 'email', delayPolicy: { kind: 'scheduled', delayMinutes: 60 } }),
    );
    await run(h, job({ channels: ['email'] }));
    expect(h.queues.added[0]?.options.delay).toBe(3_600_000);

    const batched = harness();
    batched.templates.put(
      resolvedTemplate({ channel: 'email', delayPolicy: { kind: 'batched', windowMinutes: 60 } }),
    );
    await run(batched, job({ channels: ['email'] }));
    // The batch window's own id, which is what makes a second trigger inside the
    // window a no-op rather than a second message.
    expect(batched.queues.added[0]?.options.idempotencyKey).toMatch(
      /^notif:account\.registration:email:u1:\d+$/u,
    );
  });

  it('records a metric for every refusal, attributed to no provider', async () => {
    const h = harness();
    await run(h, job({ channels: ['email'] }));
    expect(
      h.meter.added.find((entry) => entry.name.endsWith('deliveries'))?.attributes,
    ).toMatchObject({ outcome: 'no_template', provider: 'none' });
  });

  it('dead-letters immediately for a key that left the catalogue', async () => {
    const h = harness();
    await expect(run(h, job({ templateKey: 'account.nope' }))).rejects.toThrow(/not a catalogued/u);
    // `UnrecoverableError`, so the job does not retry four more times for an
    // answer that cannot change.
    expect(h.queues.deadLettered).toHaveLength(1);
  });
});

/** A push template for `reviews_content.reply`, whose catalogue entry names push. */
const pushTemplate = () =>
  resolvedTemplate({
    key: 'reviews_content.reply',
    channel: 'push',
    subject: 'A reply',
    body: '{{entityName}} replied.',
  });

describe('DispatchProcessor — the push channel’s devices (NOT-1, P34)', () => {
  /** A trigger for a template whose catalogue entry names `push`. */
  const pushJob = (recipients: unknown[]) =>
    job({
      templateKey: 'reviews_content.reply',
      recipients,
      variables: { entityName: 'Nori Ramen', reviewUrl: '/reviews/1' },
    });

  it('resolves the recipient’s devices, so no trigger site knows the table exists', async () => {
    const h = harness();
    h.templates.put(pushTemplate());
    h.devices.set('u1', [
      { token: 'ios-1', platform: 'ios' },
      { token: 'android-1', platform: 'android' },
    ]);

    const result = await run(h, pushJob([{ userId: 'u1', displayName: 'Ada' }]));

    expect(result.enqueued).toBe(1);
    const data = h.queues.added[0]?.data as ChannelJob | undefined;
    expect(data?.recipient.pushTargets).toEqual([
      { token: 'ios-1', platform: 'ios' },
      { token: 'android-1', platform: 'android' },
    ]);
  });

  it('logs `no_address` for an account with no device, and enqueues nothing', async () => {
    const h = harness();
    h.templates.put(pushTemplate());

    const result = await run(h, pushJob([{ userId: 'no-phone', displayName: 'Ada' }]));

    expect(result.enqueued).toBe(0);
    // The catalogue also names `inbox` for this template, and no inbox copy is
    // registered — so the assertion is on the push line specifically.
    expect(h.log.entries.find((entry) => entry.channel === 'push')).toMatchObject({
      outcome: 'no_address',
      provider: 'none',
    });
  });

  it('does not look for devices for a recipient who has no account', async () => {
    // A CS-5 invitee is an email address. Asking about a `userId` that is not
    // there would be a lookup on `undefined`.
    const h = harness();
    h.templates.put(pushTemplate());

    const result = await run(h, pushJob([{ email: 'invited@example.org' }]));

    expect(result.enqueued).toBe(0);
    expect(h.log.entries.find((entry) => entry.channel === 'push')).toMatchObject({
      outcome: 'no_address',
    });
  });

  it('honours targets the caller supplied rather than overwriting them', async () => {
    const h = harness();
    h.templates.put(pushTemplate());
    h.devices.set('u1', [{ token: 'from-the-table', platform: 'ios' }]);

    await run(
      h,
      pushJob([
        {
          userId: 'u1',
          displayName: 'Ada',
          pushTargets: [{ token: 'explicit', platform: 'android' }],
        },
      ]),
    );

    const data = h.queues.added[0]?.data as ChannelJob | undefined;
    expect(data?.recipient.pushTargets).toEqual([{ token: 'explicit', platform: 'android' }]);
  });

  it('keeps device tokens out of every other channel’s job', async () => {
    const h = harness();
    h.templates.put(pushTemplate());
    h.templates.put(resolvedTemplate({ key: 'reviews_content.reply', channel: 'inbox' }));
    h.devices.set('u1', [{ token: 'ios-1', platform: 'ios' }]);

    await run(h, pushJob([{ userId: 'u1', displayName: 'Ada' }]));

    const inbox = h.queues.added.find((entry) => entry.queue === 'notification-inbox')?.data as
      ChannelJob | undefined;
    // A live push token sitting in an inbox job in Redis is exposure for
    // nothing: only the push worker can use one.
    expect(inbox?.recipient.pushTargets).toBeUndefined();
  });
});

describe('channelsFor', () => {
  it('is the catalogue’s list when the caller narrows nothing', () => {
    expect(channelsFor(['email', 'inbox'], undefined)).toEqual(['email', 'inbox']);
  });

  it('intersects, with the catalogue as the ceiling', () => {
    // A caller asking for `sms` on a template with no SMS row gets nothing,
    // rather than a lookup that always misses.
    expect(channelsFor(['email', 'inbox'], ['inbox', 'sms'])).toEqual(['inbox']);
    expect(channelsFor(['email'], ['sms'])).toEqual([]);
  });
});

describe('deliveryIdempotency', () => {
  it('prefers the batch window id — that is what coalescing means', () => {
    expect(deliveryIdempotency('batch-1', 'trigger-1', 'email', 'u1')).toEqual({
      idempotencyKey: 'batch-1',
    });
  });

  it('extends the trigger key by channel and recipient otherwise', () => {
    expect(deliveryIdempotency(undefined, 'trigger-1', 'email', 'u1')).toEqual({
      idempotencyKey: 'notif:trigger-1:email:u1',
    });
  });

  it('gives no key when the trigger supplied none', () => {
    expect(deliveryIdempotency(undefined, undefined, 'email', 'u1')).toEqual({});
  });
});
