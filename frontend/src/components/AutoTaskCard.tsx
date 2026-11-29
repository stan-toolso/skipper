import { useMutation, useQuery } from '@apollo/client';
import { Link } from 'react-router-dom';
import { DISMISS_AUTO_TASK, type Task } from '../graphql/operations';
import { TASK_DETAIL } from '../graphql/tasks';
import { useDialogs } from './Dialogs';

/**
 * Carte « Tâche créée pour cette branche » dans le transcript (événement `system`, raison `task_auto_created`) : Skipper
 * a créé une tâche d'office au premier fichier modifié par la session (une tâche = une branche = une pull request).
 * Elle ouvre la fiche de la tâche (où l'on modifie le titre provisoire) et propose « Ce n'est pas une tâche », qui
 * l'annule et détache le dossier. L'état réel de la tâche est relu (cache Apollo) : annulée, la carte le dit.
 */
export default function AutoTaskCard({ payload, stamp }: { payload: Record<string, unknown>; stamp?: React.ReactNode }) {
  const taskId = String(payload.taskId ?? '');
  const { confirm, showError } = useDialogs();
  const { data } = useQuery<{ task: Pick<Task, 'id' | 'title' | 'status' | 'autoCreated'> | null }>(TASK_DETAIL, { variables: { id: taskId }, skip: !taskId, fetchPolicy: 'cache-first' });
  const [dismiss, { loading }] = useMutation(DISMISS_AUTO_TASK, { refetchQueries: ['Sidebar', 'TaskDetail'], onError: (e) => void showError(e) });
  const task = data?.task;
  const title = task?.title ?? String(payload.title ?? '');
  const cancelled = task?.status === 'CANCELLED';
  const dismissable = Boolean(task && task.autoCreated && task.status !== 'CANCELLED' && task.status !== 'DONE');
  const onDismiss = async () => {
    const ok = await confirm({
      title: "Ce n'est pas une tâche",
      message: `La tâche « ${title} » sera annulée et son dossier de travail détaché : les modifications de la session restent, mais aucune tâche ne sera plus créée d'office pour cette branche.`,
      confirmLabel: 'Annuler la tâche',
      danger: true,
    });
    if (ok) await dismiss({ variables: { id: taskId } });
  };
  return (
    <div className="cc-event-card-row">
      {stamp}
      <div className={`cc-event-card cc-auto-task${cancelled ? ' cancelled' : ''}`}>
        <span className="cc-event-card-kind">
          <i className="bi bi-check2-square" /> {cancelled ? 'Tâche annulée (ce n’était pas une tâche)' : 'Tâche créée pour cette branche'}
        </span>
        <Link to={`/tasks/${taskId}`} className="cc-event-card-title" title="Ouvrir la fiche de la tâche (titre, résumé, discussion, pull request)">
          {title}
        </Link>
        <span className="cc-event-card-meta">
          {payload.branch ? (
            <span className="font-monospace">
              <i className="bi bi-git" /> {String(payload.branch)}
            </span>
          ) : null}
          {!cancelled && <span className="cc-event-card-desc">Titre provisoire : l'agent le précise, ou modifiez la tâche.</span>}
        </span>
        {dismissable && (
          <span className="cc-auto-task-actions">
            <Link to={`/tasks/${taskId}`} className="cc-btn">
              <i className="bi bi-pencil" /> Modifier
            </Link>
            <button type="button" className="cc-btn" disabled={loading} onClick={() => void onDismiss()} title="Annule la tâche et détache le dossier de travail ; aucune tâche ne sera plus créée d'office pour cette branche">
              <i className="bi bi-x-circle" /> Ce n'est pas une tâche
            </button>
          </span>
        )}
      </div>
    </div>
  );
}
