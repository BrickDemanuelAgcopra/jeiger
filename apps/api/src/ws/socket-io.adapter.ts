/**
 * The Socket.IO adapter for `api-core` (PDD §14, §16).
 *
 * Nest's default `IoAdapter` is fine except for two things it cannot know, and
 * both of them are deployment facts rather than code:
 *
 * **CORS.** The API is called cross-origin by three web apps and the allow-list
 * is `CORS_ALLOWED_ORIGINS`, an environment value. A `@WebSocketGateway({cors})`
 * decorator cannot read one — decorators are evaluated at class definition,
 * before the container exists — so the policy is set here, exactly as
 * `app.enableCors` sets it on the HTTP side, and from the same source. Never
 * `*`, which CLAUDE.md lists among the absolute prohibitions and which on a
 * socket would mean any page on the internet can open an authenticated
 * connection with a stolen token.
 *
 * **The Redis adapter.** PDD §16 puts an HPA on `api-core`. Without a
 * cross-process adapter a Socket.IO room lives inside one Node process, so two
 * participants who land on different pods hold a conversation neither one sees
 * — and it works perfectly on a developer's single-replica machine, which is
 * the worst way for a bug like this to behave.
 *
 * `@socket.io/redis-streams-adapter` rather than the pub/sub one, for a reason
 * that is about this codebase rather than about the packages: the pub/sub
 * adapter needs a *dedicated* subscriber connection, because a connection in
 * subscriber mode cannot issue other commands. The streams adapter reads with
 * `XREAD`, which is what `RedisModule`'s `streams` role is already configured
 * for (`maxRetriesPerRequest: null`, the unbounded setting a blocking read
 * needs). It also resumes cleanly after a Redis blip rather than silently
 * dropping the messages published during it, which for a chat is the difference
 * between a delayed message and a lost one.
 *
 * The adapter is given its **own duplicated connection**, not the shared
 * `streams` client. Its `XREAD` blocks, and a blocking command occupies the
 * connection it is issued on — sharing would put the event bus's own
 * `XREADGROUP` behind it.
 *
 * **A missing Redis does not stop boot**, the rule every store in this
 * repository follows. If the adapter cannot be built the server runs
 * single-node and says so at `error`; sockets still work, they just do not
 * cross pods. Failing to start instead would turn a Redis blip into a
 * deployment that will not come up.
 */

import { Logger, type INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-streams-adapter';
import type { Redis } from 'ioredis';
import type { Server, ServerOptions } from 'socket.io';

import { EnvService } from '../env/env.service.js';
import { REDIS_TOKENS } from '../infra/redis/redis.constants.js';

/**
 * The Redis stream every replica's Socket.IO server reads and writes.
 *
 * Namespaced like `QUEUE_KEY_PREFIX`, so a shared Redis cannot mix two
 * deployments' socket traffic.
 */
export const SOCKET_IO_STREAM = 'jeiger:socketio';

export class JeigerIoAdapter extends IoAdapter {
  protected override readonly logger = new Logger(JeigerIoAdapter.name);
  private redisAdapter: ReturnType<typeof createAdapter> | undefined;
  private connection: Redis | undefined;

  constructor(private readonly app: INestApplicationContext) {
    super(app);
  }

  /**
   * Build the cross-process adapter. Called once, before `listen`.
   *
   * Separate from the constructor because it duplicates a connection, and
   * because a caller has to be able to decide what a failure means — here, that
   * the server runs single-node.
   */
  connectToRedis(): void {
    try {
      const shared = this.app.get<Redis>(REDIS_TOKENS.streams);
      this.connection = shared.duplicate();
      // A duplicated client emits its own errors; without a listener an
      // unhandled `error` event would take the process down on a blip.
      this.connection.on('error', (error: Error) => {
        this.logger.warn(`socket.io redis connection: ${error.message}`);
      });
      this.redisAdapter = createAdapter(this.connection, { streamName: SOCKET_IO_STREAM });
      this.logger.log('socket.io is using the Redis streams adapter');
    } catch (error) {
      this.logger.error(
        'socket.io could not reach Redis; running single-node, so rooms will not cross replicas: ' +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  override createIOServer(port: number, options?: ServerOptions): Server {
    const env = this.app.get(EnvService);

    /*
     * `Partial<ServerOptions>` is what the base method actually accepts — Nest
     * types the parameter as the full `ServerOptions` while passing whatever it
     * is given straight to Socket.IO, which fills in its own defaults. Spelling
     * that out here is what lets the CORS block be added without restating
     * `path`, `pingTimeout` and the other fifteen.
     */
    const merged: Partial<ServerOptions> = {
      ...options,
      cors: {
        origin: [...env.get('CORS_ALLOWED_ORIGINS')],
        credentials: true,
      },
      ...(this.redisAdapter === undefined ? {} : { adapter: this.redisAdapter }),
    };

    return super.createIOServer(port, merged as ServerOptions) as Server;
  }

  override async close(server: Server): Promise<void> {
    await super.close(server);
    this.connection?.disconnect();
  }
}
