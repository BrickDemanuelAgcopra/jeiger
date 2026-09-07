/**
 * Turns a `DomainEventEnvelope` into Redis Stream fields and back.
 *
 * A stream entry is a flat list of field/value strings, so the envelope has to
 * be encoded. It is encoded as *fields*, not as one JSON blob, for two reasons:
 * `XRANGE` output stays readable when someone is debugging a stuck stream, and
 * `name` and `id` can be read without parsing the payload.
 *
 * Decoding validates against the schema from `@jeiger/contracts`. That matters
 * more here than at an HTTP boundary: a producer on an older deployment writes
 * into the same stream a newer consumer reads, so the envelope is a wire
 * contract between two versions of this codebase, not just between a client and
 * a server.
 */

import { DomainEventEnvelopeSchema, type DomainEventEnvelope } from '@jeiger/contracts';

/** Field names in the stream entry. Short, because every entry repeats them. */
export const ENVELOPE_FIELDS = {
  name: 'name',
  id: 'id',
  version: 'version',
  occurredAt: 'occurredAt',
  actor: 'actor',
  subject: 'subject',
  correlationId: 'correlationId',
  causationId: 'causationId',
  payload: 'payload',
} as const;

/** Flat `[field, value, field, value, …]`, which is what `XADD` takes. */
export function encodeEnvelope(envelope: DomainEventEnvelope): string[] {
  const fields: string[] = [
    ENVELOPE_FIELDS.name,
    envelope.name,
    ENVELOPE_FIELDS.id,
    envelope.id,
    ENVELOPE_FIELDS.version,
    String(envelope.version),
    ENVELOPE_FIELDS.occurredAt,
    envelope.occurredAt,
    ENVELOPE_FIELDS.actor,
    JSON.stringify(envelope.actor),
    ENVELOPE_FIELDS.subject,
    JSON.stringify(envelope.subject),
    ENVELOPE_FIELDS.payload,
    JSON.stringify(envelope.payload ?? null),
  ];

  // Optional fields are omitted rather than written as "undefined", so a
  // decoded envelope round-trips to something `.strict()` still accepts.
  if (envelope.correlationId !== undefined) {
    fields.push(ENVELOPE_FIELDS.correlationId, envelope.correlationId);
  }
  if (envelope.causationId !== undefined) {
    fields.push(ENVELOPE_FIELDS.causationId, envelope.causationId);
  }

  return fields;
}

/** `['a', '1', 'b', '2']` → `{ a: '1', b: '2' }`. */
export function fieldsToRecord(fields: readonly string[]): Record<string, string> {
  const record: Record<string, string> = {};
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const key = fields[index];
    const value = fields[index + 1];
    if (key !== undefined && value !== undefined) record[key] = value;
  }
  return record;
}

export class EnvelopeDecodeError extends Error {
  constructor(reason: string) {
    super(`Stream entry is not a valid domain event: ${reason}`);
    this.name = 'EnvelopeDecodeError';
  }
}

/**
 * @throws {EnvelopeDecodeError} when the entry is malformed or fails the
 * schema. Callers dead-letter rather than retry: a message that does not parse
 * will not parse on the next delivery either.
 */
export function decodeEnvelope(fields: readonly string[] | null): DomainEventEnvelope {
  if (!fields || fields.length === 0) throw new EnvelopeDecodeError('the entry has no fields');

  const record = fieldsToRecord(fields);

  let actor: unknown;
  let subject: unknown;
  let payload: unknown;
  try {
    actor = JSON.parse(record[ENVELOPE_FIELDS.actor] ?? 'null');
    subject = JSON.parse(record[ENVELOPE_FIELDS.subject] ?? 'null');
    payload = JSON.parse(record[ENVELOPE_FIELDS.payload] ?? 'null');
  } catch (cause) {
    throw new EnvelopeDecodeError(
      `a JSON field could not be parsed (${cause instanceof Error ? cause.message : String(cause)})`,
    );
  }

  const candidate = {
    name: record[ENVELOPE_FIELDS.name],
    id: record[ENVELOPE_FIELDS.id],
    version: Number(record[ENVELOPE_FIELDS.version]),
    occurredAt: record[ENVELOPE_FIELDS.occurredAt],
    actor,
    subject,
    payload,
    ...(record[ENVELOPE_FIELDS.correlationId] === undefined
      ? {}
      : { correlationId: record[ENVELOPE_FIELDS.correlationId] }),
    ...(record[ENVELOPE_FIELDS.causationId] === undefined
      ? {}
      : { causationId: record[ENVELOPE_FIELDS.causationId] }),
  };

  const parsed = DomainEventEnvelopeSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new EnvelopeDecodeError(
      parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join('; '),
    );
  }
  return parsed.data;
}
