import { it, expect } from 'vitest';
import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { Pick } from '..';

const Files = () => {
  const [file, setFile] = useState('a.md');
  return <>{['a.md', 'b.md'].map((f) => <Pick key={f} on={f === file} onClick={() => setFile(f)}>{f}</Pick>)}</>;
};

it('marks the picked entry, and only that one', () => {
  render(<Files />);
  fireEvent.click(screen.getByRole('button', { name: 'b.md' }));
  expect(screen.getAllByRole('button', { current: true }).map((e) => e.textContent)).toEqual(['b.md']);
});
