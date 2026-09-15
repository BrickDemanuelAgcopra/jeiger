/**
 * `/settings/integrations/:provider/callback` — where a provider sends the
 * browser back after consent (P49's `INTEGRATION_CALLBACK_PATH`), finished
 * here by `POST /me/integrations/:provider/callback` with the `code` and
 * `state` it arrived with (`EVT-9` Google Calendar, `EVT-8` Zoom).
 *
 * A GET that writes, which is how every OAuth redirect works. What makes it
 * safe is the `state`: the API minted it for this account when the flow
 * started and refuses any other, so a link planted on another site cannot
 * attach somebody else's calendar. The code and state are never logged or
 * echoed; the browser lands on the calendar page with a one-word outcome.
 */

import { NextResponse } from 'next/server';
import { EVENT_INTEGRATION_PROVIDERS } from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFrom } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

export async function GET(
  request: Request,
  context: { readonly params: Promise<{ provider: string }> },
): Promise<NextResponse> {
  const { provider } = await context.params;
  const url = new URL(request.url);
  const done = (outcome: 'connected' | 'failed'): NextResponse =>
    NextResponse.redirect(new URL(`/events/calendar?integration=${outcome}`, url.origin), 303);

  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const token = await accessToken();
  if (
    !(EVENT_INTEGRATION_PROVIDERS as readonly string[]).includes(provider) ||
    code === null ||
    state === null ||
    token === undefined
  ) {
    return done('failed');
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/me/integrations/${provider}/callback`,
      body: { code, state },
      accessToken: token,
      forward: forwardedFrom(request),
    });
    return done('connected');
  } catch {
    return done('failed');
  }
}
