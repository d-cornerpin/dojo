/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    screens: {
      'xs': '384px',
      'sm': '640px',
      'md': '768px',
      'lg': '1024px',
      'xl': '1280px',
      '2xl': '1536px',
    },
    extend: {
      fontFamily: {
        sans: ['var(--font-sans)', 'system-ui', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'monospace'],
      },
      // Every name is a value in index.css; a class says which one, never a shade of its own.
      colors: Object.fromEntries([
        'ink', 'ink-2', 'ink-3', 'ink-4', 'tint', 'tint-2', 'hair', 'veil', 'accent', 'shine', 'on-stop', 'screen',
        ...['good', 'warn', 'error', 'busy'].flatMap((s) => [s, `${s}-ink`, `${s}-soft`, `${s}-line`]),
      ].map((name) => [name, `var(--${name})`])),
      animation: {
        'fade-up': 'fadeUp 0.4s ease-out',
      },
      keyframes: {
        fadeUp: {
          '0%': { opacity: '0', transform: 'translateY(8px) scale(0.97)' },
          '100%': { opacity: '1', transform: 'translateY(0) scale(1)' },
        },
      },
    },
  },
  plugins: [],
};
