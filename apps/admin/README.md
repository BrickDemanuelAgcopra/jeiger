# @jeiger/admin

The JEIGER Super Admin console — `web-admin` in PDD §16, feature map §38 and §40.

Built by **P31 · TASK-031** (`CFG-1`, `CFG-2`, `FLAG-1`, `AUTH-7`): the scaffold, the whole §40
navigation tree, and the Dashboard, Users and System consoles. Sections §40 lists but P31 does not
build render a page naming the task that will — `src/lib/nav.ts` is the single catalogue all of it
reads. See `docs/adr/ADR-038-admin-console.md`.

## Consoles over rules other surfaces own (P74)

Dating and Trust & Safety ▸ Verification's rules panel are built from one table,
`src/lib/dating-consoles.ts`: each page reads its explained API view, shows its config keys through
the one config editor (`SettingsScreen` with `keys`), its flags read-only and its grants by name.
`test/unit/dating-consoles.test.ts` sweeps the table against the catalogues. See ADR-082.

## The gate

Three checks, in order, each failing closed:

1. `src/proxy.ts` — the optional `ADMIN_IP_ALLOWLIST`, then a redirect on the session cookie's
   presence. Routing only; it never reads a claim.
2. `(admin)/layout.tsx` — `GET /me/roles`, refusing anybody holding none of the sixteen internal
   roles.
3. The API — `@AdminOnly()` plus `@RequiresPermission()` on every route, re-run per request.

The console's own gate exists so it does not render a screen whose every request will 403. It is
never the authorisation. A control is drawn because the caller holds the _permission_, never because
they hold a role name — which is what makes the Read-only Auditor correct without anybody listing
what it may not do.

## Scripts

| Script                                  | What it does                                           |
| --------------------------------------- | ------------------------------------------------------ |
| `pnpm --filter @jeiger/admin dev`       | `next dev` on port 3003                                |
| `pnpm --filter @jeiger/admin build`     | `next build` → `.next/standalone`, what the image runs |
| `pnpm --filter @jeiger/admin lint`      | oxlint with the a11y config over `src` and `e2e`       |
| `pnpm --filter @jeiger/admin typecheck` | `tsc --noEmit`                                         |
| `pnpm --filter @jeiger/admin test`      | Vitest, jsdom                                          |
| `pnpm --filter @jeiger/admin test:e2e`  | Playwright — needs `pnpm infra:up` and a live API      |
