import { useShade } from '../../hooks/useShade';
import { THEMES } from '../../lib/theme';

export const ThemeSettings = () => {
  const { chosen, choose } = useShade();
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
