/**
 * `ADMIN_IP_ALLOWLIST` — feature map §38's "security" row.
 *
 * The properties that matter are the ones where being wrong fails **open** or
 * locks the operator out, so those are what this covers:
 *
 * 1. an unset or empty list allows everybody, because a deployment that has not
 *    configured one must not lock itself out;
 * 2. a malformed entry is dropped and never widens the list;
 * 3. an address that cannot be parsed is refused while a list exists, so a
 *    malformed `X-Forwarded-For` is not the way past it;
 * 4. IPv4-mapped IPv6 matches an IPv4 rule, because that is how a dual-stack
 *    Node process reports a v4 client and the allow-list would otherwise stop
 *    working the day the ingress is reconfigured.
 */

import { describe, expect, it } from 'vitest';

import { clientAddress, isAllowed, parseAddress, parseAllowlist } from '../../src/lib/ip-allowlist';

function allows(list: string | undefined, address: string | undefined): boolean {
  return isAllowed(address, parseAllowlist(list));
}

describe('an empty allow-list', () => {
  it('allows everybody, however it is empty', () => {
    for (const value of [undefined, '', '   ', ',', ' , , ']) {
      expect(allows(value, '203.0.113.5'), `"${String(value)}" must mean everybody`).toBe(true);
    }
  });

  it('allows a request with no address at all', () => {
    // Nothing in front of the app sets `X-Forwarded-For` in development, and a
    // developer being 404ed by an unconfigured allow-list would be absurd.
    expect(allows(undefined, undefined)).toBe(true);
  });
});

describe('a configured allow-list', () => {
  it('matches inside a CIDR and refuses outside it', () => {
    expect(allows('203.0.113.0/24', '203.0.113.5')).toBe(true);
    expect(allows('203.0.113.0/24', '203.0.113.255')).toBe(true);
    expect(allows('203.0.113.0/24', '203.0.114.1')).toBe(false);
  });

  it('reads a bare address as a single host', () => {
    expect(allows('198.51.100.7', '198.51.100.7')).toBe(true);
    expect(allows('198.51.100.7', '198.51.100.8')).toBe(false);
  });

  it('accepts several entries, separated and spaced any way', () => {
    const list = ' 203.0.113.0/24 ,198.51.100.7,  2001:db8::/32 ';
    expect(allows(list, '203.0.113.9')).toBe(true);
    expect(allows(list, '198.51.100.7')).toBe(true);
    expect(allows(list, '2001:db8::dead:beef')).toBe(true);
    expect(allows(list, '192.0.2.1')).toBe(false);
  });

  it('refuses an address it cannot parse, rather than letting it through', () => {
    // The direction that matters: a malformed forwarded header must not become
    // the way past the list.
    expect(allows('203.0.113.0/24', 'not-an-address')).toBe(false);
    expect(allows('203.0.113.0/24', '')).toBe(false);
    expect(allows('203.0.113.0/24', undefined)).toBe(false);
  });

  it('handles a prefix that does not fall on a byte boundary', () => {
    // /25 splits the last byte, which is where an off-by-one in the mask shows.
    expect(allows('203.0.113.0/25', '203.0.113.127')).toBe(true);
    expect(allows('203.0.113.0/25', '203.0.113.128')).toBe(false);
  });

  it('treats /0 as everything of that family, and only that family', () => {
    expect(allows('0.0.0.0/0', '1.2.3.4')).toBe(true);
    // A v4 address is not inside a v6 network. Comparing them by truncating
    // bytes would make `::/0` allow the whole internet twice over.
    expect(allows('::/0', '1.2.3.4')).toBe(false);
    expect(allows('::/0', '2001:db8::1')).toBe(true);
  });
});

describe('malformed entries', () => {
  it('are reported and never widen the list', () => {
    const parsed = parseAllowlist('203.0.113.0/24, nonsense, 10.0.0.0/99, 999.1.1.1');

    expect(parsed.invalid).toEqual(['nonsense', '10.0.0.0/99', '999.1.1.1']);
    expect(parsed.entries).toHaveLength(1);
    expect(isAllowed('203.0.113.5', parsed)).toBe(true);
    expect(isAllowed('10.0.0.1', parsed)).toBe(false);
  });

  it('refuses a prefix that is not plain digits', () => {
    expect(parseAllowlist('10.0.0.0/0x8').invalid).toEqual(['10.0.0.0/0x8']);
    expect(parseAllowlist('10.0.0.0/ 8').invalid).toEqual(['10.0.0.0/ 8']);
  });

  it('refuses an octet with a leading zero', () => {
    // `010` is octal to some parsers and decimal to others. An allow-list that
    // disagrees with the resolver about what an address means is worse than one
    // that refuses to guess.
    expect(parseAllowlist('10.0.0.010').invalid).toEqual(['10.0.0.010']);
  });
});

describe('IPv6', () => {
  it('expands `::` in every position', () => {
    expect(parseAddress('::1')).toEqual(
      new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]),
    );
    expect(parseAddress('2001:db8::')).toEqual(
      new Uint8Array([0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    );
    expect(parseAddress('::')).toEqual(new Uint8Array(16));
  });

  it('requires all eight groups when there is no `::`', () => {
    expect(parseAddress('2001:db8:0:0:0:0:0:1')).toBeDefined();
    expect(parseAddress('2001:db8:0:0:0:0:1')).toBeUndefined();
  });

  it('reduces an IPv4-mapped address to its four IPv4 bytes', () => {
    // The case that breaks an allow-list silently the day the ingress is
    // reconfigured for IPv6.
    expect(parseAddress('::ffff:203.0.113.5')).toEqual(new Uint8Array([203, 0, 113, 5]));
    expect(allows('203.0.113.0/24', '::ffff:203.0.113.5')).toBe(true);
  });

  it('accepts the bracketed form and ignores a zone identifier', () => {
    expect(parseAddress('[2001:db8::1]')).toEqual(parseAddress('2001:db8::1'));
    expect(parseAddress('fe80::1%eth0')).toEqual(parseAddress('fe80::1'));
  });

  it('refuses more than one `::`', () => {
    expect(parseAddress('2001::db8::1')).toBeUndefined();
  });
});

describe('clientAddress', () => {
  function headers(values: Record<string, string>): { get(name: string): string | null } {
    return { get: (name) => values[name] ?? null };
  }

  it('takes the last entry of X-Forwarded-For, the one the ingress appended', () => {
    expect(
      clientAddress(headers({ 'x-forwarded-for': '203.0.113.5, 70.41.3.18, 150.172.238.178' })),
    ).toBe('150.172.238.178');
    expect(clientAddress(headers({ 'x-forwarded-for': ' 198.51.100.7 ' }))).toBe('198.51.100.7');
  });

  it('refuses a forged first entry inside the list; the real peer decides (q1213)', () => {
    // What NGINX Ingress sends for a client at 198.51.100.7 that wrote its own
    // `X-Forwarded-For: 203.0.113.5`: `$proxy_add_x_forwarded_for` appends the peer.
    const forged = headers({
      'x-forwarded-for': '203.0.113.5, 198.51.100.7',
      'x-real-ip': '198.51.100.7',
    });
    expect(allows('203.0.113.0/24', clientAddress(forged))).toBe(false);
    expect(allows('198.51.100.7', clientAddress(forged))).toBe(true);
  });

  it('refuses a malformed chain rather than falling back', () => {
    for (const value of ['203.0.113.5,', '203.0.113.5, ', ',', '203.0.113.5, not-an-address']) {
      const address = clientAddress(
        headers({ 'x-forwarded-for': value, 'x-real-ip': '203.0.113.5' }),
      );
      expect(allows('203.0.113.0/24', address), `"${value}" must be refused`).toBe(false);
    }
  });

  it('falls back to X-Real-IP only when X-Forwarded-For is absent', () => {
    expect(clientAddress(headers({ 'x-real-ip': ' 203.0.113.5 ' }))).toBe('203.0.113.5');
  });

  it('answers undefined when neither header is set', () => {
    expect(clientAddress(headers({}))).toBeUndefined();
    expect(clientAddress(headers({ 'x-forwarded-for': '' }))).toBeUndefined();
  });
});
