import { fireEvent, render, screen } from '@testing-library/react';
import { SeedSheet } from '@/components/flow/SeedSheet';

test('thought shortcut respects composing, empty, repeated and busy input, then returns focus to the reader', () => {
  const onSubmit = jest.fn();
  const target = document.createElement('div');
  target.tabIndex = 0;
  document.body.appendChild(target);
  const props = { open: true, continuing: true, excerpt: '知止。', value: '知', busy: false, error: '', returnFocus: target,
    onChange: jest.fn(), onClose: jest.fn(), onCancel: jest.fn(), onSubmit };
  const view = render(<SeedSheet {...props} />);
  const input = screen.getByRole('textbox');
  expect(input).toHaveFocus();
  expect(input).toHaveAccessibleDescription('知止。');
  expect(screen.getByText('1 / 120')).toBeInTheDocument();
  const enter = (extra = {}) => fireEvent.keyDown(input, { key: 'Enter', ...extra });
  enter(); enter({ ctrlKey: true, isComposing: true }); enter({ metaKey: true, keyCode: 229 }); enter({ ctrlKey: true, repeat: true });
  expect(onSubmit).not.toHaveBeenCalled();
  enter({ ctrlKey: true }); enter({ metaKey: true });
  expect(onSubmit).toHaveBeenCalledTimes(2);
  view.rerender(<SeedSheet {...props} value=" " />);
  enter({ ctrlKey: true });
  expect(screen.getByRole('button', { name: '沿此念继续' })).toBeDisabled();
  view.rerender(<SeedSheet {...props} busy />);
  enter({ metaKey: true });
  expect(onSubmit).toHaveBeenCalledTimes(2);
  view.rerender(<SeedSheet {...props} open={false} />);
  expect(target).toHaveFocus();
  target.remove();
});
