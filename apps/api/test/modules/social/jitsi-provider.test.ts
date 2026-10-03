/**
 * The self-hosted Jitsi room token (TASK-104a · `SOC-3`; ADR-156).
 *
 * Every token is checked here the way Prosody checks it — independently, with
 * `jose.jwtVerify` and the shared secret — so what is proved is the token a
 * Jitsi deployment would accept: HS256, `iss` = the app id, `aud`, `sub` =
 * the domain, `room` = this call's room and no other, `nbf`/`exp`.
 */

import { decodeJwt, decodeProtectedHeader, jwtVerify } from 'jose';
import { describe, expect, it, vi } from 'vitest';
import { configKey, type ConfigKey } from '@jeiger/contracts';

import {
  JITSI_NOT_BEFORE_SKEW_SECONDS,
  JitsiTokenService,
  RtcUnavailableError,
} from '../../../src/modules/social/calls/jitsi-provider.js';

const SECRET = 'prosody-app-secret';
const CALL_ID = '44444444-4444-4444-8444-444444444444';
const USER = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-10-03T12:00:00.000Z');
const UNTIL = new Date('2026-10-03T13:00:45.000Z');

interface Setup {
  provider?: string;
  jitsi?: { domain: string | null; appId: string | null; audience: string };
  relayOnly?: boolean;
  secret?: string | undefined;
}

function build(setup: Setup = {}) {
  const values: Partial<Record<ConfigKey, unknown>> = {
    'calls.rtc_provider': setup.provider ?? 'jitsi',
    'calls.jitsi': setup.jitsi ?? {
      domain: 'meet.example.org',
      appId: 'jeiger',
      audience: 'jitsi',
    },
    'calls.relay_only': setup.relayOnly ?? true,
  };
  const config = {
    get: vi.fn(async (key: ConfigKey) => (key in values ? values[key] : configKey(key)?.default)),
  };
  const secret = 'secret' in setup ? setup.secret : SECRET;
  const env = { optional: (key: string) => (key === 'JITSI_APP_SECRET' ? secret : undefined) };
  return new JitsiTokenService(config as never, env as never, () => NOW);
}

const key = new TextEncoder().encode(SECRET);

describe('the room token', () => {
  it('is the HS256 token Prosody accepts, for this call’s room only', async () => {
    const issued = await build().issue({
      callId: CALL_ID,
      userId: USER,
      media: 'video',
      until: UNTIL,
    });

    const { payload, protectedHeader } = await jwtVerify(issued.session.jwt, key, {
      algorithms: ['HS256'],
      issuer: 'jeiger',
      audience: 'jitsi',
      subject: 'meet.example.org',
      currentDate: NOW,
    });
    expect(protectedHeader).toEqual({ alg: 'HS256', typ: 'JWT' });
    expect(payload).toEqual({
      room: `jeiger-${CALL_ID}`,
      context: { user: { id: USER } },
      iss: 'jeiger',
      aud: 'jitsi',
      sub: 'meet.example.org',
      iat: NOW.getTime() / 1000,
      nbf: NOW.getTime() / 1000 - JITSI_NOT_BEFORE_SKEW_SECONDS,
      exp: UNTIL.getTime() / 1000,
    });
    expect(issued).toMatchObject({ provider: 'jitsi', expiresAt: UNTIL });
  });

  it('is refused under any other secret, and once it has expired', async () => {
    const issued = await build().issue({
      callId: CALL_ID,
      userId: USER,
      media: 'audio',
      until: UNTIL,
    });
    await expect(
      jwtVerify(issued.session.jwt, new TextEncoder().encode('another-secret'), {
        currentDate: NOW,
      }),
    ).rejects.toThrow();
    await expect(
      jwtVerify(issued.session.jwt, key, { currentDate: new Date(UNTIL.getTime() + 1_000) }),
    ).rejects.toThrow();
  });

  it('carries nothing about the person but their account id — no name, no address, no avatar', async () => {
    const issued = await build().issue({
      callId: CALL_ID,
      userId: USER,
      media: 'audio',
      until: UNTIL,
    });
    expect(decodeJwt(issued.session.jwt)['context']).toEqual({ user: { id: USER } });
    expect(decodeProtectedHeader(issued.session.jwt).alg).toBe('HS256');
  });
});

describe('the session handed to the client', () => {
  it('opens the call’s room with the token, peer-to-peer off and, for a voice call, audio only', async () => {
    const issued = await build().issue({
      callId: CALL_ID,
      userId: USER,
      media: 'audio',
      until: UNTIL,
    });
    const url = new URL(issued.session.url);

    expect(issued.session).toMatchObject({
      domain: 'meet.example.org',
      roomName: `jeiger-${CALL_ID}`,
      p2p: false,
      startAudioOnly: true,
    });
    expect(url.origin + url.pathname).toBe(`https://meet.example.org/jeiger-${CALL_ID}`);
    expect(url.searchParams.get('jwt')).toBe(issued.session.jwt);
    expect(url.hash).toContain('config.p2p.enabled=false');
    expect(url.hash).toContain('config.startWithVideoMuted=true');
  });

  it('starts a video call with video, and allows peer-to-peer only when relay-only is turned off', async () => {
    const video = await build({ relayOnly: false }).issue({
      callId: CALL_ID,
      userId: USER,
      media: 'video',
      until: UNTIL,
    });
    expect(video.session).toMatchObject({ p2p: true, startAudioOnly: false });
    expect(new URL(video.session.url).hash).toContain('config.p2p.enabled=true');
  });
});

describe('unavailable, not broken', () => {
  it.each([
    ['the shipped `none`', { provider: 'none' }],
    ['no domain', { jitsi: { domain: null, appId: 'jeiger', audience: 'jitsi' } }],
    ['no app id', { jitsi: { domain: 'meet.example.org', appId: null, audience: 'jitsi' } }],
    ['no secret deployed', { secret: undefined }],
    ['an empty secret', { secret: '' }],
  ] as const)('signs nothing with %s', async (_label, setup) => {
    const service = build(setup as Setup);
    expect(await service.available()).toBe(false);
    await expect(
      service.issue({ callId: CALL_ID, userId: USER, media: 'audio', until: UNTIL }),
    ).rejects.toBeInstanceOf(RtcUnavailableError);
  });

  it('reports the provider as the console reads it, never the secret', async () => {
    const status = await build().status();
    expect(status).toEqual({
      name: 'jitsi',
      configured: true,
      domain: 'meet.example.org',
      appId: 'jeiger',
      audience: 'jitsi',
    });
    expect(JSON.stringify(status)).not.toContain(SECRET);
  });
});
