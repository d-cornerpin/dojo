import { useEffect } from 'react';
import { useToast } from '../hooks/useToast';
import { getRecap } from '../lib/api';

/** When the dashboard is opened, toasts what waits for the owner. */
export const ReturnRecap = (): null => {
  const { addActionToast } = useToast();

  useEffect(() => {
    void getRecap().then((res) => {
      if (res.ok && res.data.words != null) {
        addActionToast({ message: res.data.words, dedupeKey: 'recap', level: 'info', needsAction: false });
      }
    });
  }, [addActionToast]);

  return null;
};
