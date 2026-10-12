/**
 * `infra/k8s/bootstrap/seal-app-secrets.sh` against the chart (TASK-096b).
 *
 * The script seals one Secret per deployable, and the chart looks every key of
 * a deployable's `secretKeys` up in that Secret — a key the script leaves out
 * is a pod in `CreateContainerConfigError` on the first release, twenty
 * minutes into it. That happened on paper before it could happen for real:
 * SECRETS.md's recipe gave the indexer four values while the chart asked for
 * six. So the keys each `seal "$NS" jeiger-<deployable>` call writes are held
 * to `values.yaml` here, in both directions.
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const script = readFileSync(resolve(repoRoot, 'infra/k8s/bootstrap/seal-app-secrets.sh'), 'utf8');
const values = parse(readFileSync(resolve(repoRoot, 'infra/helm/jeiger/values.yaml'), 'utf8')) as {
  deployables: Record<string, { secretKeys?: string[] }>;
};

/** The script as the shell reads it: a line ending in `\` joined to the next. */
const logicalLines = script.replace(/\r\n/gu, '\n').replace(/\\\n/gu, ' ').split('\n');

/** The third-party keys `"${providers[@]}"` expands to: the `for key in …; do ask` list. */
function providerKeys(): string[] {
  const loop = logicalLines.find((line) => /^for key in .*; do$/u.test(line.trim()));
  const keys = /^for key in (.*); do$/u.exec(loop?.trim() ?? '')?.[1] ?? '';
  return keys.split(/\s+/u).filter((key) => key.length > 0);
}

/** Each `seal "$NS" jeiger-<name> …` call, with the keys it writes. */
function sealedSecrets(): Map<string, string[]> {
  const sealed = new Map<string, string[]>();
  const calls = logicalLines.map((line) => /^seal "\$NS" jeiger-([a-z-]+)(.*)$/u.exec(line));
  for (const [, name = '', body = ''] of calls.filter((call) => call !== null)) {
    const keys = [...body.matchAll(/"([A-Za-z0-9_.]+)=\$\{WORK\}/gu)].map((match) => match[1]!);
    if (body.includes('"${providers[@]}"')) keys.push(...providerKeys());
    sealed.set(name, keys.toSorted());
  }
  return sealed;
}

describe('seal-app-secrets.sh', () => {
  it('reads the six third-party keys it asks for', () => {
    expect(providerKeys()).toEqual([
      'STRIPE_SECRET_KEY',
      'STRIPE_WEBHOOK_SECRET',
      'STRIPE_CONNECT_CLIENT_ID',
      'TWILIO_ACCOUNT_SID',
      'TWILIO_AUTH_TOKEN',
      'TWILIO_MESSAGING_SERVICE_SID',
    ]);
  });

  it("seals exactly the keys each deployable's secretKeys names", () => {
    const sealed = sealedSecrets();
    const deployables = Object.entries(values.deployables).filter(
      ([, deployable]) => (deployable.secretKeys ?? []).length > 0,
    );

    expect(deployables.length).toBeGreaterThan(0);
    for (const [name, deployable] of deployables) {
      expect(sealed.get(name), `seal-app-secrets.sh seals no jeiger-${name}`).toBeDefined();
      expect(sealed.get(name), `jeiger-${name}`).toEqual((deployable.secretKeys ?? []).toSorted());
    }
  });

  // Review of PR #23: an unanswered STRIPE_WEBHOOK_SECRET sealed as the literal
  // `not-configured` let anyone who read the script sign a Stripe event the API
  // accepts. A known string is allowed for an identifier, never for a secret.
  it('never seals an unanswered secret as a fixed string', () => {
    const identifiers = (/^IDENTIFIERS='(.*)'$/mu.exec(script)?.[1] ?? '')
      .split(/\s+/u)
      .filter((key) => key.length > 0);
    expect(identifiers.length).toBeGreaterThan(0);
    for (const key of identifiers) {
      expect(providerKeys()).toContain(key);
      expect(key, `${key} is a secret, not an identifier`).not.toMatch(
        /SECRET|TOKEN|KEY|PASSWORD/u,
      );
    }
    for (const verifier of ['STRIPE_WEBHOOK_SECRET', 'TWILIO_AUTH_TOKEN']) {
      expect(providerKeys()).toContain(verifier);
      expect(identifiers).not.toContain(verifier);
    }

    const start = logicalLines.findIndex((line) => line.trim() === 'ask() {');
    const end = logicalLines.findIndex((line, index) => index > start && line === '}');
    expect(start).toBeGreaterThan(-1);
    const body = logicalLines.slice(start + 1, end).map((line) => line.trim());

    // What ask() writes: the answer, the identifier placeholder, or random bytes.
    const writes = body.filter((line) => /^(put|hex32) /u.test(line));
    expect(writes.toSorted()).toEqual([
      'hex32 "${WORK}/${key}"',
      'put "${WORK}/${key}" "$value"',
      `put "\${WORK}/\${key}" 'not-configured'`,
    ]);
    const fixed = body.indexOf(`put "\${WORK}/\${key}" 'not-configured'`);
    expect(body[fixed - 1]).toBe('if [[ $IDENTIFIERS == *" ${key} "* ]]; then');
    expect(body.join('\n')).not.toMatch(/value=(?!'')\S/u);
  });

  it('seals the key material the chart mounts', () => {
    expect(sealedSecrets().get('key-material')).toEqual(['jwt.key', 'jwt.pub', 'pii.key']);
  });
});
