/**
 * Services Marketplace ▸ Leads ▸ Credit requests — the console's pure
 * vocabulary (TASK-323 · `SVC-2`), held to the contracts catalogue in both
 * directions, and to the controller its page and action call.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { LEAD_CREDIT_REASONS, LEAD_CREDIT_STATUSES } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  LEAD_CREDITS_PATH,
  LEAD_CREDIT_DECIDED,
  LEAD_CREDIT_REASON_LABELS,
  LEAD_CREDIT_STATUS_LABELS,
  SERVICES_CONSOLES,
  leadCreditDecidedOf,
} from '@/lib/services-consoles';

describe('the lead credit console', () => {
  it('words every reason and every status, and nothing else', () => {
    expect(Object.keys(LEAD_CREDIT_REASON_LABELS).toSorted()).toEqual(
      [...LEAD_CREDIT_REASONS].toSorted(),
    );
    expect(Object.keys(LEAD_CREDIT_STATUS_LABELS).toSorted()).toEqual(
      [...LEAD_CREDIT_STATUSES].toSorted(),
    );
  });

  it('offers no reason that amounts to "they did not hire me"', () => {
    for (const reason of LEAD_CREDIT_REASONS) {
      expect(reason).not.toMatch(/hire|answer|respon|price|lost/u);
    }
  });

  it('reads a decision back through its closed list only', () => {
    for (const key of Object.keys(LEAD_CREDIT_DECIDED)) {
      expect(leadCreditDecidedOf(key)).toBe(
        LEAD_CREDIT_DECIDED[key as keyof typeof LEAD_CREDIT_DECIDED],
      );
    }
    expect(leadCreditDecidedOf('pending')).toBeUndefined();
    expect(leadCreditDecidedOf('constructor')).toBeUndefined();
    expect(leadCreditDecidedOf(undefined)).toBeUndefined();
  });

  it('sits under Leads and edits its window beside the lead rules', () => {
    expect(LEAD_CREDITS_PATH).toBe('/services-marketplace/leads/credit-requests');
    expect(SERVICES_CONSOLES.matching.keys).toContain('services.lead_credit_rules');
  });

  it('calls routes the API has, each under the permission its half needs', () => {
    const controller = readFileSync(
      resolve(
        import.meta.dirname,
        '../../../api/src/modules/services/admin-services.controller.ts',
      ),
      'utf8',
    );
    expect(controller).toMatch(/@Get\('lead-credit-requests'\)\s+@RequiresPermission\(READ\)/u);
    expect(controller).toMatch(
      /@Post\('lead-credit-requests\/:leadId\/decision'\)\s+@HttpCode\(HttpStatus\.OK\)\s+@RequiresPermission\(MANAGE\)/u,
    );
  });
});
