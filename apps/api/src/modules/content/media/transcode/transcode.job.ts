/**
 * The one job on the `media` queue.
 *
 * The payload is the media id and nothing else. Everything the worker needs —
 * the original's object key, the owner, the caps — is either on the row or in
 * the `config` table, and a payload that carried a copy would be a second
 * source of truth that goes stale the moment a job sits in a backlog while an
 * administrator changes a limit.
 */

export interface TranscodeJob {
  readonly mediaId: string;
}
