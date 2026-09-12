/**
 * Trust & Safety ▸ History (`TS-1`, `CFG-2`, feature map §38, §40).
 *
 * Every moderation decision, from `admin_audit` — which is append-only by
 * database trigger, so nothing here can be edited or removed by anybody,
 * including whoever made the decision.
 *
 * ## Two entity types, because enforcement touches two things
 *
 * A case action is filed under `case`; an account-level enforcement — a
 * suspension, a ban, a restriction lift — is filed under `user`, because that
 * is what an auditor asking "what happened to this account" queries by. Reading
 * both is what makes this screen the whole picture rather than half of it.
 */

import type { Metadata } from 'next';

import { HistoryPanel } from '@/components/history-panel';
import { PageHeader } from '@/components/panel';
import { AUDIT_ENTITY_TYPES } from '@/lib/server/audit';

export const metadata: Metadata = { title: 'History' };

export default function TrustHistoryPage(): React.JSX.Element {
  return (
    <>
      <PageHeader
        title="History"
        description="Every moderation and enforcement decision, newest first, with the reason recorded at the time and both sides of what changed."
      />
      <HistoryPanel
        title="Decisions"
        description="Case actions and account-level enforcement. admin_audit is append-only by database trigger — an empty history means nobody has acted, never that a record was removed."
        entityTypes={[AUDIT_ENTITY_TYPES.case, AUDIT_ENTITY_TYPES.user]}
      />
    </>
  );
}
