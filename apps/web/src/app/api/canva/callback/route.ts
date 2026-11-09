/**
 * `GET /api/canva/callback` — where Canva sends the browser back after consent
 * (TASK-177 · `EVT-18`; PRD §12 q1269, q1286). Registered at Canva for
 * jeiger.com.
 *
 * It holds no secret and exchanges nothing: `lib/server/canva-callback.ts`
 * forwards `code` and `state` server-side to `POST /me/canva/callback` with the
 * session that started the flow, and `api-core` — the one process with
 * `CANVA_CLIENT_SECRET` — does the token exchange. The state was minted for
 * this account and is refused for any other, so a link planted elsewhere
 * connects nothing.
 *
 * **No access token** (TASK-234): it expired while the person was at Canva.
 * The refresh cookie is not sent to this path, so the browser is sent on to
 * `/api/auth/canva/resume` with the same query, which renews the session and
 * finishes there. Without a refresh cookie either, that route lands on the
 * event with `?canva=failed` — never silently on the home page.
 */

import { NextResponse } from 'next/server';

import { accessToken } from '@/lib/server/session';
import {
  back,
  CANVA_RESUME_PATH,
  complete,
  land,
  readCallback,
  startedFrom,
} from '@/lib/server/canva-callback';

export async function GET(request: Request): Promise<NextResponse> {
  const params = new URL(request.url).searchParams;
  const callback = readCallback(params);
  if (!callback.ok) return back(await startedFrom(), callback.outcome);

  const token = await accessToken();
  if (token === undefined) {
    const resume = new URLSearchParams({ code: callback.code, state: callback.state });
    return land(`${CANVA_RESUME_PATH}?${resume.toString()}`);
  }
  return complete(request, callback, token);
}
