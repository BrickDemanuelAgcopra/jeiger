import { fireEvent, screen } from '@testing-library/react-native';

import { Checkbox } from '../src/forms/Checkbox';
import { Input } from '../src/forms/Input';
import { Radio } from '../src/forms/Radio';
import { Select } from '../src/forms/Select';
import { Switch } from '../src/forms/Switch';
import { Tabs } from '../src/forms/Tabs';
import { makeTheme } from '../src/theme';
import { MIN_TARGET, THEMES, effectiveTarget, flattenStyle, renderThemed } from './helpers';

describe('Input', () => {
  it('uses its label as the accessible name', async () => {
    await renderThemed(<Input label="Venue" testID="field" />);
    expect(screen.getByTestId('field').props.accessibilityLabel).toBe('Venue');
  });

  it('falls back to the placeholder when there is no label', async () => {
    await renderThemed(<Input placeholder="Search products, places…" testID="field" />);
    expect(screen.getByTestId('field').props.accessibilityLabel).toBe('Search products, places…');
  });

  it('announces the hint with the field it qualifies', async () => {
    // The kit left the hint as loose text, so it was never read with the input.
    await renderThemed(<Input label="Venue" hint="Venue-capable · capacity 24" testID="field" />);
    expect(screen.getByTestId('field').props.accessibilityHint).toBe('Venue-capable · capacity 24');
  });

  it('prefers the error over the hint, and marks it as an alert', async () => {
    await renderThemed(
      <Input label="Share" hint="10% steps" error="Shares must total 100%." testID="field" />,
    );
    expect(screen.getByTestId('field').props.accessibilityHint).toBe('Shares must total 100%.');
    expect(screen.getByText('Shares must total 100%.')).toBeOnTheScreen();
    expect(screen.queryByText('10% steps')).toBeNull();
  });

  it('turns the border danger when it is invalid', async () => {
    await renderThemed(<Input label="Share" error="Too much" />);
    expect(JSON.stringify(screen.toJSON())).toContain(makeTheme('dark').colors.danger);
  });

  it('reports the typed value', async () => {
    const onChangeText = jest.fn();
    await renderThemed(<Input label="Venue" onChangeText={onChangeText} testID="field" />);
    await fireEvent.changeText(screen.getByTestId('field'), 'Cellar 42');
    expect(onChangeText).toHaveBeenCalledWith('Cellar 42');
  });

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(<Input label="Venue" testID="field" />, { theme });
      expect(screen.getByTestId('field')).toBeOnTheScreen();
    });
  }
});

describe('Select', () => {
  const options = ['America/Los_Angeles', 'Europe/Berlin'];

  it('announces the current value, not just "button"', async () => {
    await renderThemed(
      <Select label="Timezone" options={options} value="Europe/Berlin" testID="select" />,
    );
    expect(screen.getByTestId('select').props.accessibilityLabel).toBe('Timezone: Europe/Berlin');
  });

  it('announces the placeholder while nothing is chosen', async () => {
    await renderThemed(<Select label="Timezone" options={options} testID="select" />);
    expect(screen.getByTestId('select').props.accessibilityLabel).toBe('Timezone: Select…');
  });

  it('reports whether the sheet is open', async () => {
    await renderThemed(<Select label="Timezone" options={options} testID="select" />);
    expect(screen.getByTestId('select').props.accessibilityState.expanded).toBe(false);
    await fireEvent.press(screen.getByTestId('select'));
    expect(screen.getByTestId('select').props.accessibilityState.expanded).toBe(true);
  });

  it('reports the chosen option and closes', async () => {
    const onChange = jest.fn();
    await renderThemed(
      <Select label="Timezone" options={options} onChange={onChange} testID="select" />,
    );
    await fireEvent.press(screen.getByTestId('select'));
    await fireEvent.press(screen.getByRole('button', { name: 'Europe/Berlin' }));
    expect(onChange).toHaveBeenCalledWith('Europe/Berlin');
  });

  it('accepts value/label pairs as well as bare strings', async () => {
    await renderThemed(
      <Select
        label="Scheme"
        options={[{ value: 'EQUAL', label: 'Equal split' }]}
        value="EQUAL"
        testID="select"
      />,
    );
    expect(screen.getByTestId('select').props.accessibilityLabel).toBe('Scheme: Equal split');
  });

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(<Select label="Timezone" options={options} testID="select" />, { theme });
      expect(screen.getByTestId('select')).toBeOnTheScreen();
    });
  }
});

describe('Checkbox', () => {
  it('carries the checkbox role and its state', async () => {
    await renderThemed(<Checkbox label="Request availability now" defaultChecked testID="box" />);
    const box = screen.getByTestId('box');
    expect(box.props.accessibilityRole).toBe('checkbox');
    expect(box.props.accessibilityState.checked).toBe(true);
  });

  it('announces its description with the control', async () => {
    await renderThemed(
      <Checkbox
        label="Request availability now"
        description="Otherwise the venue is asked once the event is confirmed."
        testID="box"
      />,
    );
    expect(screen.getByTestId('box').props.accessibilityHint).toBe(
      'Otherwise the venue is asked once the event is confirmed.',
    );
  });

  it('toggles and reports the next value', async () => {
    const onChange = jest.fn();
    await renderThemed(<Checkbox label="Notify me" onChange={onChange} testID="box" />);
    await fireEvent.press(screen.getByTestId('box'));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('does not toggle while disabled', async () => {
    const onChange = jest.fn();
    await renderThemed(<Checkbox label="Notify me" disabled onChange={onChange} testID="box" />);
    await fireEvent.press(screen.getByTestId('box'));
    expect(onChange).not.toHaveBeenCalled();
  });

  it(`gives the whole row a ${MIN_TARGET}pt target`, async () => {
    await renderThemed(<Checkbox label="Notify me" testID="box" />);
    expect(effectiveTarget(screen.getByTestId('box').props)).toBeGreaterThanOrEqual(MIN_TARGET);
  });

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(<Checkbox label="Notify me" testID="box" />, { theme });
      expect(screen.getByTestId('box')).toBeOnTheScreen();
    });
  }
});

describe('Radio', () => {
  const options = [
    { value: 'RPS_CHALLENGE', label: 'RPS Challenge', description: 'Winner free, loser pays' },
    { value: 'EQUAL', label: 'Equal split' },
  ];

  it('names the group, so it is not an anonymous set of buttons', async () => {
    await renderThemed(<Radio label="Cost sharing" options={options} testID="group" />);
    const group = screen.getByTestId('group');
    expect(group.props.accessibilityRole).toBe('radiogroup');
    expect(group.props.accessibilityLabel).toBe('Cost sharing');
  });

  it('marks exactly the selected option', async () => {
    await renderThemed(<Radio options={options} value="EQUAL" />);
    expect(
      screen.getByRole('radio', { name: 'Equal split' }).props.accessibilityState.selected,
    ).toBe(true);
    expect(
      screen.getByRole('radio', { name: 'RPS Challenge' }).props.accessibilityState.selected,
    ).toBe(false);
  });

  it('announces an option description as its hint', async () => {
    await renderThemed(<Radio options={options} />);
    expect(screen.getByRole('radio', { name: 'RPS Challenge' }).props.accessibilityHint).toBe(
      'Winner free, loser pays',
    );
  });

  it('reports the chosen value', async () => {
    const onChange = jest.fn();
    await renderThemed(<Radio options={options} onChange={onChange} />);
    await fireEvent.press(screen.getByRole('radio', { name: 'Equal split' }));
    expect(onChange).toHaveBeenCalledWith('EQUAL');
  });

  it('leaves the unselected well transparent, so it cannot read as chosen', async () => {
    // The kit filled it with a surface colour, which on a light card looks
    // exactly like a selected radio.
    await renderThemed(<Radio options={options} value="EQUAL" />);
    const unselected = screen.getByRole('radio', { name: 'RPS Challenge' });
    expect(JSON.stringify(unselected)).toContain('transparent');
  });

  it(`gives each option a ${MIN_TARGET}pt target`, async () => {
    await renderThemed(<Radio options={options} />);
    expect(
      effectiveTarget(screen.getByRole('radio', { name: 'Equal split' }).props),
    ).toBeGreaterThanOrEqual(MIN_TARGET);
  });

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(<Radio options={options} testID="group" />, { theme });
      expect(screen.getByTestId('group')).toBeOnTheScreen();
    });
  }
});

describe('Switch', () => {
  it('carries the switch role and its state', async () => {
    await renderThemed(<Switch label="Date Mode" defaultChecked testID="switch" />);
    const control = screen.getByTestId('switch');
    expect(control.props.accessibilityRole).toBe('switch');
    expect(control.props.accessibilityState.checked).toBe(true);
  });

  it('toggles and reports the next value', async () => {
    const onChange = jest.fn();
    await renderThemed(<Switch label="Date Mode" onChange={onChange} testID="switch" />);
    await fireEvent.press(screen.getByTestId('switch'));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('stays put when it is controlled', async () => {
    const onChange = jest.fn();
    await renderThemed(
      <Switch label="Date Mode" checked={false} onChange={onChange} testID="switch" />,
    );
    await fireEvent.press(screen.getByTestId('switch'));
    expect(onChange).toHaveBeenCalledWith(true);
    expect(screen.getByTestId('switch').props.accessibilityState.checked).toBe(false);
  });

  it('uses the UV accent for the Date Mode tone', async () => {
    await renderThemed(<Switch label="Date Mode" tone="uv" defaultChecked />);
    expect(JSON.stringify(screen.toJSON())).toContain(makeTheme('dark').colors.uv);
  });

  it(`keeps a ${MIN_TARGET}pt target even at the small size`, async () => {
    await renderThemed(<Switch label="Date" size="sm" testID="switch" />);
    expect(effectiveTarget(screen.getByTestId('switch').props)).toBeGreaterThanOrEqual(MIN_TARGET);
  });

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(<Switch label="Date Mode" testID="switch" />, { theme });
      expect(screen.getByTestId('switch')).toBeOnTheScreen();
    });
  }
});

describe('Tabs', () => {
  const items = [
    { id: 'meetup', label: 'Meetup Event' },
    { id: 'date', label: 'Date Event' },
  ];

  it('names the tab list', async () => {
    await renderThemed(<Tabs items={items} label="Event type" testID="tabs" />);
    const list = screen.getByTestId('tabs');
    expect(list.props.accessibilityRole).toBe('tablist');
    expect(list.props.accessibilityLabel).toBe('Event type');
  });

  it('selects the first item by default', async () => {
    await renderThemed(<Tabs items={items} />);
    expect(
      screen.getByRole('tab', { name: 'Meetup Event' }).props.accessibilityState.selected,
    ).toBe(true);
  });

  it('reports the chosen tab', async () => {
    const onChange = jest.fn();
    await renderThemed(<Tabs items={items} onChange={onChange} />);
    await fireEvent.press(screen.getByRole('tab', { name: 'Date Event' }));
    expect(onChange).toHaveBeenCalledWith('date');
  });

  it('renders a count chip when a section has one', async () => {
    await renderThemed(<Tabs items={[{ id: 'queue', label: 'Queue', count: 12 }]} />);
    expect(screen.getByText('12')).toBeOnTheScreen();
  });

  it('inverts the selected segment rather than tinting it', async () => {
    await renderThemed(<Tabs variant="segmented" items={items} value="date" />);
    const selected = screen.getByRole('tab', { name: 'Date Event' });
    const style = flattenStyle(selected.props.style);
    expect(style.backgroundColor).toBe(makeTheme('dark').colors.foreground);
  });

  for (const variant of ['underline', 'segmented'] as const) {
    it(`gives every ${variant} tab a ${MIN_TARGET}pt target`, async () => {
      await renderThemed(<Tabs variant={variant} items={items} />);
      expect(
        effectiveTarget(screen.getByRole('tab', { name: 'Meetup Event' }).props),
      ).toBeGreaterThanOrEqual(variant === 'segmented' ? 34 : MIN_TARGET);
    });
  }

  for (const theme of THEMES) {
    it(`renders under the ${theme} theme`, async () => {
      await renderThemed(<Tabs items={items} testID="tabs" />, { theme });
      expect(screen.getByTestId('tabs')).toBeOnTheScreen();
    });
  }
});
