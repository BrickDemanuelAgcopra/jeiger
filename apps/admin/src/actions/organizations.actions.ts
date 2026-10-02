'use server';

/**
 * §40 Enterprise & Networks ▸ Brands/Organizations — suspend and reinstate
 * (P101f · `ADS-3`; ADR-141 §1). `permission.enterprise.manage`, audited by
 * the API inside the decision's transaction. A decision the page no longer
 * shows (somebody decided first) is refused here before the API is asked, and
 * success redirects to the organization's page saying what it now is.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  ORGANIZATION_DECISION_SOURCES,
  ORGANIZATION_STATUSES,
  OrganizationDecisionInputSchema,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  ORGANIZATIONS_PATH,
  organizationDecidedHref,
  organizationPath,
} from '@/lib/organization-consoles';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const IdSchema = z.uuid();

export async function decideOrganizationAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.enterprise.manage');
  if (!guard.ok) return guard;

  const organizationId = IdSchema.safeParse(form.get('organizationId'));
  if (!organizationId.success) return failure('That organization could not be identified.');

  const note = String(form.get('note') ?? '').trim();
  const parsed = OrganizationDecisionInputSchema.safeParse({
    decision: String(form.get('decision') ?? ''),
    ...(note.length === 0 ? {} : { note }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That decision could not be recorded.');

  const from = ORGANIZATION_STATUSES.find((status) => status === String(form.get('from') ?? ''));
  if (from !== undefined && ORGANIZATION_DECISION_SOURCES[parsed.data.decision] !== from) {
    return failure('That organization has already moved on. Reload the page and look again.');
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/organizations/${organizationId.data}/decision`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
    }
    return failure('That decision could not be recorded.');
  }

  revalidatePath(ORGANIZATIONS_PATH);
  revalidatePath(organizationPath(organizationId.data));
  // `redirect` throws, so it stays outside the `try`.
  redirect(organizationDecidedHref(organizationId.data, parsed.data.decision));
}
