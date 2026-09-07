import { describe, expect, it } from 'vitest';

import { NotificationMetrics } from '../../../src/modules/notification/notification-metrics.js';
import {
  assertVariables,
  DISPATCH_JOB_NAME,
  NotificationsService,
  type DispatchJob,
} from '../../../src/modules/notification/notifications.service.js';
import {
  TemplateNotCataloguedError,
  TemplateVariablesMissingError,
} from '../../../src/modules/notification/notification.types.js';
import { FakeMeter, FakeQueues } from './support/fakes.js';

function build(): { service: NotificationsService; queues: FakeQueues; meter: FakeMeter } {
  const queues = new FakeQueues();
  const meter = new FakeMeter();
  return {
    queues,
    meter,
    service: new NotificationsService(queues as never, new NotificationMetrics(meter as never)),
  };
}

const recipient = { userId: 'u1', email: 'ada@example.org' };

describe('NotificationsService.trigger', () => {
  it('enqueues one dispatch job and answers with a notification id', async () => {
    const { service, queues } = build();

    const result = await service.trigger({
      templateKey: 'account.registration',
      recipients: [recipient],
      variables: { displayName: 'Ada' },
    });

    expect(result.notificationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u,
    );
    expect(result.enqueued).toBe(1);
    expect(queues.added).toHaveLength(1);
    expect(queues.added[0]?.queue).toBe('notification');
    expect(queues.added[0]?.jobName).toBe(DISPATCH_JOB_NAME);
    const dispatch = queues.added[0]?.data as DispatchJob | undefined;
    expect(dispatch?.notificationId).toBe(result.notificationId);
  });

  it('does the rendering nowhere: one job, however many recipients', async () => {
    // The caller is usually inside a request or a transaction; resolving
    // templates and opening an SMTP connection there is how a checkout times out.
    const { service, queues } = build();

    const result = await service.trigger({
      templateKey: 'account.registration',
      recipients: [recipient, { userId: 'u2', email: 'b@example.org' }],
      variables: { displayName: 'Ada' },
    });

    expect(result.enqueued).toBe(2);
    expect(queues.added).toHaveLength(1);
  });

  it('refuses an uncatalogued template synchronously', async () => {
    // The caller's bug, caught in the caller's own test, rather than a job that
    // fails five times in a worker at three in the morning.
    const { service, queues } = build();
    await expect(
      service.trigger({ templateKey: 'account.nope', recipients: [recipient] }),
    ).rejects.toThrow(TemplateNotCataloguedError);
    expect(queues.added).toHaveLength(0);
  });

  it('refuses a trigger that omits a variable the catalogue declares', async () => {
    const { service, queues } = build();
    await expect(
      service.trigger({ templateKey: 'account.otp', recipients: [recipient], variables: {} }),
    ).rejects.toThrow(TemplateVariablesMissingError);
    await expect(
      service.trigger({ templateKey: 'account.otp', recipients: [recipient], variables: {} }),
    ).rejects.toThrow(/code, expiresInMinutes/u);
    expect(queues.added).toHaveLength(0);
  });

  it('turns the trigger’s idempotency key into the job id', async () => {
    // ADR-003 makes every domain-event consumer at-least-once, so the module
    // reacting to `event.confirmed` will hand the same key twice.
    const { service, queues } = build();
    await service.trigger({
      templateKey: 'account.registration',
      recipients: [recipient],
      variables: { displayName: 'Ada' },
      idempotencyKey: 'user-registered:u1',
    });
    expect(queues.added[0]?.options.idempotencyKey).toBe('notif:user-registered:u1');
  });

  it('accepts a trigger with no recipients without enqueuing anything', async () => {
    // An audience that resolved to nobody is a normal outcome for a broadcast.
    const { service, queues } = build();
    const result = await service.trigger({
      templateKey: 'account.registration',
      recipients: [],
      variables: { displayName: 'Ada' },
    });
    expect(result.enqueued).toBe(0);
    expect(queues.added).toHaveLength(0);
    expect(result.notificationId).toBeTruthy();
  });

  it('records the trigger metric', async () => {
    const { service, meter } = build();
    await service.trigger({
      templateKey: 'account.registration',
      recipients: [recipient],
      variables: { displayName: 'Ada' },
    });
    expect(meter.added).toContainEqual({
      name: 'jeiger.notification.triggers',
      value: 1,
      attributes: { template: 'account.registration', enqueued: '1' },
    });
  });

  it('mints a fresh notification id per trigger', async () => {
    const { service } = build();
    const trigger = {
      templateKey: 'account.registration',
      recipients: [],
      variables: { displayName: 'Ada' },
    };
    const first = await service.trigger(trigger);
    const second = await service.trigger(trigger);
    expect(first.notificationId).not.toBe(second.notificationId);
  });
});

describe('assertVariables', () => {
  it('accepts a complete set', () => {
    expect(() => assertVariables('t', ['a', 'b'], { a: 1, b: 'x' })).not.toThrow();
  });

  it('accepts a falsy-but-present value', () => {
    // `0`, `''` and `false` are values a template legitimately renders.
    expect(() => assertVariables('t', ['a', 'b', 'c'], { a: 0, b: '', c: false })).not.toThrow();
  });

  it('treats null as missing, because strict Handlebars renders it as nothing', () => {
    expect(() => assertVariables('t', ['a'], { a: null })).toThrow(TemplateVariablesMissingError);
    expect(() => assertVariables('t', ['a'], {})).toThrow(TemplateVariablesMissingError);
    expect(() => assertVariables('t', ['a'], undefined)).toThrow(TemplateVariablesMissingError);
  });

  it('names every missing variable, not just the first', () => {
    expect(() => assertVariables('t', ['a', 'b', 'c'], { b: 1 })).toThrow(/a, c/u);
  });

  it('is satisfied by an empty requirement list', () => {
    expect(() => assertVariables('t', [], undefined)).not.toThrow();
  });
});
