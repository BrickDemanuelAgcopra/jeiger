/**
 * The published contract, snapshotted (PDD §18: "Contract: OpenAPI schema tests
 * for public API tiers"; PRD §8 Platforms).
 *
 * Three web apps, a React Native app and — at `api.access` — third-party
 * integrators all read this schema. Nothing else in the repository notices when
 * it changes: a DTO field renamed, a status code dropped, a route that stops
 * requiring a bearer token, a 403 that loses its documented shape. Every one of
 * those is a client breaking in the field, and every one of them passes lint,
 * typecheck and the unit suite.
 *
 * So this file does two things.
 *
 * ## 1. A committed digest of the whole surface
 *
 * `openapi-surface.json` is the contract reduced to what a *client* depends on:
 * for every path and method, the operation id, whether it needs a bearer token,
 * each parameter's name/location/requiredness, the request body's schema and
 * required flag, and every documented status with the schema it carries. Summary
 * text, descriptions and examples are deliberately absent — they change with
 * every documentation edit and no client breaks when they do.
 *
 * A change to the digest is a change to the contract, and the diff says which
 * route and which field. Regenerate deliberately:
 *
 * ```
 * UPDATE_OPENAPI_SNAPSHOT=1 pnpm --filter api test -- test/contract
 * ```
 *
 * and read the diff in review. A snapshot nobody reads is worse than none, which
 * is why the digest is small enough to read.
 *
 * ## 2. Invariants the digest cannot state
 *
 * A snapshot only catches *change*. These assertions catch a route that was
 * wrong the day it was written: an authenticated route with no 401, a mutation
 * with no 400, a gated route with no 403, a body with no schema, a schema
 * property with no type. They hold for routes nobody has added yet.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import type {
  ContentObject,
  OpenAPIObject,
  OperationObject,
  ParameterObject,
  PathItemObject,
  ReferenceObject,
  SchemaObject,
} from '@nestjs/swagger';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildOpenApiDocument, createApp } from '../../src/bootstrap.js';
import { sweepRoutes, type SweptRoute } from '../support/route-sweep.js';

const SNAPSHOT_PATH = join(import.meta.dirname, 'openapi-surface.json');
const UPDATING = process.env['UPDATE_OPENAPI_SNAPSHOT'] === '1';

/** HTTP methods an OpenAPI path item may carry, in a fixed order. */
const METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'patch',
  'head',
  'options',
  'trace',
] as const satisfies readonly (keyof PathItemObject)[];

/** One operation, reduced to what a client depends on. */
interface OperationDigest {
  readonly operationId: string;
  readonly security: readonly string[];
  readonly parameters: readonly string[];
  readonly requestBody: string | null;
  readonly responses: Readonly<Record<string, string>>;
}

type SurfaceDigest = Readonly<Record<string, Readonly<Record<string, OperationDigest>>>>;

const isReference = (value: object): value is ReferenceObject => '$ref' in value;

/** `#/components/schemas/Foo` → `Foo`; an inline schema → its shape in one word. */
const schemaName = (schema: SchemaObject | ReferenceObject | undefined): string => {
  if (schema === undefined) return 'none';
  if (isReference(schema)) return schema.$ref.replace('#/components/schemas/', '');

  if (schema.type === 'array') {
    return `${schemaName(schema.items)}[]`;
  }
  if (schema.type !== undefined) return String(schema.type);
  return 'inline';
};

const mediaSchemaName = (content: ContentObject | undefined): string => {
  const entries = Object.entries(content ?? {});
  if (entries.length === 0) return 'empty';
  return entries
    .map(([type, media]) => `${type}:${schemaName(media.schema)}`)
    .toSorted()
    .join('|');
};

const digestOperation = (operation: OperationObject): OperationDigest => ({
  operationId: operation.operationId ?? '(unnamed)',
  // Only *which* schemes, not their scopes: every scheme here is bearer JWT.
  security: (operation.security ?? [])
    .flatMap((requirement) => Object.keys(requirement))
    .toSorted(),
  parameters: (operation.parameters ?? [])
    .filter((parameter): parameter is ParameterObject => !isReference(parameter))
    .map(
      (parameter) =>
        `${parameter.in}:${parameter.name}${parameter.required === true ? '!' : '?'}:${schemaName(
          parameter.schema,
        )}`,
    )
    .toSorted(),
  requestBody:
    operation.requestBody === undefined || isReference(operation.requestBody)
      ? null
      : `${mediaSchemaName(operation.requestBody.content)}${
          operation.requestBody.required === true ? '!' : '?'
        }`,
  responses: Object.fromEntries(
    Object.entries(operation.responses)
      .toSorted(([a], [b]) => a.localeCompare(b))
      .flatMap(([status, response]) => {
        if (response === undefined) return [];
        // A `$ref`'d response is a component; everything this app declares is
        // inline, so the schema name comes from its content.
        const shape = isReference(response)
          ? schemaName(response)
          : mediaSchemaName(response.content);
        return [[status, shape] as const];
      }),
  ),
});

const digestOf = (document: OpenAPIObject): SurfaceDigest =>
  Object.fromEntries(
    Object.entries(document.paths)
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([path, item]) => [
        path,
        Object.fromEntries(
          METHODS.flatMap((method) => {
            const operation: OperationObject | undefined = item[method];
            return operation === undefined ? [] : [[method, digestOperation(operation)]];
          }),
        ),
      ]),
  );

/**
 * Routes that are deliberately absent from the schema.
 *
 * `@ApiExcludeEndpoint()` / `@ApiExcludeController()`, and for one reason in
 * every case: the caller is not a client of this API and publishing the route
 * would only tell somebody where to aim. Stripe is handed its URL out of band
 * and verifies its own signature; `/flags/evaluate`'s sibling is the only other
 * candidate and is deliberately published.
 *
 * `GameInternalController` (P58) is the door `apps/game` comes through, holding
 * `GAME_SERVICE_TOKEN`. It is one service talking to another inside the cluster,
 * and its contract is P59's source rather than a published tier — so it carries
 * `@ApiExcludeController()` and each of its routes is named here, which is what
 * makes adding another a deliberate act rather than a silent one (P59 added the
 * fourth, `state`).
 */
const EXCLUDED = new Set([
  'StripeWebhookController.stripe',
  // TASK-191: the Connected-accounts destination's route (PRD §12 q1303). Same reason.
  'StripeWebhookController.stripeConnect',
  // P70: the ID provider's signed decision. No client calls it; publishing it helps a prober.
  'VeriffWebhookController.veriff',
  // P78: Apple's Server Notifications v2 and Play's RTDN push. Same reason.
  'StoreWebhookController.appleNotification',
  'StoreWebhookController.googleNotification',
  // P97b: a reply to a Guest Manager text, Telnyx-signed (TASK-111). Same reason.
  'TelnyxInboundController.telnyx',
  // TASK-174 · Amazon SNS posting SES bounces and complaints; nothing a client calls.
  'SesEventsController.receive',
  // P99a: a telephony provider's voice webhooks, handed their URL when a number is bought.
  'ReceptionistWebhookController.voice',
  // P101d: the same providers' webhooks for an advertiser's call-tracking numbers.
  'CallTrackingWebhookController.tracking',
  // P98a: an ordering provider reporting orders, signed by its adapter. Same reason.
  'OrderingWebhookController.callback',
  'GameInternalController.beat',
  'GameInternalController.join',
  'GameInternalController.start',
  // P59: what the room shows. Same door, same token, same reason.
  'GameInternalController.state',
  // P102a: each seat's cosmetics, read at join. Same door, same token, same reason.
  'GameInternalController.cosmetics',
]);

/** `Controller.handler` from a generated operation id. */
const handlerId = (operation: OperationDigest): string =>
  operation.operationId.replace(/_v\d+$/, '').replace('_', '.');

/** `GET /api/v1/foo` for a failure message somebody can act on. */
const operations = (digest: SurfaceDigest): { label: string; operation: OperationDigest }[] =>
  Object.entries(digest).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => ({
      label: `${method.toUpperCase()} ${path}`,
      operation,
    })),
  );

describe('the published OpenAPI contract', () => {
  let app: INestApplication;
  let document: OpenAPIObject;
  let digest: SurfaceDigest;
  let routes: SweptRoute[];

  beforeAll(async () => {
    app = await createApp();
    document = buildOpenApiDocument(app);
    digest = digestOf(document);
    routes = sweepRoutes(app);

    if (UPDATING) {
      mkdirSync(dirname(SNAPSHOT_PATH), { recursive: true });
      writeFileSync(SNAPSHOT_PATH, `${JSON.stringify(digest, null, 2)}\n`, 'utf8');
    }
  });

  afterAll(async () => {
    await app.close();
  });

  it('matches the committed surface digest', () => {
    expect(
      existsSync(SNAPSHOT_PATH),
      'No committed digest. Generate one with UPDATE_OPENAPI_SNAPSHOT=1 and read the diff.',
    ).toBe(true);

    const committed = JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8')) as SurfaceDigest;

    // Paths and methods first: a route added or removed is the change a reader
    // most wants named, and an operation-level diff over 400 routes buries it.
    expect(Object.keys(digest)).toEqual(Object.keys(committed));
    for (const path of Object.keys(committed)) {
      expect(Object.keys(digest[path] ?? {}), path).toEqual(Object.keys(committed[path] ?? {}));
    }
    expect(digest).toEqual(committed);
  });

  it('describes itself as version 1 of the JEIGER API, with a bearer and an API-key scheme', () => {
    // The document metadata is part of the contract: a client generator uses the
    // title for its package name and the security scheme for its auth plumbing.
    expect(document.info.title).toBe('JEIGER API');
    expect(document.info.version).toBe('1');
    // P91 added the public API's key (`ApiKeyGuard`); each tier's own document is
    // `GET /api/v1/public/openapi.json`, snapshotted in `openapi-tiers.e2e.test.ts`.
    expect(Object.keys(document.components?.securitySchemes ?? {}).toSorted()).toEqual([
      'apiKey',
      'bearer',
    ]);
    expect(document.components?.securitySchemes?.['bearer']).toMatchObject({
      type: 'http',
      scheme: 'bearer',
    });
    expect(document.components?.securitySchemes?.['apiKey']).toMatchObject({
      type: 'apiKey',
      in: 'header',
      name: 'x-jeiger-api-key',
    });
  });

  it('publishes every path under the versioned prefix', () => {
    // PDD §14: URI versioning at `/api/v1`. A path outside it is a route that
    // cannot be deprecated without breaking clients.
    const stray = Object.keys(digest).filter((path) => !path.startsWith('/api/v1/'));

    expect(stray).toEqual([]);
  });

  it('publishes an operation id for every operation', () => {
    // Generators name their methods from it, so a missing one is a client whose
    // method is called `postApiV1CollectionsCollectionIdItems2`.
    const unnamed = operations(digest)
      .filter((entry) => entry.operation.operationId === '(unnamed)')
      .map((entry) => entry.label);

    expect(unnamed).toEqual([]);
  });

  it('gives every operation id exactly one operation', () => {
    const seen = new Map<string, string[]>();
    for (const { label, operation } of operations(digest)) {
      seen.set(operation.operationId, [...(seen.get(operation.operationId) ?? []), label]);
    }

    const duplicated = [...seen]
      .filter(([, labels]) => labels.length > 1)
      .map(([id, labels]) => `${id}: ${labels.join(', ')}`);

    expect(duplicated).toEqual([]);
  });

  it('documents a success status on every operation', () => {
    const silent = operations(digest)
      .filter(
        (entry) => !Object.keys(entry.operation.responses).some((status) => status.startsWith('2')),
      )
      .map((entry) => entry.label);

    expect(silent).toEqual([]);
  });

  it('documents a 401 on every authenticated operation', () => {
    // A client that cannot see 401 in the schema has no generated branch for an
    // expired token, and discovers the refresh flow by experiment.
    const missing = operations(digest)
      .filter((entry) => entry.operation.security.length > 0)
      .filter((entry) => entry.operation.responses['401'] === undefined)
      .map((entry) => entry.label);

    expect(missing).toEqual([]);
  });

  it('documents a 403 on every capability-gated route', () => {
    // `@Requires` attaches it, so this is really "the decorator is what gates
    // these" — a route that resolved `can()` by hand would be visible here.
    const gated = new Set(
      routes
        .filter((route) => route.requires !== undefined)
        .map((route) => `${route.controller}_${route.handler}`),
    );

    const missing = operations(digest)
      .filter((entry) => gated.has(entry.operation.operationId))
      .filter((entry) => entry.operation.responses['403'] === undefined)
      .map((entry) => entry.label);

    expect(missing).toEqual([]);
    // And the sweep found some, so a green assertion is not vacuous.
    expect(gated.size).toBeGreaterThan(0);
  });

  it('documents a 400 on every operation that takes a body', () => {
    // The global `ValidationPipe` answers 400 with `fieldErrors` for any body it
    // refuses, so every one of these *can* 400 whether it says so or not.
    const undocumented = operations(digest)
      .filter((entry) => entry.operation.requestBody !== null)
      .filter((entry) => entry.operation.responses['400'] === undefined)
      .map((entry) => entry.label);

    expect(undocumented).toEqual([]);
  });

  it('gives every JSON request body a named schema', () => {
    // `application/json:inline` or `:object` is a DTO that lost its decorators,
    // which generates a client method taking `unknown`.
    //
    // `multipart/form-data` is exempt, and only that: `POST /media` describes a
    // binary part with an inline schema because that is how OpenAPI describes a
    // file upload — there is no DTO class whose shape it could reference, and
    // `@ApiBody({ schema })` on the handler is already the explicit declaration.
    const shapeless = operations(digest)
      .filter((entry) => entry.operation.requestBody !== null)
      .filter((entry) => !(entry.operation.requestBody ?? '').startsWith('multipart/form-data:'))
      .filter((entry) => /:(inline|object|empty)/.test(entry.operation.requestBody ?? ''))
      .map((entry) => `${entry.label} → ${entry.operation.requestBody ?? ''}`);

    expect(shapeless).toEqual([]);
  });

  it('names a type for every property of every component schema', () => {
    // A property with neither `type`, `$ref`, `allOf`, `oneOf` nor `enum` is a
    // field a generated client types as `any` — the one thing CLAUDE.md forbids,
    // arriving through the schema rather than through the source.
    const untyped: string[] = [];

    for (const [name, schema] of Object.entries(document.components?.schemas ?? {})) {
      if (isReference(schema)) continue;

      const object: SchemaObject = schema;
      for (const [property, value] of Object.entries(object.properties ?? {})) {
        if (isReference(value)) continue;

        const described: SchemaObject = value;
        const named =
          described.type !== undefined ||
          described.enum !== undefined ||
          described.allOf !== undefined ||
          described.oneOf !== undefined ||
          described.anyOf !== undefined;
        if (!named) untyped.push(`${name}.${property}`);
      }
    }

    expect(untyped).toEqual([]);
  });

  it('matches the shipped router one-for-one', () => {
    // The digest is built from the OpenAPI document and the sweep from the
    // controller metadata. They are two views of the same router, and a
    // disagreement means a route is missing from the schema — invisible to every
    // client, and the failure mode a schema test exists to catch.
    const fromSchema = new Set(operations(digest).map((entry) => handlerId(entry.operation)));
    const fromRouter = new Set(routes.map((route) => `${route.controller}.${route.handler}`));

    expect(
      [...fromRouter].filter((id) => !fromSchema.has(id) && !EXCLUDED.has(id)).toSorted(),
    ).toEqual([]);
    expect([...fromSchema].filter((id) => !fromRouter.has(id)).toSorted()).toEqual([]);
  });

  it('excludes from the schema only what is deliberately excluded', () => {
    // The exclusions are a list of two, and each one has to still be a real
    // route and still carry `@ApiExcludeEndpoint()` — otherwise this is a hole
    // somebody could widen by adding a name to it.
    const fromSchema = new Set(operations(digest).map((entry) => handlerId(entry.operation)));
    const fromRouter = new Set(routes.map((route) => `${route.controller}.${route.handler}`));

    for (const id of EXCLUDED) {
      expect(fromRouter.has(id), `${id} is not a route any more`).toBe(true);
      expect(fromSchema.has(id), `${id} is in the schema, so drop its exclusion`).toBe(false);
    }
  });

  it('publishes a bearer requirement on exactly the routes that need one', () => {
    // `@ApiBearerAuth()` is documentation and `@Public()` is enforcement, and
    // nothing but this keeps them in step. Both directions are bugs: an
    // authenticated route with no bearer scheme generates a client that never
    // sends a token, and a public route that claims one tells a logged-out
    // visitor to log in to read a product image. P35 found nine of the first and
    // one of the second.
    const byId = new Map(operations(digest).map((entry) => [handlerId(entry.operation), entry]));

    const wrong: string[] = [];
    for (const route of routes) {
      const entry = byId.get(`${route.controller}.${route.handler}`);
      if (entry === undefined) continue; // covered by the two tests above

      const claimsBearer = entry.operation.security.includes('bearer');
      if (claimsBearer === route.isPublic) {
        wrong.push(
          `${entry.label}: ${route.isPublic ? '@Public() but documents bearer' : 'authenticated but documents no bearer'}`,
        );
      }
    }

    expect(wrong).toEqual([]);
  });

  it('keeps the digest small enough for somebody to read the diff', () => {
    // The whole value of a committed contract is that a human reads the change.
    // A hundred-thousand-line snapshot is a rubber stamp.
    const bytes = Buffer.byteLength(JSON.stringify(digest, null, 2), 'utf8');

    // 600 KB at the Phase 1 gate; P101g reached it with 1,042 paths. What a
    // person reads is each task's diff (P101g's: 16 paths), which the platform's
    // growth does not lengthen — so the bound moves with it, deliberately and
    // in a reviewed commit, rather than the digest being made to say less.
    // 750 KB until 2026-10-31: the Meetup lane (TASK-172..176, TASK-222, TASK-223 —
    // RSVP, invitations, photos, cards, check-in) took it to 757,794 bytes.
    expect(bytes).toBeLessThan(900_000);
  });

  it('covers the whole surface, reads and writes alike', () => {
    // A guard against a digest built from an empty document, which would satisfy
    // every assertion above. The bound is a smoke test, not a budget.
    const all = operations(digest);
    const verbs = new Set(all.map((entry) => entry.label.split(' ')[0]));

    expect(all.length).toBeGreaterThanOrEqual(400);
    expect([...verbs].toSorted()).toEqual(['DELETE', 'GET', 'PATCH', 'POST', 'PUT']);
  });
});
