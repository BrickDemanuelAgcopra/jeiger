'use client';

/**
 * A listing's booking link to another site, counted when it is followed
 * (TASK-339 · `MON-6`).
 *
 * It stays an ordinary link: the address is the one the listing's own read
 * gave the page, it opens in a new tab whether or not the count is written,
 * and with scripts off it still works, uncounted. The count is asked for once
 * per page view — the token is made at the first tap and reused, and the API
 * records a token once.
 */

import { useRef } from 'react';
import type { OutboundClickKind } from '@jeiger/contracts';

import { recordClickOut } from '@/actions/click-out.actions';

export function OutboundLink({
  href,
  csrf,
  businessId,
  kind,
  className,
  children,
  'data-testid': testId,
}: {
  readonly href: string;
  readonly csrf: string;
  readonly businessId: string;
  readonly kind: OutboundClickKind;
  readonly className?: string;
  readonly children: React.ReactNode;
  readonly 'data-testid'?: string;
}): React.JSX.Element {
  const token = useRef<string | null>(null);
  return (
    <a
      href={href}
      target="_blank"
      // `sponsored` is not claimed: nobody pays JEIGER for this link.
      rel="noopener noreferrer nofollow"
      className={className}
      data-testid={testId}
      onClick={() => {
        token.current ??= crypto.randomUUID();
        void recordClickOut({ csrf, businessId, kind, token: token.current });
      }}
    >
      {children}
    </a>
  );
}
