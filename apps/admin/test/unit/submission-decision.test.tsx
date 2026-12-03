/**
 * The submission decision form (TASK-253, TASK-254 · `BIZ-2`). An unverified
 * contact address never blocks Approve: on prod a page opened before the link
 * was clicked kept a disabled Approve, and two presses sent nothing and said
 * nothing. Since TASK-254 an early Approve is held by the service and applied
 * the moment the address is proven, and the form says exactly that.
 */

import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/actions/businesses.actions', () => ({ decideSubmissionAction: vi.fn() }));

const { SubmissionDecision } = await import('@/components/businesses/submission-decision');

const ID = '11111111-1111-4111-8111-111111111111';

function draw(props: {
  kind: string;
  emailVerified: boolean;
  approvalHeld?: boolean;
  decided?: boolean;
}) {
  return render(
    <SubmissionDecision
      submissionId={ID}
      suggestedDuplicateId={undefined}
      csrfField={null}
      {...props}
    />,
  );
}

const note = (container: HTMLElement) =>
  container.querySelector('[data-slot="submission-unverified"]');

describe('SubmissionDecision', () => {
  it('keeps Approve pressable while the address is unconfirmed, and says approving now is fine', () => {
    const { container } = draw({ kind: 'add', emailVerified: false });
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
    expect(note(container)).toHaveTextContent(/goes live the moment they open it/u);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says an approval is already waiting on the address', () => {
    const { container } = draw({ kind: 'claim', emailVerified: false, approvalHeld: true });
    expect(note(container)).toHaveTextContent(/nothing more is needed here/u);
    expect(screen.getByRole('button', { name: 'Reject' })).toBeEnabled();
  });

  it('draws no note once the address is verified', () => {
    const { container } = draw({ kind: 'claim', emailVerified: true });
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
    expect(note(container)).toBeNull();
  });

  it('draws no address note for a kind that needs no address', () => {
    const { container } = draw({ kind: 'name_change', emailVerified: false });
    expect(note(container)).toBeNull();
  });

  it('disables every decision once the submission is decided', () => {
    draw({ kind: 'add', emailVerified: true, decided: true });
    for (const name of ['Approve', 'Ask for more', 'Reject']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
  });
});
