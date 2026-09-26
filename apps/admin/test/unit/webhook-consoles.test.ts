/**
 * Integrations ▸ Webhooks — the one control drawn from a rule, and the query
 * readers (P91d · TASK-091d; ADR-120).
 */

import { describe, expect, it } from 'vitest';
import {
  WEBHOOK_DELIVERY_STATUSES,
  WEBHOOK_ENDPOINT_STATUSES,
  WEBHOOK_OWNER_TYPES,
  WEBHOOK_SIGNATURE_HEADER,
} from '@jeiger/contracts';

import {
  SIGNATURE_HELP,
  canRedeliver,
  deliveryCursorParam,
  deliveryStatusParam,
  errorCursorParam,
  ownerTypeParam,
  webhookEndpointPath,
} from '../../src/lib/webhook-consoles';

describe('canRedeliver', () => {
  /*
   * `WebhookEndpointService.redeliver` answers 409 `wrong_state` for a pending
   * delivery and for any delivery of a disabled endpoint. Swept, so a status
   * added to either catalogue is decided here on purpose.
   */
  it.each(
    WEBHOOK_DELIVERY_STATUSES.flatMap((delivery) =>
      WEBHOOK_ENDPOINT_STATUSES.map((endpoint) => [delivery, endpoint] as const),
    ),
  )('delivery %s, endpoint %s', (delivery, endpoint) => {
    expect(canRedeliver({ status: delivery }, { status: endpoint })).toBe(
      delivery !== 'pending' && endpoint === 'active',
    );
  });
});

describe('query readers', () => {
  it('reads only catalogued owner types and delivery statuses', () => {
    for (const owner of WEBHOOK_OWNER_TYPES) expect(ownerTypeParam(owner)).toBe(owner);
    for (const status of WEBHOOK_DELIVERY_STATUSES)
      expect(deliveryStatusParam(status)).toBe(status);
    expect(ownerTypeParam('everyone')).toBeUndefined();
    expect(deliveryStatusParam(['failed'])).toBeUndefined();
  });

  it('reads a cursor only in the shape the API mints and validates', () => {
    expect(deliveryCursorParam('1790000000000.0d9c56bb-623d-4a5b-82bc-5b315b6733bf')).toBeDefined();
    expect(deliveryCursorParam('1790000000000.x')).toBeUndefined();
    expect(errorCursorParam('1790000000000.42')).toBe('1790000000000.42');
    expect(errorCursorParam('1790000000000.42;drop')).toBeUndefined();
  });

  it('escapes an endpoint id into its path', () => {
    expect(webhookEndpointPath('a/b')).toBe('/integrations/webhooks/a%2Fb');
  });
});

describe('the verification help', () => {
  it('names the header the deliveries carry', () => {
    expect(SIGNATURE_HELP.header).toBe(WEBHOOK_SIGNATURE_HEADER);
    expect(SIGNATURE_HELP.sentence).toContain('v1=');
  });
});
