import 'server-only';

/**
 * `GET /me/data-licensing/consent` — whether this person's activity may be
 * counted in licensed, anonymised datasets, and the rule that decides what
 * no answer means (TASK-106r · `MON-3`; PRD §12 q1117).
 *
 * Parsed with the contracts wire schema (P51). `undefined` for any failure:
 * the privacy page draws its other sections and says this one could not be
 * read, rather than drawing a switch in a state nobody stored.
 */

import { DataLicensingConsentSchema, type DataLicensingConsent } from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

export async function dataLicensingConsent(): Promise<DataLicensingConsent | undefined> {
  const token = await accessToken();
  if (token === undefined) return undefined;
  try {
    const parsed = DataLicensingConsentSchema.safeParse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        path: '/me/data-licensing/consent',
        accessToken: token,
      }),
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
