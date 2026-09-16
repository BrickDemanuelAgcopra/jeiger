/**
 * What the invitation journey needs before the app is launched (P56).
 *
 * Detox drives the real app against the real API, so the acceptance criterion's
 * "API-assisted" is this file: an organizer account, an event with an invitee,
 * sent invitations — all through `apps/api` over HTTP, exactly as a person
 * would produce them — and then the one thing HTTP cannot give a test.
 *
 * ## Why a token has to be planted rather than read
 *
 * `mintInvitationToken` generates 32 random bytes, stores **only** the SHA-256
 * of them, and hands the plaintext to the sender after commit. That is the
 * point of the design (CLAUDE.md, "Invitation links"): nothing but the message
 * that was sent ever holds the token, and no route will tell a caller what it
 * was. So a test standing in for the mailbox writes a hash it knows the
 * preimage of, which is what `apps/web/e2e/support/fixtures.ts` does for the
 * same journey and for the same reason.
 *
 * ## It refuses to touch anything but a local database
 *
 * Re-checked on every connection rather than once at the start — "the guard ran
 * earlier in this process" is not the same as "the guard ran" — and the same
 * `LOCAL_HOSTS` rule `db:migrate` enforces.
 */

import { createHash, randomBytes } from 'node:crypto';
import { Client } from 'pg';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'host.docker.internal']);

export const STACK_REQUIRED =
  'This spec needs the local stack and a reachable API. Start it with:\n' +
  '  pnpm infra:up\n' +
  '  pnpm --filter api db:migrate && pnpm --filter api db:seed\n' +
  '  pnpm --filter api start\n' +
  'and set DATABASE_URL and EXPO_PUBLIC_API_URL (see apps/api/.env.example).';

export const apiBase = (): string =>
  process.env['EXPO_PUBLIC_API_URL'] ?? 'http://localhost:3000/api/v1';

/** Whether the stack this run points at is reachable and local. */
export async function stackIsReady(): Promise<boolean> {
  const url = process.env['DATABASE_URL'];
  if (url === undefined || url.length === 0) return false;
  try {
    if (!LOCAL_HOSTS.has(new URL(url).hostname)) return false;
  } catch {
    return false;
  }

  try {
    const client = await connect();
    await client.end();
    const health = await fetch(`${apiBase()}/health/live`);
    return health.ok;
  } catch {
    return false;
  }
}

async function connect(): Promise<Client> {
  const url = process.env['DATABASE_URL'];
  if (url === undefined) throw new Error(STACK_REQUIRED);
  if (!LOCAL_HOSTS.has(new URL(url).hostname)) {
    throw new Error(`Refusing to touch a non-local database (${new URL(url).hostname}).`);
  }
  const client = new Client({ connectionString: url });
  await client.connect();
  return client;
}

interface Json {
  readonly [key: string]: unknown;
}

async function call<T>(
  path: string,
  init: { method?: string; body?: Json; token?: string; idempotencyKey?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (init.token !== undefined) headers['authorization'] = `Bearer ${init.token}`;
  if (init.idempotencyKey !== undefined) headers['Idempotency-Key'] = init.idempotencyKey;

  const response = await fetch(`${apiBase()}${path}`, {
    method: init.method ?? 'GET',
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const payload: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`${init.method ?? 'GET'} ${path} → ${String(response.status)}: ${JSON.stringify(payload)}`);
  }
  return payload as T;
}

export interface Organizer {
  readonly email: string;
  readonly password: string;
  readonly accessToken: string;
}

/** A fresh account, registered and verified the way the web specs do it. */
export async function freshOrganizer(prefix: string): Promise<Organizer> {
  const email = `${prefix}-${randomBytes(6).toString('hex')}@jeiger.local`;
  const password = 'Local-Password-1';

  await call('/auth/register', { method: 'POST', body: { email, password } });
  await verifyEmail(email);
  const session = await call<{ accessToken: string }>('/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  return { email, password, accessToken: session.accessToken };
}

/**
 * Mark the account verified.
 *
 * Through the database rather than the mailbox: the address is stored as an
 * AES-256-GCM ciphertext beside a keyed blind index, so a spec cannot look an
 * account up by address — but the token row it can, and the verification flag
 * is what the test actually needs.
 */
async function verifyEmail(email: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `UPDATE users SET email_verified_at = now()
        WHERE id = (SELECT user_id FROM user_tokens
                     WHERE purpose = 'email_verification'
                     ORDER BY created_at DESC LIMIT 1)`,
    );
  } finally {
    await client.end();
  }
  void email;
}

export interface SentEvent {
  readonly eventId: string;
  readonly participantId: string;
  readonly token: string;
}

/**
 * An event with one invitee, a cost share, and invitations sent — then a link
 * planted for that invitee.
 *
 * Every step is the route a person's tap would call, so the fixture exercises
 * the same `can()` decisions, the same locks and the same state machine the
 * journey depends on. Only the last line stands in for the mailbox.
 */
export async function sentDateEvent(
  organizer: Organizer,
  inviteeName: string,
): Promise<SentEvent> {
  const token = organizer.accessToken;

  const event = await call<{ id: string }>('/events', {
    method: 'POST',
    token,
    body: { type: 'date', title: `Detox dinner ${randomBytes(3).toString('hex')}` },
  });

  const start = new Date(Date.now() + 8 * 86_400_000).toISOString();
  await call(`/events/${event.id}`, {
    method: 'PATCH',
    token,
    body: { startsAt: start, durationMin: 120, timezone: 'Europe/London' },
  });

  await call(`/events/${event.id}/participants`, {
    method: 'POST',
    token,
    body: { name: inviteeName, email: `${inviteeName.toLowerCase()}@jeiger.local` },
  });

  await call(`/events/${event.id}/cost-share`, {
    method: 'PUT',
    token,
    body: { eventType: 'date', scheme: 'FIFTY_FIFTY' },
  });

  await call(`/events/${event.id}/publish`, { method: 'POST', token, body: {} });
  await call(`/events/${event.id}/participants/send`, {
    method: 'POST',
    token,
    body: { eventType: 'date' },
    idempotencyKey: `detox-${randomBytes(8).toString('hex')}`,
  });

  const link = await plantInvitationLink(event.id, inviteeName);
  return { eventId: event.id, ...link };
}

/**
 * Stand in for the message the invitee received.
 *
 * A fresh 32-byte token, stored as its SHA-256 — the shape `mintInvitationToken`
 * produces — and the spent marker cleared, so the link is answerable exactly
 * once from here.
 */
export async function plantInvitationLink(
  eventId: string,
  participantName: string,
): Promise<{ readonly participantId: string; readonly token: string }> {
  const token = randomBytes(32).toString('base64url');
  const hash = createHash('sha256').update(token, 'utf8').digest('hex');
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `UPDATE event_participants
          SET invite_token_hash = $3, invite_token_used_at = NULL
        WHERE event_id = $1 AND name = $2
        RETURNING id`,
      [eventId, participantName, hash],
    );
    const participantId = rows[0]?.id;
    if (participantId === undefined) {
      throw new Error(`No participant named ${participantName} on ${eventId}`);
    }
    return { participantId, token };
  } finally {
    await client.end();
  }
}

/** The pending round on a participant, for the organizer half of the journey. */
export async function pendingRoundId(participantId: string): Promise<string | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM proposal_rounds
        WHERE participant_id = $1 AND status = 'pending'
        ORDER BY round_no DESC LIMIT 1`,
      [participantId],
    );
    return rows[0]?.id ?? null;
  } finally {
    await client.end();
  }
}

/** Remove what the run created, so a second run is not a second fixture. */
export async function cleanUpEvent(eventId: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM events WHERE id = $1`, [eventId]);
  } finally {
    await client.end();
  }
}
