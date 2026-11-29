import { useMemo, useState, type ReactNode } from 'react';
import { useAuth } from '../auth/AuthContext';
import BoardView, { CustomizeButton } from '../board/BoardView';
import type { BoardContext } from '../board/registry';
import { useBoard } from '../board/useBoard';
import { DEFAULT_TASKS_LAYOUT } from '../board/widgets/pilot';
import { Button, ButtonGroup } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import type { Task } from '../graphql/operations';
import { timeAgo } from '../lib/humanize';
import { useElementWidth } from '../lib/useElementWidth';
import {
  agingWip,
  byAssignee,
  byPriority,
  DAY,
  dashboardStats,
  formatDays,
  hasRunningSession,
  isOpen,
  nextTasks,
  PERIOD_CHOICES,
  shortDate,
  WATCH_LABELS,
  watchlist,
  type Breakdown,
  type AgingItem,
  type DashboardStats,
  type FlowPoint,
  type WatchReason,
  type WeekBucket,
} from '../lib/taskStats';
import TaskActions from './TaskActions';
import { PersonChip, TaskPriorityBadge, TaskStatusBadge, TaskTags } from './TaskBadges';
import type { LaunchTarget } from './TaskLaunchModal';
import '../pages/dashboard.css';

const PERIOD_KEY = 'skipper.tasks.dashboard.weeks';
const DEFAULT_WEEKS = 8;
export const longDate = (d: Date) => d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
export const fmt1 = (n: number) => n.toLocaleString('fr-FR', { maximumFractionDigits: 1 });

export interface TaskDashboardProps {
  /** Toutes les tâches du périmètre filtré, terminées et annulées comprises. */
  tasks: Task[];
  showProject: boolean;
  onEdit: (t: Task) => void;
  onTag: (tag: string) => void;
  targets: Map<string, LaunchTarget>;
  /** Projet de la page : la vue est alors l'agencement `project:<id>:tasks` (composable) ; sans projet, l'agencement par défaut. */
  projectId?: string | null;
}

/**
 * Vue « pilotage » des tâches, pensée pour qui suit l'avancement d'un projet : indicateurs clés, avancement cumulé et
 * prévision de fin du reste à faire, flux créées / terminées par semaine, répartition de la charge, puis ce qui demande
 * un regard (retards, blocages, en cours sans activité), ce qui est en cours, ce qu'il faudrait lancer ensuite et ce qui
 * vient d'être terminé. Les calculs sont dans lib/taskStats.ts ; les blocs dans board/widgets/pilot.tsx, rendus depuis
 * l'agencement de la portée `project:<id>:tasks` (bouton « Personnaliser », outil `board`).
 */
export default function TaskDashboard({ tasks, showProject, onEdit, onTag, targets, projectId = null }: TaskDashboardProps) {
  const [weeks, setWeeks] = useState(() => {
    try {
      const n = Number(localStorage.getItem(PERIOD_KEY));
      return PERIOD_CHOICES.some((c) => c.weeks === n) ? n : DEFAULT_WEEKS;
    } catch {
      return DEFAULT_WEEKS;
    }
  });
  const choosePeriod = (n: number) => {
    setWeeks(n);
    try {
      localStorage.setItem(PERIOD_KEY, String(n));
    } catch {
      /* ignore */
    }
  };
  // L'instant de référence suit les rafraîchissements de la liste (sondage toutes les quelques secondes).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const now = useMemo(() => new Date(), [tasks]);
  const stats = useMemo(() => dashboardStats(tasks, now, weeks), [tasks, now, weeks]);
  const { user, costUnit } = useAuth();
  const board = useBoard(projectId ? `project:${projectId}:tasks` : null, DEFAULT_TASKS_LAYOUT);
  const ctx: BoardContext = { kind: 'tasks', viewer: user, showCostTile: costUnit === 'CREDIT' || Boolean(user?.isSuperAdmin), home: null, project: null, tasks: { tasks, stats, now, weeks, showProject, onEdit, onTag, targets }, refetch: ['Tasks'] };

  return (
    <div className="task-dash">
      <div className="task-dash-filters">
        <span>Période</span>
        <ButtonGroup size="sm">
          {PERIOD_CHOICES.map((c) => (
            <Button key={c.weeks} variant={weeks === c.weeks ? 'secondary' : 'outline-secondary'} onClick={() => choosePeriod(c.weeks)} title={`Les ${c.weeks} dernières semaines, semaine en cours comprise`}>
              {c.label}
            </Button>
          ))}
        </ButtonGroup>
        <span>
          du {shortDate(stats.buckets[0].start)} à aujourd’hui · {tasks.length} tâche{tasks.length > 1 ? 's' : ''} dans le périmètre filtré
        </span>
        <span className="ms-auto">
          <CustomizeButton board={board} />
        </span>
      </div>
      <BoardView board={board} ctx={ctx} scopeLabel="le pilotage des tâches" columns={[6, 6]} />
    </div>
  );
}

export const PRIORITY_RANK = { URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3 } as const;

export const WATCH_ICONS: Record<WatchReason, { icon: string; cls: string }> = {
  overdue: { icon: 'bi-exclamation-triangle', cls: 'bad' },
  blocked: { icon: 'bi-sign-stop', cls: 'bad' },
  urgent_idle: { icon: 'bi-lightning-charge', cls: 'warn' },
  stale: { icon: 'bi-moon', cls: 'warn' },
  due_soon: { icon: 'bi-calendar-event', cls: '' },
};

/** État de la session en charge d'une tâche en cours : au travail, en attente, ou sans agent actif. */
export function sessionState(t: Task): { icon: string; cls: string; label: string } {
  if (t.session?.status === 'RUNNING' && t.session.activity === 'BUSY') return { icon: 'bi-cpu', cls: 'busy', label: 'Agent au travail :' };
  if (t.session?.status === 'RUNNING') return { icon: 'bi-hourglass-split', cls: 'warn', label: 'Agent en attente :' };
  if (t.session) return { icon: 'bi-pause-circle', cls: '', label: 'Session arrêtée :' };
  return { icon: 'bi-person-workspace', cls: '', label: 'Sans session' };
}
export const sessionRank = (t: Task) => (t.session?.status === 'RUNNING' && t.session.activity === 'BUSY' ? 0 : hasRunningSession(t) ? 1 : 2);

export function Tile({ icon, label, value, unit, sub, alert, title, date }: { icon: string; label: string; value: ReactNode; unit?: string; sub?: ReactNode; alert?: boolean; title?: string; date?: boolean }) {
  return (
    <div className={`dash-tile${alert ? ' alert' : ''}`} title={title}>
      <div className="dash-tile-label">
        <i className={`bi ${icon}`} /> {label}
      </div>
      <div className={`dash-tile-value${date ? ' date' : ''}`}>
        {value}
        {unit && <small>{unit}</small>}
      </div>
      {sub && <div className="dash-tile-sub">{sub}</div>}
    </div>
  );
}

export function Item({ task, icon, iconClass = '', meta, side }: { task: Task; icon: string; iconClass?: string; meta: ReactNode; side?: ReactNode }) {
  return (
    <li>
      <span className={`icon ${iconClass}`}>
        <i className={`bi ${icon}`} />
      </span>
      <div className="main">
        <Link to={`/tasks/${task.id}`} className="title" title={task.title}>
          {task.title}
        </Link>
        <div className="meta">{meta}</div>
      </div>
      {side && <div className="side">{side}</div>}
    </li>
  );
}

/** Barres horizontales empilées (en cours en accent, à faire en gris), sur une même échelle. */
export function Bars({ rows, empty = 'Aucune tâche.' }: { rows: Breakdown[]; empty?: string }) {
  const max = Math.max(1, ...rows.map((r) => r.todo + r.inProgress));
  if (rows.every((r) => r.todo + r.inProgress === 0)) return <div className="hint mt-2">{empty}</div>;
  return (
    <>
      <div className="task-dash-legend">
        <span>
          <i className="task-dash-key sw done" /> en cours
        </span>
        <span>
          <i className="task-dash-key sw" /> à faire
        </span>
      </div>
      <div className="task-dash-bars">
        {rows.map((r) => {
          const total = r.todo + r.inProgress;
          return (
            <div key={r.key} className="contents" style={{ display: 'contents' }}>
              <span className="lbl" title={r.label}>
                {r.label}
              </span>
              <div className="task-dash-bar" title={`${r.inProgress} en cours, ${r.todo} à faire`}>
                {r.inProgress > 0 && <span className="ip" style={{ width: `${(r.inProgress / max) * 100}%` }} />}
                {r.todo > 0 && <span className="td" style={{ width: `${(r.todo / max) * 100}%` }} />}
              </div>
              <span className={`num${total === 0 ? ' opacity-50' : ''}`}>{total}</span>
            </div>
          );
        })}
      </div>
    </>
  );
}

/**
 * Vieillissement des tâches en cours : une barre par tâche (âge depuis le passage en cours), les plus anciennes
 * d'abord, avec les repères médiane et p85 du cycle time ; au-delà du p85, la barre passe en alerte.
 */
export function AgingBars({ items, median, p85, max = 10 }: { items: AgingItem<Task>[]; median: number | null; p85: number | null; max?: number }) {
  if (items.length === 0) return <div className="hint mt-2">Aucune tâche en cours.</div>;
  const shown = items.slice(0, max);
  const scale = Math.max(1, shown[0].age, p85 ?? 0) * 1.05;
  const pos = (d: number) => `${(d / scale) * 100}%`;
  return (
    <>
      <div className="task-dash-legend">
        <span>
          <i className="task-dash-key sw done" /> en cours
        </span>
        {p85 !== null && (
          <span>
            <i className="task-dash-key sw over" /> au-delà du p85
          </span>
        )}
        {median !== null && (
          <span>
            <i className="task-dash-key mark" /> médiane {formatDays(median)}
          </span>
        )}
        {p85 !== null && (
          <span>
            <i className="task-dash-key mark p85" /> p85 {formatDays(p85)}
          </span>
        )}
      </div>
      <div className="task-dash-bars">
        {shown.map(({ task: t, age }) => (
          <div key={t.id} style={{ display: 'contents' }}>
            <Link to={`/tasks/${t.id}`} className="lbl" title={t.title}>
              {t.title}
            </Link>
            <div className="task-dash-aging" title={`En cours depuis ${formatDays(age)}`}>
              <span className={p85 !== null && age > p85 ? 'over' : ''} style={{ width: pos(age) }} />
              {median !== null && <i className="mark" style={{ left: pos(median) }} />}
              {p85 !== null && <i className="mark p85" style={{ left: pos(p85) }} />}
            </div>
            <span className="num">{formatDays(age)}</span>
          </div>
        ))}
      </div>
      {items.length > max && <div className="hint mt-1">… et {items.length - max} autre{items.length - max > 1 ? 's' : ''}, plus récentes.</div>}
    </>
  );
}

// ---- Graphiques SVG --------------------------------------------------------------------------------

/** Graduations « rondes » de 0 au-dessus de `max` : 4 à 6 pas de 1, 2, 5, 10, 20… */
function niceTicks(max: number): number[] {
  const rough = Math.max(1, max) / 4;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= rough) ?? 10 * pow;
  const top = Math.max(step, Math.ceil(max / step) * step);
  const ticks: number[] = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(v);
  return ticks;
}

/** Colonne à sommet arrondi (4 px) et base carrée. */
function column(x: number, y: number, w: number, h: number): string {
  const r = Math.min(4, w / 2, h);
  if (h <= 0) return '';
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

function Tooltip({ x, width, children }: { x: number; width: number; children: ReactNode }) {
  const left = x < width / 2;
  return (
    <div className="task-dash-tooltip" style={left ? { left: x + 12 } : { right: width - x + 12 }}>
      {children}
    </div>
  );
}

export function BurnupChart({ stats, now }: { stats: DashboardStats; now: Date }) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pts = stats.burnup;
  const height = 190;
  const padL = 30;
  const padR = 12;
  const padT = 12;
  const padB = 22;
  const plotW = Math.max(0, width - padL - padR);
  const plotH = height - padT - padB;
  const start = pts[0].date.getTime();
  const today = now.getTime();
  const last = pts[pts.length - 1];
  const remaining = last.scope - last.done;
  const perDay = stats.throughput.mean / 7;
  // Projection au débit moyen, depuis aujourd'hui ; l'horizon s'étend jusqu'à elle, au plus une demi-période après aujourd'hui.
  const projectedEnd = remaining > 0 && perDay > 0 ? today + (remaining / perDay) * DAY : null;
  const xMax = Math.max(today + DAY, Math.min(projectedEnd ?? today, today + (stats.weeks * 7 * DAY) / 2));
  const ticks = niceTicks(Math.max(...pts.map((p) => p.scope)));
  const yTop = ticks[ticks.length - 1];
  const x = (ms: number) => padL + ((ms - start) / (xMax - start)) * plotW;
  const y = (v: number) => padT + plotH - (v / yTop) * plotH;
  const px = (i: number) => x(Math.min(pts[i].date.getTime() + DAY, today));
  const scopePath = pts.map((p, i) => `${i ? 'L' : 'M'}${px(i).toFixed(1)},${y(p.scope).toFixed(1)}`).join(' ');
  const donePath = pts.map((p, i) => `${i ? 'L' : 'M'}${px(i).toFixed(1)},${y(p.done).toFixed(1)}`).join(' ');
  const areaPath = `${donePath} L${px(pts.length - 1).toFixed(1)},${y(0)} L${px(0).toFixed(1)},${y(0)} Z`;
  const projEnd = projectedEnd ? Math.min(projectedEnd, xMax) : null;
  const projY = projEnd ? last.done + ((projEnd - today) / DAY) * perDay : 0;
  const projReached = projectedEnd !== null && projectedEnd <= xMax;
  const xToday = x(today);
  const labelAnchor = xToday + 48 < width ? 'start' : 'end';
  const labelX = labelAnchor === 'start' ? xToday + 7 : xToday - 7;

  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ms = start + ((e.clientX - rect.left) / Math.max(1, plotW)) * (xMax - start);
    let best = 0;
    for (let i = 1; i < pts.length; i++) if (Math.abs(pts[i].date.getTime() + DAY - ms) < Math.abs(pts[best].date.getTime() + DAY - ms)) best = i;
    setHover(best);
  };
  const h = hover !== null ? pts[hover] : null;

  return (
    <div ref={ref} className="task-dash-chart-wrap">
      {width > 0 && (
        <svg className="task-dash-chart" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Avancement cumulé sur ${stats.weeks} semaines : ${last.done} terminées sur ${last.scope}`}>
          {ticks.map((t) => (
            <g key={t}>
              <line className="grid" x1={padL} x2={width - padR} y1={y(t)} y2={y(t)} />
              <text x={padL - 4} y={y(t) + 3} textAnchor="end">
                {t}
              </text>
            </g>
          ))}
          <path className="done-area" d={areaPath} />
          <path className="scope" d={scopePath} />
          <path className="done" d={donePath} />
          {projEnd && projEnd > today && <line className="forecast" x1={xToday} y1={y(last.done)} x2={x(projEnd)} y2={y(Math.min(projY, last.scope))} />}
          {projReached && projEnd && <circle className="marker forecast" cx={x(projEnd)} cy={y(last.scope)} r={4} />}
          {xToday < width - padR - 1 && <line className="today-line" x1={xToday} x2={xToday} y1={padT} y2={padT + plotH} />}
          <circle className="marker scope" cx={xToday} cy={y(last.scope)} r={4} />
          <circle className="marker done" cx={xToday} cy={y(last.done)} r={4} />
          <text x={labelX} y={y(last.scope) - 5} textAnchor={labelAnchor}>
            {last.scope} au total
          </text>
          <text x={labelX} y={y(last.done) + (projEnd && projEnd > today ? 13 : last.scope - last.done < yTop / 8 ? 12 : -5)} textAnchor={labelAnchor}>
            {last.done} terminées
          </text>
          {h && (
            <>
              <line className="crosshair" x1={px(hover!)} x2={px(hover!)} y1={padT} y2={padT + plotH} />
              <circle className="marker scope" cx={px(hover!)} cy={y(h.scope)} r={4} />
              <circle className="marker done" cx={px(hover!)} cy={y(h.done)} r={4} />
            </>
          )}
          <text x={padL} y={height - 6}>
            {shortDate(pts[0].date)}
          </text>
          <text x={xToday} y={height - 6} textAnchor={xToday > width - 60 ? 'end' : 'middle'}>
            aujourd’hui
          </text>
          {projReached && projEnd && x(projEnd) - xToday > 70 && (
            <text x={x(projEnd)} y={height - 6} textAnchor="end">
              {shortDate(new Date(projEnd))}
            </text>
          )}
          <rect className="hit" x={padL} y={0} width={plotW} height={height} onPointerMove={onMove} onPointerLeave={() => setHover(null)} />
        </svg>
      )}
      {h && hover !== null && (
        <Tooltip x={px(hover)} width={width}>
          <div className="t">{longDate(h.date)}</div>
          <div>
            <i className="task-dash-key" />
            <span className="v">{h.scope}</span> au total
          </div>
          <div>
            <i className="task-dash-key done" />
            <span className="v">{h.done}</span> terminées
          </div>
          <div>
            <i className="task-dash-key" style={{ visibility: 'hidden' }} />
            <span className="v">{h.scope - h.done}</span> restantes
          </div>
        </Tooltip>
      )}
      <div className="task-dash-legend">
        <span>
          <i className="task-dash-key" /> Périmètre
        </span>
        <span>
          <i className="task-dash-key done" /> Terminées
        </span>
        {projEnd && projEnd > today && (
          <span>
            <i className="task-dash-key forecast" /> Projection au débit moyen{projReached ? ` (${shortDate(new Date(projectedEnd!))})` : ' (au-delà du graphique)'}
          </span>
        )}
      </div>
      <details className="task-dash-data">
        <summary>Données par semaine</summary>
        <table className="table table-sm mb-0">
          <thead>
            <tr>
              <th>Semaine du</th>
              <th className="num">Périmètre</th>
              <th className="num">Terminées</th>
              <th className="num">Restantes</th>
            </tr>
          </thead>
          <tbody>
            {stats.buckets.map((b) => {
              const p = pts.find((q) => q.date.getTime() === b.start.getTime()) ?? pts[0];
              return (
                <tr key={b.label}>
                  <td>{b.label}</td>
                  <td className="num">{p.scope}</td>
                  <td className="num">{p.done}</td>
                  <td className="num">{p.scope - p.done}</td>
                </tr>
              );
            })}
            <tr>
              <td>Aujourd’hui</td>
              <td className="num">{last.scope}</td>
              <td className="num">{last.done}</td>
              <td className="num">{last.scope - last.done}</td>
            </tr>
          </tbody>
        </table>
      </details>
    </div>
  );
}

export function ThroughputChart({ buckets }: { buckets: WeekBucket[] }) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const height = 190;
  const padL = 30;
  const padR = 8;
  const padT = 12;
  const padB = 22;
  const plotW = Math.max(0, width - padL - padR);
  const plotH = height - padT - padB;
  const ticks = niceTicks(Math.max(...buckets.map((b) => Math.max(b.created, b.done))));
  const yTop = ticks[ticks.length - 1];
  const y = (v: number) => padT + plotH - (v / yTop) * plotH;
  const slot = plotW / buckets.length;
  const barW = Math.min(14, Math.max(3, (slot - 6) / 2));
  const every = Math.max(1, Math.ceil(44 / Math.max(1, slot)));
  const lastIdx = buckets.length - 1;
  const h = hover !== null ? buckets[hover] : null;
  const hx = hover !== null ? padL + hover * slot + slot / 2 : 0;

  return (
    <div ref={ref} className="task-dash-chart-wrap">
      {width > 0 && (
        <svg className="task-dash-chart" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Tâches créées et terminées par semaine sur ${buckets.length} semaines`}>
          {ticks.map((t) => (
            <g key={t}>
              <line className="grid" x1={padL} x2={width - padR} y1={y(t)} y2={y(t)} />
              <text x={padL - 4} y={y(t) + 3} textAnchor="end">
                {t}
              </text>
            </g>
          ))}
          {buckets.map((b, i) => {
            const gx = padL + i * slot;
            const cx = gx + slot / 2;
            const current = i === lastIdx ? ' current' : '';
            return (
              <g key={b.label} className="slot" onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}>
                <path className={`created${current}`} d={column(cx - barW - 1, y(b.created), barW, y(0) - y(b.created))} />
                <path className={`finished${current}`} d={column(cx + 1, y(b.done), barW, y(0) - y(b.done))} />
                <rect className="hit" x={gx} y={0} width={slot} height={height} />
                {(i === lastIdx || (i % every === 0 && (lastIdx - i) * slot >= 64)) && (
                  <text x={cx} y={height - 6} textAnchor="middle">
                    {i === lastIdx ? 'cette sem.' : b.label}
                  </text>
                )}
              </g>
            );
          })}
          <line className="grid" x1={padL} x2={width - padR} y1={y(0)} y2={y(0)} />
        </svg>
      )}
      {h && (
        <Tooltip x={hx} width={width}>
          <div className="t">Semaine du {h.label}</div>
          <div>
            <i className="task-dash-key sw" />
            <span className="v">{h.created}</span> créées
          </div>
          <div>
            <i className="task-dash-key sw done" />
            <span className="v">{h.done}</span> terminées
          </div>
          {h.cancelled > 0 && (
            <div>
              <i className="task-dash-key sw" style={{ visibility: 'hidden' }} />
              <span className="v">{h.cancelled}</span> annulées
            </div>
          )}
        </Tooltip>
      )}
      <div className="task-dash-legend">
        <span>
          <i className="task-dash-key sw" /> Créées
        </span>
        <span>
          <i className="task-dash-key sw done" /> Terminées
        </span>
        <span>
          <i className="task-dash-key sw done current" /> Semaine en cours (incomplète)
        </span>
      </div>
      <details className="task-dash-data">
        <summary>Données par semaine</summary>
        <table className="table table-sm mb-0">
          <thead>
            <tr>
              <th>Semaine du</th>
              <th className="num">Créées</th>
              <th className="num">Terminées</th>
              <th className="num">Annulées</th>
            </tr>
          </thead>
          <tbody>
            {buckets.map((b) => (
              <tr key={b.label}>
                <td>{b.label}</td>
                <td className="num">{b.created}</td>
                <td className="num">{b.done}</td>
                <td className="num">{b.cancelled}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

/** Flux cumulé : trois aires empilées (terminées en bas, en cours, à faire en haut), un point par jour. */
export function FlowChart({ points }: { points: FlowPoint[] }) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const height = 190;
  const padL = 30;
  const padR = 12;
  const padT = 12;
  const padB = 22;
  const plotW = Math.max(0, width - padL - padR);
  const plotH = height - padT - padB;
  const n = points.length;
  const ticks = niceTicks(Math.max(...points.map((p) => p.todo + p.inProgress + p.done)));
  const yTop = ticks[ticks.length - 1];
  const x = (i: number) => padL + (n > 1 ? (i / (n - 1)) * plotW : plotW);
  const y = (v: number) => padT + plotH - (v / yTop) * plotH;
  // Bande entre deux cumuls : le haut de gauche à droite, puis le bas de droite à gauche.
  const band = (lo: (p: FlowPoint) => number, hi: (p: FlowPoint) => number) =>
    `${points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(hi(p)).toFixed(1)}`).join(' ')} ${points
      .map((p, i) => [i, p] as const)
      .reverse()
      .map(([i, p]) => `L${x(i).toFixed(1)},${y(lo(p)).toFixed(1)}`)
      .join(' ')} Z`;
  const done = (p: FlowPoint) => p.done;
  const started = (p: FlowPoint) => p.done + p.inProgress;
  const total = (p: FlowPoint) => p.done + p.inProgress + p.todo;
  const last = points[n - 1];
  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const i = Math.round(((e.clientX - rect.left) / Math.max(1, plotW)) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };
  const h = hover !== null ? points[hover] : null;

  return (
    <div ref={ref} className="task-dash-chart-wrap">
      {width > 0 && (
        <svg className="task-dash-chart" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Flux cumulé : aujourd’hui ${last.todo} à faire, ${last.inProgress} en cours, ${last.done} terminées`}>
          {ticks.map((t) => (
            <g key={t}>
              <line className="grid" x1={padL} x2={width - padR} y1={y(t)} y2={y(t)} />
              <text x={padL - 4} y={y(t) + 3} textAnchor="end">
                {t}
              </text>
            </g>
          ))}
          <path className="flow-done" d={band(() => 0, done)} />
          <path className="flow-ip" d={band(done, started)} />
          <path className="flow-todo" d={band(started, total)} />
          {h && hover !== null && <line className="crosshair" x1={x(hover)} x2={x(hover)} y1={padT} y2={padT + plotH} />}
          <text x={padL} y={height - 6}>
            {shortDate(points[0].date)}
          </text>
          <text x={x(n - 1)} y={height - 6} textAnchor="end">
            aujourd’hui
          </text>
          <rect className="hit" x={padL} y={0} width={plotW} height={height} onPointerMove={onMove} onPointerLeave={() => setHover(null)} />
        </svg>
      )}
      {h && hover !== null && (
        <Tooltip x={x(hover)} width={width}>
          <div className="t">{longDate(h.date)}</div>
          <div>
            <i className="task-dash-key sw" />
            <span className="v">{h.todo}</span> à faire
          </div>
          <div>
            <i className="task-dash-key sw done" />
            <span className="v">{h.inProgress}</span> en cours
          </div>
          <div>
            <i className="task-dash-key sw finished" />
            <span className="v">{h.done}</span> terminées
          </div>
        </Tooltip>
      )}
      <div className="task-dash-legend">
        <span>
          <i className="task-dash-key sw" /> À faire
        </span>
        <span>
          <i className="task-dash-key sw done" /> En cours
        </span>
        <span>
          <i className="task-dash-key sw finished" /> Terminées
        </span>
      </div>
      <details className="task-dash-data">
        <summary>Données par semaine</summary>
        <table className="table table-sm mb-0">
          <thead>
            <tr>
              <th>Jour</th>
              <th className="num">À faire</th>
              <th className="num">En cours</th>
              <th className="num">Terminées</th>
            </tr>
          </thead>
          <tbody>
            {points
              .filter((p, i) => i === n - 1 || p.date.getDay() === 1)
              .map((p, i, all) => (
                <tr key={p.date.getTime()}>
                  <td>{i === all.length - 1 ? 'Aujourd’hui' : shortDate(p.date)}</td>
                  <td className="num">{p.todo}</td>
                  <td className="num">{p.inProgress}</td>
                  <td className="num">{p.done}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
