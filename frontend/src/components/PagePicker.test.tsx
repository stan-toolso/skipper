import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import PagePicker from './PagePicker';

const groups = [
  { label: 'Général', items: [{ key: 'settings', label: 'Réglages', icon: 'bi-gear', to: '/p/settings' }, { key: 'members', label: 'Membres', icon: 'bi-people', to: '/p/members' }] },
  { label: 'Suivi', items: [{ key: 'usage', label: 'Consommation', icon: 'bi-bar-chart-line', to: '/p/usage' }] },
];
const html = (el: ReactElement) => renderToStaticMarkup(<MemoryRouter>{el}</MemoryRouter>);

describe('PagePicker (sélecteur de page sur mobile)', () => {
  it('montre la page courante, son icône et le préfixe, la feuille fermée', () => {
    const out = html(<PagePicker groups={groups} active="members" prefix="Configuration" title="Configuration" />);
    expect(out).toContain('pnav-btn-label">Membres<');
    expect(out).toContain('bi-people');
    expect(out).toContain('Configuration <i class="bi bi-chevron-right"');
    expect(out).toContain('aria-expanded="false"');
    expect(out).not.toContain('pnav-sheet');
  });
  it('sans page courante, affiche le titre plutôt qu’un libellé vide', () => {
    const out = html(<PagePicker groups={groups} active="" title="Pages du projet" />);
    expect(out).toContain('pnav-btn-label">Pages du projet<');
    expect(out).toContain('bi-grid');
  });
});
