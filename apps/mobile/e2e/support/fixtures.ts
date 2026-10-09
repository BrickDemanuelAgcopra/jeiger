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

import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import Redis from 'ioredis';
import { Client, type ClientConfig } from 'pg';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', 'host.docker.internal']);

export const STACK_REQUIRED =
  'This spec needs the local stack and a reachable API. Start it with:\n' +
  '  pnpm infra:up\n' +
  '  pnpm --filter api db:migrate && pnpm --filter api db:seed\n' +
  '  pnpm --filter api start\n' +
  'and set DATABASE_URL and EXPO_PUBLIC_API_URL (see apps/api/.env.example).';

/**
 * The API's versioned base, built the way the app builds it (`src/lib/env.ts`
 * appends `/api/v1` to `EXPO_PUBLIC_API_URL`). P56 read the variable as the
 * versioned base itself, so with the documented `http://localhost:3001` every
 * fixture call went to an unversioned path and 404'd — found wiring P73's run.
 */
export const apiBase = (): string =>
  `${(process.env['EXPO_PUBLIC_API_URL'] ?? 'http://localhost:3001').replace(/\/+$/u, '')}/api/v1`;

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
  const client = new Client(clientConfig(url));
  await client.connect();
  return client;
}

/**
 * The local Postgres speaks TLS with the certificate `pnpm infra:up` generates,
 * and `apps/api/.env`'s URL asks for `sslmode=verify-full`. `pg` cannot verify
 * a private CA from the URL alone, so the CA is read and the connection
 * verifies the server against it — the web fixtures' `clientConfig`, which
 * this file lacked until P73's first run needed it.
 */
function clientConfig(url: string): ClientConfig {
  const caPath =
    process.env['DATABASE_SSL_CA_PATH'] === undefined
      ? resolvePath(__dirname, '../../../../infra/local/certs/ca.crt')
      : resolvePath(__dirname, '../../../api', process.env['DATABASE_SSL_CA_PATH']);
  let ca: string;
  try {
    ca = readFileSync(caPath, 'utf8');
  } catch {
    return { connectionString: url };
  }
  const withoutMode = new URL(url);
  withoutMode.searchParams.delete('sslmode');
  return { connectionString: withoutMode.toString(), ssl: { ca, rejectUnauthorized: true } };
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
  } finally {
    await client.end();
  }
  // `date_events` and `rps_challenge` ship off (PDD §19 step 1) and a Date
  // Event is gated on the first of them. A Meetup needs neither: its kind has
  // no flag at all (`EVENT_TYPE_RULES`). Through `setFlagState`, which also
  // drops the flag's cache — P75's first run found the UPDATE alone losing to
  // an "off" another suite had cached a minute earlier — and untargeted, so a
  // pilot's city targeting left by the web journey cannot refuse a caller with
  // no edge headers.
  for (const key of ['date_events', 'rps_challenge']) await setFlagState(key, 'enabled');
  await redisDel([`entitlement:v1:${organizer.userId}`]);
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

/* ------------------------------------------------------------------ dating */

/*
 * P73 · the dating journey's fixtures, ported from `apps/web/e2e`'s P72 ones so
 * the phone and the browser run the same journey against the same rules.
 */

/** A dater: an account registered with a display name, so a card is not "Someone". */
export async function freshDater(prefix: string, displayName: string): Promise<Organizer> {
  const email = `${prefix}-${randomBytes(6).toString('hex')}@jeiger.local`;
  const password = 'Local-Password-1';

  await call('/auth/register', { method: 'POST', body: { email, password, displayName } });
  await verifyEmail(email);
  const session = await call<{
    user: { id: string };
    tokens: { accessToken: string };
  }>('/auth/login', { method: 'POST', body: { email, password } });
  return { email, password, accessToken: session.tokens.accessToken, userId: session.user.id };
}

/** Central London — a centroid the candidate search can measure from. */
const LONDON = { latitude: 51.5074, longitude: -0.1278 };

/** A stable uuid per run prefix and kind, so a crashed run is cleaned by the next. */
function datingIdFor(prefix: string, kind: string): string {
  const hash = [...`${prefix}:${kind}`].reduce(
    (sum, char) => (sum * 31 + (char.codePointAt(0) ?? 0)) >>> 0,
    7,
  );
  const hex = hash.toString(16).padStart(8, '0');
  return `${hex}-0000-4000-8000-${hex.repeat(2).slice(0, 12)}`;
}

/**
 * Date Mode on, a London home location **with a centroid**, a birthdate and a
 * gender for each dater, then `people_index` rebuilt with the operator's own
 * `search:reindex people` — what a dater's onboarding writes, without its
 * screens (the web's `seedDaters`, P72).
 */
export async function seedDaters(
  prefix: string,
  daters: readonly { readonly userId: string; readonly gender: string }[],
): Promise<void> {
  const client = await connect();
  try {
    const countryId = datingIdFor(prefix, 'country');
    await client.query(
      `INSERT INTO locations (id, kind, parent_id, name, slug, code)
       VALUES ($1, 'country', NULL, 'United Kingdom', $2, 'GB')
       ON CONFLICT (id) DO NOTHING`,
      [countryId, `${prefix}-united-kingdom`],
    );
    const cityId = datingIdFor(prefix, 'city');
    await client.query(
      `INSERT INTO locations (id, kind, parent_id, name, slug, code, centroid)
       VALUES ($1, 'city', $2, 'London', $3, NULL, ST_SetSRID(ST_MakePoint($4, $5), 4326))
       ON CONFLICT (id) DO NOTHING`,
      [cityId, countryId, `${prefix}-london`, LONDON.longitude, LONDON.latitude],
    );

    const fieldId = async (key: string): Promise<string> => {
      const { rows } = await client.query<{ id: string }>(
        `SELECT id FROM profile_fields WHERE key = $1`,
        [key],
      );
      const id = rows[0]?.id;
      if (id === undefined) throw new Error(`No profile field ${key}; run db:seed.`);
      return id;
    };
    const birthdate = await fieldId('birthdate');
    const gender = await fieldId('gender');

    for (const dater of daters) {
      await client.query(
        `INSERT INTO profiles (user_id, display_name, dating_enabled, home_location_id)
         SELECT id, display_name, true, $2 FROM users WHERE id = $1
         ON CONFLICT (user_id) DO UPDATE
            SET dating_enabled = true,
                home_location_id = $2,
                display_name = COALESCE(profiles.display_name, EXCLUDED.display_name)`,
        [dater.userId, cityId],
      );
      for (const [field, value] of [
        [birthdate, '1995-03-01'],
        [gender, dater.gender],
      ] as const) {
        await client.query(
          `INSERT INTO profile_field_values (user_id, field_id, value_json, visibility)
           VALUES ($1, $2, $3::jsonb, 'public')
           ON CONFLICT (user_id, field_id) DO UPDATE SET value_json = EXCLUDED.value_json`,
          [dater.userId, field, JSON.stringify(value)],
        );
      }
    }
  } finally {
    await client.end();
  }

  await redisDel(daters.map((dater) => `entitlement:v1:${dater.userId}`));
  // The operator's reindex, from the built API (`pnpm --filter api build`).
  execFileSync(process.execPath, ['--env-file-if-exists=.env', REINDEX_SCRIPT, 'people'], {
    cwd: API_DIR,
    stdio: 'pipe',
    timeout: 120_000,
  });
}

const API_DIR = resolvePath(__dirname, '../../../api');
const REINDEX_SCRIPT = 'dist/modules/search/scripts/reindex.js';

async function writeGlobalConfig(key: string, value: unknown): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO config (key, scope, value_json, updated_by)
       VALUES ($1, 'global', $2::jsonb, NULL)
       ON CONFLICT (key, scope) DO UPDATE SET value_json = EXCLUDED.value_json`,
      [key, JSON.stringify(value)],
    );
  } finally {
    await client.end();
  }
  // A plan-scoped key is also cached per plan scope (`config:v1:plan:<id>:...`).
  await redisDelMatching(`config:v1:*${key}`);
}

async function removeGlobalConfig(key: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM config WHERE key = $1 AND scope = 'global'`, [key]);
  } finally {
    await client.end();
  }
  await redisDelMatching(`config:v1:*${key}`);
}

async function setFlagState(key: string, state: 'enabled' | 'disabled'): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `UPDATE feature_flags SET state = $2, targeting_json = '{}'::jsonb WHERE key = $1`,
      [key, state],
    );
  } finally {
    await client.end();
  }
  await redisDel([`flags:v1:${key}`]);
}

/**
 * The rules a fresh database ships without, written as an administrator would
 * (the web's `allowDating`): a daily like quota (no default, q378), the rule
 * "a woman moves first with a man" so the journey has a lock to see, and
 * `suggest_a_date` on. `restoreDatingRules` puts all three back.
 */
export async function allowDating(): Promise<void> {
  await writeGlobalConfig('dating.daily_like_quota', 25);
  await writeGlobalConfig('match.first_move_rules', {
    rules: [{ mover: { genders: ['woman'] }, other: { genders: ['man'] } }],
  });
  await setFlagState('suggest_a_date', 'enabled');
}

export async function restoreDatingRules(): Promise<void> {
  await removeGlobalConfig('dating.daily_like_quota');
  await removeGlobalConfig('match.first_move_rules');
  await setFlagState('suggest_a_date', 'disabled');
}

/** A like, through the route the deck calls. */
export async function likeThroughApi(from: Organizer, targetId: string): Promise<void> {
  await call('/me/dating/swipes', {
    method: 'POST',
    token: from.accessToken,
    body: { targetId, action: 'like' },
  });
}

/**
 * The match chat's conversation, once `MatchCreatedListener` has made the
 * match and attached its conversation — polled, because both happen after the
 * like commits (98 ms locally since q432's fix; the budget covers a reclaim).
 */
export async function matchConversationId(dater: Organizer, timeoutMs = 60_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const page = await call<{ items: { conversationId: string | null }[] }>(
      '/me/dating/matches?limit=30',
      { token: dater.accessToken },
    );
    const found = page.items.find((item) => item.conversationId !== null)?.conversationId;
    if (found != null) return found;
    if (Date.now() > deadline) throw new Error('No match conversation appeared.');
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** A message, through the route the composer calls. */
export async function sendThroughApi(
  from: Organizer,
  conversationId: string,
  body: string,
): Promise<void> {
  await call(`/conversations/${conversationId}/messages`, {
    method: 'POST',
    token: from.accessToken,
    body: { body, clientToken: randomBytes(8).toString('hex') },
  });
}

/** Remove the run's locations; the daters' profiles point away from them first. */
export async function cleanUpDaters(prefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `UPDATE profiles SET home_location_id = NULL
        WHERE home_location_id IN (SELECT id FROM locations WHERE slug LIKE $1)`,
      [`${prefix}%`],
    );
    await client.query(`DELETE FROM locations WHERE slug LIKE $1 AND kind = 'city'`, [
      `${prefix}%`,
    ]);
    await client.query(`DELETE FROM locations WHERE slug LIKE $1`, [`${prefix}%`]);
  } finally {
    await client.end();
  }
}

async function redisDelMatching(pattern: string): Promise<void> {
  const redis = new Redis(redisUrl(), { maxRetriesPerRequest: 1, lazyConnect: true });
  try {
    await redis.connect();
    // `KEYS` on a local database with a few dozen keys and one caller.
    const keys = await redis.keys(pattern);
    if (keys.length > 0) await redis.del(...keys);
  } catch {
    // See `redisDel`.
  } finally {
    redis.disconnect();
  }
}

/**
 * Grant Android runtime permissions to the installed app, the way a person
 * answering the system sheet would (P73). Detox's `launchApp({ permissions })`
 * is iOS-only; on Android a system dialog is another app's activity, which
 * pauses ours and fails every matcher with "No activities in stage RESUMED".
 * Granted between the install and the first real launch.
 */
export function grantAndroidPermissions(deviceId: string, permissions: readonly string[]): void {
  const sdk = process.env['ANDROID_HOME'] ?? process.env['ANDROID_SDK_ROOT'];
  const adb = sdk === undefined ? 'adb' : resolvePath(sdk, 'platform-tools', 'adb');
  for (const permission of permissions) {
    execFileSync(adb, ['-s', deviceId, 'shell', 'pm', 'grant', ANDROID_PACKAGE, permission], {
      stdio: 'pipe',
    });
  }
}

/** `app.config.ts`'s `BUNDLE_ID`. */
const ANDROID_PACKAGE = 'com.jeiger.consumer';

/* ------------------------------------------------------------ P75: the other player */

/**
 * The organizer's side of a match, played from Node while the phone plays the
 * invitee (P75 · PDD §18 E2E "product → Date Event → RPS → **confirmed**").
 *
 * P63's spec stopped at the phone's first commit because nothing played the
 * other seat. This does, the way `apps/game/test/support/player.ts` does and
 * for the reason ADR-067 gives: a move is the player's own **API** call (commit,
 * then reveal), followed by a `{ cycleNo }` **nudge to the room** so it re-reads
 * the truth. Without the nudge the room would not learn of this player's move
 * until the cycle's deadline, and the phone would wait half an hour.
 *
 * Three values are restated rather than imported, because `@jeiger/contracts`
 * is an ES module this Jest (CommonJS through `babel-jest`) cannot require:
 * the room name `rps` and routing parameter `game` (`rps-room.ts`), and the
 * commit — `sha256(pick || nonce)` in hex over 32 random bytes
 * (`rpsCommitHash`, `RPS_NONCE_BYTES`). `apps/game`'s room refuses a join or a
 * commit that disagrees, so a drift fails loudly here.
 */
export type Hand = 'rock' | 'paper' | 'scissors';

export class RoomOpponent {
  private room:
    | { send(type: string, message: unknown): void; leave(consented?: boolean): Promise<unknown> }
    | undefined;
  private sealed: { pick: Hand; nonce: string } | undefined;

  constructor(
    private readonly player: Organizer,
    private readonly gameId: string,
  ) {}

  /** Mint a room token on the API and join the room as this player. */
  async join(): Promise<void> {
    const minted = await call<{ token: string; url: string }>(`/games/${this.gameId}/room-token`, {
      token: this.player.accessToken,
    });
    // Required here, not at the top: only this spec needs the SDK, and a
    // module-level import would make every other suite load it.
    // oxlint-disable-next-line typescript/no-require-imports
    const { Client: RoomClient } = require('@colyseus/sdk') as typeof import('@colyseus/sdk');
    const gameId = this.gameId;
    const client = new RoomClient(minted.url, {
      urlBuilder: (target: URL) => {
        target.searchParams.set('game', gameId);
        return target.toString();
      },
    });
    client.http.authToken = minted.token;
    const room = await client.joinOrCreate('rps', { gameId });
    room.reconnection.enabled = false;
    this.room = room;
  }

  async commit(pick: Hand, cycleNo: number): Promise<void> {
    const nonce = randomBytes(32).toString('hex');
    this.sealed = { pick, nonce };
    const commit = createHash('sha256').update(`${pick}${nonce}`, 'utf8').digest('hex');
    await call(`/games/${this.gameId}/commit`, {
      method: 'POST',
      token: this.player.accessToken,
      body: { commit },
    });
    this.room?.send('commit', { cycleNo });
  }

  async reveal(cycleNo: number): Promise<void> {
    if (this.sealed === undefined) throw new Error('commit before revealing');
    await call(`/games/${this.gameId}/reveal`, {
      method: 'POST',
      token: this.player.accessToken,
      body: { pick: this.sealed.pick, nonce: this.sealed.nonce },
    });
    this.room?.send('reveal', { cycleNo });
  }

  async leave(): Promise<void> {
    await this.room?.leave(true).catch(() => undefined);
  }
}

/** Poll the open cycle until `predicate` holds (both seals in, a new cycle opened…). */
export async function cycleWhere(
  gameId: string,
  predicate: (cycle: NonNullable<Awaited<ReturnType<typeof openCycle>>>) => boolean,
  timeoutMs = 30_000,
): Promise<NonNullable<Awaited<ReturnType<typeof openCycle>>>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const cycle = await openCycle(gameId);
    if (cycle !== null && predicate(cycle)) return cycle;
    if (Date.now() > deadline) throw new Error(`cycle condition not met: ${JSON.stringify(cycle)}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/**
 * `rps.render_mode = '2d'` for a Detox run of the arena (P75).
 *
 * The 3D arena cannot load on the Android emulator (PRD §12 q441: the
 * `@react-three/fiber/native` require yields `undefined`); the arena's error
 * boundary falls back to 2D, but the development LogBox still raises a
 * full-screen "Render Error" over it, which Detox cannot see past. The pick
 * panel is one tree in both modes (P63), so the §7.1 journey is the same
 * journey in 2D — asked the way an administrator would, through the platform's
 * own rule. `restoreRenderMode` removes the row.
 */
export async function preferTwoDimensionalArena(): Promise<void> {
  await writeGlobalConfig('rps.render_mode', '2d');
}

export async function restoreRenderMode(): Promise<void> {
  await removeGlobalConfig('rps.render_mode');
}

/**
 * The masonry home on, untargeted and cache-dropped (P75), for `journey.test.ts`:
 * `masonry_home_v2` ships at `rollout 0` (PDD §19 step 1), so a fresh stack
 * renders the fallback, never the grid the journey likes and saves from.
 */
export async function enableMasonryHome(): Promise<void> {
  await setFlagState('masonry_home_v2', 'enabled');
}

/* ------------------------------------------------------- P84f · the AI surfaces */

/**
 * A flag on or off, untargeted, with its cache dropped.
 *
 * Exported wrappers around `setFlagState`, because P84f is the first spec that
 * needs to turn a flag on that is not part of one of the bundles above.
 */
export async function enableFlag(key: string): Promise<void> {
  await setFlagState(key, 'enabled');
}

export async function disableFlag(key: string): Promise<void> {
  await setFlagState(key, 'disabled');
}

/**
 * One cell on the **consumer default plan**, the way an operator would price a
 * capability — the web's `grantConsumerCapability`, which P84f needs for the
 * same three keys.
 *
 * The Redis drop matters: `EntitlementResolver` caches a resolved matrix per
 * account, and a grant written straight into `entitlements` is otherwise
 * invisible for the cache's lifetime.
 */
export async function grantConsumerCapability(
  featureKey: string,
  value: unknown,
  userId: string,
): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO entitlements (plan_id, feature_key, value_json)
       SELECT id, $1, $2::jsonb FROM plans WHERE audience = 'consumer' AND is_default
       ON CONFLICT (plan_id, feature_key) DO UPDATE SET value_json = EXCLUDED.value_json`,
      [featureKey, JSON.stringify(value)],
    );
  } finally {
    await client.end();
  }
  await redisDel([`entitlement:v1:${userId}`]);
}

/**
 * Take the cell away again.
 *
 * A cell left on the consumer default plan is not inert: the next run's
 * "before the grant this is refused" assertion would meet a granted capability
 * — which is how a failed run poisons the one after it (P84e's lesson).
 */
export async function revokeConsumerCapability(featureKey: string, userId?: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM entitlements
         WHERE feature_key = $1
           AND plan_id IN (SELECT id FROM plans WHERE audience = 'consumer' AND is_default)`,
      [featureKey],
    );
  } finally {
    await client.end();
  }
  if (userId !== undefined) await redisDel([`entitlement:v1:${userId}`]);
}

/**
 * `event.ai_generate` on the consumer default plan.
 *
 * A **quota**, so the cell is `{ "limit": n, "period": "monthly" }` — a bare
 * number is ignored with a log line (P51). The key carries the `consumer`
 * audience since P84e; before that it was sold to organizers alone and no
 * consumer account could ever have reached either route (q598).
 */
export async function allowAiGeneration(userId: string): Promise<void> {
  await grantConsumerCapability('event.ai_generate', { limit: 50, period: 'monthly' }, userId);
}

export async function revokeAiGeneration(userId?: string): Promise<void> {
  await revokeConsumerCapability('event.ai_generate', userId);
}

/** A bio, so the account has a `profiles` row — without one, `/profiles/:id` is a 404. */
export async function writeBio(who: Organizer, bio: string): Promise<void> {
  await call('/me/profile', { method: 'PATCH', token: who.accessToken, body: { bio } });
}

/** A draft event of this kind, made through the route the New screen calls. */
export async function draftEvent(
  organizer: Organizer,
  type: 'meetup' | 'date',
  title: string,
): Promise<string> {
  const created = await call<{ id: string }>('/events', {
    method: 'POST',
    token: organizer.accessToken,
    body: { type, title },
  });
  return created.id;
}

/**
 * The trash-talk bot's line on one resolved cycle (P84c), planted the way the
 * job writes it — minus the model, because this repository has no vendor
 * credential.
 *
 * `rps_cycles_banter_resolved_check` refuses a line on a cycle that has not
 * resolved and `rps_cycles_banter_shape_check` refuses one without its
 * instant, so both columns are written. The row count comes back so a spec can
 * fail loudly rather than assert the absence of something it never planted.
 */
export async function plantBanter(gameId: string, cycleNo: number, line: string): Promise<number> {
  const client = await connect();
  try {
    const { rowCount } = await client.query(
      `UPDATE rps_cycles SET banter = $3, banter_at = now()
        WHERE game_id = $1 AND cycle_no = $2 AND resolved_at IS NOT NULL`,
      [gameId, cycleNo, line],
    );
    return rowCount ?? 0;
  } finally {
    await client.end();
  }
}

/* -------------------------------------------------------------------------
 * Instant Match at an event (`EVT-10`, P87c's API, P87f's screens)
 * ---------------------------------------------------------------------- */

/**
 * The rules Instant Match needs that a fresh database ships without.
 *
 * `instant_match` ships **off** (§29 sells no tier of it, so there is no
 * feature key and the flag is the whole switch, q543), and `event.create.*`
 * for a kind that takes RSVPs is not on the default consumer plan. The window
 * itself is left alone: `DEFAULT_INSTANT_MATCH_RULES` is a **working** default,
 * and the spec makes an event whose start falls inside it rather than widening
 * a rule to fit the test.
 */
export async function allowInstantMatch(organizer: Organizer): Promise<void> {
  const client = await connect();
  try {
    for (const [featureKey, value] of [
      ['event.create.standard', true],
      ['events.per_month', { limit: null, period: 'monthly' }],
      ['attendees.max', { limit: 100 }],
    ] as const) {
      await client.query(
        `INSERT INTO entitlements (plan_id, feature_key, value_json)
         SELECT id, $1, $2::jsonb FROM plans WHERE audience = 'consumer' AND is_default
         ON CONFLICT (plan_id, feature_key) DO UPDATE SET value_json = EXCLUDED.value_json`,
        [featureKey, JSON.stringify(value)],
      );
    }
  } finally {
    await client.end();
  }
  await setFlagState('instant_match', 'enabled');
  await redisDel([`entitlement:v1:${organizer.userId}`]);
}

export async function restoreInstantMatch(): Promise<void> {
  await setFlagState('instant_match', 'disabled');
}

/**
 * A published `standard` event, starting soon enough that the Instant Match
 * window is already open.
 *
 * `standard` rather than a Meetup, because `RSVP_EVENT_TYPES` is
 * `CREATABLE_EVENT_TYPES` minus `date` and `meetup` — a Date Event is two
 * people who are already a couple and a Meetup is an invited list negotiating
 * a bill, and neither is the room of strangers this feature is for.
 */
export async function publishedRsvpEvent(organizer: Organizer, title: string): Promise<string> {
  const token = organizer.accessToken;
  const event = await call<{ id: string }>('/events', {
    method: 'POST',
    token,
    body: { type: 'standard', title },
  });
  await call(`/events/${event.id}`, {
    method: 'PATCH',
    token,
    body: {
      // Ten minutes out: `opensBeforeMinutes` is 60, so the window is open now
      // and stays open for a day after the event ends.
      startsAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      durationMin: 120,
      timezone: 'Europe/London',
    },
  });
  await call(`/events/${event.id}/publish`, { method: 'POST', token, body: {} });

  /*
   * **An event does not take RSVPs until its organizer opens them.**
   * `RsvpService.openSettings` refuses `rsvp_not_open` while `rsvp_settings`
   * has no row, and publishing does not write one — so a freshly published
   * event answers 409 to the first person who says they are going, and the
   * phone's event screen draws no RSVP card at all (`settings === null`).
   * P86c found that `PUT …/rsvp-settings` had no caller; this is the same
   * route from the other side, and the first Detox run of this spec failed
   * exactly here.
   *
   * `capacity` and `maxGuests` are both required by the DTO, and the route
   * carries `@Requires('attendees.max')`, which `allowInstantMatch` grants.
   */
  await call(`/events/${event.id}/rsvp-settings`, {
    method: 'PUT',
    token,
    body: { capacity: 50, maxGuests: 0 },
  });
  return event.id;
}

/** "I am going", through the route the event screen calls. */
export async function rsvpThroughApi(who: Organizer, eventId: string): Promise<void> {
  await call(`/events/${eventId}/rsvp`, {
    method: 'PUT',
    token: who.accessToken,
    body: { response: 'going', guests: 0, answers: [] },
  });
}

/**
 * The other attendee's dating code, minted the way their phone would.
 *
 * This is the half a Detox run cannot do: an emulator's camera cannot be shown
 * a QR, so the code is fetched here and typed into the scanner's own field —
 * which is a control the screen draws for people with a cracked lens anyway.
 */
export async function datingCodeThroughApi(who: Organizer, eventId: string): Promise<string> {
  const minted = await call<{ code: string }>(`/events/${eventId}/dating-code`, {
    method: 'POST',
    token: who.accessToken,
    body: {},
  });
  return minted.code;
}

/** Every `matches` row this account is in, with where it came from. */
export async function matchOrigins(
  userId: string,
): Promise<readonly { origin: string; originEventId: string | null }[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ origin: string; origin_event_id: string | null }>(
      `SELECT origin, origin_event_id FROM matches WHERE user_a = $1 OR user_b = $1`,
      [userId],
    );
    return rows.map((row) => ({ origin: row.origin, originEventId: row.origin_event_id }));
  } finally {
    await client.end();
  }
}

/** Whether this account has written any swipe at all — a scan must write none. */
export async function swipeCount(userId: string): Promise<number> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM dating_swipes WHERE actor_id = $1`,
      [userId],
    );
    return Number(rows[0]?.count ?? '0');
  } finally {
    await client.end();
  }
}

/* ------------------------------------------ P88g · broadcasts and Talk on the phone */

/**
 * Talk on and its limits written, the web spec's arrangement (P88e):
 * `talk_forum` ships off, and a narrow `forum.limits` makes the configured
 * lengths — not the wire ceilings — what the composer is bounded by.
 * `restoreTalk` puts both back.
 */
export async function allowTalk(limits: Record<string, number>): Promise<void> {
  await setFlagState('talk_forum', 'enabled');
  await writeGlobalConfig('forum.limits', limits);
}

export async function restoreTalk(): Promise<void> {
  await setFlagState('talk_forum', 'disabled');
  await removeGlobalConfig('forum.limits');
}

/** A supported city's id by name — the seeded staging cities (`Toronto`). */
export async function supportedCityId(name: string): Promise<string | null> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string }>(
      `SELECT id FROM locations WHERE kind = 'city' AND supported AND name = $1 LIMIT 1`,
      [name],
    );
    return found.rows[0]?.id ?? null;
  } finally {
    await client.end();
  }
}

/** An active category's id by name (`Coffee Shops`, `db:seed:staging`). */
export async function activeCategoryId(name: string): Promise<string | null> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string }>(
      `SELECT id FROM categories WHERE status = 'active' AND name = $1 ORDER BY kind LIMIT 1`,
      [name],
    );
    return found.rows[0]?.id ?? null;
  } finally {
    await client.end();
  }
}

/** A thread, through the route the composer calls. */
export async function threadThroughApi(
  who: Organizer,
  input: { cityId: string; categoryId: string; title: string; body: string },
): Promise<string> {
  const thread = await call<{ id: string }>('/forum/threads', {
    method: 'POST',
    token: who.accessToken,
    body: input,
  });
  return thread.id;
}

/** A reply, through the route the thread screen calls. */
export async function replyThroughApi(
  who: Organizer,
  threadId: string,
  body: string,
): Promise<string> {
  const reply = await call<{ id: string }>(`/forum/threads/${threadId}/replies`, {
    method: 'POST',
    token: who.accessToken,
    body: { body },
  });
  return reply.id;
}

/** One Talk thread as the table holds it, with its replies in order. */
export async function forumThreadRow(threadId: string): Promise<{
  readonly title: string | null;
  readonly status: string;
  readonly replies: readonly {
    readonly id: string;
    readonly body: string | null;
    readonly status: string;
    readonly authorId: string;
  }[];
} | null> {
  const client = await connect();
  try {
    const thread = await client.query<{ title: string | null; status: string }>(
      `SELECT title, status FROM forum_threads WHERE id = $1`,
      [threadId],
    );
    const row = thread.rows[0];
    if (row === undefined) return null;
    const replies = await client.query<{
      id: string;
      body: string | null;
      status: string;
      author_id: string;
    }>(
      `SELECT id, body, status, author_id FROM forum_replies
        WHERE thread_id = $1 ORDER BY created_at, id`,
      [threadId],
    );
    return {
      title: row.title,
      status: row.status,
      replies: replies.rows.map((reply) => ({
        id: reply.id,
        body: reply.body,
        status: reply.status,
        authorId: reply.author_id,
      })),
    };
  } finally {
    await client.end();
  }
}

/** The newest thread this account started, if any. */
export async function latestThreadBy(
  authorId: string,
): Promise<{ id: string; title: string | null; cityId: string; categoryId: string } | null> {
  const client = await connect();
  try {
    const found = await client.query<{
      id: string;
      title: string | null;
      city_id: string;
      category_id: string;
    }>(
      `SELECT id, title, location_id AS city_id, category_id FROM forum_threads
        WHERE author_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [authorId],
    );
    const row = found.rows[0];
    return row === undefined
      ? null
      : { id: row.id, title: row.title, cityId: row.city_id, categoryId: row.category_id };
  } finally {
    await client.end();
  }
}

/** How many Trust & Safety reports name this Talk post (`talk_post`). */
export async function talkReportCount(postId: string): Promise<number> {
  const client = await connect();
  try {
    const found = await client.query<{ n: string }>(
      `SELECT count(*) AS n FROM reports WHERE entity_type = 'talk_post' AND entity_id = $1`,
      [postId],
    );
    return Number(found.rows[0]?.n ?? 0);
  } finally {
    await client.end();
  }
}

/**
 * Remove every Talk thread (replies cascade) by these accounts and the cases
 * about them — the web's `cleanUpForum`. Before the accounts go: `author_id`
 * has no foreign key.
 */
export async function cleanUpForum(authorIds: readonly string[]): Promise<void> {
  if (authorIds.length === 0) return;
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM cases
        WHERE entity_type = 'talk_post'
          AND entity_id IN (
            SELECT id FROM forum_threads WHERE author_id = ANY($1::uuid[])
            UNION
            SELECT r.id FROM forum_replies r
              JOIN forum_threads t ON t.id = r.thread_id
             WHERE t.author_id = ANY($1::uuid[]) OR r.author_id = ANY($1::uuid[]))`,
      [[...authorIds]],
    );
    await client.query(`DELETE FROM forum_replies WHERE author_id = ANY($1::uuid[])`, [
      [...authorIds],
    ]);
    await client.query(`DELETE FROM forum_threads WHERE author_id = ANY($1::uuid[])`, [
      [...authorIds],
    ]);
  } finally {
    await client.end();
  }
}

/** `organizer_broadcasts` ships off; the phone only receives, so this is the sender's switch. */
export async function allowBroadcasts(): Promise<void> {
  await setFlagState('organizer_broadcasts', 'enabled');
}

export async function restoreBroadcasts(): Promise<void> {
  await setFlagState('organizer_broadcasts', 'disabled');
}

/** A broadcast from an event's organizer to its Going list, through the web composer's route. */
export async function broadcastThroughApi(
  organizer: Organizer,
  eventId: string,
  message: { title: string; body: string },
): Promise<string> {
  const sent = await call<{ id: string }>('/broadcasts', {
    method: 'POST',
    token: organizer.accessToken,
    idempotencyKey: `p88g-${randomBytes(8).toString('hex')}`,
    body: {
      subjectType: 'event',
      subjectId: eventId,
      audience: { kind: 'going' },
      title: message.title,
      body: message.body,
    },
  });
  return sent.id;
}

/**
 * Wait for the fan-out to address `userId`. It runs in `api-worker`, a page at
 * a time, so the recipient row appears a moment after the send — and without
 * the worker it never does, and the deep link is a stranger's 404.
 */
export async function awaitBroadcastRecipient(
  broadcastId: string,
  userId: string,
  timeoutMs = 60_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const client = await connect();
    let found = false;
    try {
      const rows = await client.query(
        `SELECT 1 FROM organizer_broadcast_recipients WHERE broadcast_id = $1 AND user_id = $2`,
        [broadcastId, userId],
      );
      found = rows.rowCount === 1;
    } finally {
      await client.end();
    }
    if (found) return;
    if (Date.now() > deadline) {
      throw new Error(
        'The broadcast never reached its recipient — is api-worker running (node dist/worker.js)?',
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

/** When the recipient first read it — what the campaign's `opened` counts. */
export async function broadcastOpenedAt(broadcastId: string, userId: string): Promise<Date | null> {
  const client = await connect();
  try {
    const found = await client.query<{ opened_at: Date | null }>(
      `SELECT opened_at FROM organizer_broadcast_recipients
        WHERE broadcast_id = $1 AND user_id = $2`,
      [broadcastId, userId],
    );
    return found.rows[0]?.opened_at ?? null;
  } finally {
    await client.end();
  }
}

/** Remove a run's broadcasts; the recipients cascade. There is no FK to the subject. */
export async function cleanUpBroadcasts(subjectIds: readonly string[]): Promise<void> {
  if (subjectIds.length === 0) return;
  const client = await connect();
  try {
    await client.query(`DELETE FROM organizer_broadcasts WHERE subject_id = ANY($1::uuid[])`, [
      [...subjectIds],
    ]);
  } finally {
    await client.end();
  }
}

/* -------------------------------------------------------- P89 analytics */

/**
 * A published listing with a phone number and a website, so the phone draws
 * its Call and Website actions (P89 · TASK-089b). No location, hours or
 * category: the screen under test reads the listing and nothing else needs them.
 */
export async function seedBusiness(prefix: string): Promise<{ id: string; slug: string }> {
  const slug = `${prefix}-${Date.now().toString(36)}`;
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO businesses (slug, name, status, timezone, phone_e164, website)
       VALUES ($1, $2, 'published', 'Europe/London', '+442079460000', 'https://example.test')
       RETURNING id`,
      [slug, `${prefix} Corner Cafe`],
    );
    return { id: rows[0]?.id ?? '', slug };
  } finally {
    await client.end();
  }
}

export async function cleanUpBusinesses(prefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM businesses WHERE slug LIKE $1`, [`${prefix}%`]);
  } finally {
    await client.end();
  }
}

/**
 * The `analytics_events` rows for one subject since `since`, read with `cqlsh`
 * inside the local store's container — a beacon's only observable effect is
 * the row, and the suite needs no Cassandra driver of its own.
 * `CASSANDRA_USERNAME`/`CASSANDRA_PASSWORD` come from `apps/api/.env`.
 */
export function recordedEvents(
  eventType: string,
  entityId: string,
  since: Date,
): { entityId: string; properties: Record<string, string> }[] {
  const found: { entityId: string; properties: Record<string, string> }[] = [];
  for (let at = since.getTime() - 3_600_000; at <= Date.now() + 3_600_000; at += 3_600_000) {
    const hour = new Date(at);
    const output = execFileSync(
      'docker',
      [
        'exec',
        process.env['CASSANDRA_CONTAINER'] ?? 'jeiger-local-cassandra',
        'cqlsh',
        '-u',
        process.env['CASSANDRA_USERNAME'] ?? '',
        '-p',
        process.env['CASSANDRA_PASSWORD'] ?? '',
        '-e',
        `SELECT entity_id, properties FROM jeiger_analytics.analytics_events ` +
          `WHERE day = '${hour.toISOString().slice(0, 10)}' AND hour = ${hour.getUTCHours()} ` +
          `AND event_type = '${eventType}'`,
      ],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 30_000 },
    );
    for (const line of output.split(/\r?\n/u)) {
      const [id, map] = line.split('|').map((cell) => cell.trim());
      if (id !== entityId || map === undefined) continue;
      const properties: Record<string, string> = {};
      for (const [, key, value] of map.matchAll(/'([^']*)':\s*'([^']*)'/gu)) {
        if (key !== undefined && value !== undefined) properties[key] = value;
      }
      found.push({ entityId: id, properties });
    }
  }
  return found;
}

/* ------------------------------------------------ P90e marketing consent */

/**
 * The account's stored marketing preference (P90e · TASK-090e), or `null`
 * when it never saved one — the shipped default, consent off.
 */
export async function marketingPreference(userId: string): Promise<{
  readonly marketingOptIn: boolean;
  readonly sms: boolean;
} | null> {
  const client = await connect();
  try {
    const found = await client.query<{ marketing_opt_in: boolean; sms: boolean }>(
      `SELECT marketing_opt_in, sms FROM notification_preferences
        WHERE user_id = $1 AND category = 'marketing'`,
      [userId],
    );
    const row = found.rows[0];
    return row === undefined ? null : { marketingOptIn: row.marketing_opt_in, sms: row.sms };
  } finally {
    await client.end();
  }
}

/** Another family's stored consent column, which decides nothing (q742) and must not move. */
export async function familyOptIn(userId: string, category: string): Promise<boolean | null> {
  const client = await connect();
  try {
    const found = await client.query<{ marketing_opt_in: boolean }>(
      `SELECT marketing_opt_in FROM notification_preferences WHERE user_id = $1 AND category = $2`,
      [userId, category],
    );
    return found.rows[0]?.marketing_opt_in ?? null;
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------------------- gifts */

export interface SharedWishlist {
  readonly collectionId: string;
  readonly itemId: string;
  readonly shareSlug: string;
  readonly productId: string;
  readonly productName: string;
  readonly businessId: string;
  readonly businessName: string;
}

/**
 * The owner's Wishlist holding one real product, with a share link minted
 * (P94d · `COL-2`). Every step is the route the owner's taps would call; the
 * product is the first active one on a published listing, which the seed
 * provides.
 */
export async function sharedWishlist(owner: Organizer): Promise<SharedWishlist> {
  const client = await connect();
  let product: { id: string; name: string; business_id: string; business_name: string };
  try {
    const found = await client.query<typeof product>(
      `SELECT p.id, p.name, b.id AS business_id, b.name AS business_name
         FROM products p JOIN businesses b ON b.id = p.business_id
        WHERE p.status = 'active' AND b.status = 'published'
        ORDER BY p.id LIMIT 1`,
    );
    const row = found.rows[0];
    if (row === undefined)
      throw new Error('No active product on a published listing: run db:seed.');
    product = row;
  } finally {
    await client.end();
  }

  const lists = await call<{ items: { id: string; kind: string }[] }>('/collections', {
    token: owner.accessToken,
  });
  const wishlist = lists.items.find((list) => list.kind === 'wishlist');
  if (wishlist === undefined) throw new Error('The account has no Wishlist.');
  const item = await call<{ id: string }>(`/collections/${wishlist.id}/items`, {
    method: 'POST',
    token: owner.accessToken,
    body: { entityType: 'product', entityId: product.id },
  });
  const shared = await call<{ shareSlug: string | null }>(`/collections/${wishlist.id}/share`, {
    method: 'POST',
    token: owner.accessToken,
  });
  if (shared.shareSlug === null) throw new Error('Sharing the Wishlist minted no slug.');
  return {
    collectionId: wishlist.id,
    itemId: item.id,
    shareSlug: shared.shareSlug,
    productId: product.id,
    productName: product.name,
    businessId: product.business_id,
    businessName: product.business_name,
  };
}

/**
 * An **active** gift, as a paid checkout leaves it (P76; the web suite's
 * `plantGift` with a sender and, optionally, the Wishlist it was bought from).
 * The purchase itself is the API's integration subject — there are no Stripe
 * test keys here (q476) — so the charge row is planted beside it. Left behind
 * after the run: a gift's transition log is append-only.
 */
export async function plantGift(options: {
  readonly senderId: string;
  readonly recipientUserId: string;
  readonly wishlist: SharedWishlist;
  readonly fromWishlist: boolean;
}): Promise<string> {
  const hash = createHash('sha256').update(randomBytes(16)).digest('hex');
  const { wishlist } = options;
  const client = await connect();
  try {
    const { rows: charge } = await client.query<{ id: string }>(
      `INSERT INTO transactions (type, payer_id, payee_id, amount, fee_amount, currency, stream,
                                 surface, provider, provider_ref, status)
       VALUES ('gift', $1, $2, 2650, 150, 'GBP', 'gift_fee', 'home_masonry', 'stripe', $3,
               'succeeded')
       RETURNING id`,
      [options.senderId, wishlist.businessId, `pi_e2e_${hash.slice(0, 16)}`],
    );
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO gifts (product_id, business_id, product_name, business_name, sender_id,
                          recipient_kind, recipient_user_id, collection_id, collection_item_id,
                          currency, region, price_amount, gift_fee_amount, commission_amount,
                          status, redeem_code_hash, code_issued_at, expires_at, transaction_id,
                          activated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'GBP', 'GB', 2500, 150, 250, 'active', $10,
               now(), now() + interval '30 days', $11, now())
       RETURNING id`,
      [
        wishlist.productId,
        wishlist.businessId,
        wishlist.productName,
        wishlist.businessName,
        options.senderId,
        options.fromWishlist ? 'wishlist' : 'user',
        options.recipientUserId,
        options.fromWishlist ? wishlist.collectionId : null,
        options.fromWishlist ? wishlist.itemId : null,
        hash,
        charge[0]?.id,
      ],
    );
    return rows[0]?.id ?? '';
  } finally {
    await client.end();
  }
}

/** A gift's stored status — what a cancel on the phone must have written. */
export async function giftStatus(giftId: string): Promise<string | null> {
  const client = await connect();
  try {
    const found = await client.query<{ status: string }>(`SELECT status FROM gifts WHERE id = $1`, [
      giftId,
    ]);
    return found.rows[0]?.status ?? null;
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------------ restaurants */

/*
 * P94e · a restaurant that takes bookings and runs a waitlist, for the phone's
 * Reserve and Join Waitlist journey. The web's P81b spec builds the same thing
 * through the console's forms; here the owner's **API routes** do the part a
 * console would (areas, shifts, settings), so the same validation and `can()`
 * run, and SQL does only what no route can: the three things a fresh database
 * gives nobody (PRD §12 q543 — nothing promotes an account to the `business`
 * audience; `entitlements` ships empty; every flag ships off), the claim the
 * web spec approves through a staff console, and the `reservations`/`waitlist`
 * taxonomy attributes the listing's buttons are keyed on (q542; `TAX-3` seeds
 * none).
 */

export interface OpenRestaurant {
  readonly owner: Organizer;
  readonly businessId: string;
  readonly slug: string;
  readonly name: string;
  /** What `closeRestaurant` puts back. */
  readonly previousFlag: string;
  readonly createdAttributeIds: readonly string[];
}

const ALL_WEEK = Object.fromEntries(
  ['0', '1', '2', '3', '4', '5', '6'].map((day) => [day, [{ opens: '00:00', closes: '24:00' }]]),
);

export async function openRestaurant(prefix: string): Promise<OpenRestaurant> {
  const owner = await freshOrganizer(`${prefix}-owner`);
  const unique = `${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
  const slug = `${prefix}-hall-${unique}`;
  const name = `${prefix} Old Hall ${unique}`;

  const client = await connect();
  let businessId = '';
  let previousFlag = 'disabled';
  const createdAttributeIds: string[] = [];
  try {
    const category = await client.query<{ id: string }>(
      `INSERT INTO categories (kind, parent_id, name, slug, status)
       VALUES ('business', NULL, $1, $1, 'active') RETURNING id`,
      [`${prefix}-restaurants-${unique}`],
    );
    const listing = await client.query<{ id: string }>(
      `INSERT INTO businesses (name, slug, status, address_json, geom, timezone, owner_user_id)
       VALUES ($1, $2, 'published',
               '{"line1":"1 High Street","locality":"London","country":"GB"}'::jsonb,
               ST_SetSRID(ST_MakePoint(-0.0785, 51.5265), 4326),
               'Europe/London', $3)
       RETURNING id`,
      [name, slug, owner.userId],
    );
    businessId = listing.rows[0]?.id ?? '';
    await client.query(
      `INSERT INTO business_categories (business_id, category_id, is_primary) VALUES ($1, $2, true)`,
      [businessId, category.rows[0]?.id],
    );
    // What an approved claim writes: the owner role at this business.
    await client.query(
      `INSERT INTO user_roles (user_id, role_id, scope_id)
       SELECT $1, id, $2 FROM roles WHERE key = 'business.owner'`,
      [owner.userId, businessId],
    );
    await client.query(`UPDATE users SET user_type = 'business' WHERE id = $1`, [owner.userId]);
    await client.query(
      `INSERT INTO entitlements (plan_id, feature_key, value_json)
       SELECT id, 'reservations', 'true'::jsonb FROM plans WHERE audience = 'business' AND is_default
       ON CONFLICT (plan_id, feature_key) DO UPDATE SET value_json = EXCLUDED.value_json`,
    );
    const flag = await client.query<{ state: string }>(
      `SELECT state FROM feature_flags WHERE key = 'restaurant'`,
    );
    previousFlag = flag.rows[0]?.state ?? 'disabled';

    // The two attributes the listing's buttons are keyed on — created only if
    // absent, and removed afterwards only if this run created them.
    const group = await client.query<{ id: string }>(
      `SELECT id FROM attribute_groups ORDER BY position LIMIT 1`,
    );
    for (const key of ['reservations', 'waitlist']) {
      // oxlint-disable-next-line no-await-in-loop -- two rows, in order.
      const found = await client.query<{ id: string }>(`SELECT id FROM attributes WHERE key = $1`, [
        key,
      ]);
      let attributeId = found.rows[0]?.id;
      if (attributeId === undefined) {
        // oxlint-disable-next-line no-await-in-loop -- see above.
        const created = await client.query<{ id: string }>(
          `INSERT INTO attributes (group_id, key, label, type) VALUES ($1, $2, $3, 'boolean')
           RETURNING id`,
          [group.rows[0]?.id, key, key === 'reservations' ? 'Takes reservations' : 'Waitlist'],
        );
        attributeId = created.rows[0]?.id ?? '';
        createdAttributeIds.push(attributeId);
      }
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await client.query(
        `INSERT INTO business_attribute_values (business_id, attribute_id, value_json)
         VALUES ($1, $2, 'true'::jsonb)`,
        [businessId, attributeId],
      );
    }
  } finally {
    await client.end();
  }
  await setFlagState('restaurant', 'enabled');
  await redisDel([`rbac:v1:${owner.userId}`, `entitlement:v1:${owner.userId}`]);

  // A new token, so the principal carries the promoted audience.
  const session = await call<{ tokens: { accessToken: string } }>('/auth/login', {
    method: 'POST',
    body: { email: owner.email, password: owner.password },
  });
  const promoted: Organizer = { ...owner, accessToken: session.tokens.accessToken };
  const base = `/businesses/${businessId}/reservations`;
  // The area first: a restaurant with no seating area cannot be "accepting" (P81a).
  await call(`${base}/areas`, {
    method: 'PUT',
    token: promoted.accessToken,
    body: { areas: [{ name: 'Dining room', covers: 40 }] },
  });
  // 00:00–24:00 every day, so the hour the suite runs in is always inside it.
  await call(`${base}/shifts`, {
    method: 'PUT',
    token: promoted.accessToken,
    body: { shifts: [{ name: 'All day', windows: ALL_WEEK }] },
  });
  await call(`${base}/settings`, {
    method: 'PUT',
    token: promoted.accessToken,
    body: {
      accepting: true,
      waitlistOpen: true,
      minParty: 1,
      maxParty: 8,
      durations: [
        { maxParty: 2, minutes: 90 },
        { maxParty: 8, minutes: 120 },
      ],
      policy: {
        freeCancelMinutes: 60,
        lateCancelFeeMinorPerPerson: 0,
        noShowFeeMinorPerPerson: 0,
        cardRequired: 'never',
      },
    },
  });

  return { owner: promoted, businessId, slug, name, previousFlag, createdAttributeIds };
}

/** The host tells the party its table is ready — the console's Notify. */
export async function notifyParty(restaurant: OpenRestaurant, partyId: string): Promise<void> {
  await call(`/businesses/${restaurant.businessId}/waitlist/${partyId}/action`, {
    method: 'POST',
    token: restaurant.owner.accessToken,
    body: { action: 'notify' },
  });
}

/** One guest's latest booking at a restaurant, as stored. */
export async function reservationRow(
  businessId: string,
  guestId: string,
): Promise<{ id: string; status: string; partySize: number; source: string } | null> {
  const client = await connect();
  try {
    const found = await client.query<{
      id: string;
      status: string;
      party_size: number;
      source: string;
    }>(
      `SELECT id, status, party_size, source FROM reservations
        WHERE business_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 1`,
      [businessId, guestId],
    );
    const row = found.rows[0];
    return row === undefined
      ? null
      : { id: row.id, status: row.status, partySize: row.party_size, source: row.source };
  } finally {
    await client.end();
  }
}

/** One guest's latest place in a restaurant's line, as stored. */
export async function waitlistRow(
  businessId: string,
  guestId: string,
): Promise<{ id: string; status: string; source: string } | null> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string; status: string; source: string }>(
      `SELECT id, status, source FROM waitlist_parties
        WHERE business_id = $1 AND user_id = $2 ORDER BY joined_at DESC LIMIT 1`,
      [businessId, guestId],
    );
    return found.rows[0] ?? null;
  } finally {
    await client.end();
  }
}

/** Put back what `openRestaurant` changed outside its own rows. */
export async function closeRestaurant(restaurant: OpenRestaurant): Promise<void> {
  const client = await connect();
  try {
    // Bookings and places in line name the listing without a cascading key.
    await client.query(`DELETE FROM reservations WHERE business_id = $1`, [restaurant.businessId]);
    await client.query(`DELETE FROM waitlist_parties WHERE business_id = $1`, [
      restaurant.businessId,
    ]);
    const categories = await client.query<{ category_id: string }>(
      `SELECT category_id FROM business_categories WHERE business_id = $1`,
      [restaurant.businessId],
    );
    await client.query(`DELETE FROM businesses WHERE id = $1`, [restaurant.businessId]);
    await client.query(`DELETE FROM categories WHERE id = ANY($1::uuid[])`, [
      categories.rows.map((row) => row.category_id),
    ]);
    if (restaurant.createdAttributeIds.length > 0) {
      await client.query(`DELETE FROM attributes WHERE id = ANY($1::uuid[])`, [
        restaurant.createdAttributeIds,
      ]);
    }
    await client.query(
      `DELETE FROM entitlements WHERE feature_key = 'reservations'
         AND plan_id IN (SELECT id FROM plans WHERE audience = 'business' AND is_default)`,
    );
  } finally {
    await client.end();
  }
  await setFlagState('restaurant', restaurant.previousFlag === 'enabled' ? 'enabled' : 'disabled');
}

/*
 * ---------------------------------------------------------------------------
 * TASK-094f · Request a Quote and appointments on the phone
 * ---------------------------------------------------------------------------
 */

/**
 * A business that takes quote requests and appointments, set up the way the
 * web's `allowServices` does it (TASK-094c): SQL only for what a fresh
 * database gives nobody — the owner's `business` audience (PRD §12 q543) and
 * role, the `raq` cell on the business default plan (the matrix ships empty),
 * the `services` flag (ships off), the listing's own switches (taking leads, a
 * JEIGER calendar), a questionnaire on its category, and the `raq` and
 * `appointments` taxonomy attributes the listing's buttons are keyed on (q530,
 * q846; `TAX-3` seeds none). The quote itself goes through the owner's own
 * route, so its validation and `can('raq')` run.
 */
export interface ServiceBusiness {
  readonly owner: Organizer;
  readonly businessId: string;
  readonly slug: string;
  readonly name: string;
  readonly categoryId: string;
  readonly cityName: string;
  /** What `closeServiceBusiness` puts back. */
  readonly previousFlag: { readonly state: string; readonly targeting: unknown };
  readonly previousCell: unknown;
  readonly createdAttributeIds: readonly string[];
}

/** The stable city the form files the job in — left in place, as the web's is (P94c). */
const SERVICE_COUNTRY_ID = '9f0f94f0-0000-4000-8000-000000000001';
const SERVICE_CITY_ID = '9f0f94f0-0000-4000-8000-000000000002';
const SERVICE_CITY_NAME = 'p94f Quayside';

export async function openServiceBusiness(
  prefix: string,
  questions: readonly unknown[],
): Promise<ServiceBusiness> {
  const owner = await freshOrganizer(`${prefix}-owner`);
  const unique = `${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
  const slug = `${prefix}-decor-${unique}`;
  const name = `${prefix} Decorators ${unique}`;

  const client = await connect();
  let businessId = '';
  let categoryId = '';
  let previousFlag: ServiceBusiness['previousFlag'] = { state: 'disabled', targeting: {} };
  let previousCell: unknown;
  const createdAttributeIds: string[] = [];
  try {
    await client.query(
      `INSERT INTO locations (id, kind, parent_id, name, slug)
       VALUES ($1, 'country', NULL, 'p94f Quayland', 'p94f-service-country')
       ON CONFLICT (id) DO NOTHING`,
      [SERVICE_COUNTRY_ID],
    );
    await client.query(
      `INSERT INTO locations (id, kind, parent_id, name, slug, centroid, currency, timezone,
                              supported)
       VALUES ($1, 'city', $2, $3, 'p94f-service-city',
               ST_SetSRID(ST_MakePoint(-1.08, 53.96), 4326), 'GBP', 'Europe/London', true)
       ON CONFLICT (id) DO NOTHING`,
      [SERVICE_CITY_ID, SERVICE_COUNTRY_ID, SERVICE_CITY_NAME],
    );

    const category = await client.query<{ id: string }>(
      `INSERT INTO categories (kind, parent_id, name, slug, status)
       VALUES ('business', NULL, $1, $1, 'active') RETURNING id`,
      [`${prefix}-decorating-${unique}`],
    );
    categoryId = category.rows[0]?.id ?? '';
    const listing = await client.query<{ id: string }>(
      `INSERT INTO businesses (name, slug, status, address_json, geom, timezone, owner_user_id)
       VALUES ($1, $2, 'published',
               '{"line1":"1 High Street","locality":"York","country":"GB"}'::jsonb,
               ST_SetSRID(ST_MakePoint(-1.08, 53.96), 4326),
               'Europe/London', $3)
       RETURNING id`,
      [name, slug, owner.userId],
    );
    businessId = listing.rows[0]?.id ?? '';
    await client.query(
      `INSERT INTO business_categories (business_id, category_id, is_primary) VALUES ($1, $2, true)`,
      [businessId, categoryId],
    );
    await client.query(
      `INSERT INTO user_roles (user_id, role_id, scope_id)
       SELECT $1, id, $2 FROM roles WHERE key = 'business.owner'`,
      [owner.userId, businessId],
    );
    await client.query(`UPDATE users SET user_type = 'business' WHERE id = $1`, [owner.userId]);

    const cell = await client.query<{ value_json: unknown }>(
      `SELECT e.value_json FROM entitlements e JOIN plans p ON p.id = e.plan_id
        WHERE p.audience = 'business' AND p.is_default AND e.feature_key = 'raq'`,
    );
    previousCell = cell.rows[0]?.value_json;
    await client.query(
      `INSERT INTO entitlements (plan_id, feature_key, value_json)
       SELECT id, 'raq', 'true'::jsonb FROM plans WHERE audience = 'business' AND is_default
       ON CONFLICT (plan_id, feature_key) DO UPDATE SET value_json = EXCLUDED.value_json`,
    );

    // Open every hour of every day, so the suite always finds a slot past the notice.
    const windows = Object.fromEntries(
      ['0', '1', '2', '3', '4', '5', '6'].map((day) => [
        day,
        [{ opens: '00:00', closes: '24:00' }],
      ]),
    );
    await client.query(
      `INSERT INTO service_settings (business_id, accepting_leads, nearby_jobs, appointment_mode,
                                     slot_minutes, windows)
       VALUES ($1, true, false, 'jeiger', 60, $2::jsonb)`,
      [businessId, JSON.stringify(windows)],
    );
    await client.query(
      `INSERT INTO service_questionnaires (category_id, version, active, questions)
       VALUES ($1, 1, true, $2::jsonb)`,
      [categoryId, JSON.stringify(questions)],
    );

    const flag = await client.query<{ state: string; targeting_json: unknown }>(
      `SELECT state, targeting_json FROM feature_flags WHERE key = 'services'`,
    );
    previousFlag = {
      state: flag.rows[0]?.state ?? 'disabled',
      targeting: flag.rows[0]?.targeting_json ?? {},
    };

    const group = await client.query<{ id: string }>(
      `SELECT id FROM attribute_groups ORDER BY position LIMIT 1`,
    );
    for (const [key, label] of [
      ['raq', 'Request a quote'],
      ['appointments', 'Appointments'],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- two rows, in order.
      const found = await client.query<{ id: string }>(`SELECT id FROM attributes WHERE key = $1`, [
        key,
      ]);
      let attributeId = found.rows[0]?.id;
      if (attributeId === undefined) {
        // oxlint-disable-next-line no-await-in-loop -- see above.
        const created = await client.query<{ id: string }>(
          `INSERT INTO attributes (group_id, key, label, type) VALUES ($1, $2, $3, 'boolean')
           RETURNING id`,
          [group.rows[0]?.id, key, label],
        );
        attributeId = created.rows[0]?.id ?? '';
        createdAttributeIds.push(attributeId);
      }
      // oxlint-disable-next-line no-await-in-loop -- see above.
      await client.query(
        `INSERT INTO business_attribute_values (business_id, attribute_id, value_json)
         VALUES ($1, $2, 'true'::jsonb)`,
        [businessId, attributeId],
      );
    }
  } finally {
    await client.end();
  }
  await setFlagState('services', 'enabled');
  await redisDel([`rbac:v1:${owner.userId}`, `entitlement:v1:${owner.userId}`]);

  // A new token, so the principal carries the promoted audience.
  const session = await call<{ tokens: { accessToken: string } }>('/auth/login', {
    method: 'POST',
    body: { email: owner.email, password: owner.password },
  });
  return {
    owner: { ...owner, accessToken: session.tokens.accessToken },
    businessId,
    slug,
    name,
    categoryId,
    cityName: SERVICE_CITY_NAME,
    previousFlag,
    previousCell,
    createdAttributeIds,
  };
}

/** The business answers a lead with a price, through its own route (`@Requires('raq')`). */
export async function quoteLead(
  business: ServiceBusiness,
  leadId: string,
  amountMinor: number,
): Promise<void> {
  await call(`/businesses/${business.businessId}/services/leads/${leadId}/quote`, {
    method: 'POST',
    token: business.owner.accessToken,
    body: {
      priceType: 'fixed',
      amountMinor,
      currency: 'GBP',
      message: 'Two painters, two days.',
    },
  });
}

/** An account's latest project, as stored — the assertion is the row. */
export async function serviceProjectRow(userId: string): Promise<{
  id: string;
  status: string;
  title: string;
  answers: Record<string, unknown>;
  locationLabel: string;
  photoCount: number;
  hiredLeadId: string | null;
} | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      id: string;
      status: string;
      title: string;
      answers: Record<string, unknown>;
      location_label: string;
      photos: number;
      hired_lead_id: string | null;
    }>(
      `SELECT id, status, title, answers, location_label,
              cardinality(photo_media_ids) AS photos, hired_lead_id
         FROM service_projects WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [userId],
    );
    const row = rows[0];
    return row === undefined
      ? null
      : {
          id: row.id,
          status: row.status,
          title: row.title,
          answers: row.answers,
          locationLabel: row.location_label,
          photoCount: row.photos,
          hiredLeadId: row.hired_lead_id,
        };
  } finally {
    await client.end();
  }
}

/** The leads a project reached, as stored. */
export async function serviceLeadRows(
  projectId: string,
): Promise<readonly { id: string; businessId: string; status: string }[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string; business_id: string; status: string }>(
      `SELECT id, business_id, status FROM service_leads WHERE project_id = $1`,
      [projectId],
    );
    return rows.map((row) => ({ id: row.id, businessId: row.business_id, status: row.status }));
  } finally {
    await client.end();
  }
}

/** An account's latest appointment, as stored. */
export async function serviceAppointmentRow(
  userId: string,
): Promise<{ id: string; status: string; leadId: string | null } | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string; status: string; lead_id: string | null }>(
      `SELECT id, status, lead_id FROM service_appointments WHERE user_id = $1
        ORDER BY created_at DESC LIMIT 1`,
      [userId],
    );
    const row = rows[0];
    return row === undefined ? null : { id: row.id, status: row.status, leadId: row.lead_id };
  } finally {
    await client.end();
  }
}

/** Remove every row `openServiceBusiness` and the run made, and put back what it changed. */
export async function closeServiceBusiness(
  business: ServiceBusiness,
  userIds: readonly string[],
): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM service_projects WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await client.query(`DELETE FROM service_leads WHERE business_id = $1`, [business.businessId]);
    await client.query(`DELETE FROM service_appointments WHERE business_id = $1`, [
      business.businessId,
    ]);
    await client.query(`DELETE FROM service_settings WHERE business_id = $1`, [
      business.businessId,
    ]);
    await client.query(`DELETE FROM service_questionnaires WHERE category_id = $1`, [
      business.categoryId,
    ]);
    await client.query(`DELETE FROM businesses WHERE id = $1`, [business.businessId]);
    await client.query(`DELETE FROM categories WHERE id = $1`, [business.categoryId]);
    if (business.createdAttributeIds.length > 0) {
      await client.query(`DELETE FROM attributes WHERE id = ANY($1::uuid[])`, [
        business.createdAttributeIds,
      ]);
    }
    if (business.previousCell === undefined) {
      await client.query(
        `DELETE FROM entitlements WHERE feature_key = 'raq'
           AND plan_id IN (SELECT id FROM plans WHERE audience = 'business' AND is_default)`,
      );
    } else {
      await client.query(
        `UPDATE entitlements SET value_json = $1::jsonb WHERE feature_key = 'raq'
           AND plan_id IN (SELECT id FROM plans WHERE audience = 'business' AND is_default)`,
        [JSON.stringify(business.previousCell)],
      );
    }
    await client.query(
      `UPDATE feature_flags SET state = $1, targeting_json = $2::jsonb WHERE key = 'services'`,
      [business.previousFlag.state, JSON.stringify(business.previousFlag.targeting)],
    );
  } finally {
    await client.end();
  }
  await redisDel(['flags:v1:services', `entitlement:v1:${business.owner.userId}`]);
}

/* ------------------------------------------------------ P94g Q&A and voice */

/** One Q&A flag as it was before a suite turned it on. */
interface FlagState {
  readonly state: string;
  readonly targeting: unknown;
}

const QA_FLAGS = ['business_qa', 'ai_business_qa'] as const;

export interface QaBusiness {
  readonly businessId: string;
  readonly slug: string;
  readonly name: string;
  readonly categoryId: string;
  readonly owner: Organizer;
  readonly previousFlags: Readonly<Record<(typeof QA_FLAGS)[number], FlagState>>;
}

/**
 * A published listing with an owner (`business.owner` at the business, so the
 * owner's answer carries §20's owner indicator) in a category of its own, and
 * both Q&A flags on — `business_qa` and `ai_business_qa` ship off (P83a). No
 * `ai_prompts` row is written, so the AI answer is the "no answer" every fresh
 * deployment gives, which is what a device can honestly prove.
 */
export async function openQaBusiness(prefix: string): Promise<QaBusiness> {
  const owner = await freshOrganizer(`${prefix}-owner`);
  const unique = `${Date.now().toString(36)}${randomBytes(2).toString('hex')}`;
  const slug = `${prefix}-cafe-${unique}`;
  const name = `${prefix} Cafe ${unique}`;

  const client = await connect();
  try {
    const flags = await client.query<{ key: string; state: string; targeting_json: unknown }>(
      `SELECT key, state, targeting_json FROM feature_flags WHERE key = ANY($1::text[])`,
      [[...QA_FLAGS]],
    );
    const previousOf = (key: string): FlagState => {
      const row = flags.rows.find((each) => each.key === key);
      return { state: row?.state ?? 'disabled', targeting: row?.targeting_json ?? {} };
    };

    const category = await client.query<{ id: string }>(
      `INSERT INTO categories (kind, parent_id, name, slug, status)
       VALUES ('business', NULL, $1, $1, 'active') RETURNING id`,
      [`${prefix}-cafes-${unique}`],
    );
    const categoryId = category.rows[0]?.id ?? '';
    const listing = await client.query<{ id: string }>(
      `INSERT INTO businesses (name, slug, status, timezone, owner_user_id)
       VALUES ($1, $2, 'published', 'Europe/London', $3) RETURNING id`,
      [name, slug, owner.userId],
    );
    const businessId = listing.rows[0]?.id ?? '';
    await client.query(
      `INSERT INTO business_categories (business_id, category_id, is_primary) VALUES ($1, $2, true)`,
      [businessId, categoryId],
    );
    await client.query(
      `INSERT INTO user_roles (user_id, role_id, scope_id)
       SELECT $1, id, $2 FROM roles WHERE key = 'business.owner'`,
      [owner.userId, businessId],
    );
    await client.query(
      `UPDATE feature_flags SET state = 'enabled', targeting_json = '{}'::jsonb
        WHERE key = ANY($1::text[])`,
      [[...QA_FLAGS]],
    );
    return {
      businessId,
      slug,
      name,
      categoryId,
      owner,
      previousFlags: {
        business_qa: previousOf('business_qa'),
        ai_business_qa: previousOf('ai_business_qa'),
      },
    };
  } finally {
    await client.end();
    await redisDel(QA_FLAGS.map((key) => `flags:v1:${key}`));
  }
}

/** The owner answers through their own session — the route a business uses. */
export async function answerAsOwner(
  business: QaBusiness,
  questionId: string,
  body: string,
): Promise<string> {
  const question = await call<{ answers: { id: string; author: { id: string } | null }[] }>(
    `/qa/questions/${questionId}/answers`,
    { method: 'POST', token: business.owner.accessToken, body: { body } },
  );
  const mine = question.answers.find((answer) => answer.author?.id === business.owner.userId);
  if (mine === undefined) throw new Error('The owner answer was not in the question it returned.');
  return mine.id;
}

/** The listing's questions as stored — the assertion is the row. */
export async function qaQuestionRows(
  businessId: string,
): Promise<{ id: string; authorId: string | null; body: string | null; status: string }[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      id: string;
      author_id: string | null;
      body: string | null;
      status: string;
    }>(
      `SELECT id, author_id, body, status FROM business_questions
        WHERE business_id = $1 ORDER BY created_at`,
      [businessId],
    );
    return rows.map((row) => ({
      id: row.id,
      authorId: row.author_id,
      body: row.body,
      status: row.status,
    }));
  } finally {
    await client.end();
  }
}

/** Whether this account's vote and follow rows exist, and the answer's stored count. */
export async function qaParticipation(
  userId: string,
  questionId: string,
  answerId: string,
): Promise<{ voted: boolean; following: boolean; helpfulCount: number }> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ voted: boolean; following: boolean; helpful: number }>(
      `SELECT EXISTS (SELECT 1 FROM business_answer_votes
                       WHERE answer_id = $3 AND user_id = $1) AS voted,
              EXISTS (SELECT 1 FROM business_question_follows
                       WHERE question_id = $2 AND user_id = $1) AS following,
              (SELECT helpful_count FROM business_answers WHERE id = $3) AS helpful`,
      [userId, questionId, answerId],
    );
    const row = rows[0];
    return {
      voted: row?.voted ?? false,
      following: row?.following ?? false,
      helpfulCount: Number(row?.helpful ?? 0),
    };
  } finally {
    await client.end();
  }
}

/** Reports filed about one Q&A post (`reports.entity_type = 'qa'`). */
export async function qaReportCount(postId: string): Promise<number> {
  const client = await connect();
  try {
    const found = await client.query<{ n: string }>(
      `SELECT count(*) AS n FROM reports WHERE entity_type = 'qa' AND entity_id = $1`,
      [postId],
    );
    return Number(found.rows[0]?.n ?? 0);
  } finally {
    await client.end();
  }
}

/**
 * Remove the listing, its Q&A (answers, votes and follows cascade), the
 * reports and cases about it, and put both flags back as they were found.
 */
export async function closeQaBusiness(business: QaBusiness): Promise<void> {
  const client = await connect();
  try {
    const posts = `SELECT id FROM business_questions WHERE business_id = $1
                   UNION SELECT id FROM business_answers WHERE business_id = $1`;
    await client.query(`DELETE FROM cases WHERE entity_type = 'qa' AND entity_id IN (${posts})`, [
      business.businessId,
    ]);
    await client.query(`DELETE FROM reports WHERE entity_type = 'qa' AND entity_id IN (${posts})`, [
      business.businessId,
    ]);
    await client.query(`DELETE FROM business_questions WHERE business_id = $1`, [
      business.businessId,
    ]);
    await client.query(`DELETE FROM businesses WHERE id = $1`, [business.businessId]);
    await client.query(`DELETE FROM categories WHERE id = $1`, [business.categoryId]);
    for (const key of QA_FLAGS) {
      const previous = business.previousFlags[key];
      // oxlint-disable-next-line no-await-in-loop -- two rows, restored as found.
      await client.query(
        `UPDATE feature_flags SET state = $2, targeting_json = $3::jsonb WHERE key = $1`,
        [key, previous.state, JSON.stringify(previous.targeting)],
      );
    }
  } finally {
    await client.end();
  }
  await redisDel(QA_FLAGS.map((key) => `flags:v1:${key}`));
}

/* ------------------------------------------- TASK-094h · CMS, consent and ads */

/** A global config row, with its cache dropped (the web's `setConfig`). */
export async function setConfigValue(key: string, value: unknown): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO config (key, scope, value_json, updated_by)
       VALUES ($1, 'global', $2::jsonb, NULL)
       ON CONFLICT (key, scope) DO UPDATE SET value_json = EXCLUDED.value_json`,
      [key, JSON.stringify(value)],
    );
  } finally {
    await client.end();
  }
  await redisDel([`config:v1:global:${key}`]);
}

/** That row back to its catalogued default. */
export async function clearConfigValue(key: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM config WHERE key = $1 AND scope = 'global'`, [key]);
  } finally {
    await client.end();
  }
  await redisDel([`config:v1:global:${key}`]);
}

/** Whether a flag is on now, so a spec can put it back as it found it. */
export async function flagIsEnabled(key: string): Promise<boolean> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ state: string }>(
      `SELECT state FROM feature_flags WHERE key = $1`,
      [key],
    );
    return rows[0]?.state === 'enabled';
  } finally {
    await client.end();
  }
}

export interface SponsoredProduct {
  readonly advertiserId: string;
  readonly productId: string;
  readonly campaignId: string;
}

/**
 * A **live** Featured-masonry promotion of another listing's product (the
 * web's `plantAdPackage` + `plantLivePromotion`, P94a): an advertiser with a
 * product, a package, and an `active`, `approved` campaign inside its window
 * on `placements`. Planted rather than bought — buying ends in a Stripe
 * webhook and a review decision, which is not what this spec is about.
 * Removed by `cleanUpSponsored(prefix)`.
 */
export async function plantSponsoredProduct(options: {
  readonly prefix: string;
  readonly headline: string;
  readonly placements: readonly string[];
}): Promise<SponsoredProduct> {
  const advertiser = await seedBusiness(`${options.prefix}-adv`);
  const client = await connect();
  try {
    const product = await client.query<{ id: string }>(
      `INSERT INTO products (business_id, slug, name, currency, price_minor, status, featured,
                             images, description)
       VALUES ($1, $2, $3, 'GBP', 450, 'active', false, '{}'::uuid[], 'Planted by TASK-094h.')
       RETURNING id`,
      [advertiser.id, `${options.prefix}-pastry`, `${options.prefix} pastry`],
    );
    const productId = product.rows[0]?.id ?? '';
    const pack = await client.query<{ id: string }>(
      `INSERT INTO ad_packages (code, kind, name, description, duration_days, active)
       VALUES ($1, 'featured_masonry', $1, 'Planted by TASK-094h.', 7, true)
       ON CONFLICT (code) DO UPDATE SET active = true
       RETURNING id`,
      [`${options.prefix}-featured`],
    );
    const packageId = pack.rows[0]?.id ?? '';
    const campaign = await client.query<{ id: string }>(
      `INSERT INTO ad_campaigns
         (business_id, kind, status, name, objective, subject_type, subject_id, placements,
          targeting, currency, timezone, starts_at, ends_at, package_id, price_minor,
          duration_days, headline, body, cta, review_status)
       VALUES ($1, 'featured_masonry', 'active', $2, 'traffic', 'product', $3, $4::text[],
               '{}'::jsonb, 'GBP', 'UTC', now() - interval '1 hour', now() + interval '1 day',
               $5, 1999, 7, $2, 'Planted by the TASK-094h spec.', 'shop', 'approved')
       RETURNING id`,
      [advertiser.id, options.headline, productId, options.placements, packageId],
    );
    return { advertiserId: advertiser.id, productId, campaignId: campaign.rows[0]?.id ?? '' };
  } finally {
    await client.end();
  }
}

/** The promotion, its package, its products and every listing the prefix named. */
export async function cleanUpSponsored(prefix: string): Promise<void> {
  const client = await connect();
  try {
    const packages = `(SELECT id FROM ad_packages WHERE code LIKE $1)`;
    await client.query(
      `DELETE FROM ad_campaign_transitions
        WHERE campaign_id IN (SELECT id FROM ad_campaigns WHERE package_id IN ${packages})`,
      [`${prefix}%`],
    );
    await client.query(`DELETE FROM ad_campaigns WHERE package_id IN ${packages}`, [`${prefix}%`]);
    await client.query(`DELETE FROM ad_packages WHERE code LIKE $1`, [`${prefix}%`]);
    await client.query(
      `DELETE FROM products WHERE business_id IN (SELECT id FROM businesses WHERE slug LIKE $1)`,
      [`${prefix}%`],
    );
  } finally {
    await client.end();
  }
  await cleanUpBusinesses(prefix);
}

/**
 * The click markers `ClickService` sets (`ads:ic:<impressionId>`) — set on the
 * first click of an impression before it is judged, so a click counted as
 * invalid is here too. The phone draws no impression id, so a spec compares
 * the set before and after a tap.
 */
export async function adClickMarkers(): Promise<Set<string>> {
  const redis = new Redis(redisUrl(), { maxRetriesPerRequest: 1, lazyConnect: true });
  try {
    await redis.connect();
    const keys: string[] = [];
    let cursor = '0';
    do {
      // oxlint-disable-next-line no-await-in-loop -- SCAN is a cursor, one page at a time.
      const [next, page] = await redis.scan(cursor, 'MATCH', 'ads:ic:*', 'COUNT', 500);
      cursor = next;
      keys.push(...page);
    } while (cursor !== '0');
    return new Set(keys);
  } finally {
    redis.disconnect();
  }
}

/** An internal role at every scope, with the per-request RBAC cache dropped. */
export async function grantInternalRole(userId: string, role: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO user_roles (user_id, role_id, scope_id)
       SELECT $1, id, NULL FROM roles WHERE key = $2
       ON CONFLICT DO NOTHING`,
      [userId, role],
    );
  } finally {
    await client.end();
  }
  await redisDel([`rbac:v1:${userId}`]);
}

async function adminCall(
  token: string,
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: unknown,
): Promise<{ status: number; body: unknown }> {
  const response = await fetch(`${apiBase()}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text.length === 0 ? null : (JSON.parse(text) as unknown),
  };
}

/**
 * Write and publish `(type, key)` through `/admin/cms/*` the way the console
 * does (the web's `publishCms`, P90b) — never `psql`, which would skip the
 * revision and the audit row. Singletons (a menu, a legal kind) are reused
 * across runs. Returns the document id.
 */
export async function publishCms(
  token: string,
  type: string,
  key: string,
  draft: unknown,
): Promise<string> {
  const list = await adminCall(token, 'GET', `/admin/cms/documents?type=${type}&limit=100`);
  if (list.status !== 200) throw new Error(`listing CMS documents answered ${String(list.status)}`);
  const items = (list.body as { items: { id: string; key: string }[] }).items;
  let id = items.find((item) => item.key === key)?.id;
  if (id === undefined) {
    const created = await adminCall(token, 'POST', '/admin/cms/documents', { type, key, draft });
    if (created.status !== 201) {
      throw new Error(
        `creating ${type}/${key}: ${String(created.status)} ${JSON.stringify(created.body)}`,
      );
    }
    id = (created.body as { id: string }).id;
  } else {
    const saved = await adminCall(token, 'PUT', `/admin/cms/documents/${id}/draft`, { draft });
    if (saved.status !== 200) {
      throw new Error(
        `saving ${type}/${key}: ${String(saved.status)} ${JSON.stringify(saved.body)}`,
      );
    }
  }
  const published = await adminCall(token, 'POST', `/admin/cms/documents/${id}/publish`);
  if (published.status !== 200) {
    throw new Error(
      `publishing ${type}/${key}: ${String(published.status)} ${JSON.stringify(published.body)}`,
    );
  }
  return id;
}

/** Take a document down, so other suites see no menu and no consent prompt. */
export async function unpublishCms(token: string, id: string): Promise<void> {
  await adminCall(token, 'POST', `/admin/cms/documents/${id}/unpublish`);
}

/** The acceptances an account has recorded for one legal kind, as stored. */
export async function legalAcceptancesOf(
  userId: string,
  kind: string,
): Promise<{ version: number; platform: string | null }[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ version: number; platform: string | null }>(
      `SELECT version, platform FROM legal_acceptances
        WHERE user_id = $1 AND kind = $2 ORDER BY version`,
      [userId, kind],
    );
    return rows;
  } finally {
    await client.end();
  }
}

/* ------------------------------------------- TASK-094i: support and organizer verification */

/** The support requests an account filed, as stored, newest first. */
export async function supportRequestRows(
  userId: string,
): Promise<{ subject: string; tier: string; status: string }[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ subject: string; tier: string; status: string }>(
      `SELECT subject, tier, status FROM support_requests
        WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId],
    );
    return rows;
  } finally {
    await client.end();
  }
}

/**
 * An account's organizer verification requests, as stored, with how many of
 * each request's documents are `verification` media owned by that account —
 * what makes them private to the account and the reviewer.
 */
export async function organizerVerificationRows(userId: string): Promise<
  {
    status: string;
    reference: string | null;
    documents: number;
    ownedDocuments: number;
  }[]
> {
  const client = await connect();
  try {
    const { rows } = await client.query<{
      status: string;
      reference: string | null;
      documents: number;
      owned: number;
    }>(
      `SELECT v.status, v.reference, cardinality(v.document_media_ids) AS documents,
              (SELECT count(*)::int FROM media m
                WHERE m.id = ANY (v.document_media_ids)
                  AND m.owner_type = 'verification' AND m.owner_id = $1) AS owned
         FROM verifications v
        WHERE v.subject_type = 'user' AND v.subject_id = $1 AND v.kind = 'organizer'
        ORDER BY v.created_at DESC`,
      [userId],
    );
    return rows.map((row) => ({
      status: row.status,
      reference: row.reference,
      documents: row.documents,
      ownedDocuments: row.owned,
    }));
  } finally {
    await client.end();
  }
}

/** Remove what a run filed, so a rerun starts from nothing. */
export async function cleanUpSupportAndVerification(userIds: readonly string[]): Promise<void> {
  const client = await connect();
  try {
    await client.query('DELETE FROM support_requests WHERE user_id = ANY ($1::uuid[])', [
      [...userIds],
    ]);
    await client.query(
      `DELETE FROM verifications
        WHERE subject_type = 'user' AND kind = 'organizer' AND subject_id = ANY ($1::uuid[])`,
      [[...userIds]],
    );
  } finally {
    await client.end();
  }
}

/** The consumer free tier's id, as `GET /plans` answers it. */
export async function consumerFreePlanId(): Promise<string | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id FROM plans WHERE audience = 'consumer' AND is_default LIMIT 1`,
    );
    return rows[0]?.id ?? null;
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------- the P94j gate */

/** One active product on a listing, for a card's Create Event (removed with the listing). */
export async function plantProduct(businessId: string, name: string): Promise<string> {
  const client = await connect();
  try {
    const product = await client.query<{ id: string }>(
      `INSERT INTO products (business_id, slug, name, currency, price_minor, status, featured,
                             images, description)
       VALUES ($1, $2, $3, 'GBP', 1200, 'active', false, '{}'::uuid[], 'Planted by TASK-094j.')
       RETURNING id`,
      [businessId, name.toLowerCase().replaceAll(/[^a-z0-9]+/gu, '-'), name],
    );
    return product.rows[0]?.id ?? '';
  } finally {
    await client.end();
  }
}

/** The newest event an account organises, as stored. */
export async function latestEventBy(userId: string): Promise<string | null> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string }>(
      `SELECT id FROM events WHERE organizer_user_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [userId],
    );
    return found.rows[0]?.id ?? null;
  } finally {
    await client.end();
  }
}

/** The active match between two daters, through the first one's own read. */
export async function activeMatchId(dater: Organizer, otherUserId: string): Promise<string> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const page = await call<{ items: { id: string; otherUserId: string; status: string }[] }>(
      '/me/dating/matches?limit=30',
      { token: dater.accessToken },
    );
    const found = page.items.find(
      (match) => match.otherUserId === otherUserId && match.status === 'active',
    );
    if (found !== undefined) return found.id;
    if (Date.now() > deadline) throw new Error('The mutual like never became a match.');
    // oxlint-disable-next-line no-await-in-loop -- a poll: the match listener runs after the like.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

/* ------------------------------------------------ the menu and Order (P98c) */

/**
 * A menu (USD, one section, a priced popular dish and one with no price) and
 * a `direct` takeout link, written by the owner through P98a's routes.
 */
export async function plantMenuAndOrdering(
  restaurant: OpenRestaurant,
  orderUrl: string,
): Promise<{ linkId: string }> {
  const token = restaurant.owner.accessToken;
  const base = `/businesses/${restaurant.businessId}`;
  const menu = await call<{ id: string }>(`${base}/menus`, {
    method: 'POST',
    token,
    body: { name: 'Dinner', currency: 'USD' },
  });
  const section = await call<{ id: string }>(`${base}/menus/${menu.id}/sections`, {
    method: 'POST',
    token,
    body: { name: 'Bowls' },
  });
  await call(`${base}/menu-sections/${section.id}/items`, {
    method: 'POST',
    token,
    body: { name: 'Tonkotsu ramen', priceMinor: 1850, popular: true, position: 0 },
  });
  await call(`${base}/menu-sections/${section.id}/items`, {
    method: 'POST',
    token,
    body: { name: 'Market fish', priceMinor: null, position: 1 },
  });
  const link = await call<{ id: string }>(`${base}/ordering/links`, {
    method: 'POST',
    token,
    body: { provider: 'direct', mode: 'takeout', externalRef: orderUrl },
  });
  return { linkId: link.id };
}

/** Every referral a restaurant's Order buttons stored, oldest first. */
export async function orderReferralRows(
  businessId: string,
): Promise<{ linkId: string; mode: string; surface: string }[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ link_id: string; mode: string; surface: string }>(
      `SELECT link_id, mode, surface FROM restaurant_order_referrals
        WHERE business_id = $1 ORDER BY created_at`,
      [businessId],
    );
    return rows.map((row) => ({ linkId: row.link_id, mode: row.mode, surface: row.surface }));
  } finally {
    await client.end();
  }
}

/** Remove what `plantMenuAndOrdering` and the taps wrote; none has a key to `businesses`. */
export async function cleanUpMenusAndOrdering(businessId: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM restaurant_order_referrals WHERE business_id = $1`, [
      businessId,
    ]);
    await client.query(`DELETE FROM restaurant_ordering_links WHERE business_id = $1`, [
      businessId,
    ]);
    await client.query(`DELETE FROM restaurant_menu_items WHERE business_id = $1`, [businessId]);
    await client.query(`DELETE FROM restaurant_menu_sections WHERE business_id = $1`, [businessId]);
    await client.query(`DELETE FROM restaurant_menus WHERE business_id = $1`, [businessId]);
  } finally {
    await client.end();
  }
}

/* ------------------------------------------------------------- calls (TASK-104d) */

/** The domain the call spec points `calls.jitsi` at: `.invalid`, so nothing resolves. */
export const CALLS_E2E_JITSI_DOMAIN = 'meet.jeiger.invalid';

/**
 * Calls on, **untargeted**, over a Jitsi deployment that does not exist — the
 * web's `enableCalls`, without the country: the phone sends no edge header
 * locally, so a flag targeted at a country would answer the phone `flag`. The
 * API process must hold a made-up `JITSI_APP_SECRET` or availability answers
 * `rtc_unavailable`. `restoreCalls` puts the shipped state back.
 */
export async function enableCalls(): Promise<void> {
  await writeGlobalConfig('calls.rtc_provider', 'jitsi');
  await writeGlobalConfig('calls.jitsi', {
    domain: CALLS_E2E_JITSI_DOMAIN,
    appId: 'jeiger-e2e',
    audience: 'jitsi',
  });
  await setFlagState('calls', 'enabled');
}

export async function restoreCalls(): Promise<void> {
  await writeGlobalConfig('calls.rtc_provider', 'none');
  await writeGlobalConfig('calls.jitsi', { domain: null, appId: null, audience: 'jitsi' });
  await setFlagState('calls', 'disabled');
}

/** A direct thread `from` opens with `to`, saying `body` — the route the composer calls. */
export async function directThreadThroughApi(
  from: Organizer,
  to: Organizer,
  body: string,
): Promise<string> {
  const thread = await call<{ id: string }>('/conversations', {
    method: 'POST',
    token: from.accessToken,
    body: { kind: 'direct', participantIds: [to.userId], body },
  });
  return thread.id;
}

/** Ring the other person of a thread, as the Call button does; answers the call's id. */
export async function ringThroughApi(
  from: Organizer,
  conversationId: string,
  media: 'audio' | 'video',
): Promise<string> {
  const session = await call<{ call: { id: string } }>(`/conversations/${conversationId}/calls`, {
    method: 'POST',
    token: from.accessToken,
    body: { media },
  });
  return session.call.id;
}

export interface CallRow {
  readonly id: string;
  readonly callerId: string | null;
  readonly status: string;
  readonly endReason: string | null;
  readonly media: string;
}

/** Every call in a conversation, oldest first, as the table holds it. */
export async function callRowsIn(conversationId: string): Promise<readonly CallRow[]> {
  const client = await connect();
  try {
    const found = await client.query<{
      id: string;
      caller_id: string | null;
      status: string;
      end_reason: string | null;
      media: string;
    }>(
      `SELECT id, caller_id, status, end_reason, media
         FROM calls WHERE conversation_id = $1 ORDER BY created_at`,
      [conversationId],
    );
    return found.rows.map((row) => ({
      id: row.id,
      callerId: row.caller_id,
      status: row.status,
      endReason: row.end_reason,
      media: row.media,
    }));
  } finally {
    await client.end();
  }
}

/** Wait until a call has ended, and answer how. */
export async function awaitCallEnded(callId: string, timeoutMs = 60_000): Promise<CallRow> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const client = await connect();
    let row: CallRow | undefined;
    try {
      const found = await client.query<{
        conversation_id: string;
      }>(`SELECT conversation_id FROM calls WHERE id = $1`, [callId]);
      const conversationId = found.rows[0]?.conversation_id;
      if (conversationId !== undefined) {
        row = (await callRowsIn(conversationId)).find((each) => each.id === callId);
      }
    } finally {
      await client.end();
    }
    if (row !== undefined && row.status === 'ended') return row;
    if (Date.now() > deadline) throw new Error(`Call ${callId} did not end.`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** The calls these accounts took part in, and the cases about them. */
export async function cleanUpCalls(userIds: readonly string[]): Promise<void> {
  if (userIds.length === 0) return;
  const client = await connect();
  try {
    const ids = await client.query<{ id: string }>(
      `SELECT id FROM calls WHERE caller_id = ANY($1::uuid[]) OR callee_id = ANY($1::uuid[])`,
      [userIds],
    );
    const callIds = ids.rows.map((row) => row.id);
    if (callIds.length === 0) return;
    await client.query(`DELETE FROM reports WHERE entity_type = 'call' AND entity_id = ANY($1)`, [
      callIds,
    ]);
    await client.query(`DELETE FROM cases WHERE entity_type = 'call' AND entity_id = ANY($1)`, [
      callIds,
    ]);
    await client.query(`DELETE FROM calls WHERE id = ANY($1)`, [callIds]);
  } finally {
    await client.end();
  }
}

/* -------------------------------------- P105e · experiments and the Bee pilot */

/*
 * Ported from `apps/web/e2e/support/fixtures.ts` (P105c) so the phone and the
 * browser run Bee and the experiment arms against the same rows. The phone
 * sends no edge country header, so the pilot is opened with no country
 * restriction, as the cohort manager stores one (ADR-161).
 */

/** A flag's state and targeting, so a spec that rewrites both puts back exactly what it found. */
export interface FlagRow {
  readonly state: string;
  readonly targeting: Readonly<Record<string, readonly string[]>>;
}

async function setFlagRow(
  key: string,
  state: string,
  targeting: Readonly<Record<string, readonly string[]>>,
): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `UPDATE feature_flags SET state = $2, targeting_json = $3::jsonb WHERE key = $1`,
      [key, state, JSON.stringify(targeting)],
    );
  } finally {
    await client.end();
  }
  await redisDel([`flags:v1:${key}`]);
}

export async function flagRowOf(key: string): Promise<FlagRow> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ state: string; targeting_json: FlagRow['targeting'] }>(
      `SELECT state, targeting_json FROM feature_flags WHERE key = $1`,
      [key],
    );
    const row = rows[0];
    if (row === undefined) throw new Error(`no feature_flags row for ${key}; run db:seed`);
    return { state: row.state, targeting: row.targeting_json };
  } finally {
    await client.end();
  }
}

export async function restoreFlagRow(key: string, row: FlagRow): Promise<void> {
  await setFlagRow(key, row.state, row.targeting);
}

/** A flag on, untargeted — leaving no targeting another spec wrote. */
export async function enableFlagUntargeted(key: string): Promise<void> {
  await setFlagRow(key, 'enabled', {});
}

/**
 * `bee_pilot` in `beta` with an invite list and no country restriction (see
 * above). No restriction is **no `countries` key** — what the cohort manager's
 * `setCountries([])` stores: the flag evaluator reads a present dimension as a
 * constraint, so an empty list would admit nobody.
 */
export async function inviteToBeePilot(userIds: readonly string[]): Promise<void> {
  await setFlagRow('bee_pilot', 'beta', { cohort: [...userIds] });
}

/** `ExperimentsService`'s cached list of running experiments (`RUNNING_EXPERIMENTS_CACHE_KEY`). */
const RUNNING_EXPERIMENTS_KEY = 'experiments:v1:running';

/**
 * A running experiment on one surface, as `/admin/experiments` leaves one after
 * create + start: every person the flag admits (traffic 100), split by the
 * weights. `experiments_one_live` refuses a second live experiment on the
 * surface — a local database with one already running fails here, loudly.
 */
export async function startExperiment(options: {
  readonly key: string;
  readonly surface: string;
  readonly flagKey: string;
  readonly variants: readonly { readonly key: string; readonly weightBps: number }[];
  readonly goal: string;
}): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `INSERT INTO experiments (key, surface, flag_key, name, state, variants_json, audience_json,
                                traffic_pct, goal, started_at)
       VALUES ($1, $2, $3, $1, 'running', $4::jsonb, '{}'::jsonb, 100, $5, now())`,
      [
        options.key,
        options.surface,
        options.flagKey,
        JSON.stringify(options.variants),
        options.goal,
      ],
    );
  } finally {
    await client.end();
  }
  await redisDel([RUNNING_EXPERIMENTS_KEY]);
}

/**
 * Remove a run's experiments and their exposures (`ON DELETE CASCADE`), and the
 * hourly exposure guards — a re-run within the hour reuses the keys.
 */
export async function removeExperiments(keyPrefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM experiments WHERE key LIKE $1`, [`${keyPrefix}%`]);
  } finally {
    await client.end();
  }
  await redisDel([RUNNING_EXPERIMENTS_KEY]);
  await redisDelMatching(`experiments:v1:seen:${keyPrefix}*`);
}

/** The arm an exposure row records for this person, or `null` — what the server stored. */
export async function exposureOf(experimentKey: string, userId: string): Promise<string | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ variant: string }>(
      `SELECT variant FROM experiment_exposures WHERE experiment_key = $1 AND user_id = $2`,
      [experimentKey, userId],
    );
    return rows[0]?.variant ?? null;
  } finally {
    await client.end();
  }
}

/** Poll for the exposure row a screen's beacon (or Bee's read) writes. */
export async function awaitExposure(
  experimentKey: string,
  userId: string,
  timeoutMs = 20_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const variant = await exposureOf(experimentKey, userId);
    if (variant !== null) return variant;
    if (Date.now() > deadline) {
      throw new Error(`No ${experimentKey} exposure was stored for ${userId}.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

/** A live questionnaire, as the admin CMS leaves one after publish. */
export async function plantBeeQuestions(
  questions: readonly {
    readonly key: string;
    readonly kind: 'single' | 'multi' | 'scale';
    readonly prompt: string;
    readonly options: readonly { readonly key: string; readonly label: string }[];
    readonly required: boolean;
  }[],
): Promise<void> {
  const client = await connect();
  try {
    for (const [position, question] of questions.entries()) {
      await client.query(
        `INSERT INTO bee_questions (key, kind, prompt_json, options_json, required, position, state,
                                    published_at)
         VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6, 'live', now())`,
        [
          question.key,
          question.kind,
          JSON.stringify({ en: question.prompt }),
          JSON.stringify(
            question.options.map((option) => ({ key: option.key, labels: { en: option.label } })),
          ),
          question.required,
          position,
        ],
      );
    }
  } finally {
    await client.end();
  }
}

/** Every live question that is not the run's own — a questionnaire the spec cannot complete. */
export async function otherLiveBeeQuestions(keyPrefix: string): Promise<string[]> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ key: string }>(
      `SELECT key FROM bee_questions WHERE state = 'live' AND key NOT LIKE $1`,
      [`${keyPrefix}%`],
    );
    return rows.map((row) => row.key);
  } finally {
    await client.end();
  }
}

/**
 * Remove what Bee stored about the run's people and its questions. Bee's tables
 * name accounts without a foreign key, so deleting accounts would leave these.
 */
export async function cleanUpBee(keyPrefix: string, userIds: readonly string[]): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM bee_proposals WHERE user_a = ANY($1::uuid[]) OR user_b = ANY($1::uuid[])`,
      [userIds],
    );
    await client.query(`DELETE FROM bee_proposal_runs WHERE user_id = ANY($1::uuid[])`, [userIds]);
    await client.query(
      `DELETE FROM bee_answers WHERE user_id = ANY($1::uuid[]) OR question_key LIKE $2`,
      [userIds, `${keyPrefix}%`],
    );
    await client.query(`DELETE FROM bee_questions WHERE key LIKE $1`, [`${keyPrefix}%`]);
  } finally {
    await client.end();
  }
}

/** Answers, through the route Bee's questionnaire calls. */
export async function answerBeeThroughApi(
  who: Organizer,
  answers: readonly { readonly questionKey: string; readonly value: readonly string[] | number }[],
): Promise<void> {
  await call('/me/dating/bee/answers', {
    method: 'PUT',
    token: who.accessToken,
    body: {
      answers: answers.map((answer) => ({
        questionKey: answer.questionKey,
        value: typeof answer.value === 'number' ? answer.value : [...answer.value],
      })),
    },
  });
}

/** Accept the open proposal naming `otherUserId`, through the route a proposal card calls. */
export async function acceptBeeProposalThroughApi(
  who: Organizer,
  otherUserId: string,
): Promise<void> {
  const page = await call<{ items: { id: string; counterpartId: string; status: string }[] }>(
    '/me/dating/bee/proposals',
    { token: who.accessToken },
  );
  const proposal = page.items.find(
    (item) => item.counterpartId === otherUserId && item.status === 'open',
  );
  if (proposal === undefined) throw new Error(`No open Bee proposal names ${otherUserId}.`);
  await call(`/me/dating/bee/proposals/${proposal.id}`, {
    method: 'POST',
    token: who.accessToken,
    body: { response: 'accept' },
  });
}

/* ------------- TASK-106h: the Certified Partner badge, fair-price ranges, consent */

export interface CertifiedListing {
  readonly businessId: string;
  readonly slug: string;
  readonly programId: string;
  readonly certificationId: string;
}

/**
 * A published listing in a US city, certified in an **open** program whose
 * fair-price ranges cover the US (USD) and Great Britain (GBP) — what an
 * administrator's builder, audit and decision leave behind (TASK-106f's admin
 * spec drives those). Named by `prefix` for cleanup; no audit is planted, so
 * nothing append-only is left. The listing's `region` is the city's country,
 * `US`, so the phone must show the USD ranges and not the GBP one.
 */
export async function openCertifiedListing(prefix: string): Promise<CertifiedListing> {
  const client = await connect();
  try {
    const run = Date.now().toString(36);
    const country = await client.query<{ id: string }>(
      `INSERT INTO locations (kind, parent_id, name, slug, code)
       VALUES ('country', NULL, 'United States', $1, 'US') RETURNING id`,
      [`${prefix}-us-${run}`],
    );
    const city = await client.query<{ id: string }>(
      `INSERT INTO locations (kind, parent_id, name, slug, code)
       VALUES ('city', $1, 'Portland', $2, NULL) RETURNING id`,
      [country.rows[0]?.id, `${prefix}-portland-${run}`],
    );
    const category = await client.query<{ id: string }>(
      `INSERT INTO categories (kind, name, slug) VALUES ('business', 'Plumbing', $1) RETURNING id`,
      [`${prefix}-plumbing-${run}`],
    );
    const categoryId = category.rows[0]?.id ?? '';
    const slug = `${prefix}-pipes-${run}`;
    const business = await client.query<{ id: string }>(
      `INSERT INTO businesses (slug, name, status, location_id, timezone)
       VALUES ($1, $2, 'published', $3, 'America/Los_Angeles') RETURNING id`,
      [slug, `${prefix} Pipe Works`, city.rows[0]?.id],
    );
    const businessId = business.rows[0]?.id ?? '';
    await client.query(
      `INSERT INTO business_categories (business_id, category_id, is_primary) VALUES ($1, $2, true)`,
      [businessId, categoryId],
    );
    const program = await client.query<{ id: string }>(
      `INSERT INTO certified_programs (category_id, name, badge_label, criteria_json,
                                       estimates_json, state)
       VALUES ($1, $2, 'Certified Plumber', $3, $4, 'open') RETURNING id`,
      [
        categoryId,
        `${prefix} Plumbing`,
        JSON.stringify([{ key: 'licensed', label: 'Holds a trade licence' }]),
        JSON.stringify([
          {
            key: 'drain',
            label: 'Unclog a drain',
            region: 'US',
            currency: 'USD',
            lowMinor: 12_000,
            highMinor: 25_000,
          },
          {
            key: 'tap',
            label: 'Replace a tap',
            region: 'US',
            currency: 'USD',
            lowMinor: 8_000,
            highMinor: 8_000,
          },
          {
            key: 'boiler',
            label: 'Service a boiler',
            region: 'GB',
            currency: 'GBP',
            lowMinor: 9_000,
            highMinor: 15_000,
          },
        ]),
      ],
    );
    const programId = program.rows[0]?.id ?? '';
    const certification = await client.query<{ id: string }>(
      `INSERT INTO certifications (program_id, business_id, state, certified_at, decided_at)
       VALUES ($1, $2, 'certified', now(), now()) RETURNING id`,
      [programId, businessId],
    );
    return { businessId, slug, programId, certificationId: certification.rows[0]?.id ?? '' };
  } finally {
    await client.end();
  }
}

/** Move a planted certification, as an administrator's suspend does. */
export async function setCertificationState(
  certificationId: string,
  state: 'certified' | 'suspended',
): Promise<void> {
  const client = await connect();
  try {
    await client.query(`UPDATE certifications SET state = $2, updated_at = now() WHERE id = $1`, [
      certificationId,
      state,
    ]);
  } finally {
    await client.end();
  }
}

/** The run's programs, certifications, listings, categories and places. */
export async function closeCertifiedListings(prefix: string): Promise<void> {
  const client = await connect();
  try {
    await client.query(
      `DELETE FROM certifications
        WHERE program_id IN (SELECT id FROM certified_programs WHERE name LIKE $1)`,
      [`${prefix}%`],
    );
    await client.query(`DELETE FROM certified_programs WHERE name LIKE $1`, [`${prefix}%`]);
    await client.query(
      `DELETE FROM business_categories
        WHERE business_id IN (SELECT id FROM businesses WHERE slug LIKE $1)`,
      [`${prefix}-%`],
    );
    await client.query(`DELETE FROM businesses WHERE slug LIKE $1`, [`${prefix}-%`]);
    await client.query(`DELETE FROM categories WHERE slug LIKE $1`, [`${prefix}-%`]);
    await client.query(`DELETE FROM locations WHERE slug LIKE $1 AND kind = 'city'`, [
      `${prefix}-%`,
    ]);
    await client.query(`DELETE FROM locations WHERE slug LIKE $1`, [`${prefix}-%`]);
  } finally {
    await client.end();
  }
}

/** The data licensing basis in force: the stored global row, or the catalogued `opt_in`. */
export async function dataLicensingBasis(): Promise<'opt_in' | 'opt_out'> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ value_json: unknown }>(
      `SELECT value_json FROM config WHERE key = 'data_licensing.consent_basis' AND scope = 'global'`,
    );
    return rows[0]?.value_json === 'opt_out' ? 'opt_out' : 'opt_in';
  } finally {
    await client.end();
  }
}

/** This account's stored consent answer, or `null` when it never answered. */
export async function dataLicensingConsentOf(userId: string): Promise<boolean | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ granted: boolean }>(
      `SELECT granted FROM data_licensing_consents WHERE user_id = $1`,
      [userId],
    );
    return rows[0]?.granted ?? null;
  } finally {
    await client.end();
  }
}

/** The run's answers (the accounts themselves stay, as every phone spec's do). */
export async function cleanUpDataLicensingConsents(userIds: readonly string[]): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM data_licensing_consents WHERE user_id = ANY($1::uuid[])`, [
      userIds,
    ]);
  } finally {
    await client.end();
  }
}

/* ------------------------------------------- affiliate links (TASK-106s · MON-4) */

const AFFILIATE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

export interface PlantedAffiliateLink {
  readonly partnerId: string;
  readonly linkId: string;
  /** The minted code, as the dashboard shows it. */
  readonly code: string;
}

/**
 * An active individual affiliate with a 30-day contract and one link to a
 * product — what an administrator's console leaves (the web's
 * `plantAffiliate`). The partner is on a made-up account id, so nobody
 * signing in here is the partner (no self-referral). Named by `prefix`.
 */
export async function plantAffiliateLink(options: {
  readonly prefix: string;
  readonly businessId: string;
  readonly productId: string;
}): Promise<PlantedAffiliateLink> {
  const client = await connect();
  try {
    const partner = await client.query<{ id: string }>(
      `INSERT INTO partners (kind, name, country, user_id, state)
       VALUES ('affiliate', $1, 'GB', gen_random_uuid(), 'active') RETURNING id`,
      [`${options.prefix} partner`],
    );
    const partnerId = partner.rows[0]?.id ?? '';
    await client.query(
      `INSERT INTO partner_contracts (partner_id, state, starts_at, cookie_window_days,
                                      attribution_model, activated_at)
       VALUES ($1, 'active', now() - interval '1 day', 30, 'last_click', now())`,
      [partnerId],
    );
    const code = Array.from(randomBytes(10), (byte) => AFFILIATE_ALPHABET[byte % 30]).join('');
    const link = await client.query<{ id: string }>(
      `INSERT INTO affiliate_links (partner_id, code, target_kind, target_id, business_id)
       VALUES ($1, $2, 'product', $3, $4) RETURNING id`,
      [partnerId, code, options.productId, options.businessId],
    );
    return { partnerId, linkId: link.rows[0]?.id ?? '', code };
  } finally {
    await client.end();
  }
}

/** The clicks a link took, oldest first: who claimed each, its surface and window. */
export async function affiliateClicksOf(linkId: string): Promise<
  readonly {
    readonly userId: string | null;
    readonly surface: string;
    readonly windowDays: number;
  }[]
> {
  const client = await connect();
  try {
    const found = await client.query<{
      user_id: string | null;
      surface: string;
      window_days: number;
    }>(
      `SELECT user_id, surface,
              round(extract(epoch FROM expires_at - clicked_at) / 86400)::int AS window_days
         FROM affiliate_clicks WHERE link_id = $1 ORDER BY clicked_at, id`,
      [linkId],
    );
    return found.rows.map((row) => ({
      userId: row.user_id,
      surface: row.surface,
      windowDays: row.window_days,
    }));
  } finally {
    await client.end();
  }
}

/** Remove a run's partners, contracts, links and clicks (no conversion is planted). */
export async function cleanUpAffiliates(prefix: string): Promise<void> {
  const client = await connect();
  try {
    const partners = await client.query<{ id: string }>(
      `SELECT id FROM partners WHERE name LIKE $1`,
      [`${prefix}%`],
    );
    const ids = partners.rows.map((row) => row.id);
    if (ids.length === 0) return;
    await client.query(`DELETE FROM affiliate_clicks WHERE partner_id = ANY($1::uuid[])`, [ids]);
    await client.query(`DELETE FROM affiliate_links WHERE partner_id = ANY($1::uuid[])`, [ids]);
    await client.query(`DELETE FROM partner_contracts WHERE partner_id = ANY($1::uuid[])`, [ids]);
    await client.query(`DELETE FROM partners WHERE id = ANY($1::uuid[])`, [ids]);
  } finally {
    await client.end();
  }
}

/*
 * ---------------------------------------------------------------------------
 * TASK-107h · a white-label brand's own build
 * ---------------------------------------------------------------------------
 */

const BRAND_DIRECTORY_KEY = 'brands:directory:v2';

/**
 * The **active** brand a brand build names (`EXPO_PUBLIC_BRAND` is baked into
 * the APK, so the slug is fixed), with its theme as `brand:<slug>` rows — the
 * tenant manager's and operator's acts (TASK-107e/f), planted like the web's
 * `plantStorefront`. A phone needs no domain: it names the brand in the header.
 *
 * Reopened rather than created on a later run: a slug is never reused, and
 * `brands_guard` refuses any change to a retired brand, so the run's end
 * **suspends** it ({@link closeBrandBuild}) instead of retiring it.
 */
export async function openBrandBuild(input: {
  readonly slug: string;
  readonly name: string;
  readonly settings: Readonly<Record<string, unknown>>;
}): Promise<{ readonly brandId: string }> {
  const client = await connect();
  try {
    const found = await client.query<{ id: string; state: string }>(
      `SELECT id, state FROM brands WHERE slug = $1`,
      [input.slug],
    );
    let brandId = found.rows[0]?.id;
    if (found.rows[0]?.state === 'retired') {
      throw new Error(
        `brand ${input.slug} is retired; build the app with another EXPO_PUBLIC_BRAND`,
      );
    }
    if (brandId === undefined) {
      const partner = await client.query<{ id: string }>(
        `INSERT INTO partners (kind, name, country, state) VALUES ('brand', $1, 'GB', 'active') RETURNING id`,
        [input.name],
      );
      const brand = await client.query<{ id: string }>(
        `INSERT INTO brands (slug, name, state, operator_partner_id, default_country)
         VALUES ($1, $2, 'active', $3, 'GB') RETURNING id`,
        [input.slug, input.name, partner.rows[0]!.id],
      );
      brandId = brand.rows[0]!.id;
    } else {
      await client.query(`UPDATE brands SET state = 'active', state_reason = NULL WHERE id = $1`, [
        brandId,
      ]);
    }
    await client.query(`DELETE FROM config WHERE scope = $1`, [`brand:${input.slug}`]);
    for (const [key, value] of Object.entries(input.settings)) {
      await client.query(
        `INSERT INTO config (key, scope, value_json, updated_by) VALUES ($1, $2, $3::jsonb, NULL)`,
        [key, `brand:${input.slug}`, JSON.stringify(value)],
      );
    }
    return { brandId };
  } finally {
    await client.end();
    await redisDel([
      BRAND_DIRECTORY_KEY,
      ...Object.keys(input.settings).map((key) => `config:v1:brand:${input.slug}:${key}`),
    ]);
  }
}

/** The brand build's storefront closed again: its theme rows gone, the brand suspended. */
export async function closeBrandBuild(slug: string, keys: readonly string[]): Promise<void> {
  const client = await connect();
  try {
    await client.query(`DELETE FROM config WHERE scope = $1`, [`brand:${slug}`]);
    await client.query(
      `UPDATE brands SET state = 'suspended', state_reason = 'End of a phone e2e run.'
        WHERE slug = $1 AND state = 'active'`,
      [slug],
    );
  } finally {
    await client.end();
    await redisDel([BRAND_DIRECTORY_KEY, ...keys.map((key) => `config:v1:brand:${slug}:${key}`)]);
  }
}

/**
 * An account made **on the brand's storefront**: registered, verified and
 * signed in with `x-jeiger-brand`, as the brand's own app would — so its home
 * brand is the brand (ADR-170 §1).
 */
export async function freshBrandAccount(prefix: string, brand: string): Promise<Organizer> {
  const email = `${prefix}-${randomBytes(6).toString('hex')}@jeiger.local`;
  const password = 'Local-Password-1';
  const headers = { 'content-type': 'application/json', 'x-jeiger-brand': brand };
  const post = async (path: string, body: Json): Promise<unknown> => {
    const response = await fetch(`${apiBase()}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    const payload: unknown = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(`POST ${path} → ${String(response.status)}: ${JSON.stringify(payload)}`);
    }
    return payload;
  };
  await post('/auth/register', { email, password });
  await verifyEmail(email);
  const session = (await post('/auth/login', { email, password })) as {
    user: { id: string };
    tokens: { accessToken: string };
  };
  return { email, password, accessToken: session.tokens.accessToken, userId: session.user.id };
}

/** An account's home brand's slug, or `null` for the core (`users.home_brand_id`). */
export async function homeBrandOf(userId: string): Promise<string | null> {
  const client = await connect();
  try {
    const { rows } = await client.query<{ slug: string | null }>(
      `SELECT b.slug FROM users u LEFT JOIN brands b ON b.id = u.home_brand_id WHERE u.id = $1`,
      [userId],
    );
    return rows[0]?.slug ?? null;
  } finally {
    await client.end();
  }
}
