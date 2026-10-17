/**
 * TASK-108z · which `deployment.environment.name` a pod reports.
 *
 * `otel.ts` configures the resource with `deployment.environment.name` =
 * `NODE_ENV`, which is `production` in staging too. The chart now also passes
 * `deployment.environment.name=<global.env>` in `OTEL_RESOURCE_ATTRIBUTES`,
 * and the fix rests on the SDK's merge order. In `@opentelemetry/sdk-node`,
 * `start()` does `this._resource.merge(detectResources(...))`, and a merged
 * resource keeps the FIRST value of an attribute, putting the detected one
 * first. This holds both halves against the installed packages, so an upgrade
 * that changes either fails here.
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

import {
  defaultResource,
  detectResources,
  envDetector,
  resourceFromAttributes,
} from '@opentelemetry/resources';
import { ATTR_DEPLOYMENT_ENVIRONMENT_NAME } from '@opentelemetry/semantic-conventions';
import { afterEach, describe, expect, it } from 'vitest';

const previous = process.env['OTEL_RESOURCE_ATTRIBUTES'];

afterEach(() => {
  if (previous === undefined) delete process.env['OTEL_RESOURCE_ATTRIBUTES'];
  else process.env['OTEL_RESOURCE_ATTRIBUTES'] = previous;
});

/** The resource `otel.ts` configures, merged the way `NodeSDK.start()` merges it. */
function startedResource(): Record<string, unknown> {
  const configured = defaultResource().merge(
    resourceFromAttributes({ [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: 'production' }),
  );
  return configured.merge(detectResources({ detectors: [envDetector] })).attributes;
}

describe('deployment.environment.name', () => {
  it("is the chart's environment when OTEL_RESOURCE_ATTRIBUTES names one", () => {
    process.env['OTEL_RESOURCE_ATTRIBUTES'] =
      'service.instance.id=api-worker-1,k8s.namespace.name=staging,deployment.environment.name=staging';
    expect(startedResource()[ATTR_DEPLOYMENT_ENVIRONMENT_NAME]).toBe('staging');
  });

  it('is NODE_ENV when nothing overrides it (a local run)', () => {
    delete process.env['OTEL_RESOURCE_ATTRIBUTES'];
    expect(startedResource()[ATTR_DEPLOYMENT_ENVIRONMENT_NAME]).toBe('production');
  });

  it('rests on NodeSDK merging the detected resource into the configured one', () => {
    const require = createRequire(import.meta.url);
    const sdk = readFileSync(require.resolve('@opentelemetry/sdk-node/build/src/sdk.js'), 'utf8');
    expect(sdk).toContain(
      'this._resource = this._resource.merge((0, resources_1.detectResources)(internalConfig));',
    );
  });
});
