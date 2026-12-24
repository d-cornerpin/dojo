// A setup step on its own, with the wizard's Next under it.
import { useState, type ComponentType } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { StepProps } from '../../components/SetupFrame';

/** `onSaved` is called when the step lets the wizard go on. */
export const renderStep = (Step: ComponentType<StepProps>, onSaved: () => void = () => {}): void => {
  const WithNext = () => {
    const [ready, setReady] = useState(false);
    return <><Step formId="step" onReady={setReady} onSaved={onSaved} /><button type="submit" form="step" disabled={!ready}>Next</button></>;
  };
  render(<WithNext />);
};

export const nextButton = () => screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement;

export const pressNext = async (): Promise<void> => {
  await waitFor(() => { if (nextButton().disabled) throw new Error('Next is shut'); });
  fireEvent.click(nextButton());
};
