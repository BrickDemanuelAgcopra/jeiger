/**
 * Steps 9–12: throttle, provider, log, retry — for all four channels.
 *
 * The shared behaviour is asserted once through the email processor, because it
 * lives in `ChannelProcessor`; each channel's own test is only about the shape
 * of its message.
 */

import { UnrecoverableError } from 'bullmq';
import { describe, expect, it } from 'vitest';

import type { EnvService } from '../../../src/env/env.service.js';
import {
  InboxService,
  type InboxDelivery,
} from '../../../src/modules/notification/inbox.service.js';
import { NotificationMetrics } from '../../../src/modules/notification/notification-metrics.js';
import type { ChannelJob } from '../../../src/modules/notification/notification.types.js';
import { ThrottleGate } from '../../../src/modules/notification/pipeline/throttle.js';
import {
  EmailProcessor,
  isHtmlBody,
  unsubscribeHeaders,
} from '../../../src/modules/notification/processors/email.processor.js';
import {
  firstLine,
  PushProcessor,
} from '../../../src/modules/notification/processors/push.processor.js';
import { InboxProcessor } from '../../../src/modules/notification/processors/inbox.processor.js';
import { SmsProcessor } from '../../../src/modules/notification/processors/sms.processor.js';
import {
  NoProviderConfiguredError,
  type OutboundEmail,
} from '../../../src/modules/notification/providers/provider.types.js';
import {
  FakeCounter,
  FakeLog,
  FakeMeter,
  FakeQueues,
  FakeTemplateStore,
  resolvedTemplate,
} from './support/fakes.js';

function channelJob(overrides: Partial<ChannelJob> = {}): ChannelJob {
  return {
    notificationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    templateKey: 'account.registration',
    templateVersion: 1,
    category: 'account',
    channel: 'email',
    locale: 'en',
    recipient: { userId: 'u1', email: 'ada@example.org' },
    subject: 'Welcome',
    body: 'Welcome to JEIGER',
    linkWeb: null,
    linkApp: null,
    sender: null,
    ...overrides,
  };
}

function jobOf(data: ChannelJob, attemptsMade = 0): never {
  return { data, attemptsMade, opts: { attempts: 5 }, name: data.channel, id: '1' } as never;
}

const env = {
  get: (key: string) => (key === 'EMAIL_FROM_ADDRESS' ? 'no-reply@jeiger.local' : 'JEIGER'),
} as unknown as EnvService;

interface EmailHarness {
  processor: EmailProcessor;
  log: FakeLog;
  templates: FakeTemplateStore;
  meter: FakeMeter;
  queues: FakeQueues;
  sent: OutboundEmail[];
  failWith: { message?: Error };
}

function emailHarness(): EmailHarness {
  const queues = new FakeQueues();
  const log = new FakeLog();
  const templates = new FakeTemplateStore();
  const meter = new FakeMeter();
  const sent: OutboundEmail[] = [];
  const failWith: { message?: Error } = {};

  const processor = new EmailProcessor(
    queues as never,
    templates as never,
    new ThrottleGate(new FakeCounter()),
    log as never,
    new NotificationMetrics(meter as never),
    {
      send: async (message: OutboundEmail) => {
        if (failWith.message !== undefined) throw failWith.message;
        sent.push(message);
        return { provider: 'smtp', messageId: 'smtp-1' };
      },
    } as never,
    env,
  );

  return { processor, log, templates, meter, queues, sent, failWith };
}

describe('ChannelProcessor (through the email channel)', () => {
  it('delivers, logs `sent` and records the metric', async () => {
    const h = emailHarness();
    const result = await h.processor.process(jobOf(channelJob()));

    expect(result).toMatchObject({ outcome: 'sent', provider: 'smtp' });
    expect(h.sent).toHaveLength(1);
    expect(h.log.only()).toMatchObject({ outcome: 'sent', provider: 'smtp', attempt: 1 });
    expect(h.meter.added[0]?.attributes).toMatchObject({ outcome: 'sent', provider: 'smtp' });
  });

  it('sends nothing and logs `throttled` when the template is over its limit', async () => {
    const h = emailHarness();
    h.templates.put(resolvedTemplate({ throttle: { maxPerWindow: 1, windowMinutes: 60 } }));

    await h.processor.process(jobOf(channelJob()));
    const second = await h.processor.process(jobOf(channelJob()));

    expect(second).toMatchObject({ outcome: 'throttled', provider: 'none' });
    expect(h.sent).toHaveLength(1);
    expect(h.log.outcomes()).toEqual(['sent', 'throttled']);
  });

  it('logs `capped` when one recipient is over the frequency cap', async () => {
    const h = emailHarness();
    h.templates.put(resolvedTemplate({ frequencyCap: { max: 1, windowMinutes: 1_440 } }));

    await h.processor.process(jobOf(channelJob()));
    const second = await h.processor.process(jobOf(channelJob()));
    // Another recipient is unaffected: that is the point of the second counter.
    const other = await h.processor.process(
      jobOf(channelJob({ recipient: { userId: 'u2', email: 'b@example.org' } })),
    );

    expect(second.outcome).toBe('capped');
    expect(other.outcome).toBe('sent');
  });

  it('reads the throttle from the current row, not from the job', async () => {
    // An operator throttling a template that is already queued is exactly what
    // happens when a bad loop is discovered.
    const h = emailHarness();
    await h.processor.process(jobOf(channelJob()));
    h.templates.put(resolvedTemplate({ throttle: { maxPerWindow: 0, windowMinutes: 60 } }));
    expect((await h.processor.process(jobOf(channelJob()))).outcome).toBe('throttled');
  });

  it('still delivers when the template row has since been deleted', async () => {
    // The message was already promised and is already rendered; there are simply
    // no rules left to check.
    const h = emailHarness();
    expect(h.templates.templates.size).toBe(0);
    expect((await h.processor.process(jobOf(channelJob()))).outcome).toBe('sent');
  });

  it('logs `failed` and rethrows so BullMQ retries a provider outage', async () => {
    const h = emailHarness();
    h.failWith.message = new Error('smtp is down');

    await expect(h.processor.process(jobOf(channelJob()))).rejects.toThrow('smtp is down');
    expect(h.log.only()).toMatchObject({ outcome: 'failed', error: 'smtp is down' });
    // Not the final attempt, so nothing is dead-lettered yet.
    expect(h.queues.deadLettered).toHaveLength(0);
  });

  it('dead-letters on the final attempt', async () => {
    const h = emailHarness();
    h.failWith.message = new Error('smtp is down');
    await expect(h.processor.process(jobOf(channelJob(), 4))).rejects.toThrow('smtp is down');
    expect(h.queues.deadLettered).toHaveLength(1);
  });

  it('dead-letters immediately when no provider is configured', async () => {
    // No number of retries configures a provider.
    const h = emailHarness();
    h.failWith.message = new NoProviderConfiguredError('email');

    await expect(h.processor.process(jobOf(channelJob()))).rejects.toThrow(UnrecoverableError);
    expect(h.log.only()).toMatchObject({ outcome: 'failed', provider: 'none' });
    expect(h.queues.deadLettered).toHaveLength(1);
  });

  it('records the attempt number, so a log line says which try this was', async () => {
    const h = emailHarness();
    await h.processor.process(jobOf(channelJob(), 2));
    expect(h.log.only().attempt).toBe(3);
  });
});

describe('EmailProcessor', () => {
  it('sends a plain-text body as text with no HTML part', async () => {
    const h = emailHarness();
    await h.processor.process(jobOf(channelJob({ body: 'Hello' })));
    expect(h.sent[0]).toMatchObject({ text: 'Hello' });
    expect(h.sent[0]).not.toHaveProperty('html');
  });

  it('derives the plain-text alternative from an HTML body', async () => {
    const h = emailHarness();
    await h.processor.process(
      jobOf(channelJob({ body: '<!doctype html><html><body><p>Hello</p></body></html>' })),
    );
    expect(h.sent[0]?.html).toContain('<p>Hello</p>');
    expect(h.sent[0]?.text).toBe('Hello');
  });

  it('uses the template’s sender when it names one, and the default otherwise', async () => {
    const h = emailHarness();
    await h.processor.process(jobOf(channelJob({ sender: 'events@jeiger.app' })));
    await h.processor.process(jobOf(channelJob()));
    expect(h.sent[0]?.fromAddress).toBe('events@jeiger.app');
    expect(h.sent[1]?.fromAddress).toBe('no-reply@jeiger.local');
  });

  it('adds the RFC 8058 header pair when the body carries an unsubscribe link', async () => {
    const h = emailHarness();
    await h.processor.process(
      jobOf(
        channelJob({
          body: 'Bye. https://jeiger.app/notifications/unsubscribe?token=abc.def here',
        }),
      ),
    );
    expect(h.sent[0]?.headers).toEqual({
      'List-Unsubscribe': '<https://jeiger.app/notifications/unsubscribe?token=abc.def>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    });
  });

  it('adds no unsubscribe header to a transactional message', async () => {
    const h = emailHarness();
    await h.processor.process(jobOf(channelJob({ body: 'Verify your email' })));
    expect(h.sent[0]).not.toHaveProperty('headers');
  });
});

describe('isHtmlBody', () => {
  it.each(['<!doctype html><html>', '<html lang="en">', '  <HTML>'])('detects %j', (body) => {
    expect(isHtmlBody(body)).toBe(true);
  });

  it.each(['Hello', '<p>Hello</p>', ''])('does not detect %j', (body) => {
    expect(isHtmlBody(body)).toBe(false);
  });
});

describe('unsubscribeHeaders', () => {
  it('finds the link inside an HTML attribute and un-escapes the ampersands', () => {
    const headers = unsubscribeHeaders({
      body: '<a href="https://jeiger.app/notifications/unsubscribe?token=a&amp;b">Unsubscribe</a>',
    });
    expect(headers?.['List-Unsubscribe']).toBe(
      '<https://jeiger.app/notifications/unsubscribe?token=a&b>',
    );
  });

  it('is undefined when there is no link', () => {
    expect(unsubscribeHeaders({ body: 'Verify your email' })).toBeUndefined();
  });

  it('does not swallow trailing markup into the URL', () => {
    const headers = unsubscribeHeaders({
      body: '<p>https://jeiger.app/notifications/unsubscribe?token=abc</p>',
    });
    expect(headers?.['List-Unsubscribe']).toBe(
      '<https://jeiger.app/notifications/unsubscribe?token=abc>',
    );
  });
});

describe('SmsProcessor', () => {
  it('sends the body unchanged, with no truncation', async () => {
    // A silently shortened SMS is one whose last words — the code, the link —
    // are the ones missing.
    const sent: { to: string; body: string; from?: string }[] = [];
    const processor = new SmsProcessor(
      new FakeQueues() as never,
      new FakeTemplateStore() as never,
      new ThrottleGate(new FakeCounter()),
      new FakeLog() as never,
      new NotificationMetrics(new FakeMeter() as never),
      {
        send: async (message: { to: string; body: string; from?: string }) => {
          sent.push(message);
          return { provider: 'console', messageId: 'c-1' };
        },
      } as never,
    );

    const body = 'x'.repeat(400);
    const result = await processor.process(
      jobOf(channelJob({ channel: 'sms', body, recipient: { phone: '+14155550123' } })),
    );

    expect(result).toMatchObject({ outcome: 'sent', provider: 'console' });
    expect(sent[0]?.body).toHaveLength(400);
  });

  it('passes the template’s sender id through when it has one', async () => {
    const sent: { from?: string }[] = [];
    const processor = new SmsProcessor(
      new FakeQueues() as never,
      new FakeTemplateStore() as never,
      new ThrottleGate(new FakeCounter()),
      new FakeLog() as never,
      new NotificationMetrics(new FakeMeter() as never),
      {
        send: async (message: { from?: string }) => {
          sent.push(message);
          return { provider: 'twilio', messageId: 't-1' };
        },
      } as never,
    );

    await processor.process(
      jobOf(channelJob({ channel: 'sms', sender: 'JEIGER', recipient: { phone: '+1' } })),
    );
    expect(sent[0]?.from).toBe('JEIGER');
  });
});

function pushHarness(configured: boolean) {
  const log = new FakeLog();
  const queues = new FakeQueues();
  const sent: {
    tokens: readonly { token: string; platform: string }[];
    title: string;
    data?: unknown;
  }[] = [];
  const processor = new PushProcessor(
    queues as never,
    new FakeTemplateStore() as never,
    new ThrottleGate(new FakeCounter()),
    log as never,
    new NotificationMetrics(new FakeMeter() as never),
    {
      name: 'push',
      isConfigured: () => configured,
      send: async (message: {
        tokens: readonly { token: string; platform: string }[];
        title: string;
        data?: unknown;
      }) => {
        sent.push(message);
        return { messageId: 'fcm-1' };
      },
    } as never,
  );
  return { processor, log, queues, sent };
}

/** A device, as the channel job carries one since P34. */
function target(token: string, platform: 'ios' | 'android' = 'ios') {
  return { token, platform } as const;
}

describe('PushProcessor', () => {
  it('dead-letters immediately when neither vendor is configured', async () => {
    const { processor, log, queues } = pushHarness(false);
    await expect(
      processor.process(
        jobOf(channelJob({ channel: 'push', recipient: { pushTargets: [target('t')] } })),
      ),
    ).rejects.toThrow(UnrecoverableError);
    expect(log.only()).toMatchObject({ outcome: 'failed', provider: 'none' });
    expect(queues.deadLettered).toHaveLength(1);
  });

  it('sends the deep link as data, not as text in the body', async () => {
    const { processor, sent } = pushHarness(true);
    await processor.process(
      jobOf(
        channelJob({
          channel: 'push',
          recipient: { pushTargets: [target('t1'), target('t2', 'android')] },
          linkApp: 'jeiger://events/1',
        }),
      ),
    );
    expect(sent[0]).toMatchObject({
      tokens: [
        { token: 't1', platform: 'ios' },
        { token: 't2', platform: 'android' },
      ],
      data: { deepLink: 'jeiger://events/1' },
    });
  });

  it('falls back to the first line of the body for a push with no subject', async () => {
    const { processor, sent } = pushHarness(true);
    await processor.process(
      jobOf(
        channelJob({
          channel: 'push',
          subject: '',
          body: 'Ada liked your photo\nand two others',
          recipient: { pushTargets: [target('t')] },
        }),
      ),
    );
    expect(sent[0]?.title).toBe('Ada liked your photo');
  });
});

describe('firstLine', () => {
  it('takes the first line, trimmed', () => {
    expect(firstLine('  a  \nb')).toBe('a');
    expect(firstLine('only')).toBe('only');
    expect(firstLine('')).toBe('');
  });
});

function inboxHarness() {
  const delivered: InboxDelivery[] = [];
  const log = new FakeLog();
  const processor = new InboxProcessor(
    new FakeQueues() as never,
    new FakeTemplateStore() as never,
    new ThrottleGate(new FakeCounter()),
    log as never,
    new NotificationMetrics(new FakeMeter() as never),
    {
      deliver: async (delivery: InboxDelivery) => void delivered.push(delivery),
    } as unknown as InboxService,
  );
  return { processor, delivered, log };
}

describe('InboxProcessor', () => {
  it('writes an item carrying both deep-link surfaces', async () => {
    const { processor, delivered } = inboxHarness();
    const result = await processor.process(
      jobOf(
        channelJob({
          channel: 'inbox',
          linkWeb: 'https://jeiger.app/x',
          linkApp: 'jeiger://x',
        }),
      ),
    );

    expect(result).toMatchObject({ outcome: 'sent', provider: 'inbox' });
    expect(delivered[0]).toMatchObject({
      userId: 'u1',
      category: 'account',
      title: 'Welcome',
      linkWeb: 'https://jeiger.app/x',
      linkApp: 'jeiger://x',
    });
  });

  it('reports the notification id as the message id, which is the row’s identity', async () => {
    const { processor } = inboxHarness();
    const job = channelJob({ channel: 'inbox' });
    expect(await processor.process(jobOf(job))).toMatchObject({
      providerMessageId: job.notificationId,
    });
  });
});
