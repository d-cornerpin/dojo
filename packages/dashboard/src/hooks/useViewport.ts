import { useEffect, useState } from 'react';

export const LOW = '(max-height: 535px)';
const NARROW = '(max-width: 768px)';
const LANDSCAPE = '(max-width: 950px) and ' + LOW;

export const useViewport = (media: string) => {
  const [matches, setMatches] = useState(() => window.matchMedia(media).matches);
  useEffect(() => {
    const query = window.matchMedia(media);
    const read = () => setMatches(query.matches);
    query.addEventListener('change', read);
    read();
    return () => query.removeEventListener('change', read);
  }, [media]);
  return matches;
};

export function usePhone() {
  const narrow = useViewport(NARROW);
  const landscape = useViewport(LANDSCAPE);
  return narrow || landscape;
}
