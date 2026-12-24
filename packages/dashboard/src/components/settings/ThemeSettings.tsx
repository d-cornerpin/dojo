import { useSyncExternalStore } from 'react';
import { THEMES, chooseTheme, currentTheme, watchTheme, type ThemeId } from '../../lib/theme';
import { useToast } from '../../hooks/useToast';

/** Ten small pictures of the Dojo, each drawn from its own palette. A tap changes the whole Dojo. */
export const ThemeSettings = () => {
  const chosen = useSyncExternalStore(watchTheme, currentTheme);
  const toast = useToast();

  const choose = async (id: ThemeId) => {
    const refused = await chooseTheme(id);
    if (refused) toast.error(`The theme was not saved: ${refused}`);
  };

  return (
    <div className="card themes" role="radiogroup" aria-label="Theme">
      {THEMES.map(({ id, name }) => (
        <label key={id} className="theme">
          <input type="radio" name="theme" checked={chosen === id} onChange={() => void choose(id)} />
          <span className="theme__swatch" data-theme={id} aria-hidden="true" />
          <span className="theme__name">{name}</span>
        </label>
      ))}
    </div>
  );
};
