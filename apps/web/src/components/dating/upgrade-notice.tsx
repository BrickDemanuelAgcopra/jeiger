/**
 * What a gated dating control becomes when `can()` says no (P72).
 *
 * The sentence is chosen by the pipeline's **step**, never by a plan name
 * (CLAUDE.md: "plan/region conditionals in client code" are prohibited): `plan`
 * is an upgrade prompt, `flag`/`geo` say the feature is not available here, and
 * `mode` points at Date Mode. There is no link for `plan` yet: a denial's
 * `upgradePath` is a plan id, not a page, and the consumer plan screen is
 * TASK-094's.
 */

import Link from 'next/link';
import { useTranslations } from 'next-intl';

const REASONS = ['flag', 'geo', 'mode', 'plan', 'role', 'quota'] as const;

export function UpgradeNotice({
  feature,
  reason,
}: {
  /** The thing that is locked, already translated ("Backtrack"). */
  readonly feature: string;
  readonly reason: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('dating.upgrade');
  const key = (REASONS as readonly string[]).includes(reason ?? '') ? (reason as string) : 'other';

  return (
    <p className="type-body-sm text-foreground-muted" data-testid="upgrade-notice">
      {t(key, { feature })}{' '}
      {key === 'mode' ? (
        <Link href="/settings" className="text-foreground underline underline-offset-2">
          {t('modeLink')}
        </Link>
      ) : null}
    </p>
  );
}
