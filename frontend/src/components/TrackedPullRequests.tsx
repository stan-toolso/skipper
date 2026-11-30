import { useMutation } from '@apollo/client';
import { useState } from 'react';
import { Alert, Button, Form, Modal } from 'react-bootstrap';
import { useNavigate } from 'react-router-dom';
import {
  canRequestReview,
  canResolveConflicts,
  DELETE_PULL_REQUEST,
  forgeOfUrl,
  localWorkText,
  prRef,
  REGISTER_PULL_REQUEST,
  RESOLVE_PULL_REQUEST_CONFLICTS,
  BLOCK_AUTO_MERGE,
  UNBLOCK_AUTO_MERGE,
  STAGE_LABELS,
  TRACKED_PR_REFETCH,
  UPDATE_PULL_REQUEST,
  type AttestedCheck,
  type PullRequestStage,
  type TrackedPullRequest,
  type TrackedPullRequestSummary,
} from '../graphql/pullRequests';
import { useRequestCodeReview } from './CodeReview';
import { useDialogs } from './Dialogs';
import PopMenu, { type MenuItem } from './PopMenu';
import { CreatePullRequestModal, PullRequestIndicators, PullRequestModal, type PullRequestRelated } from './PullRequests';

/**
 * Pull requests suivies : pastille d'étape, puce compacte (cartes et grilles de tâches), menu « ⋮ » des actions de suivi
 * (détail technique via la fenêtre de la forge, statut, note, tâche, arrêt du suivi) et fenêtre « Suivre
 * une pull request ». Une PR « en préparation » (branche avec des modifications, pas encore ouverte) propose de la
 * créer (fenêtre de création du panneau git). La PR GitHub en direct (checks, revues, fusion) reste `PullRequestModal`,
 * qui reçoit le dépôt quand la PR n'est pas dans celui du projet.
 */

export function PullRequestStageBadge({ stage, className = '' }: { stage: PullRequestStage; className?: string }) {
  const s = STAGE_LABELS[stage];
  return (
    <span className={`pr-stage ${s.cls} ${className}`} title={s.hint}>
      <i className={`bi ${s.icon} me-1`} />
      {s.label}
    </span>
  );
}

/** Indicateurs GitHub (checks, conflits, revue) d'une PR suivie, à partir de son instantané ; travail local d'une PR en préparation. */
export function TrackedPullRequestIndicators({ pr, policyText = false }: { pr: TrackedPullRequestSummary; policyText?: boolean }) {
  if (pr.status === 'PENDING') {
    const work = localWorkText(pr);
    return work ? <span className="small text-secondary">{work}</span> : null;
  }
  if (pr.status !== 'OPEN') return null;
  return (
    <>
      <PullRequestIndicators pr={{ number: pr.number ?? 0, title: pr.title, url: pr.url, state: 'OPEN', isDraft: pr.isDraft, mergeable: pr.mergeable ?? 'UNKNOWN', reviewDecision: pr.reviewDecision, checksState: pr.checksState, headRefName: '', baseRefName: '' }} showState={false} />
      {pr.attestedCheck && <AttestedCheckBadge check={pr.attestedCheck} />}
      {pr.policyState && <PolicyStateBadge state={pr.policyState} text={policyText} />}
      {pr.risk && (
        <span className={`small ms-1 ${pr.risk.level >= 2 ? 'text-warning' : 'text-secondary'}`} title={riskTitle(pr.risk)}>
          <i className="bi bi-speedometer2 me-1" />
          {pr.risk.level}
          {pr.risk.blockedAt ? <i className="bi bi-hand-index ms-1 text-danger" /> : pr.risk.vetoUntil && !pr.risk.autoMergedAt && new Date(pr.risk.vetoUntil) > new Date() ? <i className="bi bi-hourglass-split ms-1" /> : null}
        </span>
      )}
    </>
  );
}

const RISK_LEVELS = ['routine', 'visible', 'sensible', 'décision'];

/** Où en est la politique de livraison pour la PR : icône (puces) ou texte court (listes, fiche). */
export function PolicyStateBadge({ state, text }: { state: NonNullable<TrackedPullRequestSummary['policyState']>; text?: boolean }) {
  const icon = state.action === 'merge' ? 'bi-check2-circle' : state.until ? 'bi-hourglass-split' : state.action === 'approval' || /accord|personne/.test(state.reason) ? 'bi-person-raised-hand' : 'bi-robot';
  const title = `Politique de livraison : ${state.reason} (mis à jour ${new Date(state.updatedAt).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })})`;
  return (
    <span className="small ms-1 text-secondary policy-state" title={title} aria-label={title}>
      <i className={`bi ${icon}`} />
      {text && <span className="ms-1">{state.reason}</span>}
    </span>
  );
}

/** Info-bulle du niveau de risque : niveau, raisons, délai d'opposition ou blocage. */
function riskTitle(r: NonNullable<TrackedPullRequestSummary['risk']>): string {
  const parts = [`Niveau de risque ${r.level} (${RISK_LEVELS[r.level]}) sur ${r.sha.slice(0, 7)}`];
  if (r.reasons.length) parts.push(r.reasons.join(' ; '));
  if (r.blockedAt) parts.push(`fusion automatique bloquée${r.blockedReason ? ` : ${r.blockedReason}` : ''}`);
  else if (r.vetoUntil && !r.autoMergedAt) parts.push(`part le ${new Date(r.vetoUntil).toLocaleString('fr-FR', { weekday: 'long', hour: '2-digit', minute: '2-digit' })} sauf objection`);
  return parts.join(' · ');
}

const ATTESTED: Record<AttestedCheck['status'], { icon: string; cls: string; label: string }> = {
  QUEUED: { icon: 'bi-clock', cls: 'text-secondary', label: 'en file' },
  RUNNING: { icon: 'bi-hourglass-split', cls: 'text-secondary', label: 'en cours' },
  CANCELLED: { icon: 'bi-slash-circle', cls: 'text-secondary', label: 'annulé' },
  PASSED: { icon: 'bi-shield-check', cls: 'text-success', label: 'vert' },
  FAILED: { icon: 'bi-shield-x', cls: 'text-danger', label: 'rouge' },
  ERROR: { icon: 'bi-shield-exclamation', cls: 'text-warning', label: "n'a pas pu s'exécuter" },
};

/** Contrôle attesté du dernier commit contrôlé : lancé par Skipper lui-même, il tient lieu de CI pour la politique de livraison. */
export function AttestedCheckBadge({ check }: { check: AttestedCheck }) {
  const a = ATTESTED[check.status];
  const title = `Contrôle attesté par Skipper (${check.command ?? '?'}) sur ${check.sha.slice(0, 7)} : ${a.label}${check.seconds != null ? `, ${check.seconds} s` : ''}${check.source === 'PR_OPEN' ? ' (lancé à l’ouverture de la PR, dossier sans modification)' : ''}`;
  return (
    <span className={`small ms-1 ${a.cls}`} title={title} aria-label={title}>
      <i className={`bi ${a.icon}`} />
    </span>
  );
}

/** Fenêtre à ouvrir pour une PR suivie : son détail GitHub, ou sa création quand elle est en préparation. */
type Window = { kind: 'github'; number: number; repo: string | null } | { kind: 'create'; worksessionId: string };

/** La fenêtre qui convient à une PR suivie : création pour une PR en préparation (dossier de travail connu), détail GitHub sinon. */
export function windowFor(pr: TrackedPullRequestSummary): Window | null {
  if (pr.number == null) return pr.worksession ? { kind: 'create', worksessionId: pr.worksession.id } : null;
  return { kind: 'github', number: pr.number, repo: pr.foreignRepo ? pr.repo : null };
}

/**
 * Rend la fenêtre demandée (détail GitHub ou création) ; après une création, enchaîne sur le détail de la PR ouverte.
 * `full` (la PR suivie complète, quand on l'a) ajoute à la fenêtre GitHub les liens reliés et « Résoudre les conflits ».
 */
export function PullRequestWindow({ projectId, window, full, onClose }: { projectId: string; window: Window; full?: TrackedPullRequest; onClose: () => void }) {
  const [created, setCreated] = useState<number | null>(null);
  const resolver = useConflictResolver(full ?? null);
  const related = full ? relatedOf(full) : undefined;
  if (window.kind === 'github') return <PullRequestModal projectId={projectId} number={window.number} repo={window.repo} onClose={onClose} onResolveConflicts={resolver} related={related} />;
  if (created != null) return <PullRequestModal projectId={projectId} number={created} onClose={onClose} related={related} />;
  return <CreatePullRequestModal projectId={projectId} worksessionId={window.worksessionId} onClose={onClose} onCreated={(pr) => setCreated(pr.number)} />;
}

/** Puce compacte d'une PR suivie (grille, carte, fiche de tâche) : référence, étape, indicateurs ; ouvre la fenêtre qui convient. */
export function TrackedPullRequestChip({ projectId, pr, showTitle = false }: { projectId: string; pr: TrackedPullRequestSummary; showTitle?: boolean }) {
  const [open, setOpen] = useState(false);
  const target = windowFor(pr);
  return (
    <>
      <button
        type="button"
        className="btn btn-link btn-sm p-0 text-decoration-none small d-inline-flex align-items-center gap-1 text-reset"
        title={pr.number == null ? `En préparation sur ${pr.headBranch} : ${pr.title}${target ? ' (créer la pull request)' : ''}` : `Pull request ${prRef(pr)} : ${pr.title} (${STAGE_LABELS[pr.stage].label})`}
        disabled={!target}
        onClick={() => setOpen(true)}
      >
        <span className="text-secondary">{pr.number == null ? <i className="bi bi-code-slash" /> : prRef(pr)}</span>
        <PullRequestStageBadge stage={pr.stage} />
        <TrackedPullRequestIndicators pr={pr} />
        {showTitle && <span className="text-truncate">{pr.title}</span>}
      </button>
      {open && target && <PullRequestWindow projectId={projectId} window={target} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Actions d'une PR suivie (menu « ⋮ ») : les mutations avec leurs confirmations et saisies. */
export function useTrackedPullRequestActions() {
  const { confirm, prompt, showError } = useDialogs();
  const navigate = useNavigate();
  const [update] = useMutation(UPDATE_PULL_REQUEST, { refetchQueries: TRACKED_PR_REFETCH });
  const [remove] = useMutation(DELETE_PULL_REQUEST, { refetchQueries: TRACKED_PR_REFETCH });
  const [resolveConflicts] = useMutation<{ resolvePullRequestConflicts: { id: string; name: string } }>(RESOLVE_PULL_REQUEST_CONFLICTS, { refetchQueries: TRACKED_PR_REFETCH });
  const [blockAutoMerge] = useMutation(BLOCK_AUTO_MERGE, { refetchQueries: TRACKED_PR_REFETCH });
  const [unblockAutoMerge] = useMutation(UNBLOCK_AUTO_MERGE, { refetchQueries: TRACKED_PR_REFETCH });
  const requestReview = useRequestCodeReview();
  const run = (p: Promise<unknown>) => p.catch((err) => void showError(err));

  return {
    /** Demande à la session rattachée de résoudre les conflits avec la base (la session est relancée si elle était terminée). */
    resolveConflicts: async (pr: TrackedPullRequest) => {
      if (!pr.session) return;
      const answer = await confirm({
        title: `Résoudre les conflits de #${pr.number}`,
        message: `Demander à la session « ${pr.session.name} » de résoudre les conflits de « ${pr.title} » avec ${pr.baseBranch || 'la base'} ? L'instruction lui est envoyée ; si elle est terminée, elle est relancée.`,
        confirmLabel: 'Envoyer la demande',
        checkbox: { label: 'Ouvrir la session', defaultChecked: true },
      });
      if (!answer) return;
      await run(
        resolveConflicts({ variables: { id: pr.id } }).then((res) => {
          const session = res.data?.resolvePullRequestConflicts;
          if (answer.checked && session) navigate(`/sessions/${session.id}`);
        }),
      );
    },
    /** Relecture par un agent : la PR ouverte, ou le dossier de travail d'une PR en préparation. */
    review: (pr: TrackedPullRequest) =>
      requestReview(
        pr.status === 'PENDING'
          ? { projectId: pr.project.id, worksessionId: pr.worksession?.id, label: `la branche ${pr.headBranch}` }
          : { projectId: pr.project.id, pullRequestId: pr.id, label: `la pull request ${prRef(pr)} « ${pr.title} »` },
      ),
    setStatus: async (pr: TrackedPullRequest, status: 'OPEN' | 'MERGED' | 'CLOSED') => {
      const labels = { OPEN: 'rouvrir', MERGED: 'marquer comme fusionnée', CLOSED: 'marquer comme annulée (fermée sans fusion)' };
      if (!(await confirm({ title: `Pull request ${prRef(pr)}`, message: `Voulez-vous ${labels[status]} le suivi de « ${pr.title} » ? La PR sur ${forgeOfUrl(pr.url)} n'est pas modifiée.`, confirmLabel: 'Oui' }))) return;
      await run(update({ variables: { id: pr.id, input: { status } } }));
    },
    editNote: async (pr: TrackedPullRequest) => {
      const note = await prompt({ title: `Note de suivi de ${prRef(pr)}`, defaultValue: pr.note, placeholder: 'ex. attend la CI, revue demandée à…', required: false });
      if (note === null) return;
      await run(update({ variables: { id: pr.id, input: { note } } }));
    },
    detachTask: (pr: TrackedPullRequest) => run(update({ variables: { id: pr.id, input: { taskId: null } } })),
    /** Politique de livraison : la PR n'est plus fusionnée d'office ; elle attend « Livrer ». */
    block: async (pr: TrackedPullRequest) => {
      const reason = await prompt({ title: `Bloquer la fusion automatique de ${prRef(pr)}`, placeholder: 'Pourquoi (facultatif)', required: false, confirmLabel: 'Bloquer' });
      if (reason === null) return;
      await run(blockAutoMerge({ variables: { pullRequestId: pr.id, reason: reason || null } }));
    },
    unblock: (pr: TrackedPullRequest) => run(unblockAutoMerge({ variables: { pullRequestId: pr.id } })),
    untrack: async (pr: TrackedPullRequest) => {
      if (!(await confirm({ title: 'Ne plus suivre', message: `Retirer « ${prRef(pr)} ${pr.title} » du suivi ? La PR GitHub n'est pas touchée ; on peut la suivre de nouveau plus tard.`, confirmLabel: 'Ne plus suivre', danger: true }))) return;
      await run(remove({ variables: { id: pr.id } }));
    },
  };
}

/**
 * Menu « ⋮ » d'une PR suivie : actions de suivi (note, statut, tâche) et accès au détail technique (fenêtre de la forge :
 * checks, fichiers, fusion directe) ou à la création manuelle d'une PR en préparation (`onOpen`).
 */
export function TrackedPullRequestMenu({ pr, onOpen }: { pr: TrackedPullRequest; onOpen: () => void }) {
  const actions = useTrackedPullRequestActions();
  const [at, setAt] = useState<{ top: number; right: number } | null>(null);
  const pending = pr.status === 'PENDING';
  const items: MenuItem[] = [];
  if (pending) {
    if (pr.worksession) items.push({ label: 'Créer la pull request moi-même', icon: 'bi-git', onClick: onOpen });
    if (pr.session) items.push({ label: `Session : ${pr.session.name}`, icon: 'bi-terminal', to: `/sessions/${pr.session.id}` });
    if (canRequestReview(pr)) items.push({ label: 'Faire relire par un agent', icon: 'bi-robot', onClick: () => void actions.review(pr) });
    items.push({ label: 'Modifier la note', icon: 'bi-pencil', onClick: () => void actions.editNote(pr) });
    if (pr.task) items.push({ label: 'Détacher de la tâche', icon: 'bi-link-45deg', onClick: () => void actions.detachTask(pr) });
  } else {
    items.push({ label: 'Détail technique (checks, fichiers)', icon: 'bi-git', onClick: onOpen });
    items.push({ label: `Ouvrir sur ${forgeOfUrl(pr.url)}`, icon: 'bi-box-arrow-up-right', onClick: () => window.open(pr.url, '_blank', 'noopener') });
    if (canRequestReview(pr)) items.push({ label: 'Faire relire par un agent', icon: 'bi-robot', onClick: () => void actions.review(pr) });
    items.push({ label: 'Modifier la note', icon: 'bi-pencil', onClick: () => void actions.editNote(pr) });
    if (pr.status === 'OPEN' && pr.risk && !pr.risk.autoMergedAt) {
      if (pr.risk.blockedAt) items.push({ label: 'Débloquer la fusion automatique', icon: 'bi-unlock', onClick: () => void actions.unblock(pr) });
      else items.push({ label: 'Bloquer la fusion automatique', icon: 'bi-hand-index', danger: true, onClick: () => void actions.block(pr) });
    }
    if (pr.status === 'OPEN') {
      items.push({ label: 'Marquer comme fusionnée', icon: 'bi-check2-circle', onClick: () => void actions.setStatus(pr, 'MERGED') });
      items.push({ label: 'Marquer comme annulée', icon: 'bi-x-circle', onClick: () => void actions.setStatus(pr, 'CLOSED') });
    } else {
      items.push({ label: 'Rouvrir le suivi', icon: 'bi-arrow-repeat', onClick: () => void actions.setStatus(pr, 'OPEN') });
    }
    if (pr.task) items.push({ label: 'Détacher de la tâche', icon: 'bi-link-45deg', onClick: () => void actions.detachTask(pr) });
    items.push({ label: 'Ne plus suivre', icon: 'bi-trash', danger: true, onClick: () => void actions.untrack(pr) });
  }
  return (
    <>
      <button
        type="button"
        className="btn btn-sm btn-outline-secondary py-0 px-1"
        title="Actions"
        aria-label={`Actions sur la pull request ${prRef(pr)}`}
        onClick={(e) => {
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          setAt({ top: r.bottom + 2, right: window.innerWidth - r.right });
        }}
      >
        <i className="bi bi-three-dots" />
      </button>
      {at && <PopMenu items={items} onClose={() => setAt(null)} at={at} />}
    </>
  );
}

/** Bouton « Résoudre les conflits » : visible quand GitHub signale des conflits et qu'une session est rattachée à la PR. */
export function ResolveConflictsButton({ pr, className = '' }: { pr: TrackedPullRequest; className?: string }) {
  const actions = useTrackedPullRequestActions();
  if (!canResolveConflicts(pr) || !pr.session) return null;
  return (
    <Button size="sm" variant="outline-danger" className={`py-0 ${className}`} title={`Demander à la session « ${pr.session.name} » de résoudre les conflits avec ${pr.baseBranch}`} onClick={() => void actions.resolveConflicts(pr)}>
      <i className="bi bi-robot me-1" />
      Résoudre les conflits
    </Button>
  );
}

/** Tâche et sessions reliées à une PR suivie, pour les liens de la fenêtre GitHub (session rattachée, puis celle qui l'a ouverte). */
export const relatedOf = (pr: TrackedPullRequest): PullRequestRelated => ({
  tasks: pr.task ? [pr.task] : [],
  sessions: [pr.session, pr.createdBySession].filter((x): x is { id: string; name: string } => x != null),
});

/** Ce que la fenêtre GitHub d'une PR suivie sait faire de plus : demander la résolution des conflits à la session rattachée. */
function useConflictResolver(pr: TrackedPullRequest | null) {
  const actions = useTrackedPullRequestActions();
  return pr && canResolveConflicts(pr) && pr.session ? { sessionName: pr.session.name, run: () => void actions.resolveConflicts(pr) } : undefined;
}

/**
 * Barre d'actions d'une PR suivie (fiche de tâche) : détail et fusion (fenêtre GitHub) ou création (PR en
 * préparation), résolution des conflits, puis le menu des autres actions. Sans droit d'écriture, seul le détail reste.
 */
export function TrackedPullRequestActions({ pr, canWrite }: { pr: TrackedPullRequest; canWrite: boolean }) {
  const [open, setOpen] = useState(false);
  const target = windowFor(pr);
  const pending = pr.status === 'PENDING';
  if (pending && !canWrite) return null;
  return (
    <div className="d-flex align-items-center gap-2 flex-wrap">
      {target && (
        <Button size="sm" variant={pending ? 'primary' : 'outline-secondary'} className="py-0" onClick={() => setOpen(true)}>
          <i className="bi bi-git me-1" />
          {pending ? 'Créer la pull request' : pr.status === 'OPEN' && canWrite ? 'Détail et fusion' : 'Détail'}
        </Button>
      )}
      {canWrite && <ResolveConflictsButton pr={pr} />}
      {canWrite && <TrackedPullRequestMenu pr={pr} onOpen={() => setOpen(true)} />}
      {open && target && <PullRequestWindow projectId={pr.project.id} window={target} full={canWrite ? pr : undefined} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** Suivre une PR GitHub déjà ouverte : URL (dépôt du projet ou autre dépôt) ou numéro, tâche reliée (facultative), note. */
export function RegisterPullRequestModal({ projectId, taskId = null, onClose }: { projectId: string; taskId?: string | null; onClose: () => void }) {
  const [ref, setRef] = useState('');
  const [note, setNote] = useState('');
  const [register, { loading, error }] = useMutation(REGISTER_PULL_REQUEST, { refetchQueries: TRACKED_PR_REFETCH, onCompleted: onClose });
  const submit = () => {
    const t = ref.trim();
    if (!t) return;
    const number = /^#?\d+$/.test(t) ? Number(t.replace('#', '')) : null;
    void register({ variables: { projectId, url: number == null ? t : null, number, taskId, note: note.trim() || null } }).catch(() => undefined);
  };
  return (
    <Modal show onHide={onClose} centered>
      <Form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Modal.Header closeButton>
          <Modal.Title className="h6">Suivre une pull request</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <p className="small text-secondary">Une pull request déjà ouverte sur GitHub (par un agent, en ligne de commande ou par quelqu'un d'autre), dans le dépôt du projet ou dans un autre dépôt, ou une merge request GitLab du dépôt du projet. Ses détails sont lus avec votre compte GitHub ou GitLab.</p>
          <Form.Group className="mb-2">
            <Form.Label className="small mb-1">URL ou numéro</Form.Label>
            <Form.Control value={ref} onChange={(e) => setRef(e.target.value)} placeholder="https://github.com/owner/repo/pull/42, une merge request GitLab ou 42" required autoFocus />
            <Form.Text className="text-secondary">Un numéro seul désigne une PR du dépôt du projet ; l'URL permet n'importe quel dépôt GitHub.</Form.Text>
          </Form.Group>
          <Form.Group>
            <Form.Label className="small mb-1">Note de suivi (facultative)</Form.Label>
            <Form.Control value={note} onChange={(e) => setNote(e.target.value)} placeholder="ex. attend la CI, à relire par…" />
          </Form.Group>
          {!taskId && <div className="small text-secondary mt-2">Sans tâche désignée, la PR est reliée à la tâche traitée sur sa branche, s'il y en a une.</div>}
          {error && <Alert variant="danger" className="mt-2 mb-0 py-1 small">{error.message}</Alert>}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="outline-secondary" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" disabled={loading || !ref.trim()}>
            {loading ? 'Lecture…' : 'Suivre'}
          </Button>
        </Modal.Footer>
      </Form>
    </Modal>
  );
}
