import { it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Button, Icon } from '..';

it('takes its name from the tip in every kind, and from its words when it has any', () => {
  render(
    <>
      <Button kind="main" tip="Stop"><Icon name="stop" /></Button>
      <Button tip="Scroll down"><Icon name="down" /></Button>
      <Button kind="main" tip="Make a task"><Icon name="plus" />New task</Button>
    </>,
  );
  expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Scroll down' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'New task' })).toBeTruthy();
});
