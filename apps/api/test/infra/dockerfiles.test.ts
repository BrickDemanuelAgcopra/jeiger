/**
 * The container images have invariants that no amount of `docker build` proves.
 *
 * A build succeeds whether or not the base is pinned by digest, whether or not
 * the process ends up running as root, and whether or not `.dockerignore` still
 * keeps `.env` out of the context. Those are the properties CLAUDE.md calls
 * non-negotiable, so they are asserted here rather than left to review.
 *
 * This lives in `apps/api/test` and runs under the **unit** project, for the
 * same reason `container-images.test.ts` next door does: the drift is worth
 * catching on every `pnpm test`, not only when someone has a Docker daemon. The
 * suite already reaches out to `infra/local/docker-compose.yml`; this reaches
 * one directory further, to `infra/docker/`.
 *
 * What it deliberately does *not* check: that an image builds. That is
 * `.github/workflows/ci.yml`'s job, and duplicating it here would be a unit test
 * that needs Docker.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const dockerDir = resolve(repoRoot, 'infra/docker');

const read = (relativePath: string): string =>
  readFileSync(resolve(repoRoot, relativePath), 'utf8');

const dockerfileNames = readdirSync(dockerDir)
  .filter((name) => name.endsWith('.Dockerfile'))
  .toSorted();

const dockerfiles = new Map(
  dockerfileNames.map((name) => [name, read(`infra/docker/${name}`)] as const),
);

// ---------------------------------------------------------------------------
// The manifest CI builds from
// ---------------------------------------------------------------------------

interface ImageEntry {
  readonly name: string;
  readonly description: string;
  readonly dockerfile: string;
  readonly target: string;
  readonly buildArgs: Record<string, string>;
  /**
   * Whether one tag of this image can serve both environments (P39 · TASK-039).
   *
   * False for everything that reads its configuration at runtime, which is the
   * artefact a release should promote unchanged from staging to production.
   * True only where the build bakes an environment in — see the test below.
   */
  readonly perEnvironment: boolean;
  readonly port: number | null;
  readonly buildable: boolean;
  readonly unblockedBy: string | null;
}

const images = JSON.parse(read('infra/docker/images.json')) as ImageEntry[];

/** The eight deployables PDD §16 names. The list is closed. */
const PDD_DEPLOYABLES = [
  'api-core',
  'api-worker',
  'notification-worker',
  'indexer',
  'colyseus',
  'web-consumer',
  'web-business',
  'web-admin',
] as const;

/**
 * Stage names in a Dockerfile: `FROM <image> AS <name>`.
 *
 * Case-insensitive on the keyword because Dockerfile instructions are, and a
 * lower-case `from` would otherwise slip past every assertion below.
 */
function stagesOf(dockerfile: string): string[] {
  return [...dockerfile.matchAll(/^FROM\s+\S+\s+AS\s+(\S+)\s*$/gimu)].map(([, name]) => name ?? '');
}

/** Every image reference a `FROM` line resolves to, `ARG` defaults included. */
function baseImagesOf(dockerfile: string): string[] {
  const argDefaults = new Map(
    [...dockerfile.matchAll(/^ARG\s+([A-Z_][A-Z0-9_]*)=(\S+)\s*$/gmu)].map(([, key, value]) => [
      key ?? '',
      value ?? '',
    ]),
  );
  const stages = new Set(stagesOf(dockerfile));

  return (
    [...dockerfile.matchAll(/^FROM\s+(\S+)/gimu)]
      .map(([, reference]) => reference ?? '')
      // `FROM deps AS build` refers to an earlier stage, not to a registry image.
      .filter((reference) => !stages.has(reference))
      .map((reference) => {
        const variable = /^\$\{?([A-Z_][A-Z0-9_]*)\}?$/u.exec(reference);
        return variable ? (argDefaults.get(variable[1] ?? '') ?? reference) : reference;
      })
  );
}

describe('infra/docker manifest', () => {
  it('lists exactly the eight deployables of PDD §16', () => {
    expect(images.map((image) => image.name).toSorted()).toEqual(PDD_DEPLOYABLES.toSorted());
  });

  it.each(images)('$name points at a Dockerfile and a stage that exist', (image) => {
    const dockerfile = dockerfiles.get(image.dockerfile.replace('infra/docker/', ''));
    expect(dockerfile, `${image.dockerfile} is missing`).toBeDefined();
    expect(stagesOf(dockerfile ?? '')).toContain(image.target);
  });

  it('marks an image per-environment exactly when its build bakes one in', () => {
    /*
     * PRD §12 question 196. `next build` inlines every `NEXT_PUBLIC_*` value
     * into the client bundle, so a Dockerfile that takes one as a build
     * argument produces an image that can only ever serve the environment it
     * was built for — promoting that tag from staging to production ships a
     * browser bundle pointing at staging.
     *
     * Derived from the Dockerfile rather than trusted from the manifest, in
     * BOTH directions: adding a `NEXT_PUBLIC_*` build argument to an image
     * nobody marked fails here, and so does a `perEnvironment: true` on an
     * image that bakes nothing in and should be promoted rather than rebuilt.
     * `deploy.yml` builds this flag's images once per environment and tags them
     * `<version>-<env>`; `infra/helm/jeiger`'s `jeiger.image` helper appends
     * the same suffix, which is the other half of the pair.
     */
    for (const image of images) {
      const dockerfile = dockerfiles.get(image.dockerfile.replace('infra/docker/', '')) ?? '';
      const bakesInEnvironment = /^ARG NEXT_PUBLIC_/mu.test(dockerfile);

      expect(
        image.perEnvironment,
        bakesInEnvironment
          ? `${image.name} takes a NEXT_PUBLIC_* build argument, so one tag cannot serve both ` +
              'environments: set "perEnvironment": true in infra/docker/images.json'
          : `${image.name} bakes no environment into its build, so it should be promoted ` +
              'unchanged rather than rebuilt per environment: set "perEnvironment": false',
      ).toBe(bakesInEnvironment);
    }
  });

  it('gives every image that cannot be built yet the prompt that unblocks it', () => {
    for (const image of images) {
      if (image.buildable) {
        expect(image.unblockedBy, `${image.name} is buildable and needs no unblockedBy`).toBeNull();
      } else {
        // Otherwise "buildable: false" becomes a permanent, unexplained
        // exclusion from CI rather than a dated promise.
        expect(image.unblockedBy, `${image.name} is not buildable and must say why`).toMatch(
          /^P\d+ · TASK-\d+$/u,
        );
      }
    }
  });

  it('builds every image in the manifest', () => {
    /*
     * The list is empty, and that is the milestone: `web-consumer` left it in
     * P28, `web-admin` in P31 and `web-business` in P33, so every deployable
     * PDD §16 names can now be produced. An entry arriving here again means a
     * new image was added without an app, and the next test says what to do
     * about it.
     */
    expect(images.filter((image) => !image.buildable).map((image) => image.name)).toEqual([]);
  });

  it('marks an image buildable as soon as its app has a next.config', () => {
    // Otherwise the handover depends on someone remembering. A `next.config.ts`
    // in the app directory is the moment `web.Dockerfile` can actually run
    // against it, so that is the moment this fails and says so — rather than
    // the image quietly staying out of CI for the rest of the project.
    for (const image of images.filter((entry) => !entry.buildable)) {
      const app = image.buildArgs.APP;
      const hasNextConfig =
        app !== undefined &&
        readdirSync(resolve(repoRoot, 'apps', app)).some((entry) =>
          /^next\.config\.[cm]?[jt]s$/u.test(entry),
        );

      expect(
        hasNextConfig,
        `apps/${app} now has a next.config: set "buildable": true for ${image.name} in ` +
          'infra/docker/images.json, clear its unblockedBy, and drop it from the list above',
      ).toBe(false);
    }
  });
});

describe.each(dockerfileNames)('%s', (name) => {
  const dockerfile = dockerfiles.get(name) ?? '';

  it('pins every base image by digest, so a moved tag cannot change what ships', () => {
    const bases = baseImagesOf(dockerfile);
    expect(bases.length).toBeGreaterThan(0);
    for (const base of bases) {
      expect(base).toMatch(/@sha256:[0-9a-f]{64}$/u);
    }
  });

  it('runs as `node`, never root', () => {
    // Every stage that ends an image declares it; a Dockerfile with no USER at
    // all runs as root, which is what the first assertion catches.
    expect(dockerfile).toMatch(/^USER node\s*$/mu);

    /*
     * `USER root` is allowed *only* as a temporary switch that is undone.
     *
     * This was a blanket ban until P17, which installs ffmpeg into the
     * `api-worker` image — the only one that transcodes video (`MED-1`).
     * Installing a package needs root, and the ban would have forced either
     * shipping the codecs in all four images or duplicating the whole runtime
     * stage to get one apt layer. Neither is better than saying what the
     * invariant actually is: **no image may still be root when it starts.**
     *
     * So: every `USER root` must be followed by a `USER node`, and the last
     * `USER` in the file must be `node` — which, because every leaf target
     * either inherits `runtime`'s `USER node` or restores it itself, is the
     * property the images need.
     */
    const users = [...dockerfile.matchAll(/^USER (\S+)\s*$/gmu)].map((match) => match[1]);
    expect(users.at(-1)).toBe('node');
    for (const [index, user] of users.entries()) {
      if (user === 'root' || user === '0') {
        expect(
          users.slice(index + 1),
          'a `USER root` must be undone by a later `USER node` in the same stage',
        ).toContain('node');
      }
    }
  });

  it('declares a HEALTHCHECK for every image, even if only to say there is none', () => {
    // `HEALTHCHECK NONE` is a deliberate statement that the process has no
    // surface to probe. Silence would inherit the base image's, which is also
    // none — but by accident rather than on purpose.
    expect(dockerfile).toMatch(/^HEALTHCHECK\s/mu);
  });

  it('takes no build argument that could carry a secret', () => {
    // NEXT_PUBLIC_* is inlined into a client bundle and so is public by
    // definition; anything else passed to `docker build` lands in image history.
    const args = [...dockerfile.matchAll(/^ARG\s+([A-Z_][A-Z0-9_]*)/gmu)].map(
      ([, key]) => key ?? '',
    );
    // APT_REFRESH is the date the apt layer was refreshed (run 45044145937), public.
    const allowed = /^(NODE_IMAGE|APP|PORT|APT_REFRESH|NEXT_PUBLIC_[A-Z0-9_]+)$/u;
    for (const arg of args) {
      expect(arg, `${arg} is a build arg; build args are recorded in image history`).toMatch(
        allowed,
      );
    }
  });

  it('ships no package manager, and takes what Debian has fixed since the base was built', () => {
    /*
     * TASK-109a. Trivy's every fixable HIGH and CRITICAL in the 24.20.0 images
     * was in the base: perl-base and pcre2 behind their security updates, and
     * npm's own bundled dependencies. The stage that ships is the one built
     * `FROM ${NODE_IMAGE}` that no later stage builds from again.
     */
    const stages = dockerfile.split(/^(?=FROM\s)/mu);
    const shipped = stages.filter((stage) =>
      /^FROM\s+\$\{NODE_IMAGE\}\s+AS\s+(?!base\b)/u.test(stage),
    );
    expect(shipped.length, 'a runtime stage built from the base image').toBeGreaterThan(0);
    for (const stage of shipped) {
      expect(stage).toContain('apt-get upgrade -y');
      for (const path of [
        '/usr/local/lib/node_modules/npm',
        '/usr/local/lib/node_modules/corepack',
        '/usr/local/bin/npx',
        '/usr/local/bin/corepack',
        '/usr/local/bin/yarn',
        '/opt/yarn-v*',
      ]) {
        expect(stage, `the shipped stage still carries ${path}`).toContain(path);
      }
    }
  });

  it("drops TypeScript's native compiler from a deployed dependency tree", () => {
    // An optional peer resolves `typescript` into production dependencies, and
    // with it a Go binary nothing at runtime spawns (TASK-109a).
    if (!dockerfile.includes('deploy --prod')) return;
    expect(dockerfile).toContain('RUN rm -rf /deploy/node_modules/.pnpm/@typescript+typescript-*');
  });
});

describe('api.Dockerfile dependency install', () => {
  const dockerfile = dockerfiles.get('api.Dockerfile') ?? '';

  it('copies every workspace manifest before the frozen-lockfile install', () => {
    // pnpm validates the lockfile against the projects pnpm-workspace.yaml
    // matches. A package whose manifest is absent makes `--frozen-lockfile`
    // fail with "lockfile is not up to date" — a confusing failure a long way
    // from its cause, so adding a workspace package fails here instead.
    const workspaceManifests = ['apps', 'packages'].flatMap((group) =>
      readdirSync(resolve(repoRoot, group), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => `${group}/${entry.name}/package.json`),
    );

    for (const manifest of workspaceManifests) {
      expect(dockerfile, `${manifest} is not copied into the deps stage`).toContain(manifest);
    }
  });
});

describe('.dockerignore', () => {
  const dockerignore = read('.dockerignore');

  it.each([
    ['.env', 'every environment file'],
    ['.env.*', 'every environment file variant'],
    ['*.key', 'private keys'],
    ['*.pem', 'PEM-encoded key material'],
    ['infra/local/certs/', 'the locally minted TLS material'],
    ['.git/', 'git history, which holds every secret ever committed'],
    ['node_modules/', "the host's node_modules"],
  ])('excludes %s (%s)', (pattern) => {
    const lines = dockerignore.split('\n').map((line) => line.trim());
    expect(lines).toContain(pattern);
  });
});
