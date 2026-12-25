import { useSyncExternalStore } from 'react';
import { chooseTheme, currentTheme, watchTheme, type ThemeId } from '../lib/theme';
import { useToast } from './useToast';

export function useShade() {
  const chosen = useSyncExternalStore(watchTheme, currentTheme);
  const toast = useToast();

  const choose = async (id: ThemeId) => {
    const refused = await chooseTheme(id);
    if (refused) toast.error(`The theme was not saved: ${refused}`);
  };

  return { chosen, choose };
}
