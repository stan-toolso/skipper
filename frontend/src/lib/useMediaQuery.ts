import { useEffect, useState } from 'react';

/** Largeur « mobile » du workbench : la même borne que les blocs `@media (max-width: 767.98px)` de workbench.css. */
export const MOBILE_QUERY = '(max-width: 767.98px)';

/** Vrai quand la media query s'applique ; suit les changements (rotation, redimensionnement). */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(query).matches === true);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia(query);
    const update = () => setMatches(mq.matches);
    update();
    mq.addEventListener?.('change', update);
    return () => mq.removeEventListener?.('change', update);
  }, [query]);
  return matches;
}

/** Affichage mobile (téléphone) : sidebar en tiroir, pages d'un projet choisies dans une feuille plutôt que des onglets. */
export function useIsMobile(): boolean {
  return useMediaQuery(MOBILE_QUERY);
}
