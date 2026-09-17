/**
 * One JSON line per event, the shape every JEIGER service writes (the P01
 * placeholder's `emit`, pino's field names), so Loki parses the game server the
 * way it parses the API.
 *
 * Not pino itself: this process logs a handful of lifecycle lines and never a
 * request body, so a redaction pipeline would be guarding nothing. What keeps
 * personal data out is what callers pass — a game id and a seat, never a user
 * id, a token or a pick.
 */

export const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export type LogFields = Readonly<Record<string, string | number | boolean | null | undefined>>;

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
}

export function createLogger(
  level: LogLevel,
  options: {
    readonly service?: string;
    readonly write?: (line: string) => void;
    readonly now?: () => number;
  } = {},
): Logger {
  const threshold = LOG_LEVELS.indexOf(level);
  const service = options.service ?? 'colyseus';
  const write = options.write ?? ((line: string) => void process.stdout.write(line));
  const now = options.now ?? Date.now;

  const at =
    (name: LogLevel) =>
    (msg: string, fields: LogFields = {}): void => {
      if (LOG_LEVELS.indexOf(name) < threshold) return;
      write(`${JSON.stringify({ level: name, time: now(), service, msg, ...fields })}\n`);
    };

  return { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') };
}

/** A message for a caught value, without trusting it to be an `Error`. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
