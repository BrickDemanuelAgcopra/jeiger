/**
 * One line saying what OpenSearch refused, for a log.
 *
 * The client's own `message` is not that line. It is built from
 * `body.error.type`, and a refused `HEAD` — `existsAlias`, `indices.exists` —
 * has no body, so the message is the bare string `Response Error`. That is
 * all the v0.6.0-rc.3 staging deploy printed for a 403, and the cause could
 * only be found by replaying the calls by hand.
 *
 * So: the status, the request's method and path, and the error's type and
 * reason when there is a body. Never the request's headers, which carry the
 * credentials, and never more than `MAX_BODY` characters of a body.
 */

const MAX_BODY = 500;

interface ResponseMeta {
  readonly statusCode?: unknown;
  readonly body?: unknown;
  readonly meta?: { readonly request?: { readonly params?: { method?: unknown; path?: unknown } } };
}

export function describeOpenSearchError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);

  const meta = (error as { meta?: ResponseMeta }).meta;
  if (meta === undefined || meta === null || typeof meta !== 'object') return error.message;

  const params = meta.meta?.request?.params;
  const request =
    typeof params?.method === 'string' && typeof params.path === 'string'
      ? `${params.method} ${params.path}`
      : 'request';
  const status = typeof meta.statusCode === 'number' ? meta.statusCode : 'no status';

  return `${request} → ${status}: ${reasonOf(meta.body) ?? `${error.message} (no response body)`}`;
}

function reasonOf(body: unknown): string | null {
  if (body === undefined || body === null || body === '' || typeof body === 'boolean') return null;
  if (typeof body === 'object' && 'error' in body) {
    const failure = (body as { error: unknown }).error;
    if (typeof failure === 'string') return clip(failure);
    if (typeof failure === 'object' && failure !== null) {
      const { type, reason } = failure as { type?: unknown; reason?: unknown };
      if (typeof type === 'string' || typeof reason === 'string') {
        return clip([type, reason].filter((part) => typeof part === 'string').join(': '));
      }
    }
  }
  return clip(typeof body === 'string' ? body : JSON.stringify(body));
}

function clip(text: string): string {
  return text.length > MAX_BODY ? `${text.slice(0, MAX_BODY)}…` : text;
}
