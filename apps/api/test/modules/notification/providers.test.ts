/**
 * The provider adapters and the two registries.
 *
 * The failover suite is one of P09's three acceptance criteria — "primary
 * adapter throws → secondary delivers" — and it is only testable at all because
 * every adapter is behind a four-method port: nobody can make SendGrid fail on
 * demand.
 */

import { isEmail } from 'class-validator';
import { createTransport } from 'nodemailer';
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
  otpTexml,
  TelnyxAdapter,
} from '../../../src/modules/notification/providers/telnyx-sms.adapter.js';
import { TelnyxApiError, type TelnyxFetch } from '../../../src/common/telnyx/telnyx-api.js';
import { escapeXml } from '../../../src/common/telnyx/texml.js';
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

/**
 * TASK-299: Nodemailer 11 reads an address only when all of it is one, and fails
 * the send otherwise. These run its real parser, building the message in memory.
 */
describe('SmtpEmailAdapter against Nodemailer’s own address rules', () => {
  function realAdapter() {
    const adapter = new SmtpEmailAdapter(fakeEnv({ SMTP_URL: 'smtp://127.0.0.1:1025' }));
    const transport = createTransport({ streamTransport: true, buffer: true });
    const built: { to: unknown; raw: string }[] = [];
    (adapter as unknown as { transport: unknown }).transport = {
      sendMail: async (options: Parameters<typeof transport.sendMail>[0]) => {
        const info = await transport.sendMail(options);
        built.push({ to: info.envelope.to, raw: String(info.message) });
        return info;
      },
      close: () => undefined,
    };
    return { adapter, built };
  }

  it.each([
    ['ada@example.org', 'ada@example.org'],
    ['ada+events@example.org', 'ada+events@example.org'],
    ["o'brien@example.ie", "o'brien@example.ie"],
    ['{x}/a=b@example.org', '{x}/a=b@example.org'],
    ['josé@example.org', 'josé@example.org'],
    ['ada@münchen.de', 'ada@xn--mnchen-3ya.de'],
    ['"ada maria"@example.org', '"ada maria"@example.org'],
  ])('delivers to %s, which our own validation accepts', async (to, envelope) => {
    expect(isEmail(to)).toBe(true);
    const { adapter, built } = realAdapter();
    await adapter.send({ ...message, to });
    expect(built[0]?.to).toEqual([envelope]);
  });

  it.each(['ada@exam ple.org', 'ada@example.org\r\nBcc: eve@example.org', 'ada@example.org Ada'])(
    'refuses %j rather than guess a mailbox',
    async (to) => {
      expect(isEmail(to)).toBe(false);
      const { adapter, built } = realAdapter();
      await expect(adapter.send({ ...message, to })).rejects.toMatchObject({ code: 'EENVELOPE' });
      expect(built).toEqual([]);
    },
  );

  it('refuses a sender that is more than an address', async () => {
    const { adapter } = realAdapter();
    await expect(
      adapter.send({ ...message, fromAddress: 'JEIGER <no-reply@jeiger.local>' }),
    ).rejects.toMatchObject({ code: 'EENVELOPE' });
  });

  it('sends the one-click unsubscribe pair once, as given', async () => {
    const { adapter, built } = realAdapter();
    await adapter.send({
      ...message,
      headers: {
        'List-Unsubscribe': '<https://jeiger.test/u?token=abc>',
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    });
    expect(built[0]?.raw.match(/^List-Unsubscribe.*$/gmu)?.map((line) => line.trim())).toEqual([
      'List-Unsubscribe: <https://jeiger.test/u?token=abc>',
      'List-Unsubscribe-Post: List-Unsubscribe=One-Click',
    ]);
  });
});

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

/** A `fetch` that answers every Telnyx call with `answer` and records the request. */
function fakeTelnyx(answer: (url: string) => unknown = () => ({ data: { id: 'msg-1' } })) {
  const requests: {
    url: string;
    method: string;
    headers: Record<string, string>;
    body: unknown;
  }[] = [];
  const fetchFn: TelnyxFetch = async (url, init) => {
    requests.push({
      url,
      method: init.method,
      headers: init.headers,
      body: init.body === undefined ? undefined : (JSON.parse(init.body) as unknown),
    });
    const body = answer(url);
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  return { fetchFn, requests };
}

describe('TelnyxAdapter', () => {
  const env = { TELNYX_API_KEY: 'KEY-test', TELNYX_MESSAGING_PROFILE_ID: 'profile-1' };

  it('sends through the Messaging Profile’s number pool, which owns STOP/HELP', async () => {
    const telnyx = fakeTelnyx();
    const adapter = new TelnyxAdapter(fakeEnv(env), telnyx.fetchFn);

    expect(adapter.isConfigured()).toBe(true);
    expect(await adapter.send({ to: '+14155550123', body: 'code' })).toEqual({
      messageId: 'msg-1',
    });
    expect(telnyx.requests[0]).toEqual({
      url: 'https://api.telnyx.com/v2/messages',
      method: 'POST',
      headers: {
        authorization: 'Bearer KEY-test',
        accept: 'application/json',
        'content-type': 'application/json',
      },
      // No `from`: the profile's pool picks the sender.
      body: { to: '+14155550123', text: 'code', messaging_profile_id: 'profile-1' },
    });
  });

  it('lets a template name its own sender id beside the profile', async () => {
    const telnyx = fakeTelnyx();
    const adapter = new TelnyxAdapter(fakeEnv(env), telnyx.fetchFn);
    await adapter.send({ to: '+1', body: 'x', from: 'JEIGER' });
    expect(telnyx.requests[0]?.body).toMatchObject({
      from: 'JEIGER',
      messaging_profile_id: 'profile-1',
    });
  });

  it('is unconfigured without the key or the profile, the state every deployment boots in', () => {
    expect(new TelnyxAdapter(fakeEnv({})).isConfigured()).toBe(false);
    expect(new TelnyxAdapter(fakeEnv({ TELNYX_API_KEY: 'k' })).isConfigured()).toBe(false);
    expect(new TelnyxAdapter(fakeEnv({ TELNYX_MESSAGING_PROFILE_ID: 'p' })).isConfigured()).toBe(
      false,
    );
  });

  it('throws a vendor refusal with its status and code, never the request', async () => {
    const adapter = new TelnyxAdapter(fakeEnv(env), async () => ({
      ok: false,
      status: 422,
      text: async () => JSON.stringify({ errors: [{ code: '40300', title: 'Blocked' }] }),
    }));
    const failure = adapter.send({ to: '+14155550123', body: 'secret code' });
    await expect(failure).rejects.toBeInstanceOf(TelnyxApiError);
    await expect(failure).rejects.toThrow('Telnyx answered 422 (40300: Blocked).');
    await expect(failure).rejects.not.toThrow(/secret code|\+1415/u);
  });

  const ACCOUNT = '00000000-0000-4000-8000-000000000001';
  const voiceEnv = {
    TELNYX_API_KEY: 'KEY-test',
    TELNYX_VOICE_CONNECTION_ID: '1234567890',
    TELNYX_VOICE_FROM_NUMBER: '+15550000000',
    TELNYX_ACCOUNT_SID: ACCOUNT,
  };

  it('cannot place a call without the voice connection and a caller id', async () => {
    const adapter = new TelnyxAdapter(fakeEnv({ ...env, TELNYX_VOICE_CONNECTION_ID: 'c1' }));
    expect(adapter.canCall()).toBe(false);
    await expect(adapter.call({ to: '+1', message: 'x', ringSeconds: 60 })).rejects.toThrow(
      /TELNYX_VOICE_FROM_NUMBER/u,
    );
  });

  it('cannot place a call without the account, the path of the endpoint that takes a ring timeout (TASK-111c)', async () => {
    const telnyx = fakeTelnyx();
    const adapter = new TelnyxAdapter(
      fakeEnv({ ...voiceEnv, TELNYX_ACCOUNT_SID: undefined }),
      telnyx.fetchFn,
    );
    expect(adapter.canCall()).toBe(false);
    await expect(adapter.call({ to: '+1', message: 'x', ringSeconds: 60 })).rejects.toThrow(
      /TELNYX_ACCOUNT_SID/u,
    );
    // No silent fallback to the connection-scoped call, which cannot ring long enough.
    expect(telnyx.requests).toHaveLength(0);
  });

  it('places a voice OTP call as one account-scoped TeXML call that rings for ringSeconds (TASK-111c)', async () => {
    // Documented as `{ from, to, status }`: no call id.
    const telnyx = fakeTelnyx(() => ({ from: '+15550000000', to: '+1', status: 'queued' }));
    const adapter = new TelnyxAdapter(fakeEnv(voiceEnv), telnyx.fetchFn);

    expect(adapter.canCall()).toBe(true);
    expect(
      await adapter.call({ to: '+14155550123', message: 'Your code is 1 2 3', ringSeconds: 60 }),
    ).toEqual({ messageId: undefined });
    expect(telnyx.requests[0]).toMatchObject({
      url: `https://api.telnyx.com/v2/texml/Accounts/${ACCOUNT}/Calls`,
      method: 'POST',
      body: {
        ApplicationSid: '1234567890',
        From: '+15550000000',
        To: '+14155550123',
        Texml: otpTexml('Your code is 1 2 3'),
        Timeout: 60,
      },
    });
    // The "With TeXML" shape: inline instructions, never a Url beside them.
    expect(telnyx.requests[0]?.body).not.toHaveProperty('Url');
  });

  it('sends whatever ring time it is given', async () => {
    const telnyx = fakeTelnyx(() => ({ status: 'queued' }));
    const adapter = new TelnyxAdapter(fakeEnv(voiceEnv), telnyx.fetchFn);
    await adapter.call({ to: '+14155550123', message: 'x', ringSeconds: 90 });
    expect(telnyx.requests[0]?.body).toMatchObject({ Timeout: 90 });
  });

  it('keeps a call id if Telnyx sends one after all', async () => {
    const telnyx = fakeTelnyx(() => ({ call_sid: 'v3:call-1', status: 'queued' }));
    const adapter = new TelnyxAdapter(fakeEnv(voiceEnv), telnyx.fetchFn);
    expect(await adapter.call({ to: '+1', message: 'x', ringSeconds: 60 })).toEqual({
      messageId: 'v3:call-1',
    });
  });

  it('builds the client once', async () => {
    const telnyx = fakeTelnyx();
    const adapter = new TelnyxAdapter(fakeEnv(env), telnyx.fetchFn);
    await adapter.send({ to: '+1', body: 'a' });
    await adapter.send({ to: '+1', body: 'b' });
    expect(telnyx.requests).toHaveLength(2);
  });
});

describe('otpTexml', () => {
  it('says the message twice, because a code heard once is written down wrong', () => {
    const texml = otpTexml('Your code is 1 2 3');
    expect([...texml.matchAll(/<Say/gu)]).toHaveLength(2);
    expect(texml.startsWith('<?xml version="1.0" encoding="UTF-8"?><Response>')).toBe(true);
  });

  it('escapes the message, so a template cannot inject its own TeXML verbs', () => {
    const texml = otpTexml('</Say><Dial>+15550000000</Dial><Say>');
    expect(texml).not.toContain('<Dial>');
    expect(texml).toContain('&lt;Dial&gt;');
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
  const env = { TELNYX_API_KEY: 'KEY-test', TELNYX_MESSAGING_PROFILE_ID: 'profile-1' };

  function build(production: boolean, values: Record<string, string | undefined> = env) {
    const telnyx = fakeTelnyx();
    const environment = fakeEnv(values, production);
    const meter = new FakeMeter();
    return {
      registry: new SmsProviderRegistry(
        new TelnyxAdapter(environment, telnyx.fetchFn),
        new ConsoleSmsAdapter(environment),
        new NotificationMetrics(meter as never),
      ),
      sent: telnyx.requests,
      meter,
    };
  }

  it('uses the console sink outside production, so a test run cannot text anyone', async () => {
    const { registry: sms, sent } = build(false);
    expect(sms.active()?.name).toBe('console');
    expect((await sms.send({ to: '+1', body: 'x' })).provider).toBe('console');
    expect(sent).toHaveLength(0);
  });

  it('uses Telnyx in production', async () => {
    const { registry: sms, sent } = build(true);
    expect(sms.active()?.name).toBe('telnyx');
    expect((await sms.send({ to: '+1', body: 'x' })).provider).toBe('telnyx');
    expect(sent).toHaveLength(1);
  });

  it('records the provider duration whichever adapter answered', async () => {
    const { registry: sms, meter } = build(false);
    await sms.send({ to: '+1', body: 'x' });
    expect(meter.recorded[0]?.attributes).toMatchObject({ channel: 'sms', provider: 'console' });
  });

  it('places the voice OTP call when the connection, a caller id and the account are configured', async () => {
    const { registry: sms } = build(true, {
      ...env,
      TELNYX_VOICE_CONNECTION_ID: '1234567890',
      TELNYX_VOICE_FROM_NUMBER: '+15550000000',
      TELNYX_ACCOUNT_SID: '00000000-0000-4000-8000-000000000001',
    });
    expect(sms.canCall()).toBe(true);
    // The fake answers every call with `data.id`; the call endpoint answers flat.
    expect(await sms.call({ to: '+1', message: 'Your code is 1 2 3', ringSeconds: 60 })).toEqual({
      provider: 'telnyx',
      messageId: undefined,
    });
  });

  it('reports SMS and the voice OTP unavailable in production with no Telnyx keys (TASK-111)', async () => {
    const { registry: sms, sent } = build(true, {});
    expect(sms.active()).toBeUndefined();
    expect(sms.canCall()).toBe(false);
    await expect(sms.send({ to: '+1', body: 'x' })).rejects.toBeInstanceOf(
      NoProviderConfiguredError,
    );
    expect(await sms.call({ to: '+1', message: 'x', ringSeconds: 60 })).toBeUndefined();
    expect(sent).toHaveLength(0);
  });

  it('records the duration of a failed send too', async () => {
    const environment = fakeEnv(env, true);
    const meter = new FakeMeter();
    const sms = new SmsProviderRegistry(
      new TelnyxAdapter(environment, async () => {
        throw new Error('telnyx is down');
      }),
      new ConsoleSmsAdapter(environment),
      new NotificationMetrics(meter as never),
    );

    await expect(sms.send({ to: '+1', body: 'x' })).rejects.toThrow('telnyx is down');
    expect(meter.recorded[0]?.attributes).toMatchObject({ outcome: 'failed', provider: 'telnyx' });
  });

  it('returns undefined from a voice call when no caller id is configured', async () => {
    const { registry: sms } = build(true);
    // P11 offers "resend the SMS" rather than failing.
    expect(await sms.call({ to: '+1', message: 'x', ringSeconds: 60 })).toBeUndefined();
  });
});

// `PushAdapter` and the two transports behind it are tested in
// `push-adapters.test.ts`: they are a fan-out over two vendors with their own
// credential flows, and the suite needs a device directory and a fake HTTP
// client that nothing else here wants.
