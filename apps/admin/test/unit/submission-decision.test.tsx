/**
 * The submission decision form (TASK-253 · `BIZ-2`). An unverified contact
 * address is the state the page was rendered with, not the state when Approve
 * is pressed: the service re-checks it, so Approve stays pressable and the
 * address is a warning. On prod a page opened before the link was clicked kept
 * a disabled Approve, and two presses sent nothing and said nothing.
 */

import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/actions/businesses.actions', () => ({ decideSubmissionAction: vi.fn() }));

const { SubmissionDecision } = await import('@/components/businesses/submission-decision');

const ID = '11111111-1111-4111-8111-111111111111';

function draw(props: { kind: string; emailVerified: boolean; decided?: boolean }) {
  return render(
    <SubmissionDecision
      submissionId={ID}
      suggestedDuplicateId={undefined}
      csrfField={null}
      {...props}
    />,
  );
}

describe('SubmissionDecision', () => {
  it('keeps Approve pressable while the address read as unverified, and says so', () => {
    draw({ kind: 'add', emailVerified: false });
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
    expect(screen.getByRole('alert')).toHaveTextContent(/When this page loaded/u);
  });

  it('draws no warning once the address is verified', () => {
    draw({ kind: 'claim', emailVerified: true });
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('draws no address warning for a kind that needs no address', () => {
    draw({ kind: 'name_change', emailVerified: false });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('disables every decision once the submission is decided', () => {
    draw({ kind: 'add', emailVerified: true, decided: true });
    for (const name of ['Approve', 'Ask for more', 'Reject']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
  });
});
