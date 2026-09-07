/**
 * Hashing the two things a request says about where it came from.
 *
 * PDD §15 asks for "device binding, user-agent, IP hashed" and PDD §15's
 * Compliance row makes location history conditional on a lawful basis (P12).
 * Both are honoured the same way: the raw value is used to compute a keyed
 * hash and then dropped, so the row can answer "is this the same device / the
 * same network as last time?" without ever being a location history.
 *
 * A **keyed** hash, again, and for a sharper reason than the blind index: the
 * IPv4 space is 2^32, which a laptop enumerates against an unkeyed SHA-256 in
 * minutes. `sha256(ip)` is not an anonymisation of an IP address, it is an IP
 * address written in hex. The HMAC key makes the table useless to anyone who
 * takes only the table.
 *
 * The device hash mixes the client's own installation id with the user agent,
 * so two installations on one machine are two devices and a token replayed from
 * a different browser is a new device — which is what makes the
 * `account.security_alert` on an unseen device meaningful. Nothing is *granted*
 * by a device matching: it labels a session, it does not authenticate one.
 */

import { createHmac } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import { KeyMaterial } from './key-material.js';

/** Longest user agent stored. Anything past this is a fingerprint, not a label. */
export const USER_AGENT_MAX_LENGTH = 300;

@Injectable()
export class RequestFingerprint {
  constructor(private readonly keys: KeyMaterial) {}

  /**
   * Hash a client IP. `null` in, `null` out: a request with no determinable
   * address (a unix socket, a test harness) is a fact worth storing as absence
   * rather than as the hash of an empty string, which would make every such
   * session look like the same one.
   */
  hashIp(ip: string | undefined | null): string | null {
    if (ip === undefined || ip === null || ip.trim().length === 0) return null;
    return createHmac('sha256', this.keys.ipHash).update(ip.trim(), 'utf8').digest('hex');
  }

  /**
   * Hash a device: the client's installation id plus its user agent.
   *
   * Returns `null` when the client offered neither, because a device row keyed
   * on "nothing" would collect every anonymous session of every user into one
   * entry and then report it in the device list as a real device.
   */
  hashDevice(deviceId: string | undefined, userAgent: string | undefined): string | null {
    const id = deviceId?.trim() ?? '';
    const agent = userAgent?.trim() ?? '';
    if (id.length === 0 && agent.length === 0) return null;

    // Length-prefixed rather than concatenated: `('ab', 'c')` and `('a', 'bc')`
    // must not be the same device.
    const material = `${String(id.length)}:${id}|${String(agent.length)}:${agent}`;
    return createHmac('sha256', this.keys.deviceHash).update(material, 'utf8').digest('hex');
  }
}

/**
 * Trim a user agent to something a person recognises in a device list.
 *
 * Stored in the clear, unlike the IP, because it is what the list is *for* —
 * "Chrome on Windows" is the whole point of showing the row — and because it
 * identifies a browser build rather than a person or a place.
 */
export function normaliseUserAgent(userAgent: string | undefined): string | null {
  const trimmed = userAgent?.trim();
  if (trimmed === undefined || trimmed.length === 0) return null;
  return trimmed.slice(0, USER_AGENT_MAX_LENGTH);
}
