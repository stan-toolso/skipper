import { useMutation } from '@apollo/client';
import { useEffect, useState } from 'react';
import { Button, Card } from 'react-bootstrap';
import { Link } from 'react-router-dom';
import { CANCEL_TASK_CHECK, CHECK_STATUS, CHECK_TRIGGER, checkDuration, RUN_TASK_CHECK, TASK_CHECKS, type TaskCheck } from '../graphql/checks';
import { timeAgo } from '../lib/humanize';
import { usePollingQuery } from '../lib/usePollingQuery';
import { useDialogs } from './Dialogs';

/** Qui a demandé le contrôle, en clair : « commit poussé », « demandé par la session X », « lancé par Stan ». */
function origin(c: TaskCheck) {
  if (c.requestedBySession)
    return (
      <>
        demandé par <Link to={`/sessions/${c.requestedBySession.id}`}>{c.requestedBySession.name}</Link>
      </>
    );
  if (c.requestedBy) return <>lancé par {c.requestedBy.name}</>;
  return <>{CHECK_TRIGGER[c.trigger]}</>;
}

/** Secondes écoulées depuis une date, rafraîchies chaque seconde (contrôle en cours). */
function useElapsed(since: string | null, active: boolean): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  return since ? Math.max(0, Math.round((now - new Date(since).getTime()) / 1000)) : null;
}

function CheckRow({ c, latest, canWrite, onCancel }: { c: TaskCheck; latest: boolean; canWrite: boolean; onCancel: (c: TaskCheck) => void }) {
  const s = CHECK_STATUS[c.status];
  // La sortie du dernier contrôle rouge est dépliée d'office : c'est ce qu'on vient chercher.
  const [open, setOpen] = useState(latest && c.status === 'FAILED');
  const elapsed = useElapsed(c.startedAt, c.status === 'RUNNING');
  const detail = c.log || c.error;
  return (
    <div className={`task-check task-check-${c.status.toLowerCase()} border rounded p-2`}>
      <div className="d-flex align-items-center gap-2 flex-wrap">
        <span className={s.cls} title={`Contrôle ${s.label}`}>
          <i className={`bi ${s.icon} me-1`} />
          <span className="fw-semibold">{s.label}</span>
        </span>
        <span className="font-monospace text-secondary" title={c.sha}>
          {c.sha.slice(0, 7)}
        </span>
        {c.attempts > 1 && <span className="text-secondary" title="Exécution n° sur ce commit">#{c.attempts}</span>}
        <span className="ms-auto text-secondary">
          {c.status === 'RUNNING' && elapsed != null && `depuis ${checkDuration(elapsed)}${c.timeoutSeconds ? ` / ${checkDuration(c.timeoutSeconds)} max` : ''}`}
          {c.status === 'QUEUED' && (c.queuePosition ? `${c.queuePosition === 1 ? 'prochain' : `${c.queuePosition}e`} dans la file du projet` : 'en file')}
          {c.seconds != null && c.status !== 'RUNNING' && checkDuration(c.seconds)}
        </span>
      </div>
      <div className="text-secondary mt-1">
        {origin(c)}
        {c.pullRequest?.number != null && ` · PR #${c.pullRequest.number}`}
        {' · '}
        <span title={new Date(c.createdAt).toLocaleString('fr-FR')}>{timeAgo(c.finishedAt ?? c.startedAt ?? c.createdAt)}</span>
        {c.exitCode != null && c.exitCode !== 0 && ` · code ${c.exitCode}`}
        {c.cancelledBy && ` · annulé par ${c.cancelledBy.name}`}
      </div>
      {c.command && (
        <div className="font-monospace small text-secondary text-truncate" title={c.command}>
          $ {c.command}
        </div>
      )}
      <div className="d-flex gap-3 mt-1">
        {detail && (
          <Button size="sm" variant="link" className="p-0 small" onClick={() => setOpen((o) => !o)}>
            <i className={`bi ${open ? 'bi-chevron-up' : 'bi-chevron-down'} me-1`} />
            {open ? 'Masquer la sortie' : c.error ? "Voir l'erreur" : 'Voir la sortie'}
          </Button>
        )}
        {canWrite && c.status === 'QUEUED' && (
          <Button size="sm" variant="link" className="p-0 small text-danger" onClick={() => onCancel(c)}>
            Annuler
          </Button>
        )}
      </div>
      {open && detail && <pre className="task-check-log small mt-2 mb-0">{c.error ? c.error : c.log}</pre>}
    </div>
  );
}

/**
 * Contrôles de la tâche (tâche 3ca788ed) : chaque exécution du contrôle déclaré par le dépôt (.skipper/ci.json de la
 * branche de base), lancée par Skipper sur un commit de la branche — commit poussé d'une PR, politique de livraison,
 * agent (tasks.check_run), une personne (Lancer) — avec son déclencheur, sa durée et sa sortie.
 */
export default function TaskChecks({ taskId, canWrite }: { taskId: string; canWrite: boolean }) {
  const [showAll, setShowAll] = useState(false);
  const { data } = usePollingQuery<{ task: { id: string; checkConfigured: boolean; checks: TaskCheck[] } | null }>(TASK_CHECKS, { variables: { id: taskId, limit: 30 }, pollInterval: 5000 });
  const { confirm, showError } = useDialogs();
  const [run, { loading: running }] = useMutation(RUN_TASK_CHECK, { refetchQueries: ['TaskChecks', 'Sidebar'], onError: (e) => void showError(e) });
  const [cancel] = useMutation(CANCEL_TASK_CHECK, { refetchQueries: ['TaskChecks', 'Sidebar'], onError: (e) => void showError(e) });
  const checks = data?.task?.checks ?? [];
  const configured = data?.task?.checkConfigured ?? false;
  if (!data?.task || (!configured && checks.length === 0)) return null;
  const latest = checks.find((c) => c.status !== 'CANCELLED') ?? null;
  const active = checks.some((c) => c.status === 'QUEUED' || c.status === 'RUNNING');
  const shown = showAll ? checks : checks.slice(0, 5);
  const onRun = async () => {
    const rerun = latest?.status === 'PASSED' || latest?.status === 'FAILED';
    if (rerun && !(await confirm({ title: 'Relancer le contrôle', message: `Le dernier commit contrôlé (${latest!.sha.slice(0, 7)}) est ${CHECK_STATUS[latest!.status].label}. Skipper relance le contrôle sur le dernier commit de la branche, même s'il a déjà un résultat.`, confirmLabel: 'Relancer' }))) return;
    await run({ variables: { taskId, rerun } });
  };
  const onCancel = async (c: TaskCheck) => {
    if (await confirm({ title: 'Annuler le contrôle', message: `Le contrôle du commit ${c.sha.slice(0, 7)} sort de la file.`, confirmLabel: 'Annuler le contrôle', danger: true })) await cancel({ variables: { taskId, id: c.id } });
  };
  return (
    <Card className="mt-3 task-checks">
      <Card.Header className="d-flex align-items-center justify-content-between">
        <span title="Le contrôle déclaré par le dépôt (.skipper/ci.json de la branche de base), exécuté par Skipper dans un dossier propre : chaque commit poussé d'une PR est contrôlé">
          <i className="bi bi-shield-check me-2 text-secondary" />
          Contrôles
          {latest && <span className={`ms-2 small ${CHECK_STATUS[latest.status].cls}`}>{CHECK_STATUS[latest.status].label}</span>}
        </span>
        {canWrite && configured && (
          <Button size="sm" variant="link" className="p-0 small" disabled={running || active} title={active ? 'Un contrôle est déjà en file ou en cours' : 'Lancer le contrôle sur le dernier commit de la branche'} onClick={() => void onRun()}>
            <i className="bi bi-play-circle me-1" />
            {latest ? 'Relancer' : 'Lancer'}
          </Button>
        )}
      </Card.Header>
      <Card.Body className="small">
        {checks.length === 0 ? (
          <div className="text-secondary fst-italic">Aucun contrôle encore : le prochain commit poussé d'une PR de la tâche sera contrôlé.</div>
        ) : (
          <div className="d-flex flex-column gap-2">
            {shown.map((c) => (
              <CheckRow key={c.id} c={c} latest={c.id === latest?.id} canWrite={canWrite} onCancel={(x) => void onCancel(x)} />
            ))}
            {checks.length > shown.length && (
              <Button size="sm" variant="link" className="p-0 small align-self-start" onClick={() => setShowAll(true)}>
                {checks.length - shown.length} contrôle{checks.length - shown.length > 1 ? 's' : ''} plus ancien{checks.length - shown.length > 1 ? 's' : ''}
              </Button>
            )}
          </div>
        )}
      </Card.Body>
    </Card>
  );
}
