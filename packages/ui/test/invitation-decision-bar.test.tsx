import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { InvitationDecisionBar } from '../src/components/invitation-decision-bar.js';

describe('InvitationDecisionBar — form mode for a Server Action form (TASK-117k)', () => {
  it('makes Approve and Reject submit buttons, and keeps Counter-propose a plain button', () => {
    render(
      <form>
        <InvitationDecisionBar
          submitName="action"
          labels={{ approve: 'Aprobar', counter: 'Contraproponer', reject: 'Rechazar' }}
          counterExpanded={false}
          counterControls="counter-fields"
        />
      </form>,
    );
    const approve = screen.getByRole('button', { name: 'Aprobar' });
    expect(approve).toHaveAttribute('type', 'submit');
    expect(approve).toHaveAttribute('name', 'action');
    expect(approve).toHaveAttribute('value', 'approve');

    const reject = screen.getByRole('button', { name: 'Rechazar' });
    expect(reject).toHaveAttribute('type', 'submit');
    expect(reject).toHaveAttribute('value', 'reject');

    const counter = screen.getByRole('button', { name: 'Contraproponer' });
    expect(counter).toHaveAttribute('type', 'button');
    expect(counter).not.toHaveAttribute('name');
    expect(counter).toHaveAttribute('aria-expanded', 'false');
    expect(counter).toHaveAttribute('aria-controls', 'counter-fields');
  });

  it('draws only the answers the server offers, a lone second-row button taking the row', () => {
    render(<InvitationDecisionBar submitName="action" canApprove={false} canCounter={false} />);
    expect(screen.queryByRole('button', { name: /Approve/u })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Counter-propose' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reject' })).toHaveClass('col-span-2');
  });

  it('tells the caller Counter-propose was pressed, without submitting', () => {
    const onDecide = vi.fn();
    render(<InvitationDecisionBar submitName="action" onDecide={onDecide} />);
    screen.getByRole('button', { name: 'Counter-propose' }).click();
    expect(onDecide).toHaveBeenCalledWith('counter');
  });

  it('keeps the kit’s English and the share on Approve when given no labels', () => {
    render(<InvitationDecisionBar onDecide={() => undefined} shareMinor={1250} currency="USD" />);
    expect(screen.getByRole('button', { name: /Approve · pay/u })).not.toHaveAttribute('name');
  });
});
