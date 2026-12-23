import { useState } from 'react';
import { THEMES, chooseTheme, currentTheme, type ThemeId } from '../../lib/theme';
import { useToast } from '../../hooks/useToast';

/** Ten small pictures of the Dojo, each drawn from its own palette. A tap changes the whole Dojo. */
export const ThemeSettings = () => {
  const [chosen, setChosen] = useState<ThemeId>(currentTheme);
  const toast = useToast();

  const choose = async (id: ThemeId) => {
    setChosen(id);
    const refused = await chooseTheme(id);
    if (!refused) return;
    setChosen(currentTheme());
    toast.error(`The theme was not saved: ${refused}`);
  };

  return (
    <div className="card">
      <div className="t-title mb-1.5">Theme</div>
      <div className="themes" role="radiogroup" aria-label="Theme">
        {THEMES.map(({ id, name }) => (
          <label key={id} className="theme">
            <input type="radio" name="theme" checked={chosen === id} onChange={() => void choose(id)} />
            <span className="theme__swatch" data-theme={id} aria-hidden="true" />
            <span className="theme__name">{name}</span>
          </label>
        ))}
      </div>
    </div>
  );
};
