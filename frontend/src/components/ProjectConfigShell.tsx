import type { ReactNode } from 'react';
import { useQuery } from '@apollo/client';
import { Link, useLocation, useParams } from 'react-router-dom';
import { PROJECT_CONFIG_SHELL } from '../graphql/projectConfig';
import { useIsMobile } from '../lib/useMediaQuery';
import PagePicker from './PagePicker';
import { CONFIG_GROUPS, ProjectConfigContext, type ProjectHeaderProject } from './ProjectHeader';

/**
 * Espace « Configuration » d'un projet : tout ce qui sert à gérer et paramétrer le projet (réglages, membres, agents,
 * contexte, coffre, environnement, planifications, workflows, consommation, journal, historique), à part des pages de
 * travail. Entoure chaque page de configuration (routes inchangées) : retour au projet, menu par groupes à gauche sur
 * ordinateur, la page à droite. Sur mobile, le menu devient un sélecteur « Configuration › Section » qui ouvre une
 * feuille listant toutes les sections par groupe (PagePicker). Dans ce cadre, `ProjectHeader` ne rend que le titre de
 * la section et ses actions (ProjectConfigContext).
 *
 * L'espace personnel garde ses onglets d'avant (pas de configuration à part) : la page s'affiche telle quelle.
 */
export default function ProjectConfigShell({ children }: { children: ReactNode }) {
  const { id = '' } = useParams();
  const { pathname } = useLocation();
  const mobile = useIsMobile();
  const { data } = useQuery<{ project: ProjectHeaderProject | null }>(PROJECT_CONFIG_SHELL, { variables: { id }, skip: !id, fetchPolicy: 'cache-first' });
  const project = data?.project;
  if (project?.isPersonal || project?.myRole === 'GUEST') return <>{children}</>;
  const isAdmin = project?.myRole === 'ADMIN';
  const base = `/projects/${id}`;
  const isActive = (path: string) => pathname === base + path || pathname.startsWith(`${base}${path}/`);
  const groups = CONFIG_GROUPS.map((g) => ({ label: g.label, items: g.items.filter((t) => !t.adminOnly || isAdmin) })).filter((g) => g.items.length);
  const activeKey = groups.flatMap((g) => g.items).find((t) => isActive(t.path))?.key ?? '';
  return (
    <ProjectConfigContext.Provider value>
      <div className="project-config">
        <div className="project-config-head">
          <Link to={base} className="small project-config-back">
            <i className="bi bi-arrow-left me-1" />
            {project?.name ?? 'Projet'}
          </Link>
          {mobile ? (
            <PagePicker
              className="project-config-picker"
              prefix="Configuration"
              title="Configuration"
              active={activeKey}
              groups={groups.map((g) => ({ label: g.label, items: g.items.map((t) => ({ key: t.key, label: t.label, icon: t.icon, to: base + t.path, title: t.title })) }))}
            />
          ) : (
            <h1 className="h3 mb-0">
              <i className="bi bi-gear me-2 text-secondary" />
              Configuration
            </h1>
          )}
        </div>
        <div className="project-config-body">
          {!mobile && (
            <nav className="project-config-nav" aria-label="Configuration du projet">
              {groups.map((g) => (
                <div key={g.label} className="project-config-group">
                  <div className="project-config-group-label">{g.label}</div>
                  {g.items.map((t) => (
                    <Link key={t.key} to={base + t.path} className={`project-config-link${t.key === activeKey ? ' active' : ''}`} title={t.title} aria-current={t.key === activeKey ? 'page' : undefined}>
                      <i className={`bi ${t.icon}`} />
                      {t.label}
                    </Link>
                  ))}
                </div>
              ))}
            </nav>
          )}
          <div className="project-config-main">{children}</div>
        </div>
      </div>
    </ProjectConfigContext.Provider>
  );
}
