/**
 * Reads the CA that signs a store's server certificate.
 *
 * Separated from the options builders so those stay pure, and shared because
 * Postgres and (in later prompts) Cassandra mount the same kind of material:
 * a path to a file, never the certificate itself, so it can be a Kubernetes
 * secret volume rather than an environment variable (CLAUDE.md, Security).
 */

import { readFileSync } from 'node:fs';

export function readCaCertificate(path: string | undefined): string | undefined {
  if (!path) return undefined;
  try {
    return readFileSync(path, 'utf8');
  } catch (cause) {
    // Failing loudly is the point: silently continuing without the CA would
    // downgrade a verified connection to an unverified one, which is exactly
    // the failure the file exists to prevent.
    throw new Error(`Cannot read the database CA certificate at "${path}"`, { cause });
  }
}
