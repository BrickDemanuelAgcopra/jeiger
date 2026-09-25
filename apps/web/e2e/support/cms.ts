/**
 * Driving the CMS the way its console will (P90b · `CMS-1`).
 *
 * The console is TASK-090c, so this spec calls the routes it will call —
 * `/admin/cms/*` with an editor's own bearer token — rather than writing rows.
 * A row written with `psql` would publish without the `cms` queue job, and the
 * push that job makes is the subject of the spec.
 */

const API_URL = process.env['NEXT_PUBLIC_API_URL'] ?? 'http://localhost:3001';
const WEB_URL = process.env['WEB_E2E_BASE_URL'] ?? 'http://localhost:3000';

export const PUSH_REQUIRED =
  'This spec needs the CMS revalidation push configured end to end:\n' +
  '  apps/web:  CMS_REVALIDATE_SECRET=<32+ characters>\n' +
  '  apps/api:  the same CMS_REVALIDATE_SECRET, and\n' +
  `             CMS_REVALIDATE_URL=${WEB_URL}/api/revalidate\n` +
  '  and api-worker running (node dist/worker.js from apps/api), which drains the `cms` queue.';

/** Does this web server take pushes? An unsigned POST answers 401 when it does, 503 when not. */
export async function receiverIsConfigured(): Promise<boolean> {
  try {
    const response = await fetch(`${WEB_URL}/api/revalidate`, {
      method: 'POST',
      body: '{"tags":["cms:home"]}',
      signal: AbortSignal.timeout(10_000),
    });
    return response.status === 401;
  } catch {
    return false;
  }
}

/** An API access token for an account, through the real login route. */
export async function apiLogin(email: string, password: string): Promise<string> {
  const response = await fetch(`${API_URL}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(60_000),
  });
  const body = (await response.json()) as { tokens?: { accessToken?: string } };
  const token = body.tokens?.accessToken;
  if (!response.ok || token === undefined) {
    throw new Error(`login failed (${String(response.status)}); a second factor may be required`);
  }
  return token;
}

async function call<T>(
  token: string,
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  const response = await fetch(`${API_URL}/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  return { status: response.status, body: (text.length === 0 ? null : JSON.parse(text)) as T };
}

interface DocumentSummary {
  readonly id: string;
  readonly type: string;
  readonly key: string;
  readonly status: string;
}

/**
 * Write a draft for `(type, key)` — creating the document the first time —
 * and publish it. Returns the document's id.
 *
 * Idempotent across runs: a menu and a legal kind are singletons, so a second
 * run finds the document the first one made and publishes a new revision.
 */
export async function publishCms(
  token: string,
  type: string,
  key: string,
  draft: unknown,
): Promise<string> {
  const list = await call<{ items: DocumentSummary[] }>(
    token,
    'GET',
    `/admin/cms/documents?type=${type}&limit=100`,
  );
  if (list.status !== 200) throw new Error(`listing CMS documents answered ${String(list.status)}`);
  let id = list.body.items.find((item) => item.key === key)?.id;

  if (id === undefined) {
    const created = await call<{ id: string }>(token, 'POST', '/admin/cms/documents', {
      type,
      key,
      draft,
    });
    if (created.status !== 201) {
      throw new Error(
        `creating ${type}/${key} answered ${String(created.status)}: ${JSON.stringify(created.body)}`,
      );
    }
    id = created.body.id;
  } else {
    const saved = await call(token, 'PUT', `/admin/cms/documents/${id}/draft`, { draft });
    if (saved.status !== 200) {
      throw new Error(
        `saving ${type}/${key} answered ${String(saved.status)}: ${JSON.stringify(saved.body)}`,
      );
    }
  }

  const published = await call(token, 'POST', `/admin/cms/documents/${id}/publish`);
  if (published.status !== 200) {
    throw new Error(
      `publishing ${type}/${key} answered ${String(published.status)}: ${JSON.stringify(published.body)}`,
    );
  }
  return id;
}

/** Take a document down, so the rest of the suite sees the built-in menu and no consent prompt. */
export async function unpublishCms(token: string, id: string): Promise<void> {
  const answer = await call(token, 'POST', `/admin/cms/documents/${id}/unpublish`);
  if (answer.status !== 200 && answer.status !== 409) {
    throw new Error(`unpublishing ${id} answered ${String(answer.status)}`);
  }
}
