/**
 * `POST /api/csp-report` — where a Content-Security-Policy violation lands.
 *
 * The policy ships as `Content-Security-Policy-Report-Only` (see
 * `lib/security/csp.ts`), which means a violation is reported rather than
 * blocked. This endpoint is what makes that rollout mean something: without a
 * collector, report-only is a policy nobody ever reads the results of.
 *
 * ## Same-origin, so no third party sees what the app loads
 *
 * A CSP report names the blocked URI and the document it happened on. Sending
 * those to a vendor would hand an outside party a list of which JEIGER pages a
 * browser visited and what they tried to load. `report-uri` points here, and
 * here logs.
 *
 * ## A report is untrusted input
 *
 * Anything on the internet can POST here — the endpoint has no session, no CSRF
 * token and cannot have either, because the browser sends these
 * unauthenticated. So it does three things and nothing else: bounds the body,
 * takes a fixed set of fields, and truncates each one. It never echoes the
 * report back, never stores it in a database and never follows a URI it
 * contains.
 *
 * The consequence worth stating: **these logs can be flooded by anybody.** That
 * is inherent to the mechanism rather than to this implementation, and it is
 * why the log line is `info` — a flood is noise in a log rather than an alert
 * that pages somebody. PRD §12 records whether this should be sampled or
 * rate-limited before the policy is enforced.
 */

import { NextResponse } from 'next/server';

/** A real report is a few hundred bytes. */
const MAX_BODY_BYTES = 8_192;

/** Long enough for a URL worth reading, short enough not to be a log bomb. */
const MAX_FIELD_LENGTH = 512;

export async function POST(request: Request): Promise<NextResponse> {
  try {
    const raw = await request.text();
    // Answering 204 rather than 413: a browser does not retry or surface this,
    // and an error status here would teach nothing to anyone.
    if (raw.length > MAX_BODY_BYTES) return noContent();

    const parsed: unknown = JSON.parse(raw);
    const report = extractReport(parsed);
    if (report === undefined) return noContent();

    /*
     * `console` rather than a logger dependency: this is the only place in the
     * app that logs, the pod's stdout is already collected into Loki
     * (PDD §17), and adding pino to the web tier for one line would put it in
     * the client bundle's dependency graph.
     */
    // eslint-disable-next-line no-console -- see above.
    console.info('[csp] violation', report);

    return noContent();
  } catch {
    // Malformed JSON from an unauthenticated endpoint is not an event.
    return noContent();
  }
}

function noContent(): NextResponse {
  return new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * Pull the fields worth logging out of either report format.
 *
 * Browsers send two shapes: the legacy `{ "csp-report": {...} }` from
 * `report-uri`, and the newer Reporting API array from `report-to`. Only the
 * fields below are read — `script-sample`, in particular, is deliberately
 * ignored, because it contains a fragment of the page's own script and would
 * put user-adjacent content into a log this module's design keeps clean.
 */
function extractReport(payload: unknown): Record<string, string> | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;

  const body =
    'csp-report' in payload && typeof payload['csp-report'] === 'object'
      ? (payload['csp-report'] as Record<string, unknown>)
      : (payload as Record<string, unknown>);

  const directive = readField(body, 'effective-directive') ?? readField(body, 'violated-directive');
  const blocked = readField(body, 'blocked-uri');
  const document = readField(body, 'document-uri');

  // A report naming nothing is not worth a line.
  if (directive === undefined && blocked === undefined) return undefined;

  return {
    ...(directive === undefined ? {} : { directive }),
    ...(blocked === undefined ? {} : { blocked }),
    ...(document === undefined ? {} : { document }),
    ...(readField(body, 'disposition') === undefined
      ? {}
      : { disposition: readField(body, 'disposition') as string }),
  };
}

function readField(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (typeof value !== 'string' || value.length === 0) return undefined;
  // Truncated, and newlines removed: a report is attacker-controlled, and a
  // newline in a log line is how one entry is made to look like two.
  return value.slice(0, MAX_FIELD_LENGTH).replaceAll(/[\r\n]+/gu, ' ');
}
