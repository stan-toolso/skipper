import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { TASK_TAB_SESSIONS, type TaskTabSession } from '../graphql/operations';
import { usePollingQuery } from '../lib/usePollingQuery';
import { formatTokens } from '../lib/humanize';
import PopMenu from '../components/PopMenu';
import AddMenu from './AddMenu';
import { useTabs } from './TabsContext';
import { attachedElsewhere, filesKey, mineFirst, rootOf, sessionGroups, sessionPagePath, subagentsSummary, taskKey, type SidebarPage, type SidebarSession } from './workspaces';

export function sessionDotClass(s: Pick<SidebarSession, 'status' | 'activity' | 'pendingRequestCount'>): string {
  if (s.pendingRequestCount > 0) return 'ask';
  if (s.status === 'RUNNING') return s.activity === 'BUSY' ? 'busy' : 'idle';
  if (s.status === 'QUEUED' || s.status === 'PENDING') return 'pending';
  if (s.status === 'FAILED') return 'failed';
  if (s.status === 'COMPLETED') return 'done';
  return 'stopped';
}

/** Pastille « contexte lourd » d'une session dont le contexte dépasse le seuil serveur : la page propose de le nettoyer. */
export function ContextDot({ context }: { context: { tokens: number | null } }) {
  return (
    <span className="wb-ctx" title={`Contexte de l'agent : ${formatTokens(context.tokens ?? 0)} tokens. Ouvrez la session pour compacter ou repartir d'une conversation neuve.`}>
      <i className="bi bi-speedometer2" />
    </span>
  );
}

/** Compteur de sous-agents sur la puce ou l'onglet d'une session parente. */
export function SubagentsCount({ children }: { children: SidebarSession[] }) {
  const sum = subagentsSummary(children);
  return (
    <span className={`wb-chip-sub ${sum.state ?? 'none'}`} title={`${sum.label}${sum.hint ? ` · ${sum.hint}` : ''}${sum.pending ? ` · ${sum.pending} demande(s) en attente` : ''}`}>
      <i className="bi bi-robot" />
      {children.length}
    </span>
  );
}

/** Initiales d'un nom (deux lettres). */
export const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

/** Au-delà, les pages d'une session tiennent dans un seul onglet « Pages » qui ouvre un menu. */
export const MAX_PAGE_TABS = 3;

/** Pastille des commentaires non traités d'une page (ou d'un groupe de pages). */
const CommentCount = ({ n }: { n: number }) =>
  n > 0 ? (
    <span className="wb-page-count" title={`${n} commentaire${n > 1 ? 's' : ''} à traiter`}>
      {n}
    </span>
  ) : null;

/**
 * Pages partagées publiées depuis une session, dans la sous-barre de son dossier : un onglet par page (jusqu'à
 * MAX_PAGE_TABS), sinon un onglet « Pages » avec un menu. Elles s'ouvrent dans le dossier (/sessions/<id>/pages/<page>) ;
 * leur lien à part entière reste /shared/<page>, pour qui ne voit pas la session.
 */
function SessionPageTabs({ sessionId, pages, pathname }: { sessionId: string; pages: SidebarPage[]; pathname: string }) {
  const [menuAt, setMenuAt] = useState<{ top: number; left: number } | null>(null);
  if (!pages.length) return null;
  const pathOf = (p: SidebarPage) => sessionPagePath(sessionId, p.id);
  if (pages.length <= MAX_PAGE_TABS)
    return (
      <>
        {pages.map((p) => (
          <Link key={p.id} to={pathOf(p)} className={`wb-ws-tab${pathname === pathOf(p) ? ' active' : ''}`} title={`Page « ${p.title} » publiée par la session`}>
            <i className="bi bi-file-earmark-richtext wb-page-icon" />
            <span className="wb-ws-label">{p.title}</span>
            <CommentCount n={p.openComments} />
          </Link>
        ))}
      </>
    );
  const current = pages.find((p) => pathname === pathOf(p));
  const open = pages.reduce((n, p) => n + p.openComments, 0);
  return (
    <>
      <button
        type="button"
        className={`wb-ws-tab wb-ws-tab-btn${current ? ' active' : ''}`}
        title={`${pages.length} pages publiées par la session`}
        aria-haspopup="menu"
        onClick={(e) => {
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          setMenuAt((m) => (m ? null : { top: r.bottom + 2, left: r.left }));
        }}
      >
        <i className="bi bi-file-earmark-richtext wb-page-icon" />
        <span className="wb-ws-label">{current ? current.title : `Pages (${pages.length})`}</span>
        <CommentCount n={open} />
        <i className="bi bi-chevron-down wb-ws-chevron" />
      </button>
      {menuAt && (
        <PopMenu
          at={menuAt}
          onClose={() => setMenuAt(null)}
          items={pages.map((p) => ({ label: p.openComments > 0 ? `${p.title} · ${p.openComments} à traiter` : p.title, icon: pathname === pathOf(p) ? 'bi-check2' : 'bi-file-earmark-richtext', to: pathOf(p) }))}
        />
      )}
    </>
  );
}

/**
 * Sous-barre d'un dossier de travail (celui d'une session, ou le checkout principal pour les sessions d'avant) :
 * la session (et ses sous-agents), son navigateur s'il est ouvert, les pages qu'elle a publiées, ses fichiers, ses terminaux, et un « + » pour
 * y ouvrir quelque chose. Affichée seulement quand la page courante appartient à un dossier.
 */
export default function WorkspaceTabs() {
  const location = useLocation();
  const { user } = useAuth();
  const { workspaces } = useTabs();
  const stripRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  // Une session archivée de la tâche n'a plus de dossier dans l'index : ouverte depuis la sous-barre de la tâche,
  // elle y reste (la sous-barre ne disparaît pas sous les pieds de qui passe d'une session à l'autre).
  const lastTask = useRef<{ key: string; sessionIds: Set<string> } | null>(null);
  const sessionHere = location.pathname.match(/^\/sessions\/([^/]+)/)?.[1] ?? null;
  const ownKey = workspaces.keyOf(location.pathname);
  const key = ownKey ?? (sessionHere && lastTask.current?.sessionIds.has(sessionHere) ? lastTask.current.key : null);
  const ws = key ? workspaces.get(key) : undefined;
  const taskId = ws?.task && ws.key === taskKey(ws.task.id) ? ws.task.id : null;
  const { data: taskData } = usePollingQuery<{ task: { id: string; sessions: TaskTabSession[] } | null }>(TASK_TAB_SESSIONS, { variables: { id: taskId ?? '' }, skip: !taskId, pollInterval: 15_000 });
  const [archivedMenu, setArchivedMenu] = useState<{ top: number; left: number } | null>(null);
  const taskSessions = taskId && taskData?.task?.id === taskId ? taskData.task.sessions : [];
  useEffect(() => {
    if (taskId && ws) lastTask.current = { key: ws.key, sessionIds: new Set(taskSessions.map((s) => s.id)) };
  }, [taskId, ws, taskSessions]);

  useEffect(() => {
    stripRef.current?.querySelector<HTMLElement>('.wb-ws-tab.active')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [location.pathname, ws?.sessions.length]);

  if (!ws) return null;
  // Sous-agents cherchés dans tout le projet : un sous-agent (qui a son propre dossier) compte pour sa parente, et n'a pas d'onglet à part ici.
  const pool = workspaces.ofProject(ws.projectId).flatMap((w) => w.sessions.map((s) => ({ ...s, wsKey: w.key })));
  const poolById = new Map(pool.map((s) => [s.id, s]));
  const here = new Set(ws.sessions.map((s) => s.id));
  const sessions = mineFirst(ws.sessions, user?.id ?? null).filter((s) => !attachedElsewhere(s, here, poolById));
  // Sessions liées à la tâche hors de ce dossier (autre dossier, sans dossier, archivées) : chacune a son onglet
  // après celles du dossier, les archivées dans un seul onglet-menu. Les relectures sont déjà là (ws.reviews).
  // Un sous-agent d'une session du dossier est déjà compté sous elle.
  const underHere = (id: string) => {
    const s = poolById.get(id);
    return Boolean(s && here.has(rootOf(s, poolById).id));
  };
  const shownIds = new Set([...ws.sessions.map((s) => s.id), ...ws.reviews.map((r) => r.id)]);
  const elsewhere = taskSessions.filter((s) => !shownIds.has(s.id) && !underHere(s.id) && !s.archivedAt);
  const archived = taskSessions.filter((s) => !shownIds.has(s.id) && s.archivedAt);
  const currentArchived = archived.find((s) => location.pathname === `/sessions/${s.id}`);
  const files = filesKey(ws);
  const filesActive = location.pathname === files || location.pathname.startsWith(`${files}/`);
  // Une page republiée par une autre session du dossier n'y a qu'un onglet, auprès de la première qui l'affiche.
  const shownPages = new Set<string>();
  const pagesOf = (s: SidebarSession) => (s.pages ?? []).filter((p) => !shownPages.has(p.id) && shownPages.add(p.id));
  const link = (to: string, active: boolean, title: string, children: React.ReactNode) => (
    <Link key={to} to={to} className={`wb-ws-tab${active ? ' active' : ''}`} title={title}>
      {children}
    </Link>
  );
  return (
    <div className="wb-ws-tabs">
      <div
        className="wb-ws-strip"
        ref={stripRef}
        onWheel={(e) => {
          const el = stripRef.current;
          if (!el || el.scrollWidth <= el.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
          el.scrollLeft += e.deltaY;
        }}
      >
        {ws.primary &&
          link(files, filesActive, `Fichiers · ${ws.name}`, (
            <>
              <i className="bi bi-folder2-open" /> Fichiers
            </>
          ))}
        {ws.task &&
          // Dossier d'une tâche : sa fiche (titre, discussion, pull request, livraison) ouvre l'onglet, avant ses sessions.
          link(taskKey(ws.task.id), location.pathname === taskKey(ws.task.id), `Tâche « ${ws.task.title} » : fiche, discussion, pull request`, (
            <>
              <i className="bi bi-check2-square wb-task-icon" /> Tâche
            </>
          ))}
        {sessionGroups(sessions.map((s) => ({ ...s, wsKey: ws.key })), pool).flatMap(({ root, children }) =>
          // Un onglet par session de premier niveau (avec le compte de ses sous-agents) ; un sous-agent de ce dossier n'a le sien que s'il est la page courante ou attend une réponse.
          [root, ...children.filter((c) => location.pathname.startsWith(`/sessions/${c.session.id}`) || c.session.pendingRequestCount > 0)].map(({ session: s, depth, byAgent, parentName }) => {
          const mine = !s.owner || s.owner.id === user?.id;
          return (
            <span key={s.id} className="wb-ws-group">
              {link(`/sessions/${s.id}`, location.pathname === `/sessions/${s.id}`, `${s.name}${byAgent ? ` · sous-agent${parentName ? ` de « ${parentName} »` : ''}` : ''}${s.owner && !mine ? ` · session de ${s.owner.name}` : ''}`, (
                <>
                  {depth > 0 && <span className="wb-tree">└</span>}
                  <span className={`wb-dot ${sessionDotClass(s)}`} />
                  {byAgent && depth === 0 && <i className="bi bi-robot wb-robot" aria-label="Sous-agent" />}
                  <span className="wb-ws-label">{s.name}</span>
                  {depth === 0 && children.length > 0 && <SubagentsCount children={children.map((c) => c.session)} />}
                  {s.context.overThreshold && <ContextDot context={s.context} />}
                  {s.owner && !mine ? <span className="wb-owner" title={`Session de ${s.owner.name}`}>{initialsOf(s.owner.name)}</span> : null}
                  {s.pendingRequestCount > 0 && <span className="wb-badge">{s.pendingRequestCount}</span>}
                </>
              ))}
              {s.browserActive &&
                link(`/sessions/${s.id}/browser`, location.pathname === `/sessions/${s.id}/browser`, `Navigateur de « ${s.name} »`, (
                  <>
                    <i className="bi bi-globe2 wb-browser-icon" /> Navigateur
                  </>
                ))}
              <SessionPageTabs sessionId={s.id} pages={pagesOf(s)} pathname={location.pathname} />
            </span>
          );
          }),
        )}
        {/* Relectures de la branche : un onglet chacune, après les sessions du dossier (rangées sous la session dans la sidebar). */}
        {ws.reviews.map((r) =>
            link(`/sessions/${r.id}`, location.pathname === `/sessions/${r.id}`, `${r.name} · relecture de la branche`, (
              <>
                <span className="wb-tree">└</span>
                <span className={`wb-dot ${sessionDotClass(r)}`} />
                <i className="bi bi-eye wb-robot" aria-label="Relecture" />
                <span className="wb-ws-label">{r.name}</span>
              </>
            )),
        )}
        {elsewhere.map((s) => {
          const mine = !s.owner || s.owner.id === user?.id;
          return link(`/sessions/${s.id}`, location.pathname === `/sessions/${s.id}`, `${s.name} · liée à la tâche, ${s.worksession ? `branche ${s.worksession.branch}` : 'dossier principal'}${s.owner && !mine ? ` · session de ${s.owner.name}` : ''}`, (
            <>
              <span className={`wb-dot ${sessionDotClass(s)}`} />
              <i className="bi bi-link-45deg wb-robot" aria-label="Session liée à la tâche, dans un autre dossier" />
              <span className="wb-ws-label">{s.name}</span>
              {s.owner && !mine ? <span className="wb-owner" title={`Session de ${s.owner.name}`}>{initialsOf(s.owner.name)}</span> : null}
              {s.pendingRequestCount > 0 && <span className="wb-badge">{s.pendingRequestCount}</span>}
            </>
          ));
        })}
        {archived.length > 0 && (
          <button
            type="button"
            className={`wb-ws-tab wb-ws-tab-btn${currentArchived ? ' active' : ''}`}
            title={`${archived.length} session(s) archivée(s) passée(s) par la tâche`}
            aria-haspopup="menu"
            onClick={(e) => {
              e.stopPropagation();
              const r = e.currentTarget.getBoundingClientRect();
              setArchivedMenu((m) => (m ? null : { top: r.bottom + 2, left: r.left }));
            }}
          >
            <i className="bi bi-archive wb-robot" />
            <span className="wb-ws-label">{currentArchived ? currentArchived.name : `Archivées (${archived.length})`}</span>
            <i className="bi bi-chevron-down wb-ws-chevron" />
          </button>
        )}
        {!ws.primary &&
          link(files, filesActive, `Fichiers · ${ws.name}${ws.branch ? ` · branche ${ws.branch}` : ''}`, (
            <>
              <i className="bi bi-folder2-open" /> Fichiers
            </>
          ))}
        {ws.terminals.map((t) =>
          link(`/terminals/${t.id}`, location.pathname === `/terminals/${t.id}`, t.status === 'RUNNING' ? 'Terminal ouvert' : 'Terminal fermé', (
            <>
              <i className={`bi bi-terminal wb-term-icon${t.status === 'RUNNING' ? ' live' : ''}`} /> {t.name}
            </>
          )),
        )}
      </div>
      {archivedMenu && (
        <PopMenu
          at={archivedMenu}
          onClose={() => setArchivedMenu(null)}
          items={archived.map((s) => ({ label: s.name, icon: location.pathname === `/sessions/${s.id}` ? 'bi-check2' : 'bi-archive', to: `/sessions/${s.id}` }))}
        />
      )}
      <span className={`wb-row-actions open wb-ws-add${menu ? ' open' : ''}`}>
        <button
          type="button"
          className="wb-plus"
          title="Ouvrir quelque chose dans ce dossier"
          onClick={(e) => {
            e.stopPropagation();
            setMenu((v) => !v);
          }}
        >
          <i className="bi bi-plus-lg" />
        </button>
        {menu && <AddMenu projectId={ws.projectId} session={ws.session ? { id: ws.session.id, name: ws.session.name, status: ws.session.status, worksessionId: ws.worksessionId, branch: ws.worksessionId ? ws.branch : null } : null} onClose={() => setMenu(false)} />}
      </span>
    </div>
  );
}
