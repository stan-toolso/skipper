import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation } from 'react-router-dom';

export interface PagePickerItem {
  key: string;
  label: string;
  icon: string;
  to: string;
  title?: string;
  /** Pastille à droite du libellé (non-lus…). */
  badge?: ReactNode;
}

export interface PagePickerGroup {
  /** Titre du groupe (affiché dans la feuille, au-dessus de ses entrées). */
  label?: string;
  items: PagePickerItem[];
}

/**
 * Sélecteur de page sur mobile : un bouton pleine largeur qui montre la page courante (icône, libellé, chevron) et
 * ouvre une feuille en bas de l'écran listant toutes les pages, par groupes avec leur titre. Remplace, sur téléphone,
 * les barres d'onglets qui défilent horizontalement et se font couper (pages d'un projet, menu de sa configuration) :
 * on voit d'un coup toutes les destinations, avec leur nom, et la page courante y est cochée.
 *
 * `prefix` : un mot avant le libellé courant (« Configuration › Réglages »). `footer` : entrées supplémentaires en
 * bas de la feuille (ex. « Configuration » depuis les pages de travail). La feuille se ferme à la navigation, à
 * l'échappement et au toucher du fond.
 */
export default function PagePicker({ groups, active, title, prefix, footer, className }: { groups: PagePickerGroup[]; active: string; title?: string; prefix?: string; footer?: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [open]);
  const items = groups.flatMap((g) => g.items);
  const current = items.find((i) => i.key === active);
  return (
    <>
      <button type="button" className={`pnav-btn${open ? ' open' : ''}${className ? ` ${className}` : ''}`} onClick={() => setOpen((v) => !v)} aria-haspopup="dialog" aria-expanded={open} title={title ? `${title} : choisir une page` : 'Choisir une page'}>
        <i className={`bi ${current?.icon ?? 'bi-grid'} pnav-btn-icon`} />
        {prefix && (
          <span className="pnav-btn-prefix">
            {prefix} <i className="bi bi-chevron-right" />
          </span>
        )}
        <span className="pnav-btn-label">{current?.label ?? title ?? 'Pages'}</span>
        {current?.badge}
        <i className="bi bi-chevron-down pnav-btn-chevron" />
      </button>
      {open &&
        createPortal(
          <div className="pnav-backdrop" onClick={() => setOpen(false)}>
            <div className="pnav-sheet" role="dialog" aria-label={title ?? 'Pages'} onClick={(e) => e.stopPropagation()}>
              <div className="pnav-handle" aria-hidden="true" />
              {title && <div className="pnav-title">{title}</div>}
              {groups.map((g, gi) => (
                <div key={g.label ?? gi} className="pnav-group">
                  {g.label && <div className="pnav-group-label">{g.label}</div>}
                  {g.items.map((it) => {
                    const isActive = it.key === active;
                    return (
                      <Link key={it.key} to={it.to} className={`pnav-item${isActive ? ' active' : ''}`} title={it.title} aria-current={isActive ? 'page' : undefined} onClick={() => setOpen(false)}>
                        <i className={`bi ${it.icon} pnav-item-icon`} />
                        <span className="pnav-item-label">{it.label}</span>
                        {it.badge}
                        {isActive && <i className="bi bi-check2 pnav-check" aria-label="Page actuelle" />}
                      </Link>
                    );
                  })}
                </div>
              ))}
              {footer && <div className="pnav-group pnav-footer">{footer}</div>}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
