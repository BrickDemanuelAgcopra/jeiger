import { errors } from '@opensearch-project/opensearch';
import { describe, expect, it } from 'vitest';

import { describeOpenSearchError } from '../../src/infra/opensearch/describe-error.js';

/** The client's own error, built the way its Transport builds one. */
function responseError(method: string, path: string, statusCode: number, body: unknown): Error {
  return new errors.ResponseError({
    body,
    statusCode,
    headers: {},
    warnings: null,
    meta: {
      context: null,
      name: 'opensearch-js',
      request: {
        params: { method, path, headers: { authorization: 'Basic c2VjcmV0' } },
        options: {},
        id: 1,
      },
      connection: null,
      attempts: 0,
      aborted: false,
    },
  } as never);
}

describe('describeOpenSearchError', () => {
  it('names the request and status of a refused HEAD, which the client calls only "Response Error"', () => {
    const error = responseError('HEAD', '/_alias/jeiger_staging_business_index', 403, '');
    expect(error.message).toBe('Response Error');
    expect(describeOpenSearchError(error)).toBe(
      'HEAD /_alias/jeiger_staging_business_index → 403: Response Error (no response body)',
    );
  });

  it('gives the error type and reason when there is a body', () => {
    const error = responseError('PUT', '/jeiger_staging_business_index-000001', 403, {
      error: {
        root_cause: [{ type: 'security_exception', reason: 'no permissions' }],
        type: 'security_exception',
        reason: 'no permissions for [indices:admin/create] and User [name=jeiger_api]',
      },
      status: 403,
    });
    expect(describeOpenSearchError(error)).toBe(
      'PUT /jeiger_staging_business_index-000001 → 403: security_exception: no permissions for [indices:admin/create] and User [name=jeiger_api]',
    );
  });

  it('never prints the request headers, and clips a long body', () => {
    const error = responseError('POST', '/x/_search', 500, 'y'.repeat(2000));
    const line = describeOpenSearchError(error);
    expect(line).not.toContain('Basic');
    expect(line).not.toContain('c2VjcmV0');
    expect(line).toHaveLength('POST /x/_search → 500: '.length + 500 + 1);
  });

  it('falls back to the message for an error without a response, and to String otherwise', () => {
    expect(describeOpenSearchError(new Error('connect ECONNREFUSED'))).toBe('connect ECONNREFUSED');
    expect(describeOpenSearchError('plain')).toBe('plain');
  });
});
