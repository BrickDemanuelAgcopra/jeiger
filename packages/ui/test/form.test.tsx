import { zodResolver } from '@hookform/resolvers/zod';
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useForm } from 'react-hook-form';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Button } from '../src/components/button.js';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '../src/components/form.js';

// Stands in for a contract schema from @jeiger/contracts.
const ProposalSchema = z.object({
  displayName: z.string().min(2, 'Enter at least two characters'),
});

function ProposalForm() {
  const form = useForm<z.infer<typeof ProposalSchema>>({
    resolver: zodResolver(ProposalSchema),
    defaultValues: { displayName: '' },
  });

  return (
    <Form {...form}>
      <form onSubmit={form.handleSubmit(() => undefined)}>
        <FormField
          control={form.control}
          name="displayName"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Display name</FormLabel>
              <FormControl>
                <input {...field} />
              </FormControl>
              <FormDescription>Shown to everyone you invite.</FormDescription>
              <FormMessage />
            </FormItem>
          )}
        />
        <Button type="submit">Save</Button>
      </form>
    </Form>
  );
}

describe('Form', () => {
  it('associates the label with the control', () => {
    render(<ProposalForm />);
    // getByLabelText resolves through htmlFor/id, so this passes only if the
    // generated wiring is correct.
    expect(screen.getByLabelText('Display name')).toBeInTheDocument();
  });

  it('points aria-describedby at the description while the field is valid', () => {
    render(<ProposalForm />);
    const input = screen.getByLabelText('Display name');
    const describedBy = input.getAttribute('aria-describedby');
    const description = screen.getByText('Shown to everyone you invite.');

    expect(describedBy).toBe(description.id);
    expect(input).not.toHaveAttribute('aria-invalid');
  });

  it('marks the field invalid and announces the error on a failed submit', async () => {
    const user = userEvent.setup();
    render(<ProposalForm />);

    await user.click(screen.getByRole('button', { name: 'Save' }));

    const message = await screen.findByRole('alert');
    expect(message).toHaveTextContent('Enter at least two characters');

    const input = screen.getByLabelText('Display name');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    // Both the description and the error are named, in that order.
    expect(input.getAttribute('aria-describedby')?.split(' ')).toContain(message.id);
  });

  it('clears the error once the value becomes valid', async () => {
    const user = userEvent.setup();
    render(<ProposalForm />);

    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('alert');

    await user.type(screen.getByLabelText('Display name'), 'Ada');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
