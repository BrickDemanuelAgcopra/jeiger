/**
 * `DOMAIN_TXT_RESOLVER` in production: the system resolver through
 * `node:dns/promises` (TASK-107a). The suites supply their own.
 */

import { resolveTxt } from 'node:dns/promises';

import type { DomainTxtResolver } from './brands.types.js';

export const systemTxtResolver: DomainTxtResolver = {
  resolveTxt: (name) => resolveTxt(name),
};
