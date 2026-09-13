/**
 * `/.well-known/assetlinks.json` — Digital Asset Links (Android App Links).
 *
 * The Android half of PDD §12's universal-link association. Same reasoning as
 * `apple-app-site-association/route.ts`: a route handler rather than a static
 * file, because the package name and the signing-certificate fingerprint differ
 * per deployment and a fingerprint committed to the repository would be wrong
 * for every environment but one.
 *
 * ## The fingerprint is not a secret, and is also not arbitrary
 *
 * `ANDROID_CERT_FINGERPRINTS` is the SHA-256 of the *public* signing
 * certificate — it is published by definition; that is the whole mechanism.
 * What it must be is **correct**: a wrong fingerprint means Android silently
 * declines the association and every link opens Chrome instead of the app,
 * with no error surfaced to anybody.
 *
 * Multiple values are supported because an app signed by Play App Signing has
 * both an upload certificate and a Play-managed one, and both must be listed
 * during a migration.
 *
 * ## The file name really does end in `.json`
 *
 * Unlike Apple's, Android's file is fetched at a path ending `.json`, which is
 * why this route directory is named `assetlinks.json` — the segment is the
 * literal filename, not an extension Next strips.
 */

import { connection, NextResponse } from 'next/server';




/**
 * `async` and `await connection()`, so this is rendered PER REQUEST.
 *
 * Without it Next prerenders the document into a static `.body` at `next build`
 * — the handler has no request input, so it looks statically optimisable — and
 * bakes in whatever `process.env` held **in the builder**, which is nothing. The
 * pod then receives the correct value from its ConfigMap and serves the empty
 * association regardless, for ever.
 *
 * P41a wired the values through the chart and P41b deployed them; the empty
 * document arrived anyway, and only `smoke.sh`'s shape check noticed. Every
 * layer looked right — the values file, the ConfigMap, the pod's own `printenv`.
 * A value that is read at runtime and discarded is worse than one that was never
 * wired, because there is nothing left to suspect.
 *
 * `connection()` rather than `export const dynamic = 'force-dynamic'`:
 * `next.config.ts` sets `cacheComponents: true`, and Next 16 refuses the route
 * segment config outright under it — "not compatible with
 * `nextConfig.cacheComponents`. Please remove it." `connection()` is its
 * replacement and says the same thing more precisely: this response depends on
 * an actual request. It never resolves during prerendering and resolves
 * immediately when serving.
 *
 * The response still carries its own `Cache-Control: public, max-age=3600`, so
 * the cost is a render rather than a cache.
 */
export async function GET(): Promise<NextResponse> {
  await connection();

  const packageName = process.env['ANDROID_PACKAGE_NAME'];
  const fingerprints = (process.env['ANDROID_CERT_FINGERPRINTS'] ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);

  const statements =
    packageName === undefined || packageName.length === 0 || fingerprints.length === 0
      ? []
      : [
          {
            /*
             * `handle_all_urls` is what lets a JEIGER link open the app, and
             * `get_login_creds` is what lets the password manager share a
             * credential between the site and the app — the Android half of
             * `AUTH-4`'s "biometrics fall back to device passcode without
             * exposing credentials".
             */
            relation: [
              'delegate_permission/common.handle_all_urls',
              'delegate_permission/common.get_login_creds',
            ],
            target: {
              namespace: 'android_app',
              package_name: packageName,
              sha256_cert_fingerprints: fingerprints,
            },
          },
        ];

  return NextResponse.json(statements, {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
