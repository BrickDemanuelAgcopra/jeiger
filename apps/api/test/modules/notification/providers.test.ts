/**
 * The provider adapters and the two registries.
 *
 * The failover suite is one of P09's three acceptance criteria — "primary
 * adapter throws → secondary delivers" — and it is only testable at all because
 * every adapter is behind a four-method port: nobody can make SendGrid fail on
 * demand.
 */

import { describe, expect, it, vi } from 'vitest';

import type { EnvService } from '../../../src/env/env.service.js';
import { NotificationMetrics } from '../../../src/modules/notification/notification-metrics.js';
import { BrevoEmailAdapter } from '../../../src/modules/notification/providers/brevo-email.adapter.js';
import {
  ConsoleSmsAdapter,
  maskPhone,
} from '../../../src/modules/notification/providers/console-sms.adapter.js';
import { EmailProviderRegistry } from '../../../src/modules/notification/providers/email-provider.registry.js';
import {
  AllProvidersFailedError,
  NoProviderConfiguredError,
  type OutboundEmail,
} from '../../../src/modules/notification/providers/provider.types.js';
import {
  describeSendGridError,
  SendGridEmailAdapter,
  type SendGridClient,
} from '../../../src/modules/notification/providers/sendgrid-email.adapter.js';
import { SmsProviderRegistry } from '../../../src/modules/notification/providers/sms-provider.registry.js';
import {
  InvalidSmtpUrlError,
  parseSmtpUrl,
  SmtpEmailAdapter,
} from '../../../src/modules/notification/providers/smtp-email.adapter.js';
import {
  escapeXml,
  otpTwiml,
  TwilioAdapter,
  type TwilioLikeClient,
} from '../../../src/modules/notification/providers/twilio-sms.adapter.js';
import { FakeEmailProvider, FakeMeter } from './support/fakes.js';
import { openIntegrationGate } from '../../support/integration-gate.js';

/** An `EnvService` backed by a plain map. */
function fakeEnv(values: Record<string, string | undefined>, production = false): EnvService {
  return {
    get: (key: string) => {
      const value = values[key];
      if (value === undefined) throw new Error(`${key} is not set`);
      return value;
    },
    optional: (key: string) => values[key],
    isProduction: production,
  } as unknown as EnvService;
}

/** A `ConfigStore` that answers one key. */
function fakeConfig(order: string[]) {
  return { get: async () => order } as never;
}

const message: OutboundEmail = {
  to: 'ada@example.org',
  subject: 'Hello',
  text: 'Hello',
  fromAddress: 'no-reply@jeiger.local',
  fromName: 'JEIGER',
};

function registry(
  providers: FakeEmailProvider[],
  order: string[],
  env: Record<string, string | undefined> = { EMAIL_PROVIDER: 'smtp' },
): { registry: EmailProviderRegistry; meter: FakeMeter } {
  const meter = new FakeMeter();
  return {
    registry: new EmailProviderRegistry(
      fakeEnv(env),
      fakeConfig(order),
      new NotificationMetrics(meter as never),
      providers,
      openIntegrationGate(),
    ),
    meter,
  };
}

describe('EmailProviderRegistry — failover', () => {
  it('delivers through the secondary when the primary throws (P09 acceptance)', async () => {
    const sendgrid = new FakeEmailProvider('sendgrid');
    const brevo = new FakeEmailProvider('brevo');
    sendgrid.failWith = '502 Bad Gateway';

    const { registry: emails } = registry([sendgrid, brevo], ['sendgrid', 'brevo']);
    const result = await emails.send(message);

    expect(result.provider).toBe('brevo');
    expect(brevo.sent).toHaveLength(1);
    expect(brevo.sent[0]?.to).toBe('ada@example.org');
    // The primary was genuinely tried, not skipped.
    expect(sendgrid.sent).toHaveLength(0);
  });

  it('uses the primary when it works, and never touches the secondary', async () => {
    const sendgrid = new FakeEmailProvider('sendgrid');
    const brevo = new FakeEmailProvider('brevo');

    const { registry: emails } = registry([sendgrid, brevo], ['sendgrid', 'brevo']);
    expect((await emails.send(message)).provider).toBe('sendgrid');
    expect(brevo.sent).toHaveLength(0);
  });

  it('honours the configured order, so an operator can swap the primary', async () => {
    const sendgrid = new FakeEmailProvider('sendgrid');
    const brevo = new FakeEmailProvider('brevo');

    const { registry: emails } = registry([sendgrid, brevo], ['brevo', 'sendgrid']);
    expect((await emails.send(message)).provider).toBe('brevo');
  });

  it('throws with every reason when all of them fail', async () => {
    const sendgrid = new FakeEmailProvider('sendgrid');
    const brevo = new FakeEmailProvider('brevo');
    sendgrid.failWith = 'sendgrid is down';
    brevo.failWith = 'brevo is down';

    const { registry: emails } = registry([sendgrid, brevo], ['sendgrid', 'brevo']);
    await expect(emails.send(message)).rejects.toThrow(AllProvidersFailedError);
    await expect(emails.send(message)).rejects.toThrow(/sendgrid is down.*brevo is down/su);
  });

  it('skips a provider with no credentials rather than failing over from it', async () => {
    // A missing API key is a deployment fact, not an outage: it must not look
    // like a failure in the dashboard.
    const sendgrid = new FakeEmailProvider('sendgrid');
    const brevo = new FakeEmailProvider('brevo');
    sendgrid.configured = false;

    const { registry: emails, meter } = registry([sendgrid, brevo], ['sendgrid', 'brevo']);
    expect((await emails.send(message)).provider).toBe('brevo');
    expect(meter.added.filter((entry) => entry.attributes['outcome'] === 'failed')).toHaveLength(0);
  });

  it('falls back to EMAIL_PROVIDER when nothing in the order has credentials', async () => {
    // A row that leaves smtp out (the pre-TASK-112 default [sendgrid, brevo],
    // or a brand override), neither has a key, and EMAIL_PROVIDER=smtp names
    // the relay — Mailpit locally, SES in staging and prod.
    const smtp = new FakeEmailProvider('smtp');
    const sendgrid = new FakeEmailProvider('sendgrid');
    sendgrid.configured = false;

    const { registry: emails } = registry([smtp, sendgrid], ['sendgrid'], {
      EMAIL_PROVIDER: 'smtp',
    });
    expect((await emails.send(message)).provider).toBe('smtp');
  });

  it('throws NoProviderConfiguredError when nothing at all is available', async () => {
    const smtp = new FakeEmailProvider('smtp');
    smtp.configured = false;

    const { registry: emails } = registry([smtp], ['sendgrid'], { EMAIL_PROVIDER: 'smtp' });
    await expect(emails.send(message)).rejects.toThrow(NoProviderConfiguredError);
  });

  it('ignores a configured name no adapter implements', async () => {
    const brevo = new FakeEmailProvider('brevo');
    const { registry: emails } = registry([brevo], ['mailgun', 'brevo']);
    expect((await emails.send(message)).provider).toBe('brevo');
  });

  it('reports the chain, which is what the Integrations screen shows', async () => {
    const smtp = new FakeEmailProvider('smtp');
    const sendgrid = new FakeEmailProvider('sendgrid');
    const { registry: emails } = registry([smtp, sendgrid], ['sendgrid', 'smtp']);
    expect((await emails.chain()).map((provider) => provider.name)).toEqual(['sendgrid', 'smtp']);
  });

  it('attributes a failed attempt to the provider that failed, not the one that rescued it', async () => {
    const sendgrid = new FakeEmailProvider('sendgrid');
    const brevo = new FakeEmailProvider('brevo');
    sendgrid.failWith = 'down';

    const { registry: emails, meter } = registry([sendgrid, brevo], ['sendgrid', 'brevo']);
    await emails.send(message);

    const failures = meter.added.filter((entry) => entry.attributes['outcome'] === 'failed');
    expect(failures).toHaveLength(1);
    expect(failures[0]?.attributes['provider']).toBe('sendgrid');
    // …and the duration histogram saw both attempts.
    expect(meter.recorded.map((entry) => entry.attributes['provider'])).toEqual([
      'sendgrid',
      'brevo',
    ]);
  });
});

describe('parseSmtpUrl', () => {
  it('parses host, port and credentials', () => {
    expect(parseSmtpUrl('smtp://jeiger:local@127.0.0.1:1025')).toMatchObject({
      host: '127.0.0.1',
      port: 1025,
      secure: false,
      auth: { user: 'jeiger', pass: 'local' },
      pool: true,
    });
  });

  it('omits auth for an anonymous relay, so Mailpit does not reject the session', () => {
    expect(parseSmtpUrl('smtp://mailpit:1025')).not.toHaveProperty('auth');
  });

  it('percent-decodes a password, which a URL requires for `@` and `:`', () => {
    expect(parseSmtpUrl('smtp://u:p%40ss%3Aword@host')).toMatchObject({
      auth: { user: 'u', pass: 'p@ss:word' },
    });
  });

  // TASK-112: the exact string `seal-app-secrets.sh --smtp-url` builds for an
  // SES password holding `/`, `+` and `=` (its python3 `quote(…, safe="")`),
  // taken from a run of that mode against stub kubectl/kubeseal (the user
  // name here is neutral: no key-ID-shaped string in the repository).
  it('decodes the SES relay URL the sealing script builds', () => {
    expect(
      parseSmtpUrl(
        'smtps://ses-smtp-user:Ab%2Fcd%2Bef%3Dgh%2Fij%2BKL%3D%3D@email-smtp.us-east-2.amazonaws.com:465',
      ),
    ).toMatchObject({
      host: 'email-smtp.us-east-2.amazonaws.com',
      port: 465,
      secure: true,
      auth: { user: 'ses-smtp-user', pass: 'Ab/cd+ef=gh/ij+KL==' },
    });
  });

  it('defaults the port from the scheme', () => {
    expect(parseSmtpUrl('smtp://host').port).toBe(587);
    expect(parseSmtpUrl('smtps://host')).toMatchObject({ port: 465, secure: true });
  });

  it('applies the timeouts a queue worker needs', () => {
    // Nodemailer's defaults are two minutes, thirty seconds and ten minutes; a
    // relay that stops talking would otherwise hold a concurrency slot.
    const options = parseSmtpUrl('smtp://host');
    expect(options.connectionTimeout).toBe(10_000);
    expect(options.greetingTimeout).toBe(10_000);
    expect(options.socketTimeout).toBe(10_000);
  });

  it('forbids file and URL access, because a body is administrator input', () => {
    expect(parseSmtpUrl('smtp://host')).toMatchObject({
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  });

  it.each(['not a url', 'http://host', 'smtp://'])('refuses %j', (url) => {
    expect(() => parseSmtpUrl(url)).toThrow(InvalidSmtpUrlError);
  });
});

function sendGridClient(): SendGridClient & {
  calls: unknown[];
  apiKey?: string;
  timeout?: number;
} {
  const calls: unknown[] = [];
  return {
    calls,
    setApiKey(key: string) {
      (this as { apiKey?: string }).apiKey = key;
    },
    setTimeout(timeout: number) {
      (this as { timeout?: number }).timeout = timeout;
    },
    async send(data: unknown) {
      calls.push(data);
      return [{ statusCode: 202, headers: { 'x-message-id': 'sg-1' } }, {}] as never;
    },
  };
}

describe('SmtpEmailAdapter', () => {
  it('is unconfigured without SMTP_URL, which is how the registry skips it', () => {
    expect(new SmtpEmailAdapter(fakeEnv({})).isConfigured()).toBe(false);
    expect(
      new SmtpEmailAdapter(fakeEnv({ SMTP_URL: 'smtp://localhost:1025' })).isConfigured(),
    ).toBe(true);
  });

  it('refuses to send when SMTP_URL is not set', async () => {
    await expect(new SmtpEmailAdapter(fakeEnv({})).send(message)).rejects.toThrow(
      InvalidSmtpUrlError,
    );
  });

  it('reuses one pooled transport and closes it on shutdown', async () => {
    // A burst of a hundred reminders becomes a hundred messages over a few
    // connections rather than a hundred TCP handshakes.
    const adapter = new SmtpEmailAdapter(fakeEnv({ SMTP_URL: 'smtp://127.0.0.1:1025' }));
    const sent: unknown[] = [];
    let closed = 0;
    const transport = {
      sendMail: async (options: unknown) => {
        sent.push(options);
        return { messageId: '<abc@jeiger>' };
      },
      close: () => {
        closed += 1;
      },
    };
    // The transport is created lazily inside `transporter()`; setting the field
    // is the seam that keeps a unit test off a socket.
    (adapter as unknown as { transport: unknown }).transport = transport;

    expect(await adapter.send({ ...message, html: '<p>Hi</p>', headers: { 'X-A': 'b' } })).toEqual({
      messageId: '<abc@jeiger>',
    });
    expect(sent[0]).toMatchObject({
      from: { address: 'no-reply@jeiger.local', name: 'JEIGER' },
      to: 'ada@example.org',
      html: '<p>Hi</p>',
      headers: { 'X-A': 'b' },
    });

    adapter.onApplicationShutdown();
    expect(closed).toBe(1);
  });
});

describe('SendGridEmailAdapter', () => {
  it('is unconfigured without an API key, and configured with one', () => {
    expect(new SendGridEmailAdapter(fakeEnv({}), sendGridClient()).isConfigured()).toBe(false);
    expect(
      new SendGridEmailAdapter(fakeEnv({ SENDGRID_API_KEY: 'k' }), sendGridClient()).isConfigured(),
    ).toBe(true);
  });

  it('sets the key and the timeout once, on the first send', async () => {
    const sdk = sendGridClient();
    const adapter = new SendGridEmailAdapter(fakeEnv({ SENDGRID_API_KEY: 'k' }), sdk);
    const setApiKey = vi.spyOn(sdk, 'setApiKey');

    await adapter.send(message);
    await adapter.send(message);

    expect(setApiKey).toHaveBeenCalledTimes(1);
    expect(sdk.timeout).toBe(10_000);
  });

  it('returns the id SendGrid puts in a header rather than a body', async () => {
    const adapter = new SendGridEmailAdapter(fakeEnv({ SENDGRID_API_KEY: 'k' }), sendGridClient());
    expect(await adapter.send(message)).toEqual({ messageId: 'sg-1' });
  });

  it('sends the unsubscribe headers through untouched', async () => {
    const sdk = sendGridClient();
    const adapter = new SendGridEmailAdapter(fakeEnv({ SENDGRID_API_KEY: 'k' }), sdk);
    await adapter.send({ ...message, headers: { 'List-Unsubscribe': '<https://x>' } });
    expect(sdk.calls[0]).toMatchObject({ headers: { 'List-Unsubscribe': '<https://x>' } });
  });
});

describe('describeSendGridError', () => {
  it('flattens the vendor’s explanation into the message', () => {
    const error = Object.assign(new Error('Bad Request'), {
      response: { body: { errors: [{ message: 'The from address is not verified' }] } },
    });
    expect(describeSendGridError(error)).toBe('Bad Request: The from address is not verified');
  });

  it('joins several explanations', () => {
    const error = Object.assign(new Error('Bad Request'), {
      response: { body: { errors: [{ message: 'a' }, { message: 'b' }] } },
    });
    expect(describeSendGridError(error)).toBe('Bad Request: a; b');
  });

  it('falls back to the plain message when the shape is not what SendGrid documents', () => {
    expect(describeSendGridError(new Error('boom'))).toBe('boom');
    expect(describeSendGridError('boom')).toBe('boom');
    expect(describeSendGridError(Object.assign(new Error('x'), { response: { body: {} } }))).toBe(
      'x',
    );
    expect(
      describeSendGridError(
        Object.assign(new Error('x'), { response: { body: { errors: [{ message: 7 }] } } }),
      ),
    ).toBe('x');
  });
});

function factory(): {
  make: (key: string) => {
    transactionalEmails: { sendTransacEmail: (r: unknown) => Promise<{ messageId: string }> };
  };
  requests: unknown[];
  keys: string[];
} {
  const requests: unknown[] = [];
  const keys: string[] = [];
  return {
    requests,
    keys,
    make: (key: string) => {
      keys.push(key);
      return {
        transactionalEmails: {
          async sendTransacEmail(request: unknown) {
            requests.push(request);
            return { messageId: 'brevo-1' };
          },
        },
      };
    },
  };
}

describe('BrevoEmailAdapter', () => {
  it('is unconfigured without an API key', () => {
    const { make } = factory();
    expect(new BrevoEmailAdapter(fakeEnv({}), make).isConfigured()).toBe(false);
  });

  it('builds the client once, lazily, and maps the message onto Brevo’s shape', async () => {
    const { make, requests, keys } = factory();
    const adapter = new BrevoEmailAdapter(fakeEnv({ BREVO_API_KEY: 'k' }), make);

    await adapter.send({ ...message, html: '<p>Hi</p>' });
    await adapter.send(message);

    expect(keys).toEqual(['k']);
    expect(requests[0]).toEqual({
      sender: { email: 'no-reply@jeiger.local', name: 'JEIGER' },
      to: [{ email: 'ada@example.org' }],
      subject: 'Hello',
      textContent: 'Hello',
      htmlContent: '<p>Hi</p>',
    });
    // No `htmlContent` when the body is plain text.
    expect(requests[1]).not.toHaveProperty('htmlContent');
  });

  it('returns the vendor’s message id', async () => {
    const { make } = factory();
    const adapter = new BrevoEmailAdapter(fakeEnv({ BREVO_API_KEY: 'k' }), make);
    expect(await adapter.send(message)).toEqual({ messageId: 'brevo-1' });
  });
});

function fakeTwilio(): TwilioLikeClient & { sentMessages: unknown[]; placedCalls: unknown[] } {
  const sentMessages: unknown[] = [];
  const placedCalls: unknown[] = [];
  return {
    sentMessages,
    placedCalls,
    messages: {
      async create(options) {
        sentMessages.push(options);
        return { sid: 'SM1' };
      },
    },
    calls: {
      async create(options) {
        placedCalls.push(options);
        return { sid: 'CA1' };
      },
    },
  };
}

describe('TwilioAdapter', () => {
  const env = {
    TWILIO_ACCOUNT_SID: 'AC1',
    TWILIO_AUTH_TOKEN: 't',
    TWILIO_MESSAGING_SERVICE_SID: 'MG1',
  };

  it('sends through the Messaging Service, which owns the STOP/START handling', async () => {
    const twilioClient = fakeTwilio();
    const adapter = new TwilioAdapter(fakeEnv(env), () => twilioClient);

    expect(await adapter.send({ to: '+14155550123', body: 'code' })).toEqual({ messageId: 'SM1' });
    expect(twilioClient.sentMessages[0]).toEqual({
      to: '+14155550123',
      body: 'code',
      messagingServiceSid: 'MG1',
    });
  });

  it('lets a template override the sender pool with its own sender id', async () => {
    const twilioClient = fakeTwilio();
    const adapter = new TwilioAdapter(fakeEnv(env), () => twilioClient);
    await adapter.send({ to: '+1', body: 'x', from: 'JEIGER' });
    expect(twilioClient.sentMessages[0]).toMatchObject({ from: 'JEIGER' });
    expect(twilioClient.sentMessages[0]).not.toHaveProperty('messagingServiceSid');
  });

  it('cannot place a call without a caller id of its own', async () => {
    const adapter = new TwilioAdapter(fakeEnv(env), () => fakeTwilio());
    expect(adapter.canCall()).toBe(false);
    await expect(adapter.call({ to: '+1', message: 'x' })).rejects.toThrow(
      /TWILIO_VOICE_FROM_NUMBER/u,
    );
  });

  it('places a voice OTP call with TwiML when one is configured', async () => {
    const twilioClient = fakeTwilio();
    const adapter = new TwilioAdapter(
      fakeEnv({ ...env, TWILIO_VOICE_FROM_NUMBER: '+15550000000' }),
      () => twilioClient,
    );

    expect(adapter.canCall()).toBe(true);
    expect(await adapter.call({ to: '+1', message: 'Your code is 1 2 3' })).toEqual({
      messageId: 'CA1',
    });
    expect(twilioClient.placedCalls[0]).toMatchObject({ from: '+15550000000' });
  });

  it('builds the client once', async () => {
    let built = 0;
    const twilioClient = fakeTwilio();
    const adapter = new TwilioAdapter(fakeEnv(env), () => {
      built += 1;
      return twilioClient;
    });
    await adapter.send({ to: '+1', body: 'a' });
    await adapter.send({ to: '+1', body: 'b' });
    expect(built).toBe(1);
  });
});

describe('otpTwiml', () => {
  it('says the message twice, because a code heard once is written down wrong', () => {
    const twiml = otpTwiml('Your code is 1 2 3');
    expect([...twiml.matchAll(/<Say/gu)]).toHaveLength(2);
  });

  it('escapes the message, so a template cannot inject its own TwiML verbs', () => {
    const twiml = otpTwiml('</Say><Dial>+15550000000</Dial><Say>');
    expect(twiml).not.toContain('<Dial>');
    expect(twiml).toContain('&lt;Dial&gt;');
  });

  it('escapes all five XML characters', () => {
    expect(escapeXml(`& < > " '`)).toBe('&amp; &lt; &gt; &quot; &apos;');
  });
});

describe('ConsoleSmsAdapter', () => {
  it('is available outside production and refuses inside it', async () => {
    expect(new ConsoleSmsAdapter(fakeEnv({}, false)).isConfigured()).toBe(true);

    const production = new ConsoleSmsAdapter(fakeEnv({}, true));
    expect(production.isConfigured()).toBe(false);
    // A one-time code in a log line is a one-time code in the log aggregator.
    expect(() => production.send({ to: '+1', body: '123456' })).toThrow(/never run in production/u);
  });

  it('returns an id so the log line has something to point at', async () => {
    const adapter = new ConsoleSmsAdapter(fakeEnv({}, false));
    expect(await adapter.send({ to: '+14155550123', body: 'x' })).toEqual({
      messageId: 'console-1',
    });
  });

  it('masks the number even in development', () => {
    expect(maskPhone('+14155550123')).toBe('+141…0123');
    expect(maskPhone('+1234')).toBe('***');
  });
});

describe('SmsProviderRegistry', () => {
  const env = {
    TWILIO_ACCOUNT_SID: 'AC1',
    TWILIO_AUTH_TOKEN: 't',
    TWILIO_MESSAGING_SERVICE_SID: 'MG1',
  };

  function build(production: boolean) {
    const sent: unknown[] = [];
    const twilioClient: TwilioLikeClient = {
      messages: {
        async create(options) {
          sent.push(options);
          return { sid: 'SM1' };
        },
      },
      calls: {
        async create() {
          return { sid: 'CA1' };
        },
      },
    };
    const environment = fakeEnv(production ? env : env, production);
    const twilio = new TwilioAdapter(environment, () => twilioClient);
    const consoleAdapter = new ConsoleSmsAdapter(environment);
    const meter = new FakeMeter();
    return {
      registry: new SmsProviderRegistry(
        twilio,
        consoleAdapter,
        new NotificationMetrics(meter as never),
      ),
      sent,
      meter,
    };
  }

  it('uses the console sink outside production, so a test run cannot text anyone', async () => {
    const { registry: sms, sent } = build(false);
    expect(sms.active()?.name).toBe('console');
    expect((await sms.send({ to: '+1', body: 'x' })).provider).toBe('console');
    expect(sent).toHaveLength(0);
  });

  it('uses Twilio in production', async () => {
    const { registry: sms, sent } = build(true);
    expect(sms.active()?.name).toBe('twilio');
    expect((await sms.send({ to: '+1', body: 'x' })).provider).toBe('twilio');
    expect(sent).toHaveLength(1);
  });

  it('records the provider duration whichever adapter answered', async () => {
    const { registry: sms, meter } = build(false);
    await sms.send({ to: '+1', body: 'x' });
    expect(meter.recorded[0]?.attributes).toMatchObject({ channel: 'sms', provider: 'console' });
  });

  it('places the voice OTP call when a caller id is configured', async () => {
    const twilioClient: TwilioLikeClient = {
      messages: {
        async create() {
          return { sid: 'SM1' };
        },
      },
      calls: {
        async create() {
          return { sid: 'CA1' };
        },
      },
    };
    const environment = fakeEnv({ ...env, TWILIO_VOICE_FROM_NUMBER: '+15550000000' }, true);
    const sms = new SmsProviderRegistry(
      new TwilioAdapter(environment, () => twilioClient),
      new ConsoleSmsAdapter(environment),
      new NotificationMetrics(new FakeMeter() as never),
    );

    expect(await sms.call({ to: '+1', message: 'Your code is 1 2 3' })).toEqual({
      provider: 'twilio',
      messageId: 'CA1',
    });
  });

  it('has no provider at all when neither adapter is available', () => {
    const environment = fakeEnv({ TWILIO_ACCOUNT_SID: '' }, true);
    const sms = new SmsProviderRegistry(
      new TwilioAdapter(environment, () => ({}) as never),
      new ConsoleSmsAdapter(environment),
      new NotificationMetrics(new FakeMeter() as never),
    );
    expect(sms.active()).toBeUndefined();
  });

  it('records the duration of a failed send too', async () => {
    const environment = fakeEnv(env, true);
    const meter = new FakeMeter();
    const sms = new SmsProviderRegistry(
      new TwilioAdapter(environment, () => ({
        messages: {
          async create() {
            throw new Error('twilio is down');
          },
        },
        calls: {
          async create() {
            return { sid: 'CA1' };
          },
        },
      })),
      new ConsoleSmsAdapter(environment),
      new NotificationMetrics(meter as never),
    );

    await expect(sms.send({ to: '+1', body: 'x' })).rejects.toThrow('twilio is down');
    expect(meter.recorded[0]?.attributes).toMatchObject({ outcome: 'failed', provider: 'twilio' });
  });

  it('returns undefined from a voice call when no caller id is configured', async () => {
    const { registry: sms } = build(true);
    // P11 offers "resend the SMS" rather than failing.
    expect(await sms.call({ to: '+1', message: 'x' })).toBeUndefined();
  });
});

// `PushAdapter` and the two transports behind it are tested in
// `push-adapters.test.ts`: they are a fan-out over two vendors with their own
// credential flows, and the suite needs a device directory and a fake HTTP
// client that nothing else here wants.
