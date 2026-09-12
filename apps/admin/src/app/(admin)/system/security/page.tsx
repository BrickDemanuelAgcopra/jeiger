/**
 * System ▸ Security (feature map §38 "security", §40).
 *
 * The `security.` and `privacy.` families of the configuration catalogue —
 * token lifetimes, the password floor, CAPTCHA, the internal-role 2FA rule and
 * the region-scoped lawful-basis settings.
 *
 * ## What is deliberately not here
 *
 * Argon2id's parameters, the throttle buckets and the signing-key rotation are
 * **constants in `apps/api`**, not config rows. They are security controls
 * rather than product rules, and a console that could weaken a password hash
 * without a deploy and a review is a console with one more way to be the
 * incident. `permission.security.manage` gates the screen; the API gates each
 * write again at `permission.config.edit`.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { PageHeader, Panel } from '@/components/panel';
import { SettingsScreen } from '@/components/config/settings-screen';
import { can } from '@/lib/operator';
import { listConfig } from '@/lib/server/config';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Security' };

export default async function SecurityPage(): Promise<React.JSX.Element> {
  const [session, settings] = await Promise.all([currentSession(), listConfig()]);
  if (session === undefined) notFound();

  return (
    <>
      <PageHeader
        title="Security"
        description="The security and privacy rules that are configuration rather than code."
      />

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        prefixes={['security.', 'privacy.', 'auth.']}
        emptyMessage="No security keys are catalogued."
      />

      <Panel title="Not configurable, on purpose">
        <ul className="list-disc space-y-1 pl-5 text-sm text-foreground-muted">
          <li>
            Argon2id&rsquo;s cost parameters. Weakening a password hash is a deploy and a review,
            not a form.
          </li>
          <li>
            The rate-limit buckets on <span className="font-mono">/auth/*</span>, OTP, invitations
            and <span className="font-mono">/games</span>.
          </li>
          <li>
            The Ed25519 signing keys, which rotate by remounting a volume — their{' '}
            <span className="font-mono">kid</span> is derived from the key itself.
          </li>
          <li>
            <span className="font-mono">ADMIN_IP_ALLOWLIST</span>, which is this console&rsquo;s own
            environment and not a platform rule.
          </li>
        </ul>
      </Panel>
    </>
  );
}
