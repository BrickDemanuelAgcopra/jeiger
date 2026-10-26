/**
 * Builds the application with every global concern attached.
 *
 * Separate from `main.ts` so tests boot the *same* app rather than an
 * approximation of it: a test that assembles its own pipe and filter proves
 * only that the test is right. `test/bootstrap.e2e.test.ts` calls this.
 */

import {
  ClassSerializerInterceptor,
  NotFoundException,
  VersioningType,
  type INestApplication,
  type Type,
} from '@nestjs/common';
import { NestFactory, Reflector } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule, type OpenAPIObject } from '@nestjs/swagger';
import express, { type Request, type Response } from 'express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';

import { authenticatedNoStore } from './security/no-store.js';
import { AppModule } from './app.module.js';
import { JeigerIoAdapter } from './ws/socket-io.adapter.js';
import { AllExceptionsFilter, toErrorResponse } from './common/filters/all-exceptions.filter.js';
import { ErrorResponseDto, FieldErrorDto } from './common/openapi/error-response.dto.js';
import { applyGlobalResponses } from './common/openapi/openapi-global-responses.js';
import { createValidationPipe } from './common/pipes/validation.pipe.js';
import { EnvService } from './env/env.service.js';
import { SES_EVENTS_PATH } from './modules/notification/ses-events/ses-events.controller.js';

/** Where the OpenAPI UI is served. Outside `/api`, so it is never versioned. */
export const SWAGGER_PATH = 'docs';

/**
 * The published OpenAPI document for a running application.
 *
 * Exported because P35's contract test (PDD §18, "OpenAPI schema tests for
 * public API tiers") compares the *shipped* schema against a committed
 * snapshot, and a test that rebuilt the document with its own
 * `DocumentBuilder` would be asserting on a lookalike: a title, a version or an
 * auth scheme changed here would not reach it, and the contract snapshot would
 * agree with itself while disagreeing with what clients fetch from `/docs`.
 */
export const buildOpenApiDocument = (app: INestApplication): OpenAPIObject =>
  applyGlobalResponses(
    SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle('JEIGER API')
        .setDescription('Consumer, Business/Organizer Dashboard and Super Admin surfaces.')
        .setVersion('1')
        .addBearerAuth()
        // P91 · the public API's credential (`ApiKeyGuard`): a key in this header,
        // or a key or OAuth token as a Bearer. Each tier's own document is
        // `GET /api/v1/public/openapi.json`.
        .addApiKey({ type: 'apiKey', in: 'header', name: 'x-jeiger-api-key' }, 'apiKey')
        .build(),
      {
        // The error envelope is referenced by `applyGlobalResponses` rather than
        // by a decorator on any handler, so nothing would pull it into
        // `components.schemas` — and a `$ref` to a schema that is not there is a
        // document no generator can read.
        extraModels: [ErrorResponseDto, FieldErrorDto],
      },
    ),
  );

/**
 * @param rootModule Overridden only by tests, which pass a module importing
 * {@link AppModule} plus a probe controller. Taking the root module as a
 * parameter is what lets a test exercise *this* function — the real pipe,
 * filter, guards and versioning — rather than a hand-assembled lookalike that
 * can drift from it.
 */
export async function createApp(rootModule: Type = AppModule): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(rootModule, {
    // Hold Nest's own boot logs until the pino logger is resolved, so the very
    // first lines are the same JSON as every later one.
    bufferLogs: true,
    /*
     * Keep the unparsed request body on `request.rawBody` (P26).
     *
     * Stripe signs the exact bytes it sent, so `StripeWebhookController` cannot
     * verify a signature against a re-serialised object — the whitespace
     * differs and every delivery fails. This flag is what makes the raw copy
     * available, and it is set *here* rather than with a route-scoped parser
     * because `@nestjs/platform-express` implements it by attaching a `verify`
     * hook to the body parsers it builds (`getBodyParserOptions`), including
     * the one `useBodyParser('json', …)` installs below.
     *
     * The cost is a second copy of each request body in memory, bounded by the
     * 256 kB limit on the next line. That is the price of the one security
     * control in the payment path being real.
     */
    rawBody: true,
  });

  app.useLogger(app.get(Logger));

  const env = app.get(EnvService);
  const isProduction = env.isProduction;

  // Behind the NGINX ingress the socket peer is the ingress, so without this
  // every client would share one rate-limit bucket and every log line would
  // record the same IP. One hop: the ingress, and nothing else is trusted.
  app.set('trust proxy', 1);

  app.use(
    helmet({
      // swagger-ui bootstraps itself with an inline script, which the default
      // CSP's `script-src 'self'` forbids. Rather than weaken the policy
      // globally, the relaxation is tied to the same condition that serves the
      // UI at all: it does not exist in production, which
      // `test/production-mode.e2e.test.ts` asserts on the response header.
      contentSecurityPolicy: isProduction
        ? undefined
        : {
            // Only script-src differs from helmet's default; the rest of the
            // policy is left alone.
            directives: { 'script-src': ["'self'", "'unsafe-inline'"] },
          },
      // The API is called cross-origin by the web apps; COEP would break that
      // without buying anything, since the API serves no documents.
      crossOriginEmbedderPolicy: false,
    }),
  );

  // TASK-109a2 (ASVS 8.1.1): a response to somebody is never cached. See
  // `security/no-store.ts` for why this is middleware.
  app.use(authenticatedNoStore);

  // Explicit allow-list, never `*` (CLAUDE.md, Absolute prohibitions).
  app.enableCors({
    origin: env.get('CORS_ALLOWED_ORIGINS'),
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-Request-Id'],
    exposedHeaders: ['X-Request-Id'],
    maxAge: 600,
  });

  // A body far larger than any JSON payload we accept is an attack, not a
  // request; media goes to S3 through signed URLs, never through this parser.
  app.useBodyParser('json', { limit: '256kb' });
  app.useBodyParser('urlencoded', { limit: '256kb', extended: true });
  // TASK-174: Amazon SNS posts `text/plain`, and only this path takes it — as
  // the exact string signed (`SesEventsController`). Nowhere else does a text
  // body reach a handler, so no DTO ever meets a string.
  app.use(SES_EVENTS_PATH, express.text({ type: 'text/plain', limit: '256kb' }));

  // `/api` + URI versioning => `/api/v1/...` (PDD §14).
  //
  // The leading slash is load-bearing. Nest stores the prefix verbatim
  // (`ApplicationConfig#setGlobalPrefix`) and the Express adapter mounts the
  // 404 handler with `this.use(prefix, router)`; under Express 5 /
  // path-to-regexp v8 a mount path of `api` compiles to a pattern that never
  // matches, so an unknown path under the prefix would fall through to
  // Express's own HTML error page instead of this app's error envelope.
  app.setGlobalPrefix('/api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });

  /*
   * The Socket.IO adapter for PDD §14's two namespaces, set before `init()`
   * because that is when Nest instantiates the gateways.
   *
   * It exists as a subclass rather than the default `IoAdapter` for two reasons
   * a decorator cannot cover: the CORS allow-list is an environment value, and
   * a Socket.IO room lives inside one process unless a cross-process adapter
   * says otherwise — which on an HPA'd deployment means two people on different
   * pods holding a conversation neither of them sees. `socket-io.adapter.ts`
   * has the whole argument.
   */
  const wsAdapter = new JeigerIoAdapter(app);
  wsAdapter.connectToRedis();
  app.useWebSocketAdapter(wsAdapter);

  app.useGlobalPipes(createValidationPipe());
  app.useGlobalInterceptors(new ClassSerializerInterceptor(app.get(Reflector)));
  app.useGlobalFilters(new AllExceptionsFilter());

  // Never in production: the schema is a map of every endpoint and every field
  // name, which is reconnaissance for anyone who does not already have it.
  if (!isProduction) {
    SwaggerModule.setup(SWAGGER_PATH, app, buildOpenApiDocument(app));
  }

  // Nest mounts its own 404 handler *under* the global prefix, so a request to
  // a path outside `/api` (and outside `/docs`) would otherwise be answered by
  // Express's HTML error page — a different shape and a different framework
  // fingerprint from every other error this service returns. Routes are only
  // registered during `init()`, so this terminal handler has to be added after
  // it and before `listen()`, or it would shadow every real route.
  await app.init();
  app.use((request: Request & { id?: string }, response: Response) => {
    const requestId = typeof request.id === 'string' ? request.id : undefined;
    const { status, body } = toErrorResponse(
      new NotFoundException(`Cannot ${request.method} ${request.url}`),
      requestId,
    );
    response.status(status).json(body);
  });

  // SIGTERM from the kubelet must drain in-flight requests and close the
  // BullMQ/stores connections added in P05.
  app.enableShutdownHooks();

  return app;
}
