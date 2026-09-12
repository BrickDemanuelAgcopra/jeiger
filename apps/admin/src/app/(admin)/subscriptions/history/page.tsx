/**
 * Subscriptions ▸ History (`CFG-2`, feature map §29, §40).
 *
 * Every change to what JEIGER sells, from the one append-only table that holds
 * them. Four entity types, because a commercial change is rarely filed under
 * one: the plan itself, the entitlement matrix (also `plan`), a comped
 * subscription, and a coupon.
 *
 * `admin_audit` is append-only by database trigger, so an empty history means
 * nobody has changed anything — never that a record was removed. The panel says
 * so, because on a screen whose purpose is accountability an empty table has to
 * mean something definite.
 */

import type { Metadata } from 'next';

import { HistoryPanel } from '@/components/history-panel';
import { PageHeader } from '@/components/panel';
import { AUDIT_ENTITY_TYPES } from '@/lib/server/audit';

export const metadata: Metadata = { title: 'History' };

export default function SubscriptionsHistoryPage(): React.JSX.Element {
  return (
    <>
      <PageHeader
        title="History"
        description="Every plan, entitlement, subscription and coupon change, newest first, with both sides of each."
      />
      <HistoryPanel
        title="Commercial changes"
        description="Plans and their matrices, comped subscriptions, and coupons. A matrix edit is filed under the plan it belongs to."
        entityTypes={[
          AUDIT_ENTITY_TYPES.plan,
          AUDIT_ENTITY_TYPES.userSubscription,
          AUDIT_ENTITY_TYPES.coupon,
        ]}
      />
    </>
  );
}
