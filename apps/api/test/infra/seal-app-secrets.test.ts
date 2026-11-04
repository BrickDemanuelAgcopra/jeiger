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

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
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
  // The bare-word list, not --stripe's loop over its arrays (TASK-191).
  const loop = logicalLines.find((line) => /^for key in [A-Z_ ]+; do$/u.test(line.trim()));
  const keys = /^for key in ([A-Z_ ]+); do$/u.exec(loop?.trim() ?? '')?.[1] ?? '';
  return keys.split(/\s+/u).filter((key) => key.length > 0);
}

/**
 * Keys a deployable's `secretKeys` names that the secrets mode does not seal,
 * because a later mode merges them into the Secret it wrote (TASK-112).
 */
const TELNYX_SMS = ['TELNYX_API_KEY', 'TELNYX_MESSAGING_PROFILE_ID'];
const TELNYX_ALL = [
  ...TELNYX_SMS,
  'TELNYX_PUBLIC_KEY',
  'TELNYX_VOICE_CONNECTION_ID',
  'TELNYX_VOICE_FROM_NUMBER',
  'TELNYX_ACCOUNT_SID',
  'TELNYX_OUTBOUND_VOICE_PROFILE_ID',
  'TELNYX_VOICE_WEBHOOK_BASE_URL',
];
const MERGED_LATER: Record<string, readonly string[]> = {
  // TASK-111: every TELNYX_* is optional and `--telnyx` merges them in.
  'notification-worker': ['SMTP_URL', ...TELNYX_SMS],
  // TASK-191: the Connected-accounts destination's secret exists only once the
  // destination does, so `--stripe` adds it.
  'api-core': ['STRIPE_CONNECT_WEBHOOK_SECRET', ...TELNYX_ALL],
  'api-worker': TELNYX_ALL,
};

/** The `--smtp-url` mode's block: from its `if` to the `fi` that closes it. */
function smtpUrlMode(): string[] {
  const start = logicalLines.findIndex((line) => line === 'if [[ $MODE == --smtp-url ]]; then');
  const end = logicalLines.findIndex((line, index) => index > start && line === 'fi');
  expect(start, 'seal-app-secrets.sh has no --smtp-url mode').toBeGreaterThan(-1);
  return logicalLines.slice(start + 1, end).map((line) => line.trim());
}

/** A mode's block: from its `if [[ $MODE == <flag> ]]; then` to the `fi` that closes it. */
function modeBlock(flag: string): string[] {
  const start = logicalLines.findIndex((line) => line === `if [[ $MODE == ${flag} ]]; then`);
  const end = logicalLines.findIndex((line, index) => index > start && line === 'fi');
  expect(start, `seal-app-secrets.sh has no ${flag} mode`).toBeGreaterThan(-1);
  return logicalLines.slice(start + 1, end).map((line) => line.trim());
}

/** A top-level shell function's definition, as written: one line, or through its closing `}`. */
function shellFunction(name: string): string {
  const start = logicalLines.findIndex((line) => line.startsWith(`${name}() {`));
  expect(start, `seal-app-secrets.sh defines no ${name}()`).toBeGreaterThan(-1);
  if (logicalLines[start]!.endsWith('}')) return logicalLines[start]!;
  const end = logicalLines.findIndex((line, index) => index > start && line === '}');
  return logicalLines.slice(start, end + 1).join('\n');
}

const hasBash = spawnSync('bash', ['-c', 'exit 0']).status === 0;

/** A `readonly NAME=(…)` array in a block, as its words. */
function arrayIn(block: readonly string[], name: string): string[] {
  const line = block.find((entry) => entry.startsWith(`readonly ${name}=(`)) ?? '';
  return (/=\((.*)\)$/u.exec(line)?.[1] ?? '').split(/\s+/u).filter((word) => word.length > 0);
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
  it('reads the three Stripe keys it asks for, and no SMS key (TASK-111)', () => {
    expect(providerKeys()).toEqual([
      'STRIPE_SECRET_KEY',
      'STRIPE_WEBHOOK_SECRET',
      'STRIPE_CONNECT_CLIENT_ID',
    ]);
    expect(script).not.toMatch(/TWILIO_/u);
  });

  it("seals exactly the keys each deployable's secretKeys names", () => {
    const sealed = sealedSecrets();
    const deployables = Object.entries(values.deployables).filter(
      ([, deployable]) => (deployable.secretKeys ?? []).length > 0,
    );

    expect(deployables.length).toBeGreaterThan(0);
    for (const [name, deployable] of deployables) {
      const later = MERGED_LATER[name] ?? [];
      expect(sealed.get(name), `seal-app-secrets.sh seals no jeiger-${name}`).toBeDefined();
      expect(sealed.get(name), `jeiger-${name}`).toEqual(
        (deployable.secretKeys ?? []).filter((key) => !later.includes(key)).toSorted(),
      );
    }
    for (const [name, keys] of Object.entries(MERGED_LATER)) {
      for (const key of keys) expect(values.deployables[name]?.secretKeys).toContain(key);
    }
  });

  // TASK-112: SMTP_URL is the one key the secrets mode leaves out, so the mode
  // that adds it must add exactly it, to exactly that Secret, the way seal.sh
  // seals everything else: from a file, strict scope, into the committed file.
  it('merges SMTP_URL, and nothing else, into the notification-worker Secret', () => {
    const mode = smtpUrlMode();
    const create = mode.filter((line) => line.startsWith('kubectl create secret generic '));
    expect(create).toHaveLength(1);
    expect(create[0]).toMatch(/^kubectl create secret generic jeiger-notification-worker /u);
    expect(
      [...create[0]!.matchAll(/--from-(\w+)=([A-Za-z0-9_.]+)=/gu)].map((m) => m.slice(1)),
    ).toEqual([['file', 'SMTP_URL']]);
    expect(create[0]).toContain('--dry-run=client');
    expect(create[0]).toMatch(/\|$/u);

    const seal = mode[mode.indexOf(create[0]!) + 1] ?? '';
    expect(seal).toMatch(/^kubeseal /u);
    expect(seal).toContain('--scope strict');
    expect(seal).toContain('--namespace "$NS"');
    expect(seal).toContain('--merge-into "${WORK}/merged.yaml"');

    // The committed file is written once, from the spliced copy, and only
    // after the three checks that refuse a merge which touched anything else.
    const write = mode.indexOf('cat -- "${WORK}/spliced.yaml" >"$file"');
    expect(mode.filter((line) => line.includes('>"$file"'))).toHaveLength(1);
    const refusals = mode
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => line.includes('the committed file is unchanged.'));
    expect(refusals).toHaveLength(3);
    for (const { index } of refusals) expect(index).toBeLessThan(write);
  });

  it('reads the SES password at a hidden prompt and percent-encodes it from files', () => {
    const mode = smtpUrlMode();
    expect(mode).toContain("read -rsp 'SES SMTP password (not echoed): ' smtp_password");
    expect(mode).toContain('unset smtp_password');
    const from = mode.indexOf("python3 -I -c '");
    const to = mode.findIndex((line, index) => index > from && line.startsWith("' "));
    expect(from).toBeGreaterThan(-1);
    const encode = mode.slice(from, to + 1).join('\n');
    expect(encode).toContain('quote(password, safe="")');
    expect(encode).toContain('unquote(parts.password) == password');
    // Both credentials reach python3 as file paths, never as argv values.
    expect(encode).toContain('"${WORK}/smtp-user" "${WORK}/smtp-password"');
    expect(encode).not.toMatch(/\$smtp_password|\$\{smtp_password\}/u);
  });

  // TASK-177 (q1286): Canva's client secret goes to api-core alone, the way
  // SMTP_URL goes to the notification-worker — merged, strict scope — but from
  // the pipe rather than a file: the plaintext is never on disk.
  it('merges CANVA_CLIENT_SECRET, and nothing else, into the api-core Secret', () => {
    const mode = modeBlock('--canva-secret');
    const create = mode.filter((line) => line.startsWith('kubectl create secret generic '));
    expect(create).toHaveLength(1);
    expect(create[0]).toMatch(/^kubectl create secret generic jeiger-api-core /u);
    expect(
      [...create[0]!.matchAll(/--from-(\w+)=([A-Za-z0-9_.]+)=(\S+)/gu)].map((m) => m.slice(1)),
    ).toEqual([['file', 'CANVA_CLIENT_SECRET', '/dev/stdin']]);
    expect(create[0]).toContain('--dry-run=client');

    const seal = mode[mode.indexOf(create[0]!) + 1] ?? '';
    expect(seal).toMatch(/^kubeseal /u);
    expect(seal).toContain('--scope strict');
    expect(seal).toContain('--merge-into "${WORK}/merged.yaml"');

    const write = mode.indexOf('cat -- "${WORK}/spliced.yaml" >"$file"');
    expect(mode.filter((line) => line.includes('>"$file"'))).toHaveLength(1);
    const refusals = mode
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => line.includes('the committed file is unchanged.'));
    expect(refusals).toHaveLength(3);
    for (const { index } of refusals) expect(index).toBeLessThan(write);
  });

  it('reads the Canva secret twice at hidden prompts, never in argv, never on disk', () => {
    const mode = modeBlock('--canva-secret');
    const prompts = mode.filter((line) => line.startsWith('read '));
    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) expect(prompt).toMatch(/^read -rsp /u);
    // Past its checks, the value is named once: by the builtin piping it to kubectl.
    const uses = mode.filter(
      (line) => /\$canva_secret|\$\{canva_secret\}/u.test(line) && !line.startsWith('[['),
    );
    expect(uses).toEqual([`printf '%s' "$canva_secret" |`]);
    expect(mode).toContain('unset canva_secret');
    expect(mode).toContain('unset canva_again');
    expect(mode.join(' ')).not.toMatch(/\bput "|canva-secret"/u);
  });

  // The prod operator's #158 review: like --stripe, the committed api-core file
  // must be what the cluster runs, key by key, or a stale checkout's merge would
  // roll another key back — and that is known before the secret is typed.
  it('holds the committed api-core file to the live SealedSecret before it asks', () => {
    const mode = modeBlock('--canva-secret');
    const held = mode.indexOf('held_to_cluster jeiger-api-core');
    expect(held).toBeGreaterThan(-1);
    expect(held).toBeLessThan(mode.findIndex((line) => line.startsWith('read ')));
    expect(held).toBeLessThan(mode.indexOf('cp -- "$file" "${WORK}/merged.yaml"'));
    // One helper, shared with --stripe, not a second copy of it.
    expect(logicalLines.filter((line) => line.startsWith('held_to_cluster() {'))).toHaveLength(1);
    expect(mode.join(' ')).not.toContain('get sealedsecret');
  });

  // TASK-225 (AUTH-1): Google sign-in's client secret takes --canva-secret's
  // path exactly — api-core alone, merged, strict scope, from the pipe.
  it('merges GOOGLE_OAUTH_CLIENT_SECRET, and nothing else, into the api-core Secret', () => {
    const mode = modeBlock('--google-oauth');
    const create = mode.filter((line) => line.startsWith('kubectl create secret generic '));
    expect(create).toHaveLength(1);
    expect(create[0]).toMatch(/^kubectl create secret generic jeiger-api-core /u);
    expect(
      [...create[0]!.matchAll(/--from-(\w+)=([A-Za-z0-9_.]+)=(\S+)/gu)].map((m) => m.slice(1)),
    ).toEqual([['file', 'GOOGLE_OAUTH_CLIENT_SECRET', '/dev/stdin']]);
    expect(create[0]).toContain('--dry-run=client');

    const seal = mode[mode.indexOf(create[0]!) + 1] ?? '';
    expect(seal).toMatch(/^kubeseal /u);
    expect(seal).toContain('--scope strict');
    expect(seal).toContain('--merge-into "${WORK}/merged.yaml"');

    const write = mode.indexOf('cat -- "${WORK}/spliced.yaml" >"$file"');
    expect(mode.filter((line) => line.includes('>"$file"'))).toHaveLength(1);
    const refusals = mode
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => line.includes('the committed file is unchanged.'));
    expect(refusals).toHaveLength(3);
    for (const { index } of refusals) expect(index).toBeLessThan(write);
  });

  it('reads the Google secret twice at hidden prompts, never in argv, never on disk', () => {
    const mode = modeBlock('--google-oauth');
    const prompts = mode.filter((line) => line.startsWith('read '));
    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) expect(prompt).toMatch(/^read -rsp /u);
    const uses = mode.filter(
      (line) => /\$google_secret|\$\{google_secret\}/u.test(line) && !line.startsWith('[['),
    );
    expect(uses).toEqual([`printf '%s' "$google_secret" |`]);
    expect(mode).toContain('unset google_secret');
    expect(mode).toContain('unset google_again');
    const held = mode.indexOf('held_to_cluster jeiger-api-core');
    expect(held).toBeGreaterThan(-1);
    expect(held).toBeLessThan(mode.findIndex((line) => line.startsWith('read ')));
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
    for (const verifier of ['STRIPE_WEBHOOK_SECRET']) {
      expect(providerKeys()).toContain(verifier);
      expect(identifiers).not.toContain(verifier);
    }

    const start = logicalLines.findIndex((line) => line.trim() === 'ask() {');
    const end = logicalLines.findIndex((line, index) => index > start && line === '}');
    expect(start).toBeGreaterThan(-1);
    const body = logicalLines.slice(start + 1, end).map((line) => line.trim());

    // What ask() writes: the answer, the identifier placeholder, the reader's
    // own refused value (next test), or random bytes.
    const writes = body.filter((line) => /^(put|hex32) /u.test(line));
    expect(writes.toSorted()).toEqual([
      'hex32 "${WORK}/${key}"',
      'put "${WORK}/${key}" "$value"',
      'put "${WORK}/${key}" "${ABSENT[$key]}"',
      `put "\${WORK}/\${key}" 'not-configured'`,
    ]);
    const fixed = body.indexOf(`put "\${WORK}/\${key}" 'not-configured'`);
    expect(body[fixed - 1]).toBe('if [[ $IDENTIFIERS == *" ${key} "* ]]; then');
    const absent = body.indexOf('put "${WORK}/${key}" "${ABSENT[$key]}"');
    expect(body[absent - 1]).toBe('elif [[ -n ${ABSENT[$key]-} ]]; then');
    expect(body.join('\n')).not.toMatch(/value=(?!'')\S/u);
  });

  // Review of PR #23, non-blocking: a random Stripe key fails at Stripe with a
  // 401, where the code's own placeholder answers 503. A secret may be sealed
  // as a known value only when the code reading it refuses exactly that value.
  it('seals an ABSENT value only where its reader refuses it', () => {
    const source = (path: string) => readFileSync(resolve(repoRoot, 'apps/api/src', path), 'utf8');
    const placeholderKeys =
      /const PLACEHOLDER_KEYS = new Set\(\[([^\]]*)\]\)/u.exec(
        source('modules/commerce/stripe/stripe.client.ts'),
      )?.[1] ?? '';
    const refused: Record<string, string[]> = {
      STRIPE_SECRET_KEY: [...placeholderKeys.matchAll(/'([^']+)'/gu)].map((match) => match[1]!),
      STRIPE_WEBHOOK_SECRET: [
        /const PLACEHOLDER_SECRET = '([^']+)'/u.exec(
          source('modules/commerce/webhooks/stripe-webhook.controller.ts'),
        )?.[1] ?? '',
      ],
    };

    const declared = /^declare -A ABSENT=\((.*)\)$/mu.exec(script)?.[1] ?? '';
    const absent = [...declared.matchAll(/\[([A-Z_]+)\]='([^']+)'/gu)];
    expect(absent.length).toBeGreaterThan(0);
    for (const [, key = '', value = ''] of absent) {
      expect(refused[key], `${key} has no reader known to refuse a placeholder`).toBeDefined();
      expect(refused[key]).toContain(value);
    }
  });

  // TASK-191: the real Stripe keys, merged into the three Secrets whose
  // deployables read them — and nothing generated, so no other key can move.
  describe('--stripe', () => {
    const mode = modeBlock('--stripe');
    const targets = arrayIn(mode, 'STRIPE_TARGETS');
    const shared = arrayIn(mode, 'STRIPE_SHARED');
    const coreOnly = arrayIn(mode, 'STRIPE_CORE_ONLY');

    it('merges into exactly the Secrets whose secretKeys name Stripe, each its own keys', () => {
      const stripeKeys = new Set([...shared, ...coreOnly]);
      const readers = Object.entries(values.deployables)
        .filter(([, d]) => (d.secretKeys ?? []).some((key) => stripeKeys.has(key)))
        .map(([name]) => `jeiger-${name}`)
        .toSorted();
      expect(targets.toSorted()).toEqual(readers);

      for (const name of targets) {
        const declared = values.deployables[name.replace(/^jeiger-/u, '')]?.secretKeys ?? [];
        const merged = name === 'jeiger-api-core' ? [...shared, ...coreOnly] : shared;
        expect(
          declared.filter((key) => key.startsWith('STRIPE_')).toSorted(),
          `${name} reads other Stripe keys than --stripe merges`,
        ).toEqual(merged.toSorted());
      }
      expect(mode).toContain('[[ $name == jeiger-api-core ]] && keys+=("${STRIPE_CORE_ONLY[@]}")');
    });

    it('asks at hidden prompts, checks each shape, and generates nothing', () => {
      expect(mode).toContain('read -rsp "${key}, ${STRIPE_PROMPT[$key]}: " value');
      expect(mode).toContain('unset value');
      for (const key of [...shared, ...coreOnly]) {
        expect(
          mode.some((line) => line.startsWith(`[${key}]='^`)),
          `${key} has no shape`,
        ).toBe(true);
      }
      // A publishable key is never a secret key.
      expect(mode).toContain("[STRIPE_SECRET_KEY]='^(sk|rk)_(test|live)_[0-9A-Za-z]{16,}$'");
      expect(mode.join(' ')).not.toMatch(/(hex32|openssl|genpkey) /u);
    });

    it('seals from files, strict, into copies, and writes the committed files last', () => {
      const create = mode.filter((line) => line.startsWith('kubectl create secret generic '));
      expect(create).toEqual([
        'kubectl create secret generic "$name" --namespace "$NS" --dry-run=client -o yaml "${from[@]}" |',
      ]);
      expect(mode).toContain(
        'for key in "${keys[@]}"; do from+=("--from-file=${key}=${WORK}/${key}"); done',
      );
      expect(mode.join(' ')).not.toContain('--from-literal');
      const seal = mode[mode.indexOf(create[0]!) + 1] ?? '';
      expect(seal).toMatch(/^kubeseal /u);
      expect(seal).toContain('--scope strict');
      expect(seal).toContain('--merge-into "${WORK}/${name}.merged.yaml"');

      // The cluster check, then every refusal, all before the one write.
      const write = mode.indexOf(
        'cat -- "${WORK}/${name}.spliced.yaml" >"$(sealed_path "$NS" "$name")"',
      );
      expect(write).toBeGreaterThan(-1);
      expect(mode.filter((line) => /(^|[^2])>"\$\(sealed_path/u.test(line))).toHaveLength(1);
      const lastRefusal = Math.max(
        ...mode
          .map((line, index) => (line.includes('die ') ? index : -1))
          .filter((index) => index >= 0),
      );
      expect(lastRefusal).toBeLessThan(write);
      const held = mode.indexOf('held_to_cluster "$name"');
      expect(held).toBeGreaterThan(-1);
      expect(held).toBeLessThan(mode.findIndex((line) => line.startsWith('read ')));
    });
  });

  // The check --stripe and --canva-secret share, run for real: the script's own
  // two functions, with `kube` answering from a file instead of a cluster.
  describe.runIf(hasBash)('held_to_cluster', () => {
    const helper = [shellFunction('sealed_entries'), shellFunction('held_to_cluster')];
    const committed = [
      'apiVersion: bitnami.com/v1alpha1',
      'kind: SealedSecret',
      'spec:',
      '  encryptedData:',
      '    DATABASE_URL: AgDatabase',
      '    STRIPE_SECRET_KEY: AgStripe',
      '  template:',
      '    metadata:',
      '      name: jeiger-api-core',
    ].join('\n');

    /** Runs `held_to_cluster jeiger-api-core` with `live` as the cluster's KEY=value lines. */
    function hold(live: string[] | 'unreachable'): {
      status: number | null;
      stdout: string;
      stderr: string;
    } {
      const dir = mkdtempSync(join(tmpdir(), 'held-to-cluster-'));
      const work = dir.replaceAll(String.fromCharCode(92), '/');
      try {
        writeFileSync(join(dir, 'jeiger-api-core.yaml'), `${committed}\n`);
        if (live !== 'unreachable') writeFileSync(join(dir, 'live'), `${live.join('\n')}\n`);
        const run = spawnSync('bash', [], {
          encoding: 'utf8',
          input: [
            'set -euo pipefail',
            `W='${work}'`,
            'NS=staging',
            'die() { printf "%s" "$*" >&2; exit 3; }',
            'sealed_path() { printf "%s/%s.yaml" "$W" "$2"; }',
            // kube -n NS get sealedsecret NAME -o jsonpath={.spec.encryptedData.KEY}
            'kube() {',
            '  [[ -f $W/live && $1 == -n && $2 == "$NS" && $5 == jeiger-api-core ]] || return 1',
            '  local key; key="$(printf "%s" "$7" | sed "s/.*encryptedData[.]//; s/}$//")"',
            '  sed -n "s/^${key}=//p" "$W/live"',
            '}',
            ...helper,
            'held_to_cluster jeiger-api-core',
            'printf held',
          ].join('\n'),
        });
        return { status: run.status, stdout: run.stdout, stderr: run.stderr };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }

    it('passes when every committed key is the live ciphertext', () => {
      const run = hold(['DATABASE_URL=AgDatabase', 'STRIPE_SECRET_KEY=AgStripe']);
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toBe('held');
    });

    it('refuses, sealing nothing, when any one key differs', () => {
      const run = hold(['DATABASE_URL=AgDatabase', 'STRIPE_SECRET_KEY=AgNewer']);
      expect(run.status).toBe(3);
      expect(run.stdout).toBe('');
      expect(run.stderr).toContain(
        'STRIPE_SECRET_KEY is not the ciphertext the cluster runs; nothing was sealed.',
      );
    });

    it('refuses when the live object has a key missing', () => {
      const run = hold(['DATABASE_URL=AgDatabase']);
      expect(run.status).toBe(3);
      expect(run.stdout).toBe('');
      expect(run.stderr).toContain('STRIPE_SECRET_KEY is not the ciphertext the cluster runs');
    });

    it('refuses when the live SealedSecret cannot be read', () => {
      const run = hold('unreachable');
      expect(run.status).toBe(3);
      expect(run.stdout).toBe('');
      expect(run.stderr).toContain('could not read the live SealedSecret staging/jeiger-api-core');
    });
  });

  // TASK-111: the Telnyx keys, merged into the three Secrets whose deployables
  // read them, by --stripe's procedure — hidden prompts, shapes, files, strict.
  describe('--telnyx', () => {
    const mode = modeBlock('--telnyx');
    const targets = arrayIn(mode, 'TELNYX_TARGETS');
    const sms = arrayIn(mode, 'TELNYX_SMS');
    // `TELNYX_VOICE=(…)` wraps onto a second line.
    const voiceStart = mode.findIndex((line) => line.startsWith('readonly TELNYX_VOICE=('));
    const voice = `${mode[voiceStart] ?? ''} ${mode[voiceStart + 1] ?? ''}`
      .replace(/^readonly TELNYX_VOICE=\(/u, '')
      .replace(/\)$/u, '')
      .split(/\s+/u)
      .filter((word) => word.length > 0);

    it('merges into exactly the Secrets whose secretKeys name Telnyx, each its own keys', () => {
      expect(sms).toEqual(TELNYX_SMS);
      expect([...sms, ...voice]).toEqual(TELNYX_ALL);
      const readers = Object.entries(values.deployables)
        .filter(([, d]) => (d.secretKeys ?? []).some((key) => key.startsWith('TELNYX_')))
        .map(([name]) => `jeiger-${name}`)
        .toSorted();
      expect(targets.toSorted()).toEqual(readers);
      for (const name of targets) {
        const declared = values.deployables[name.replace(/^jeiger-/u, '')]?.secretKeys ?? [];
        const merged = name === 'jeiger-notification-worker' ? sms : [...sms, ...voice];
        expect(
          declared.filter((key) => key.startsWith('TELNYX_')).toSorted(),
          `${name} reads other Telnyx keys than --telnyx merges`,
        ).toEqual(merged.toSorted());
      }
      expect(mode).toContain(
        '[[ $name == jeiger-notification-worker ]] || wanted+=("${TELNYX_VOICE[@]}")',
      );
    });

    it('asks at hidden prompts, checks each shape, requires what SMS needs, and generates nothing', () => {
      expect(mode).toContain('read -rsp "${key}, ${TELNYX_PROMPT[$key]}: " value');
      expect(mode).toContain('unset value');
      expect(mode.join(' ')).not.toMatch(/read -rp|echo "\$value"|printf '%s' "\$value"/u);
      for (const key of TELNYX_ALL) {
        expect(
          mode.some((line) => line.startsWith(`[${key}]='^`)),
          `${key} has no shape`,
        ).toBe(true);
      }
      expect(mode).toContain(
        "readonly TELNYX_REQUIRED=' TELNYX_API_KEY TELNYX_MESSAGING_PROFILE_ID TELNYX_PUBLIC_KEY '",
      );
      // The same public-key shape the env schema enforces.
      expect(mode).toContain("[TELNYX_PUBLIC_KEY]='^[A-Za-z0-9+/]{43}=$'");
      expect(mode.join(' ')).not.toMatch(/(hex32|openssl|genpkey) /u);
    });

    it('refuses a voice pair without the account its Calls endpoint is under (TASK-111c)', () => {
      expect(mode).toContain(
        '[[ -e ${WORK}/TELNYX_VOICE_CONNECTION_ID && ! -e ${WORK}/TELNYX_ACCOUNT_SID ]] &&',
      );
      // The same UUID shape the env schema enforces.
      expect(mode).toContain(
        "[TELNYX_ACCOUNT_SID]='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'",
      );
    });

    it('seals from files, strict, into copies, and writes the committed files last', () => {
      const create = mode.filter((line) => line.startsWith('kubectl create secret generic '));
      expect(create).toEqual([
        'kubectl create secret generic "$name" --namespace "$NS" --dry-run=client -o yaml "${from[@]}" |',
      ]);
      expect(mode).toContain(
        'for key in "${keys[@]}"; do from+=("--from-file=${key}=${WORK}/${key}"); done',
      );
      expect(mode.join(' ')).not.toContain('--from-literal');
      const seal = mode[mode.indexOf(create[0]!) + 1] ?? '';
      expect(seal).toMatch(/^kubeseal /u);
      expect(seal).toContain('--scope strict');
      expect(seal).toContain('--merge-into "${WORK}/${name}.merged.yaml"');

      const write = mode.indexOf(
        'cat -- "${WORK}/${name}.spliced.yaml" >"$(sealed_path "$NS" "$name")"',
      );
      expect(write).toBeGreaterThan(-1);
      expect(mode.filter((line) => /(^|[^2])>"\$\(sealed_path/u.test(line))).toHaveLength(1);
      const lastRefusal = Math.max(
        ...mode
          .map((line, index) => (line.includes('die ') ? index : -1))
          .filter((index) => index >= 0),
      );
      expect(lastRefusal).toBeLessThan(write);
      expect(mode).toContain(
        'live="$(kube -n "$NS" get sealedsecret "$name" -o "jsonpath={.spec.encryptedData.${key}}")" ||',
      );
    });
  });

  it('seals the key material the chart mounts', () => {
    expect(sealedSecrets().get('key-material')).toEqual(['jwt.key', 'jwt.pub', 'pii.key']);
  });
});
