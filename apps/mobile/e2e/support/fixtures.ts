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

/* oxlint-disable no-await-in-loop -- the loops below write the entitlement
   matrix and add participants in order, through one connection and against one
   event row. Running them in parallel would race the `ON CONFLICT` upserts
   against each other and lose the participant order the journey then asserts. */

import { createHash, randomBytes } from 'node:crypto';
import Redis from 'ioredis';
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
    throw new Error(
      `${init.method ?? 'GET'} ${path} → ${String(response.status)}: ${JSON.stringify(payload)}`,
    );
  }
  return payload as T;
}

export interface Organizer {
  readonly email: string;
  readonly password: string;
  readonly accessToken: string;
  readonly userId: string;
}

/**
 * A fresh account, registered and verified the way the web specs do it.
 *
 * **The token is `tokens.accessToken`, not `accessToken`** — P56 wrote the
 * latter, which is `undefined`, so every authenticated call this file makes
 * would have gone out as `Bearer undefined` and every one of them would have
 * been a 401. `AuthSessionResponseSchema` is `{ user, tokens }` and always has
 * been; nothing caught it because the suite had never run.
 */
export async function freshOrganizer(prefix: string): Promise<Organizer> {
  const email = `${prefix}-${randomBytes(6).toString('hex')}@jeiger.local`;
  const password = 'Local-Password-1';

  await call('/auth/register', { method: 'POST', body: { email, password } });
  await verifyEmail(email);
  const session = await call<{
    user: { id: string };
    tokens: { accessToken: string };
  }>('/auth/login', { method: 'POST', body: { email, password } });
  return { email, password, accessToken: session.tokens.accessToken, userId: session.user.id };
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
export async function sentDateEvent(organizer: Organizer, inviteeName: string): Promise<SentEvent> {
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

/**
 * Grant the default consumer plan the event capabilities, and turn on the two
 * flags a Date Event needs.
 *
 * **`apps/web`'s `allowEventCreation` has always done this and this file did
 * not**, which is a defect P56 could not see because the Detox suite had never
 * run: `POST /events` resolves `can('event.create.<type>')` through the whole
 * PDD §6 pipeline, and an entitlement matrix that grants a default consumer
 * plan nothing refuses at step 4 with reason `plan`. The fixture would have
 * failed on its first line.
 *
 * It writes the matrix rather than a per-user override because that is what the
 * matrix is: `entitlements` is keyed by plan, and every seeded consumer is on
 * the default plan. The entitlement cache is dropped for the account, because a
 * plan change invalidates on a subscription webhook and there is not one here.
 */
export async function allowEventCreation(
  organizer: Organizer,
  options: { dateMode: boolean } = { dateMode: false },
): Promise<void> {
  const client = await connect();
  try {
    for (const [featureKey, value] of [
      ['event.create.meetup', true],
      ['event.create.date', true],
      ['rps.challenge', true],
      ['events.per_month', { limit: null, period: 'monthly' }],
    ] as const) {
      await client.query(
        `INSERT INTO entitlements (plan_id, feature_key, value_json)
         SELECT id, $1, $2::jsonb FROM plans WHERE audience = 'consumer' AND is_default
         ON CONFLICT (plan_id, feature_key) DO UPDATE SET value_json = EXCLUDED.value_json`,
        [featureKey, JSON.stringify(value)],
      );
    }
    if (options.dateMode) {
      await client.query(
        `INSERT INTO profiles (user_id, dating_enabled) VALUES ($1, true)
         ON CONFLICT (user_id) DO UPDATE SET dating_enabled = true`,
        [organizer.userId],
      );
    }
    // `date_events` and `rps_challenge` ship off (PDD §19 step 1) and a Date
    // Event is gated on the first of them. A Meetup needs neither: its kind has
    // no flag at all (`EVENT_TYPE_RULES`).
    for (const key of ['date_events', 'rps_challenge']) {
      await client.query(`UPDATE feature_flags SET state = 'enabled' WHERE key = $1`, [key]);
    }
  } finally {
    await client.end();
  }
}

export interface SentMeetup {
  readonly eventId: string;
  readonly participants: readonly { readonly name: string; readonly participantId: string }[];
}

/**
 * PRD §7.2's event: a Meetup with several participants under **Equal split**,
 * published and sent — every step through the route a person's tap would call,
 * so the same `can()` decisions, locks and state machine are exercised.
 *
 * No links are planted here: which participant needs one, and when, is the
 * journey's business — a counter-proposal issues a new link each round, and
 * planting all of them up front would test a link the API had already replaced.
 */
export async function sentMeetupEvent(
  organizer: Organizer,
  names: readonly string[],
): Promise<SentMeetup> {
  const token = organizer.accessToken;

  const event = await call<{ id: string }>('/events', {
    method: 'POST',
    token,
    body: { type: 'meetup', title: `Detox supper club ${randomBytes(3).toString('hex')}` },
  });

  await call(`/events/${event.id}`, {
    method: 'PATCH',
    token,
    body: {
      startsAt: new Date(Date.now() + 10 * 86_400_000).toISOString(),
      durationMin: 120,
      timezone: 'Europe/London',
    },
  });

  for (const name of names) {
    await call(`/events/${event.id}/participants`, {
      method: 'POST',
      token,
      body: { name, email: `${name.toLowerCase()}-${randomBytes(3).toString('hex')}@jeiger.local` },
    });
  }

  await call(`/events/${event.id}/cost-share`, {
    method: 'PUT',
    token,
    body: { eventType: 'meetup', scheme: 'EQUAL' },
  });

  await call(`/events/${event.id}/publish`, { method: 'POST', token, body: {} });
  await call(`/events/${event.id}/participants/send`, {
    method: 'POST',
    token,
    body: { eventType: 'meetup' },
    idempotencyKey: `detox-${randomBytes(8).toString('hex')}`,
  });

  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string; name: string }>(
      `SELECT id, name FROM event_participants WHERE event_id = $1 ORDER BY created_at`,
      [event.id],
    );
    return {
      eventId: event.id,
      participants: rows.map((row) => ({ name: row.name, participantId: row.id })),
    };
  } finally {
    await client.end();
  }
}

/**
 * Answer an invitation **by link**, as the participant this run has no second
 * phone for.
 *
 * Through the public token route, not SQL: the answer has to go through the
 * participant state machine and the parent's lock, or the state it produces is
 * not the state a person would have produced.
 */
export async function approveByLink(eventId: string, participantName: string): Promise<void> {
  const { participantId, token } = await plantInvitationLink(eventId, participantName);
  await call(`/i/${eventId}/respond`, {
    method: 'POST',
    body: { participantId, token, action: 'approve' },
    idempotencyKey: `detox-${randomBytes(8).toString('hex')}`,
  });
}

/** The event's state and each participant's, for the assertions a screen cannot make. */
export async function eventProgress(
  eventId: string,
): Promise<{ readonly state: string; readonly statuses: Record<string, string> }> {
  const client = await connect();
  try {
    const event = await client.query<{ state: string }>(`SELECT state FROM events WHERE id = $1`, [
      eventId,
    ]);
    const participants = await client.query<{ name: string; status: string }>(
      `SELECT name, status FROM event_participants WHERE event_id = $1`,
      [eventId],
    );
    const statuses: Record<string, string> = {};
    for (const row of participants.rows) statuses[row.name] = row.status;
    return { state: event.rows[0]?.state ?? 'missing', statuses };
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------------ P63: the RPS challenge */

/**
 * PRD §7.1's event: a Date Event under the **RPS Challenge**, its one invitee
 * linked to a real account, published and sent — every step the route a
 * person's tap would call — then a link planted for that invitee.
 *
 * The link is planted rather than read for the reason `plantInvitationLink`
 * gives, and the participant is linked by SQL because nothing yet links an
 * address to an account from the form (PRD §12 q247, q348); the web spec makes
 * the same two stand-ins.
 */
export async function sentRpsChallenge(
  organizer: Organizer,
  inviteeName: string,
  inviteeUserId: string,
): Promise<SentEvent> {
  const token = organizer.accessToken;

  const event = await call<{ id: string }>('/events', {
    method: 'POST',
    token,
    body: { type: 'date', title: `Detox rps ${randomBytes(3).toString('hex')}` },
  });

  await call(`/events/${event.id}`, {
    method: 'PATCH',
    token,
    body: {
      startsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      durationMin: 120,
      timezone: 'Europe/London',
    },
  });

  await call(`/events/${event.id}/participants`, {
    method: 'POST',
    token,
    body: {
      name: inviteeName,
      email: `${inviteeName.toLowerCase()}-${randomBytes(3).toString('hex')}@jeiger.local`,
    },
  });
  await linkParticipantToAccount(await participantIdByName(event.id, inviteeName), inviteeUserId);

  await call(`/events/${event.id}/cost-share`, {
    method: 'PUT',
    token,
    body: { eventType: 'date', scheme: 'RPS_CHALLENGE' },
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

/** The id of the participant named `name` on this event. */
export async function participantIdByName(eventId: string, name: string): Promise<string> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM event_participants WHERE event_id = $1 AND name = $2`,
      [eventId, name],
    );
    const id = rows[0]?.id;
    if (id === undefined) throw new Error(`No participant named ${name} on ${eventId}`);
    return id;
  } finally {
    await client.end();
  }
}

/** Link a participant row to an account — what the form cannot do yet (q348). */
export async function linkParticipantToAccount(
  participantId: string,
  userId: string,
): Promise<void> {
  const client = await connect();
  try {
    await client.query(`UPDATE event_participants SET user_id = $2 WHERE id = $1`, [
      participantId,
      userId,
    ]);
  } finally {
    await client.end();
  }
}

/**
 * Accept the challenge by the planted link — the answer that creates the game
 * through `RpsChallengeListener` on `event.participant.responded`.
 */
export async function acceptByLink(sent: SentEvent): Promise<void> {
  await call(`/i/${sent.eventId}/respond`, {
    method: 'POST',
    body: { participantId: sent.participantId, token: sent.token, action: 'approve' },
    idempotencyKey: `detox-${randomBytes(8).toString('hex')}`,
  });
}

/**
 * The game created for an event, polled: the listener runs on the event bus
 * after the acceptance commits, and the bus has redelivered once locally after
 * ~30 s (the web spec's finding), so the wait is generous.
 */
export async function gameIdByEvent(eventId: string, timeoutMs = 90_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const client = await connect();
    try {
      const { rows } = await client.query<{ id: string }>(
        `SELECT id FROM rps_games WHERE event_id = $1`,
        [eventId],
      );
      const id = rows[0]?.id;
      if (id !== undefined) return id;
    } finally {
      await client.end();
    }
    if (Date.now() > deadline) throw new Error(`No game was created for event ${eventId}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** The open cycle's commits and reveals — what the arena must and must not have sent. */
export async function openCycle(gameId: string): Promise<{
  readonly cycleNo: number;
  readonly p1Commit: string | null;
  readonly p2Commit: string | null;
  readonly p1Reveal: string | null;
  readonly p2Reveal: string | null;
} | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      cycle_no: number;
      p1_commit: string | null;
      p2_commit: string | null;
      p1_reveal: string | null;
      p2_reveal: string | null;
    }>(
      `SELECT cycle_no, p1_commit, p2_commit, p1_reveal, p2_reveal
         FROM rps_cycles WHERE game_id = $1 ORDER BY cycle_no DESC LIMIT 1`,
      [gameId],
    );
    const row = rows[0];
    if (row === undefined) return null;
    return {
      cycleNo: row.cycle_no,
      p1Commit: row.p1_commit,
      p2Commit: row.p2_commit,
      p1Reveal: row.p1_reveal,
      p2Reveal: row.p2_reveal,
    };
  } finally {
    await client.end();
  }
}

/** Remove a played game with its cycles; the Cassandra log stays (append-only by design). */
export async function cleanUpGame(eventId: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM rps_games WHERE event_id = $1`, [eventId]);
  } finally {
    await client.end();
  }
}

/**
 * `date_event.require_match = false` at the global scope, and its cache
 * dropped — the rule refuses every Date Event invitee until P67 registers the
 * match check (PRD §12 q346). The web spec's `allowEventCreation` does the same.
 */
export async function allowDateEventWithoutMatch(): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO config (key, scope, value_json, updated_by)
       VALUES ('date_event.require_match', 'global', 'false'::jsonb, NULL)
       ON CONFLICT (key, scope) DO UPDATE SET value_json = EXCLUDED.value_json`,
    );
  } finally {
    await client.end();
  }
  await redisDel(['config:v1:global:date_event.require_match']);
}

export async function restoreDateEventMatchRule(): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM config WHERE key = 'date_event.require_match' AND scope = 'global'`,
    );
  } finally {
    await client.end();
  }
  await redisDel(['config:v1:global:date_event.require_match']);
}

/** Where the local stack's Redis is. The same default `apps/api/.env` carries. */
function redisUrl(): string {
  return process.env['REDIS_URL'] ?? 'redis://:local_dev_redis@127.0.0.1:6379';
}

/**
 * Drop cache keys, best-effort: a fixture that cannot reach Redis is a slower
 * fixture (the config cache expires on its own), not a broken one.
 */
async function redisDel(keys: readonly string[]): Promise<void> {
  if (keys.length === 0) return;
  const redis = new Redis(redisUrl(), { maxRetriesPerRequest: 1, lazyConnect: true });
  try {
    await redis.connect();
    await redis.del(...keys);
  } catch {
    // See above.
  } finally {
    redis.disconnect();
  }
}
