/**
 * The release pipeline, as a set of properties rather than a file
 * (P39 · TASK-039; PDD §16 CI/CD; ADR-046).
 *
 * `workflows.test.ts` already sweeps every workflow for the supply-chain rules
 * — SHA-pinned actions, a deny-by-default permission block, a timeout on every
 * job — and `deploy.yml` inherits all of it. What is here is the half those
 * rules cannot see: the ORDER of the gates, and the properties that make them
 * gates at all.
 *
 * Each assertion below is something somebody could remove in a hurry, with the
 * pipeline still green and the release still apparently working:
 *
 *   · production deploying without staging having deployed first;
 *   · a release candidate reaching production;
 *   · a smoke suite that stops being a precondition of anything;
 *   · a `helm upgrade` written inline in YAML, which nobody can run at 03:00;
 *   · a long-lived kubeconfig in a secret, "just until OIDC is set up";
 *   · a web image promoted between environments, which looks like a saving.
 *
 * Lives beside `dockerfiles.test.ts` and `workflows.test.ts` for the reason
 * they give: `apps/api` is the only workspace with a runner that walks the
 * repository, and a package of its own for three files would be a package
 * nobody runs.
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (relative: string): string => readFileSync(resolve(repoRoot, relative), 'utf8');

/** The `name@environment` of every matrix entry whose build arguments carry a Stripe key. */
const withStripeKey = (stdout: string) =>
  (JSON.parse(stdout) as { name: string; environment: string; buildArgs: string }[])
    .filter((image) => image.buildArgs.includes('NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY='))
    .map((image) => `${image.name}@${image.environment}`)
    .toSorted();

const deploy = read('.github/workflows/deploy.yml');
/**
 * The same text with every full-line comment removed.
 *
 * Both files explain themselves at length, and several of the assertions below
 * are "this string appears nowhere" — which a sentence in a header describing
 * why it appears nowhere would otherwise fail.
 */
const withoutComments = (source: string): string =>
  source
    .split(/\r?\n/u)
    .filter((line) => !/^\s*#/u.test(line))
    .join('\n');
const deployScript = read('infra/release/deploy.sh');
const smokeScript = read('infra/release/smoke.sh');
const helpers = read('infra/helm/jeiger/templates/_helpers.tpl');

interface ImageEntry {
  readonly name: string;
  readonly perEnvironment: boolean;
  readonly buildable: boolean;
}
const images = JSON.parse(read('infra/docker/images.json')) as ImageEntry[];

/** The body of one top-level job, from its key to the next one. */
const jobBlock = (workflow: string, name: string): string => {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  expect(start, `deploy.yml declares no job \`${name}\``).toBeGreaterThan(-1);
  const rest = workflow.slice(start + 1);
  const next = /\n {2}[a-z][\w-]*:\n/.exec(rest.slice(1));
  return next ? rest.slice(0, next.index + 1) : rest;
};

describe('deploy.yml', () => {
  it('releases on a tag, and can be re-run by hand for a rollback', () => {
    // The `workflow_dispatch` half is not a convenience: re-deploying a
    // known-good tag is the rollback that leaves a record, and docs/RELEASE.md
    // sends people to it.
    expect(withoutComments(deploy)).toMatch(/^on:\n\s+push:\n\s+tags: \['v\*'\]/mu);
    expect(deploy).toContain('workflow_dispatch:');
  });

  it('deploys to staging before production, never the other way round', () => {
    const prod = jobBlock(deploy, 'deploy-prod');
    expect(prod).toMatch(/needs: \[[^\]]*deploy-staging[^\]]*\]/u);

    // And the reverse must not be true, or the two would deadlock — or worse,
    // somebody would "fix" the deadlock by dropping the dependency that makes
    // the production approval mean anything.
    const stagingNeeds = /needs: \[([^\]]*)\]/u.exec(jobBlock(deploy, 'deploy-staging'));
    expect(stagingNeeds?.[1] ?? '').not.toContain('deploy-prod');
  });

  describe.skipIf(spawnSync('bash', ['--version']).status !== 0)(
    "release's resolve step (owner, 2026-10-25: a tag goes straight to production)",
    () => {
      interface Step {
        readonly id?: string;
        readonly run?: string;
      }
      const workflow = parse(deploy) as { jobs: { release: { steps: Step[] } } };
      const run = workflow.jobs.release.steps.find((step) => step.id === 'resolve')?.run ?? '';

      /** The step's own script, as the runner would run it, with GITHUB_OUTPUT read back. */
      const resolveFor = (env: Record<string, string>) => {
        const dir = mkdtempSync(resolve(tmpdir(), 'resolve-'));
        const output = resolve(dir, 'out').replaceAll('\\', '/');
        try {
          const result = spawnSync('bash', ['-e'], {
            cwd: repoRoot,
            input: run,
            encoding: 'utf8',
            env: { ...process.env, GITHUB_OUTPUT: output, INPUT_TAG: '', ...env },
          });
          const outputs = existsSync(output)
            ? Object.fromEntries(
                readFileSync(output, 'utf8')
                  .split(/\r?\n/u)
                  .filter(Boolean)
                  .map((line) => line.split('=', 2) as [string, string]),
              )
            : {};
          return { status: result.status, log: `${result.stdout}${result.stderr}`, outputs };
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      };

      it('a release tag push deploys production and not staging', () => {
        const r = resolveFor({ EVENT: 'push', REF_NAME: 'v1.2.3' });
        expect(r.status, r.log).toBe(0);
        expect(r.outputs).toMatchObject({
          tag: 'v1.2.3',
          prerelease: 'false',
          deploy_staging: 'false',
          deploy_prod: 'true',
        });
      });

      it('a prerelease tag push stops, and says how to reach staging', () => {
        const r = resolveFor({ EVENT: 'push', REF_NAME: 'v1.2.3-rc.1' });
        expect(r.status).not.toBe(0);
        expect(r.log).toContain('environment=staging');
        expect(r.outputs).not.toHaveProperty('deploy_prod');
      });

      it('a dispatch to staging still deploys staging alone, prerelease or not', () => {
        const r = resolveFor({
          EVENT: 'workflow_dispatch',
          INPUT_TAG: 'v1.2.3-rc.1',
          DISPATCH_ENVIRONMENT: 'staging',
        });
        expect(r.status, r.log).toBe(0);
        expect(r.outputs).toMatchObject({ deploy_staging: 'true', deploy_prod: 'false' });
      });

      it('a dispatch to production still refuses a prerelease', () => {
        const r = resolveFor({
          EVENT: 'workflow_dispatch',
          INPUT_TAG: 'v1.2.3-rc.1',
          DISPATCH_ENVIRONMENT: 'prod',
        });
        expect(r.status).not.toBe(0);
        expect(r.log).toContain('cannot be deployed to production');
      });
    },
  );

  it('names a GitHub Environment on both deploy jobs', () => {
    // The environment is where the approval, the reviewers and the tag policy
    // live (`infra/release/environments.sh`). A job that deploys without
    // naming one has no approval — and, because of the `sub` claim the cluster
    // checks, no identity either.
    expect(jobBlock(deploy, 'deploy-staging')).toMatch(/environment:\s*\n\s*name: staging/u);
    expect(jobBlock(deploy, 'deploy-prod')).toMatch(/environment:\s*\n\s*name: prod/u);
  });

  it('keeps a prerelease out of production', () => {
    // `v0.1.0-rc.1` must not create a production job at all. Enforced in three
    // places — here, in `release`'s resolve step, and by the cluster — and
    // this is the one that fails in CI.
    expect(jobBlock(deploy, 'deploy-prod')).toContain(
      "needs.release.outputs.prerelease == 'false'",
    );
  });

  it('never cancels a deploy in flight', () => {
    // A `helm upgrade` killed halfway leaves a release in `pending-upgrade`,
    // which the next run cannot upgrade and a human has to unpick. Queue, do
    // not cancel — the opposite of what `ci.yml` wants.
    for (const job of ['deploy-staging', 'deploy-prod']) {
      expect(jobBlock(deploy, job), `${job} must not cancel in progress`).toMatch(
        /concurrency:\s*\n\s*group: deploy-\w+\s*\n\s*cancel-in-progress: false/u,
      );
    }
  });

  it('holds no cluster credential, and mints an OIDC token instead', () => {
    // The whole of ADR-046 §2. A kubeconfig in a secret does not expire,
    // nothing rotates it, and anybody with write access to the repository can
    // exfiltrate it by editing a workflow.
    expect(deploy).not.toMatch(/secrets\.KUBE/u);
    expect(deploy).not.toMatch(/KUBECONFIG_/u);
    expect(deploy).not.toMatch(/secrets\.\w*KUBECONFIG/u);

    for (const job of ['deploy-staging', 'deploy-prod']) {
      expect(jobBlock(deploy, job), `${job} cannot request an OIDC token`).toContain(
        'id-token: write',
      );
    }
    expect(deploy).toContain('infra/release/kubeconfig.sh');
  });

  it('publishes an SBOM and a signed provenance attestation with every image', () => {
    const build = jobBlock(deploy, 'images');
    expect(build).toContain('push: true');
    expect(build).toContain('sbom: true');
    expect(build).toContain('provenance: mode=max');
    // BuildKit's attestations say what is inside the image; this one is a
    // signed claim about who built it and from which commit, verifiable by
    // somebody who does not trust this repository's logs.
    expect(build).toContain('actions/attest-build-provenance@');
    expect(build).toContain('push-to-registry: true');
    expect(build).toContain('attestations: write');
  });

  it('never publishes or deploys a floating tag', () => {
    // `:latest` in a release pipeline means the chart and the registry can
    // disagree about what is running, and nothing says so.
    expect(deploy).not.toMatch(/:latest\b/u);
  });

  it('runs the release scripts rather than inlining helm', () => {
    // A rollback is what somebody needs at three in the morning, and "read the
    // YAML to work out what it would have run" is not a procedure.
    expect(deploy).toContain('infra/release/deploy.sh');
    expect(withoutComments(deploy)).not.toMatch(/helm (upgrade|install|rollback)/u);
  });

  it('releases a tag only on a green full CI run of its exact commit (TASK-148)', () => {
    const release = jobBlock(deploy, 'release');
    const permissions = (parse(deploy) as { jobs: Record<string, { permissions?: unknown }> }).jobs[
      'release'
    ]?.permissions;
    expect(permissions).toEqual({ contents: 'read', actions: 'read' });
    const gate = release.indexOf('- name: A green full CI run on this commit');
    expect(gate, 'the gate step').toBeGreaterThan(-1);
    // First after the checkout: a tag without one fails in seconds, before
    // anything is built.
    expect(gate).toBeLessThan(release.indexOf('- name: Set up Helm'));
    const step = release.slice(gate, release.indexOf('- name: Set up Helm'));
    // A push only: a dispatch is a redeploy or a rollback of a tag that passed.
    expect(step).toContain("if: github.event_name == 'push'");
    expect(step).toContain('infra/release/full-run.sh --sha "$(git rev-parse HEAD)"');
  });

  it('tells somebody what happened, whatever happened', () => {
    const notify = jobBlock(deploy, 'notify');
    expect(notify).toContain('if: always()');
    // A pipeline whose failures are visible only to whoever opens the Actions
    // tab is a pipeline that fails silently at the weekend.
    expect(notify).toMatch(/needs: \[[^\]]*deploy-prod[^\]]*\]/u);
  });
});

/** One base64url segment of a JWT. */
const jwtPart = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('infra/release', () => {
  const scripts = readdirSync(resolve(repoRoot, 'infra/release'))
    .filter((name) => name.endsWith('.sh'))
    .toSorted();

  it('is a set of scripts a human can run', () => {
    expect(scripts).toEqual([
      'build-matrix.sh',
      'deploy.sh',
      'environments.sh',
      // P96 · TASK-096. PDD §19 step 4 — "expand streams in `fee_schedule`
      // without deploys" — with the resolver asked before and after, and the
      // Helm revision and pod restarts compared, which is what "without
      // deploys" means.
      'fee-stream.sh',
      // P41b · TASK-041b. PDD §19 step 1's "10% -> 100%" as a command, for the
      // reason the others are commands: a rollout is driven by a person, at
      // three in the morning as often as not.
      'flag-rollout.sh',
      // TASK-148. A tag needs a green nightly or dispatched ci.yml run on its
      // commit — the only runs that schedule every suite on both engines.
      'full-run.sh',
      'image-refs.sh',
      'kubeconfig.sh',
      'lib.sh',
      // TASK-096b. The kubeconfig's exec credential plugin: a fresh OIDC token
      // per expiry, because v0.6.0-rc.3's one token expired mid-`helm upgrade`.
      'oidc-credential.sh',
      // P108 · TASK-108. The engine both phase flag scripts source — order,
      // read-back, the virtual_goods refusal, the smoke gate.
      'phase-flags.sh',
      // P96 · TASK-096. Phase 4's flags, a wave at a time through
      // flag-rollout.sh; its lists are held to the catalogue by
      // test/infra/phase-flags.test.ts.
      'phase4-flags.sh',
      // P108 · TASK-108. Phase 5's flags, the same way (PRD §12 q1204).
      'phase5-flags.sh',
      // P75 · TASK-075. PDD §19 step 3 — Date Events and RPS for verified daters
      // in pilot cities — as a command, with the can() probes that are its evidence.
      'pilot-date-events.sh',
      // P57 · TASK-057. PDD §19 step 2's "enable for a pilot region" as a
      // command — which, as its header explains, is a market *restriction*
      // rather than an enable, and therefore the last thing anybody should be
      // reconstructing from a runbook at three in the morning.
      'pilot-region.sh',
      'smoke.sh',
      'web-build-args.sh',
    ]);

    for (const name of scripts) {
      const source = read(`infra/release/${name}`);
      expect(source.startsWith('#!/usr/bin/env bash'), `${name} has no shebang`).toBe(true);
      // `lib.sh` sets `set -euo pipefail` for everything that sources it; it
      // sets it for itself too.
      // `oidc-credential.sh` is the exception, and sets them itself: client-go
      // parses its stdout, and lib.sh's `log` writes to stdout.
      const guarded =
        name === 'lib.sh' ||
        source.includes('source "$(dirname') ||
        (name === 'oidc-credential.sh' && source.includes('set -euo pipefail'));
      expect(guarded, `${name} does not source lib.sh`).toBe(true);
    }
  });

  const hasJq = ['bash', 'jq'].every(
    (tool) => spawnSync(tool, ['--version'], { encoding: 'utf8' }).status === 0,
  );

  // TASK-191 (PRD §12 q475): the publishable key reaches exactly the two images
  // that render Stripe Elements, per environment, and anything not shaped like
  // a publishable key stops the matrix rather than shipping in a bundle.
  const hasHelm =
    hasJq && spawnSync('helm', ['version', '--short'], { encoding: 'utf8' }).status === 0;
  describe.skipIf(!hasHelm)('the Stripe publishable key in the web images (TASK-191)', () => {
    const PK = `pk_test_${'A1b2'.repeat(6)}`;
    // Each run renders the chart once per image, so the cases share as few
    // runs as they can; under a full parallel sweep one matrix takes ~15 s.
    const SLOW = 120_000;
    const run = (script: string, args: string[], env: Record<string, string>) => {
      const path = resolve(repoRoot, `infra/release/${script}`).replaceAll('\\', '/');
      const result = spawnSync('bash', [path, ...args], {
        encoding: 'utf8',
        env: { ...process.env, ...env },
      });
      return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    };

    it(
      'goes to web-consumer and web-business of the environment that has one, and is omitted where unset',
      () => {
        const r = run('build-matrix.sh', ['--tag', 'v0.7.8', '--staging', '--prod'], {
          STRIPE_PUBLISHABLE_KEY_PROD: PK,
          STRIPE_PUBLISHABLE_KEY_STAGING: '',
        });
        expect(r.status, r.stderr).toBe(0);
        expect(withStripeKey(r.stdout)).toEqual(['web-business@prod', 'web-consumer@prod']);
        expect(r.stdout).toContain(`NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=${PK}`);
      },
      SLOW,
    );

    it(
      'stops the matrix on a secret key',
      () => {
        const secret = `sk_test_${'A1b2'.repeat(6)}`;
        const r = run('build-matrix.sh', ['--tag', 'v0.7.8', '--prod'], {
          STRIPE_PUBLISHABLE_KEY_PROD: secret,
        });
        expect(r.status).not.toBe(0);
        expect(r.stderr).toContain('STRIPE_PUBLISHABLE_KEY_PROD is not shaped like');
        expect(r.stdout).not.toContain(secret);
      },
      SLOW,
    );

    it.each([`rk_live_${'A1b2'.repeat(6)}`, 'pk_test_short'])(
      'refuses %s',
      (value) => {
        const r = run('web-build-args.sh', ['staging', 'web-business'], {
          STRIPE_PUBLISHABLE_KEY_STAGING: value,
        });
        expect(r.status).not.toBe(0);
        expect(r.stderr).toContain('STRIPE_PUBLISHABLE_KEY_STAGING is not shaped like');
        expect(r.stdout).not.toContain(value);
      },
      SLOW,
    );

    it('is passed from repository variables by deploy.yml, and declared by the Dockerfile', () => {
      const workflow = read('.github/workflows/deploy.yml');
      expect(workflow).toContain(
        'STRIPE_PUBLISHABLE_KEY_PROD: ${{ vars.STRIPE_PUBLISHABLE_KEY_PROD }}',
      );
      expect(workflow).toContain(
        'STRIPE_PUBLISHABLE_KEY_STAGING: ${{ vars.STRIPE_PUBLISHABLE_KEY_STAGING }}',
      );
      const dockerfile = read('infra/docker/web.Dockerfile');
      // Both stages: the bundle at build time, the server half at request time.
      expect(dockerfile.match(/^ARG NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY$/gmu)).toHaveLength(2);
      expect(
        dockerfile.match(
          /NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=\$\{NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY\}/gu,
        ),
      ).toHaveLength(2);
    });
  });

  describe.skipIf(!hasJq)('full-run.sh (TASK-148)', () => {
    const SHA = 'a'.repeat(40);
    /** Runs the script with `gh api … --jq F` answered by `runs` through the real jq. */
    const check = (runs: { event: string; status?: string; conclusion: string | null }[]) => {
      const body = JSON.stringify({
        workflow_runs: runs.map((r, id) => ({
          id,
          html_url: `https://x/${String(id)}`,
          status: 'completed',
          ...r,
        })),
      });
      const script = resolve(repoRoot, 'infra/release/full-run.sh').replaceAll('\\', '/');
      const result = spawnSync('bash', [], {
        input: [
          `gh() { [[ $1 == api && $2 == 'repos/o/r/actions/workflows/ci.yml/runs?head_sha=${SHA}&per_page=100' ]] || return 1; jq -r "$4" <<< "$GH_BODY"; }`,
          'export -f gh',
          `bash '${script}' --sha ${SHA} --repo o/r`,
        ].join('\n'),
        encoding: 'utf8',
        env: { ...process.env, GH_BODY: body },
      });
      return { status: result.status, log: `${result.stdout}${result.stderr}` };
    };

    it.each(['schedule', 'workflow_dispatch'])(
      'a green %s run on the commit: released',
      (event) => {
        const r = check([
          { event: 'pull_request', conclusion: 'success' },
          { event, conclusion: 'success' },
        ]);
        expect(r.status, r.log).toBe(0);
        expect(r.log).toContain('a green full CI run on aaaaaaaa');
      },
    );

    it('only pull request and push runs, however green: refused, with the command to run', () => {
      const r = check([
        { event: 'pull_request', conclusion: 'success' },
        { event: 'push', conclusion: 'success' },
        { event: 'schedule', conclusion: 'failure' },
        { event: 'workflow_dispatch', status: 'in_progress', conclusion: null },
      ]);
      expect(r.status).toBe(1);
      expect(r.log).toContain('no green full CI run (schedule or workflow_dispatch) on aaaaaaaa');
      expect(r.log).toContain('gh workflow run ci.yml --ref');
    });

    it('a short or missing SHA: refused before asking anything', () => {
      const result = spawnSync(
        'bash',
        [resolve(repoRoot, 'infra/release/full-run.sh'), '--sha', 'abc1234', '--repo', 'o/r'],
        {
          encoding: 'utf8',
        },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('full 40-character commit SHA');
    });
  });

  it('gives kubectl and Helm a credential plugin, never one token', () => {
    // v0.6.0-rc.3: the OIDC token written into the kubeconfig expired about
    // 8.5 minutes into a 15-minute `helm upgrade`, and Helm's cleanup — the
    // step production's rollback depends on — failed for want of credentials.
    const kubeconfig = withoutComments(read('infra/release/kubeconfig.sh'));
    expect(kubeconfig).not.toMatch(/^\s*token:/mu);
    expect(kubeconfig).toContain('apiVersion: client.authentication.k8s.io/v1');
    expect(kubeconfig).toContain('interactiveMode: Never');
    expect(kubeconfig).toContain('/oidc-credential.sh"');
    expect(kubeconfig).toContain('- ${plugin}');
    expect(kubeconfig).toContain('- ${KUBE_OIDC_AUDIENCE}');
  });

  const hasTools = ['bash', 'jq', 'curl'].every(
    (tool) => spawnSync(tool, ['--version'], { encoding: 'utf8' }).status === 0,
  );
  it.skipIf(!hasTools)(
    'prints an ExecCredential that expires a minute before its token',
    async () => {
      const exp = Math.floor(Date.now() / 1000) + 600;
      // `~~~` in the payload's JSON makes its base64url carry `-` / `_` and no
      // padding, which is the decoding the script has to get right.
      const jwt = `${jwtPart({ alg: 'RS256' })}.${jwtPart({ exp, sub: 'repo:o/r:environment:staging', x: '~~~?>' })}.sig`;
      const seen: string[] = [];
      const server = createServer((request, response) => {
        seen.push(`${request.headers.authorization} ${request.url}`);
        response.end(JSON.stringify({ value: jwt }));
      });
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      const { port } = server.address() as AddressInfo;
      const run = (env: Record<string, string>) =>
        new Promise<{ code: number | null; stdout: string; stderr: string }>((done) => {
          const child = spawn(
            'bash',
            [resolve(repoRoot, 'infra/release/oidc-credential.sh'), 'aud-x'],
            {
              env: { ...process.env, ...env },
            },
          );
          let stdout = '';
          let stderr = '';
          child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
          child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
          child.on('close', (code) => done({ code, stdout, stderr }));
        });
      try {
        const ok = await run({
          ACTIONS_ID_TOKEN_REQUEST_URL: `http://127.0.0.1:${port}/token?api-version=2.0`,
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-secret',
        });
        expect(ok.stderr).toBe('');
        expect(ok.code).toBe(0);
        expect(JSON.parse(ok.stdout)).toEqual({
          apiVersion: 'client.authentication.k8s.io/v1',
          kind: 'ExecCredential',
          status: {
            token: jwt,
            expirationTimestamp: new Date((exp - 60) * 1000).toISOString().replace('.000', ''),
          },
        });
        expect(seen).toEqual(['bearer request-secret /token?api-version=2.0&audience=aud-x']);

        // Without the runner's endpoint: a message on stderr and nothing on
        // stdout, which client-go would otherwise try to parse.
        const bare = await run({
          ACTIONS_ID_TOKEN_REQUEST_URL: '',
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: '',
        });
        expect(bare.code).toBe(1);
        expect(bare.stdout).toBe('');
        expect(bare.stderr).toContain('id-token: write');
      } finally {
        server.close();
      }
    },
  );

  it('never appends a second 000 to a curl that failed', () => {
    // v0.6.0-rc.4: `-w '%{http_code}'` had already printed `000`, the
    // `|| printf '000'` made it `000000`, and the TLS check — which compared
    // with `000` — passed five hosts that refused the handshake.
    for (const name of scripts) {
      expect(read(`infra/release/${name}`), name).not.toMatch(/\|\|\s*printf\s+'000'/u);
    }
    const tls = smokeScript.slice(smokeScript.indexOf('check_tls() {'));
    expect(tls).toContain('status="$(http_code --max-time 20 -o /dev/null "https://${host}/")"');
    expect(tls).toContain("if [[ $status == '000' ]]; then");
  });

  const hasCurl = ['bash', 'curl'].every(
    (tool) => spawnSync(tool, ['--version'], { encoding: 'utf8' }).status === 0,
  );
  it.skipIf(!hasCurl)(
    'http_code answers the status that arrived, or exactly 000 when none did',
    async () => {
      const helper = /^http_code\(\) \{\n[\s\S]*?\n\}$/mu.exec(smokeScript)?.[0];
      expect(helper).toBeDefined();
      const server = createServer((request, response) => {
        if (request.url === '/slow') {
          // The status and part of the body, then nothing: curl times out
          // (exit 28) after `-w` already has a real code to print.
          response.writeHead(200, { 'Content-Length': '1000' });
          response.write('partial');
          return;
        }
        response.statusCode = 204;
        response.end();
      });
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      const { port } = server.address() as AddressInfo;
      const dir = mkdtempSync(resolve(tmpdir(), 'smoke-'));
      const run = (url: string, seconds = 5) =>
        new Promise<string>((done) => {
          // On stdin, not `-c`, so nothing in the helper is re-quoted on its way in.
          const child = spawn('bash', [], { env: { ...process.env, TMP: dir } });
          let stdout = '';
          child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
          child.on('close', () => done(stdout));
          child.stdin.end(`${helper}\nhttp_code --max-time ${seconds} -o /dev/null '${url}'\n`);
        });
      try {
        expect(await run(`http://127.0.0.1:${port}/`)).toBe('204');
        // Port 9 (discard) is closed: the connection is refused.
        expect(await run('https://127.0.0.1:9/')).toBe('000');
        expect(readFileSync(resolve(dir, 'curl.err'), 'utf8')).not.toBe('');
        // A status that arrived is kept even though curl failed afterwards: a
        // slow page must not fail the TLS check and roll a healthy release back.
        expect(await run(`http://127.0.0.1:${port}/slow`, 2)).toBe('200');
        expect(readFileSync(resolve(dir, 'curl.err'), 'utf8')).toMatch(/timed out/iu);
      } finally {
        server.closeAllConnections();
        server.close();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it('waits for the edge on a first install, and on an upgrade that adds an Ingress host', () => {
    // Prod's first install (deploy run 38925381600) failed smoke on jeiger.com,
    // "unrecognized name": its Certificate was issued about a minute later.
    // v0.7.0-rc.1 (run 39192437766) added img-staging.brisrania.com on an
    // upgrade, whose Certificate is issued from scratch the same way (TASK-117e).
    const firstInstall = deployScript.slice(
      deployScript.indexOf('this is a first install'),
      deployScript.indexOf('# The upgrade'),
    );
    expect(firstInstall).toContain('GATE_ARGS+=(--tls-wait 300)');
    const afterUpgrade = deployScript.slice(
      deployScript.indexOf('is deployed"'),
      deployScript.indexOf('# The gate'),
    );
    expect(afterUpgrade).toContain('added_hosts "$HOSTS_BEFORE" "$(ingress_hosts || true)"');
    expect(afterUpgrade).toContain('GATE_ARGS+=(--tls-wait 300)');
    // Nowhere else: a steady-state upgrade still fails a dead host at once.
    expect(deployScript.match(/--tls-wait/gu)).toHaveLength(2);
    // The hosts are read before the upgrade, from the live release.
    expect(deployScript.indexOf('HOSTS_BEFORE="$(ingress_hosts')).toBeLessThan(
      deployScript.indexOf('helm "${helm_args[@]}"'),
    );
    // deploy.sh and smoke.sh read the hosts with the same query.
    const query = `jsonpath='{range .items[*]}{range .spec.rules[*]}{.host}{"\\n"}{end}{end}'`;
    expect(deployScript).toContain(query);
    expect(smokeScript).toContain(query);
    expect(smokeScript).toContain('TLS_DEADLINE=$((SECONDS + TLS_WAIT))');
    expect(smokeScript).toContain('for host in "${hosts[@]}"; do check_tls "$host"; done');
  });

  it('names exactly the hosts an upgrade adds', () => {
    const helper = /^added_hosts\(\) \{\n[\s\S]*?\n\}$/mu.exec(deployScript)?.[0];
    expect(helper).toBeDefined();
    // Through the environment: on Windows, node cuts an argv value at its first
    // newline, and these are newline-separated lists.
    const added = (before: string, after: string) =>
      spawnSync('bash', ['-s'], {
        input: `${helper}\nadded_hosts "$BEFORE" "$AFTER"\n`,
        env: { ...process.env, BEFORE: before, AFTER: after },
        encoding: 'utf8',
      }).stdout.trim();
    const live = 'api.staging.jeiger.com\nstaging.jeiger.com';
    expect(added(live, `${live}\nimg-staging.brisrania.com`)).toBe('img-staging.brisrania.com');
    expect(added(live, live)).toBe('');
    // A host removed is not a host to wait for; order and CRs do not matter.
    expect(added(live, 'staging.jeiger.com')).toBe('');
    expect(added(`${live}\n`, 'staging.jeiger.com\r\napi.staging.jeiger.com')).toBe('');
    expect(added('', 'a.example\nb.example')).toBe('a.example\nb.example');
  });

  it.skipIf(!hasCurl)(
    'retries a host that did not answer until the bound, and no longer',
    async () => {
      const tlsHelpers = ['http_code', 'check_tls'].map(
        (name) => new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?\\n\\}$`, 'mu').exec(smokeScript)?.[0],
      );
      expect(tlsHelpers).not.toContain(undefined);
      const dir = mkdtempSync(resolve(tmpdir(), 'smoke-tls-'));
      /**
       * `curl` is a function, so `http_code` calls the stub: it refuses the
       * handshake the way curl does (`000` from `-w`, the message on stderr,
       * exit 35) `failures` times, then answers 200; -1 never answers. Each
       * call is a line in `calls`, because the stub runs in `$(…)`.
       */
      const run = (failures: number, wait: number) =>
        new Promise<{ stdout: string; calls: number; ms: number }>((done) => {
          const started = Date.now();
          const child = spawn('bash', [], { env: { ...process.env, TMP: dir } });
          let stdout = '';
          child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
          child.on('close', () => {
            const calls = readFileSync(resolve(dir, 'calls'), 'utf8').split('\n').filter(Boolean);
            done({ stdout, calls: calls.length, ms: Date.now() - started });
          });
          child.stdin.end(
            [
              'rm -f "$TMP/calls"',
              'curl() {',
              '  echo x >>"$TMP/calls"',
              `  local n; n=$(wc -l <"$TMP/calls")`,
              `  if ((${failures} < 0 || n <= ${failures})); then`,
              "    printf '000'; echo 'curl: (35) TLS alert, unrecognized name (624)' >&2; return 35",
              '  fi',
              "  printf '200'",
              '}',
              'pass() { echo "PASS $1"; }',
              'fail() { echo "FAIL $1"; }',
              ...(tlsHelpers as string[]),
              'TLS_RETRY_SECONDS=1',
              `TLS_DEADLINE=$((SECONDS + ${wait}))`,
              'check_tls jeiger.com',
              '',
            ].join('\n'),
          );
        });
      try {
        // Refused twice, then answered inside the bound: the release passes.
        const late = await run(2, 10);
        expect(late.stdout).toContain(
          'PASS https://jeiger.com/ → 200 with a verified certificate (attempt 3)',
        );
        expect(
          late.stdout.match(/^ {2}wait {2}https:\/\/jeiger\.com\/ attempt \d/gmu),
        ).toHaveLength(2);
        expect(late.stdout).toContain('unrecognized name');
        expect(late.calls).toBe(3);

        // Never answered: it fails, at the bound and not before.
        const never = await run(-1, 3);
        expect(never.stdout).toMatch(
          /^FAIL https:\/\/jeiger\.com\/ did not answer after \d+ attempt/mu,
        );
        expect(never.stdout).not.toContain('PASS');
        expect(never.calls).toBeGreaterThanOrEqual(3);
        expect(never.ms).toBeGreaterThanOrEqual(2_000);
        expect(never.ms).toBeLessThan(8_000);

        // No bound (every upgrade): one attempt, as before.
        const once = await run(1, 0);
        expect(once.stdout).toContain('FAIL https://jeiger.com/ did not answer after 1 attempt(s)');
        expect(once.stdout).not.toContain('wait  ');
        expect(once.calls).toBe(1);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    30_000,
  );

  it('gives each deploy job time for an upgrade, a rollback and two smoke runs', () => {
    // v0.6.0-rc.4's first staging install finished one second inside
    // `--timeout 15m`: Helm waits for the post-install seed (7m48s).
    for (const job of ['deploy-staging', 'deploy-prod']) {
      const block = jobBlock(deploy, job);
      const helm = Number(/--timeout (\d+)m/u.exec(block)?.[1]);
      const minutes = Number(/timeout-minutes: (\d+)/u.exec(block)?.[1]);
      expect(helm, job).toBeGreaterThan(0);
      expect(
        minutes,
        `${job}: ${minutes} min cannot hold 2 × ${helm} min + smoke`,
      ).toBeGreaterThanOrEqual(2 * helm + 5);
    }
    expect(
      Number(/--timeout (\d+)m/u.exec(jobBlock(deploy, 'deploy-staging'))?.[1]),
    ).toBeGreaterThanOrEqual(25);
  });

  it('always runs the smoke suite, and rolls back on its verdict', () => {
    expect(deployScript).toContain('infra/release/smoke.sh');
    expect(deployScript).toContain('helm rollback');

    // There is no way to deploy without the gate. A `--skip-smoke` added in a
    // hurry is exactly the flag that is still there a year later.
    expect(deployScript).not.toMatch(/--skip-smoke|SKIP_SMOKE/u);

    // And the rollback is not finished when Helm says so: the same gate runs
    // again against the restored release.
    const afterRollback = deployScript.slice(deployScript.indexOf('helm rollback'));
    expect(afterRollback).toContain('infra/release/smoke.sh');
  });

  it('fails the gate deliberately only on the release run, never on the recovery', () => {
    // `--fail-deliberately` proves the rollback path. If it reached the
    // post-rollback run too, the rehearsal would "prove" that a rollback
    // cannot recover — the opposite of what it is for.
    expect(deployScript).toContain('GATE_ARGS+=(--fail-deliberately)');
    expect(smokeScript).toContain('--fail-deliberately');
  });

  it('has nowhere to roll back to on a first install, and says so', () => {
    // The one case where the honest answer is "a human decides". Uninstalling
    // takes a namespace's objects with it.
    expect(deployScript).toContain('there is no previous revision to return to');
    expect(deployScript).not.toMatch(/helm uninstall "\$RELEASE_NAME"/u);
  });

  it('checks the deployed image tag before it checks anything else', () => {
    // A smoke suite that passes against the previous release's pods is worse
    // than no smoke suite, and that is the ordinary outcome of an upgrade that
    // touched one deployable and skipped another.
    const body = withoutComments(smokeScript);
    const rollout = body.indexOf('rollout in ${NAMESPACE} at ${TAG}');
    const firstHttp = body.indexOf('"${api}/health/live"');
    expect(rollout).toBeGreaterThan(-1);
    expect(firstHttp).toBeGreaterThan(rollout);
    expect(smokeScript).toContain('expected the tag ${expected}');
  });

  it('refuses to downgrade itself when a credential is missing', () => {
    // A gate that goes quiet when a secret is forgotten reports green for a
    // year and then does not catch the release it was written for.
    expect(smokeScript).toContain('SMOKE_ALLOW_ANONYMOUS');
    expect(smokeScript).toContain('SMOKE_USER_EMAIL and SMOKE_USER_PASSWORD are required');
  });

  it('commits the local rehearsal instead of describing it', () => {
    // P38 built the same harness, threw it away, and its evidence file has
    // been the only record since.
    for (const path of [
      'infra/release/local/rehearse.sh',
      'infra/release/local/values-local.yaml',
      'infra/release/local/README.md',
    ]) {
      expect(existsSync(resolve(repoRoot, path)), `${path} is missing`).toBe(true);
      expect(statSync(resolve(repoRoot, path)).size).toBeGreaterThan(0);
    }
  });
});

describe('the per-environment web images', () => {
  it('are exactly the images the chart suffixes', () => {
    // Two halves of one decision (ADR-046 §1), in two files. They cannot drift
    // without this failing: the chart appends `-<env>` for a `kind: web`
    // deployable, and the manifest marks the same images `perEnvironment`.
    expect(helpers).toContain('{{- if eq ($d.kind | default "") "web" -}}');
    expect(helpers).toContain('$tag = printf "%s-%s" $tag (include "jeiger.env" .root)');

    const chartValues = read('infra/helm/jeiger/values.yaml');
    // The `deployables:` section only, split at its own two-space keys. A
    // regex over the whole file matches `stores.postgres` on its way to a
    // `kind: web` several hundred lines further down.
    const section = chartValues.slice(chartValues.indexOf('\ndeployables:\n'));
    const webDeployables = section
      .split(/^ {2}(?=[a-z])/mu)
      .filter((chunk) => /^ {4}kind: web$/mu.test(chunk))
      .map((chunk) => (/^([a-z-]+):/u.exec(chunk) ?? [])[1] ?? '')
      .toSorted();
    const perEnvironment = images
      .filter((image) => image.perEnvironment)
      .map((image) => image.name)
      .toSorted();

    expect(webDeployables).toEqual(perEnvironment);
    expect(perEnvironment.length).toBeGreaterThan(0);
  });

  it('are built once per environment by the matrix, and the others once in total', () => {
    const matrix = read('infra/release/build-matrix.sh');
    expect(matrix).toContain("if [[ $per_env == 'false' ]]; then");
    expect(matrix).toContain('BUILT[$name]=1');
    // The reference comes from the chart, so what is pushed is what is pulled.
    expect(matrix).toContain('image-refs.sh');
  });
});

/** Every file under `dir` (relative to the repository root), recursively. */
const filesUnder = (dir: string): string[] =>
  readdirSync(resolve(repoRoot, dir), { recursive: true, encoding: 'utf8' })
    .map((name) => `${dir}/${name.replaceAll('\\', '/')}`)
    .filter((path) => statSync(resolve(repoRoot, path)).isFile());

describe('scripts carry no control characters', () => {
  // PR #29: a patch tool decoded `\1` in a sed replacement into the byte 0x01,
  // so 07-ci-access.sh's repository-id lookup could never succeed. Counted by
  // code point here, so this test cannot be broken the same way.
  it('has none in infra/ or .github/ text files', () => {
    const text = [...filesUnder('infra'), ...filesUnder('.github')].filter((path) =>
      /\.(sh|tmpl|ya?ml|tpl|env|md|json|conf)$/u.test(path),
    );
    expect(text.length).toBeGreaterThan(50);
    const offenders = text.filter((path) =>
      [...read(path)].some((char) => {
        const code = char.charCodeAt(0);
        return code < 32 && code !== 9 && code !== 10 && code !== 13;
      }),
    );
    expect(offenders).toEqual([]);
  });
});

describe('the cluster side of the pipeline', () => {
  const hasSed = spawnSync('sed', ['--version'], { encoding: 'utf8' }).status === 0;

  it.skipIf(!hasSed)("looks up the repository's id, not its owner's", () => {
    const script = read('infra/k8s/bootstrap/07-ci-access.sh');
    const expression = /sed -n '(s\/\^ {2}"id"[^']*)'/u.exec(script)?.[1];
    expect(expression).toBeDefined();
    // The shape `api.github.com/repos/<owner>/<repo>` answers: two-space
    // top-level keys, the owner's id nested deeper.
    const body = JSON.stringify(
      { id: 1412167711, node_id: 'R_x', owner: { id: 271116071 } },
      null,
      2,
    );
    const result = spawnSync('sed', ['-n', expression!], { input: body, encoding: 'utf8' });
    expect(result.stdout.trim()).toBe('1412167711');
  });

  const authn = read('infra/k8s/bootstrap/manifests/41-authentication-config.yaml.tmpl');
  const rbacCluster = read('infra/k8s/bootstrap/manifests/40-ci-access-cluster.yaml.tmpl');
  const rbacNamespace = read('infra/k8s/bootstrap/manifests/40-ci-access-namespace.yaml.tmpl');

  it('pins the token to this repository, this owner, this workflow and an environment', () => {
    expect(authn).toContain('apiVersion: apiserver.config.k8s.io/v1');
    expect(authn).toContain('url: https://token.actions.githubusercontent.com');

    // Four rules, each closing a different way in. Removing any one of them
    // still authenticates somebody.
    expect(authn).toContain('claim: repository');
    // Account names are reusable; a numeric owner id is not.
    expect(authn).toContain('claim: repository_owner_id');
    // A repository re-created under the same name gets a new id (TASK-096b).
    expect(authn).toContain('claim: repository_id');
    expect(authn).toContain('/[.]github/workflows/deploy[.]yml@');
    expect(authn).toContain(
      "claims.?environment.orValue('') != '' && claims.sub.endsWith(':environment:' + claims.environment)",
    );

    // Repositories created after 2026-07-15 get immutable subjects
    // (`repo:<owner>@<id>/<repo>@<id>:…`) and cannot opt out, so nothing may
    // depend on `sub`'s repo segment: the first real deploy was refused because
    // a rule did. The username is built in the classic form 40-ci-access binds.
    expect(authn).not.toMatch(/sub\.startsWith|claim: sub\b/u);
    expect(authn).toContain(
      `expression: "'github:repo:' + claims.repository + ':environment:' + claims.environment"`,
    );
    for (const rbac of [rbacCluster, rbacNamespace]) {
      expect(rbac).toContain("name: 'github:repo:${CI_GITHUB_REPOSITORY}:environment:");
    }

    // No groups from a token: group membership would be a second, invisible
    // way to hold permissions.
    expect(authn).toMatch(/groups:\n(?:\s*#.*\n)*\s*expression: '\[\]'/u);
  });

  it('grants the deployer nothing cluster-wide that reads data', () => {
    // The ClusterRole exists for one namespace read and one KEDA object. A
    // `secrets`, `nodes` or wildcard rule here would be a cluster-wide grant
    // wearing a least-privilege name.
    expect(rbacCluster).not.toMatch(/resources: \[.*secrets.*\]/u);
    expect(rbacCluster).not.toMatch(/resources: \['\*'\]|verbs: \['\*'\]/u);
    expect(rbacCluster).toContain('resources: [clustertriggerauthentications]');
  });

  it('scopes every other grant to one environment and never to the stores', () => {
    expect(rbacNamespace).toContain('namespace: ${ENVIRONMENT}');
    expect(rbacNamespace).toContain(
      "name: 'github:repo:${CI_GITHUB_REPOSITORY}:environment:${ENVIRONMENT}'",
    );

    // In the data namespace it may create the store-CA hook's RBAC and read
    // exactly two CA certificates — the minimum that stops creating that Role
    // from being a privilege escalation.
    expect(rbacNamespace).toContain('resourceNames: [pg-jeiger-ca, opensearch-ca]');
    const dataBlock = rbacNamespace.slice(rbacNamespace.indexOf('${ENVIRONMENT}-data'));
    expect(dataBlock).not.toMatch(/resources: \[deployments/u);
    expect(dataBlock).not.toMatch(/statefulsets|clusters\.postgresql/u);
  });
});
