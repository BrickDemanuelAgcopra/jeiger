/**
 * The slice of Telnyx's v2 REST API JEIGER calls (TASK-111, ADR-175), over
 * `fetch` — four resources do not need the SDK.
 *
 * `Authorization: Bearer <TELNYX_API_KEY>` and JSON both ways, as
 * developers.telnyx.com/docs/messaging/messages/send-message shows. A non-2xx
 * answer throws {@link TelnyxApiError} carrying the status and Telnyx's first
 * error code and title — never the request, which holds a phone number, and
 * never the key. The adapters throw it on: the notification pipeline's contract
 * is that a throw is a retry, and a 404 on a removal is the caller's "already
 * gone".
 */

export const TELNYX_API_BASE = 'https://api.telnyx.com/v2';

/** `fetch`, narrowed to what the client uses; the tests supply a fake. */
export type TelnyxFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
) => Promise<{
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}>;

export class TelnyxApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    title: string | undefined,
  ) {
    super(
      `Telnyx answered ${String(status)}${code === undefined ? '' : ` (${code}${title === undefined ? '' : `: ${title}`})`}.`,
    );
    this.name = 'TelnyxApiError';
  }
}

export interface TelnyxRequest {
  /** Sent as JSON. */
  readonly json?: Readonly<Record<string, unknown>>;
  /** `filter[…]`-style query parameters, in order. */
  readonly query?: readonly (readonly [string, string])[];
}

export class TelnyxApi {
  constructor(
    private readonly apiKey: string,
    private readonly fetchFn: TelnyxFetch = async (url, init) => fetch(url, init),
  ) {}

  /** The parsed JSON answer, or `null` for an empty one (a 204). */
  async request(method: string, path: string, request: TelnyxRequest = {}): Promise<unknown> {
    const query =
      request.query === undefined || request.query.length === 0
        ? ''
        : `?${new URLSearchParams(request.query.map(([key, value]) => [key, value])).toString()}`;
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.apiKey}`,
      accept: 'application/json',
    };
    const init: { method: string; headers: Record<string, string>; body?: string } = {
      method,
      headers,
    };
    if (request.json !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(request.json);
    }
    const answer = await this.fetchFn(`${TELNYX_API_BASE}${path}${query}`, init);
    const text = await answer.text();
    const body = parse(text);
    if (!answer.ok) {
      const first = firstError(body);
      throw new TelnyxApiError(answer.status, first?.code, first?.title);
    }
    return body;
  }
}

function parse(text: string): unknown {
  if (text.trim().length === 0) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** `{"errors":[{"code":"10007","title":"Unexpected error",…}]}`, read defensively. */
function firstError(body: unknown): { code?: string; title?: string } | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const errors = (body as { errors?: unknown }).errors;
  if (!Array.isArray(errors) || errors.length === 0) return undefined;
  const [first] = errors as unknown[];
  if (typeof first !== 'object' || first === null) return undefined;
  const { code, title } = first as { code?: unknown; title?: unknown };
  return {
    ...(typeof code === 'string' ? { code } : {}),
    ...(typeof title === 'string' ? { title } : {}),
  };
}

/** `body.data`, when the answer is Telnyx's usual `{ data: … }` envelope. */
export function dataOf(body: unknown): unknown {
  return typeof body === 'object' && body !== null ? (body as { data?: unknown }).data : undefined;
}
