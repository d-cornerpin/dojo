/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  // Text, corners and shadows come from the named styles in index.css (.t-*, .round-*, .card, .btn), so no other one can be written.
  corePlugins: { fontSize: false, fontFamily: false, letterSpacing: false, lineHeight: false, borderRadius: false, boxShadow: false, ringWidth: false },
  theme: {
    fontWeight: { medium: '500' },
    extend: {
      // Every name is a value in index.css; a class says which one, never a shade of its own.
      colors: Object.fromEntries([
        'ink', 'ink-2', 'ink-3', 'ink-4', 'tint', 'tint-2', 'hair', 'accent', 'screen',
        'good', 'good-ink', 'warn', 'warn-ink', 'warn-soft', 'error', 'error-ink', 'busy-ink',
      ].map((name) => [name, `var(--${name})`])),
    },
  },
  plugins: [],
};
