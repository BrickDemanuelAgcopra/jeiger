/**
 * Money (feature map §28, §40 ▸ Money; P95 · TASK-095). Five children shipped
 * with their features (Gifts at P76; Cost-Share Settlements, Refunds, Payouts
 * and Disputes at P77); P95 adds Transactions, Tickets/Dues/Donations and
 * Revenue and the section itself.
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Money' };

export default async function MoneyPage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/money"
      description="Every movement of money the ledger holds, what it was for, what came back, and what the platform earned."
    />
  );
}
