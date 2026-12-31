/** The one family of drawn icons: a 24 grid, a line of 1.5, round ends, the color of the text beside. */
const PATHS = {
  menu: 'M3 6h18M3 12h18M3 18h18',
  sun: 'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5',
  moon: 'M21 14A9 9 0 0 1 10 3a9 9 0 1 0 11 11Z',
  expand: 'M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5',
  shrink: 'M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5',
  vitals: 'M2 12h5l3-8 4 16 3-8h5',
  ledger: 'M4 4v16h16M9 15v-4m5 4V5m5 10V8',
  x: 'M6 6l12 12M18 6L6 18',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  down: 'M6 9l6 6 6-6',
  right: 'M9 6l6 6-6 6',
  arrow: 'M4 12h15M13 6l6 6-6 6',
  back: 'M15 6l-6 6 6 6',
  up: 'M6 15l6-6 6 6',
  more: 'M5.5 12h.01M12 12h.01M18.5 12h.01',
  search: 'M11 18a7 7 0 110-14 7 7 0 010 14zm5-2l4 4',
  alert: 'M12 8v5m0 3.2v.1M12 3.5l9 16H3l9-16z',
  info: 'M12 11v6m0-9.2v.1M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
  copy: 'M9 9h10v11H9zM15 9V5H5v11h4',
  external: 'M14 5h5v5m0-5l-8 8M18 14v5H5V6h5',
  reply: 'M10 5l-7 6 7 6v-4c6 0 9 2 11 6 0-8-3-11-11-11z',
  refresh: 'M20 12a8 8 0 11-2.3-5.6M20 4v4h-4',
  download: 'M12 4v11m-5-4l5 5 5-5M5 20h14',
  file: 'M7 3h7l4 4v14H7zM14 3v4h4',
  chat: 'M20 11.5a7.5 7.5 0 01-10.9 6.7L4.5 19.5l1.2-4.3A7.5 7.5 0 1120 11.5z',
  send: 'M12 19V5M6 11l6-6 6 6',
  stop: 'M7 7h10v10H7z',
  clip: 'M21 11.5l-8.6 8.6a5.5 5.5 0 01-7.8-7.8l8.9-8.9a3.7 3.7 0 015.2 5.2l-8.8 8.8a1.8 1.8 0 01-2.6-2.6l8-8',
  mic: 'M9 6a3 3 0 016 0v5a3 3 0 01-6 0zM5 11a7 7 0 0014 0M12 18v3',
  'mic-off': 'M9 9v2a3 3 0 004.6 2.5M15 11V6a3 3 0 00-5.7-1.3M5 11a7 7 0 0010.8 5.9M19 11a7 7 0 01-.7 3M12 18v3M4 4l16 16',
  image: 'M4 5h16v14H4zM4 16l4.5-4.5 4 4 2.5-2.5 5 5M15.5 9h.01',
  music: 'M9 18V6l10-2v12M9 18a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0zm10-2a2.5 2.5 0 11-5 0 2.5 2.5 0 015 0z',
  video: 'M3 7h12v10H3zM15 11l6-3.5v9L15 13',
  mail: 'M3 6h18v12H3zM3 7l9 6.5L21 7',
  phone: 'M6 4h3.5l1.5 4-2 1.5a11 11 0 005.5 5.5L16 13l4 1.5V18a2 2 0 01-2 2A14 14 0 014 6a2 2 0 012-2z',
  keyboard: 'M3 6h18v12H3zM7 10h.01M10.3 10h.01M13.7 10h.01M17 10h.01M8 14h8',
  screen: 'M3 5h18v11H3zM9 20h6M12 16v4',
  history: 'M4 12a8 8 0 1 0 2.4-5.7M4 4v4h4M12 8v4l3 2',
  canvas: 'M6 3h12a3 3 0 013 3v12a3 3 0 01-3 3H6a3 3 0 01-3-3V6a3 3 0 013-3zM9 3v18',
  code: 'M9 7l-5 5 5 5M15 7l5 5-5 5',
  star: 'M12 4l2.5 5.2 5.7.7-4.2 3.9 1.1 5.6L12 16.6 6.9 19.4 8 13.8 3.8 9.9l5.7-.7z',
  tune: 'M4 8h9M17 8h3M15 6v4M4 16h3M11 16h9M9 14v4',
  book: 'M5 5.5A1.5 1.5 0 016.5 4H19v13H6.5A1.5 1.5 0 005 18.5V5.5zm0 13A1.5 1.5 0 006.5 20H19v-3',
  globe: 'M21 12a9 9 0 11-18 0 9 9 0 0118 0zM3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18z',
  person: 'M12 11.5a4 4 0 100-8 4 4 0 000 8zM4.5 20a7.5 7.5 0 0115 0',
  list: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01',
  flag: 'M6 21V4m0 1h11l-2.5 4 2.5 4H6',
  repeat: 'M4 11V9.5A3.5 3.5 0 017.5 6H19m-3-3l3 3-3 3M20 13v1.5a3.5 3.5 0 01-3.5 3.5H5m3 3l-3-3 3-3',
  pointer: 'M3 2l7 18 2.6-7.4L20 10z',
  pin: 'M9 3h6l-1 6 4 4v2H6v-2l4-4-1-6zM12 15v6',
  share: 'M12 15V4M8 7.5L12 3.5l4 4M6 11H5v9h14v-9h-1',
} as const;

export type IconName = keyof typeof PATHS;

/** `small` is for the inside of a small control; `solid` fills the shape (stop, a chosen star). */
export const Icon = ({ name, small, solid = name === 'stop', className = '' }: {
  name: IconName; small?: boolean; solid?: boolean; className?: string;
}) => (
  <svg
    className={`icon ${small ? 'icon--s' : ''} ${className}`}
    viewBox="0 0 24 24"
    fill={solid ? 'currentColor' : 'none'}
    strokeWidth={name === 'more' ? 2.6 : 1.5}
    aria-hidden="true"
  >
    <path d={PATHS[name]} />
  </svg>
);
