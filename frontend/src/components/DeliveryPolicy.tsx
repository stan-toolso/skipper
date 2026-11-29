import { useMutation, useQuery } from '@apollo/client';
import { useState } from 'react';
import { Alert, Badge, Button, Card, Form, Modal } from 'react-bootstrap';
import { DELIVERY_POLICY, SET_DELIVERY_POLICY, type DeliveryPolicy, type DeliveryPolicyMode } from '../graphql/deliveries';

/** Niveaux de risque (backend/src/deliveries/risk.ts). */
export const LEVELS = ['routine', 'visible', 'sensible', 'décision'];

const MODE_LABELS: Record<DeliveryPolicyMode, string> = {
  AUTO_MERGE: 'Fusion automatique',
  MANUAL: 'Manuelle',
};

/**
 * Politique de livraison par étiquette de tâche (onglet Livraisons) : quelles tâches Skipper fusionne lui-même, après
 * le contrôle attesté du commit (si le dépôt en déclare un), une relecture favorable par un agent et une CI verte ;
 * mode des tâches sans règle, et relecture de toutes les PR (corrections renvoyées au développeur). Le déploiement reste
 * toujours soumis à une personne.
 */
export function DeliveryPolicyCard({ projectId, admin, myName }: { projectId: string; admin: boolean; myName?: string | null }) {
  const q = useQuery<{ deliveryPolicy: DeliveryPolicy | null }>(DELIVERY_POLICY, { variables: { projectId } });
  const [editing, setEditing] = useState(false);
  const policy = q.data?.deliveryPolicy ?? null;
  const rules = policy?.rules ?? [];
  const defaultAuto = policy?.defaultMode === 'AUTO_MERGE';
  const reviewAll = Boolean(policy?.reviewAll);
  const configured = Boolean(rules.length || defaultAuto || reviewAll || policy?.dailyDigest);
  return (
    <Card className="mb-3 deploy-card">
      <Card.Body className="d-flex flex-wrap gap-3 align-items-center">
        <div className="flex-grow-1" style={{ minWidth: 240 }}>
          <div className="fw-semibold">
            <i className="bi bi-signpost-split me-1" />
            Politique de livraison
          </div>
          {configured ? (
            <>
              <div className="d-flex flex-wrap gap-1 mt-1">
                {rules.map((r) => (
                  <Badge key={r.tag} bg={r.mode === 'AUTO_MERGE' ? 'success' : 'secondary'} className="fw-normal" title={MODE_LABELS[r.mode]}>
                    <i className={`bi ${r.mode === 'AUTO_MERGE' ? 'bi-lightning-charge' : 'bi-person'} me-1`} />
                    {r.tag} · {MODE_LABELS[r.mode].toLowerCase()}
                  </Badge>
                ))}
                <Badge bg={defaultAuto ? 'success' : 'secondary'} className="fw-normal" title="Tâches qu'aucune règle ne désigne">
                  <i className={`bi ${defaultAuto ? 'bi-lightning-charge' : 'bi-person'} me-1`} />
                  autres tâches · {MODE_LABELS[policy?.defaultMode ?? 'MANUAL'].toLowerCase()}
                </Badge>
                {policy?.maxAutoLevel != null && (
                  <Badge bg="secondary" className="fw-normal" title="Niveau de risque maximal fusionné sans personne">
                    <i className="bi bi-speedometer2 me-1" />
                    risque ≤ {policy.maxAutoLevel} ({LEVELS[policy.maxAutoLevel]})
                  </Badge>
                )}
                {policy?.autoDeploy && (
                  <Badge bg={policy.autoDeploySuspendedAt ? 'danger' : 'success'} className="fw-normal" title={policy.autoDeploySuspendedReason ?? 'Mise en production après une fusion automatique'}>
                    <i className="bi bi-rocket-takeoff me-1" />
                    {policy.autoDeploySuspendedAt ? 'mise en production auto suspendue' : 'mise en production auto'}
                  </Badge>
                )}
                {policy?.vetoMaxLevel != null && (
                  <Badge bg={policy.vetoSuspendedAt ? 'danger' : 'secondary'} className="fw-normal" title={policy.vetoSuspendedReason ?? `Niveaux jusqu'à ${policy.vetoMaxLevel} : partent après ${policy.vetoMinutes} min sans objection (${policy.vetoHours} h)`}>
                    <i className="bi bi-hourglass-split me-1" />
                    {policy.vetoSuspendedAt ? 'délai d’opposition suspendu' : `≤ ${policy.vetoMaxLevel} sauf objection (${policy.vetoMinutes} min)`}
                  </Badge>
                )}
                {policy?.dailyDigest && (
                  <Badge bg="secondary" className="fw-normal" title="Bilan quotidien dans #general">
                    <i className="bi bi-journal-text me-1" />
                    bilan quotidien
                  </Badge>
                )}
                {reviewAll && (
                  <Badge bg="info" className="fw-normal" title="Les PR des tâches manuelles sont aussi contrôlées et relues">
                    <i className="bi bi-eyeglasses me-1" />
                    toutes les PR relues
                  </Badge>
                )}
              </div>
              {(defaultAuto || rules.some((r) => r.mode === 'AUTO_MERGE')) && (
                <div className="small text-secondary mt-1">
                  Pull requests fusionnées par Skipper après le contrôle attesté du commit (si le dépôt en déclare un), une relecture favorable par un agent et une CI verte, avec le compte de {policy?.mergeUser?.name ?? 'personne (compte supprimé)'}. Un contrôle rouge ou une relecture défavorable revient au développeur.{' '}
                  {policy?.maxAutoLevel != null
                    ? policy.vetoMaxLevel != null && !policy.vetoSuspendedAt
                      ? `Au-dessus du niveau ${policy.maxAutoLevel} : départ annoncé ${policy.vetoMinutes} min à l’avance (sauf blocage) jusqu’au niveau ${policy.vetoMaxLevel}, accord d’une personne au-delà. `
                      : `Au-dessus du niveau ${policy.maxAutoLevel}, une personne donne son accord. `
                    : ''}
                  {policy?.autoDeploy ? 'Mise en production enchaînée, vérifiée, avec retour arrière automatique.' : 'Le déploiement reste manuel.'}
                </div>
              )}
            </>
          ) : (
            <div className="small text-secondary">Aucune règle : toutes les pull requests sont fusionnées par une personne.</div>
          )}
          {policy?.vetoSuspendedAt && (
            <div className="small text-danger mt-1">
              <i className="bi bi-exclamation-triangle me-1" />
              Disjoncteur : {policy.vetoSuspendedReason ?? 'délai d’opposition suspendu'} — réenregistrez la politique pour le réarmer.
            </div>
          )}
          {policy?.autoDeploySuspendedAt && (
            <div className="small text-danger mt-1">
              <i className="bi bi-exclamation-triangle me-1" />
              {policy.autoDeploySuspendedReason ?? 'Mise en production automatique suspendue'} — réenregistrez la politique pour la réarmer.
            </div>
          )}
          {q.error && <div className="small text-danger">{q.error.message}</div>}
        </div>
        {admin && (
          <Button variant="outline-secondary" onClick={() => setEditing(true)}>
            <i className="bi bi-gear me-1" />
            {configured ? 'Modifier' : 'Configurer'}
          </Button>
        )}
      </Card.Body>
      {editing && <DeliveryPolicyModal projectId={projectId} policy={policy} myName={myName} onClose={() => setEditing(false)} />}
    </Card>
  );
}

type Row = { tag: string; mode: DeliveryPolicyMode };

function DeliveryPolicyModal({ projectId, policy, myName, onClose }: { projectId: string; policy: DeliveryPolicy | null; myName?: string | null; onClose: () => void }) {
  const [rows, setRows] = useState<Row[]>(policy?.rules.length ? policy.rules.map((r) => ({ tag: r.tag, mode: r.mode })) : [{ tag: 'auto', mode: 'AUTO_MERGE' }]);
  const [defaultMode, setDefaultMode] = useState<DeliveryPolicyMode>(policy?.defaultMode ?? 'MANUAL');
  const [reviewAll, setReviewAll] = useState(Boolean(policy?.reviewAll));
  const [maxAutoLevel, setMaxAutoLevel] = useState<string>(policy?.maxAutoLevel == null ? '' : String(policy.maxAutoLevel));
  const [autoDeploy, setAutoDeploy] = useState(Boolean(policy?.autoDeploy));
  const [vetoMaxLevel, setVetoMaxLevel] = useState<string>(policy?.vetoMaxLevel == null ? '' : String(policy.vetoMaxLevel));
  const [vetoMinutes, setVetoMinutes] = useState(String(policy?.vetoMinutes ?? 30));
  const [vetoHours, setVetoHours] = useState(policy?.vetoHours ?? '9-19');
  const [dailyDigest, setDailyDigest] = useState(Boolean(policy?.dailyDigest));
  const [save, { loading, error }] = useMutation(SET_DELIVERY_POLICY, { refetchQueries: ['DeliveryPolicy'] });
  const set = (i: number, patch: Partial<Row>) => setRows((list) => list.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const cleaned = rows.filter((r) => r.tag.trim());
  const auto = defaultMode === 'AUTO_MERGE' || cleaned.some((r) => r.mode === 'AUTO_MERGE');
  const empty = !cleaned.length && defaultMode === 'MANUAL' && !reviewAll && !dailyDigest;

  const submit = async () => {
    const res = await save({ variables: { projectId, rules: cleaned.map((r) => ({ tag: r.tag.trim(), mode: r.mode })), defaultMode, reviewAll, maxAutoLevel: maxAutoLevel === '' ? null : Number(maxAutoLevel), autoDeploy: auto && autoDeploy, vetoMaxLevel: maxAutoLevel === '' || vetoMaxLevel === '' ? null : Number(vetoMaxLevel), vetoMinutes: Number(vetoMinutes) || 30, vetoHours, dailyDigest } }).catch(() => null);
    if (res?.data) onClose();
  };

  return (
    <Modal show onHide={onClose} centered>
      <Modal.Header closeButton>
        <Modal.Title>Politique de livraison</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <p className="small text-secondary">
          Selon les étiquettes de la tâche d’une pull request. <strong>Fusion automatique</strong> : Skipper lance lui-même le contrôle du dépôt (<code>.skipper/ci.json</code> de la branche de
          base) sur le dernier commit, dans un dossier propre, puis le fait relire par un agent ; si le rapport commence par « ✅ Rien de bloquant » et que la CI est verte (ou absente, le contrôle
          en tenant lieu), il lance « Livrer » (fusion seulement). Un contrôle rouge ou une relecture défavorable est renvoyé comme instruction à la session du développeur, qui corrige ; après
          trois relectures, une personne prend la main. <strong>Manuelle</strong> l’emporte : une tâche qui porte aussi une étiquette manuelle n’est jamais fusionnée d’office. Le déploiement
          n’est jamais automatique.
        </p>
        {rows.map((r, i) => (
          <div key={i} className="d-flex gap-2 mb-2 align-items-center">
            <Form.Control value={r.tag} onChange={(e) => set(i, { tag: e.target.value })} placeholder="Étiquette (ex. auto)" aria-label="Étiquette" style={{ flex: '1 1 8rem' }} />
            <Form.Select value={r.mode} onChange={(e) => set(i, { mode: e.target.value as DeliveryPolicyMode })} aria-label="Politique" style={{ flex: '1 1 10rem' }}>
              <option value="AUTO_MERGE">{MODE_LABELS.AUTO_MERGE}</option>
              <option value="MANUAL">{MODE_LABELS.MANUAL}</option>
            </Form.Select>
            <Button variant="outline-secondary" size="sm" onClick={() => setRows((list) => list.filter((_, j) => j !== i))} title="Retirer la règle" aria-label="Retirer la règle">
              <i className="bi bi-x-lg" />
            </Button>
          </div>
        ))}
        <Button variant="link" size="sm" className="px-0" onClick={() => setRows((list) => [...list, { tag: '', mode: 'MANUAL' }])}>
          <i className="bi bi-plus-lg me-1" />
          Ajouter une règle
        </Button>
        <Form.Group className="d-flex gap-2 align-items-center mt-2" controlId="delivery-default-mode">
          <Form.Label className="small mb-0 text-nowrap">Autres tâches</Form.Label>
          <Form.Select value={defaultMode} onChange={(e) => setDefaultMode(e.target.value as DeliveryPolicyMode)} size="sm">
            <option value="MANUAL">{MODE_LABELS.MANUAL}</option>
            <option value="AUTO_MERGE">{MODE_LABELS.AUTO_MERGE}</option>
          </Form.Select>
        </Form.Group>
        <Form.Check
          className="small mt-2"
          id="delivery-review-all"
          checked={reviewAll}
          onChange={(e) => setReviewAll(e.target.checked)}
          label="Contrôler et faire relire aussi les PR des tâches manuelles (sans les fusionner) ; les corrections reviennent au développeur"
        />
        <Form.Group className="d-flex gap-2 align-items-center mt-2" controlId="delivery-max-level">
          <Form.Label className="small mb-0 text-nowrap">Niveau de risque fusionné sans personne</Form.Label>
          <Form.Select value={maxAutoLevel} onChange={(e) => setMaxAutoLevel(e.target.value)} size="sm">
            <option value="">sans borne</option>
            {LEVELS.map((l, i) => (
              <option key={i} value={i}>
                jusqu’à {i} · {l}
              </option>
            ))}
          </Form.Select>
        </Form.Group>
        <div className="small text-secondary mt-1">
          Niveau = le plus haut entre les règles du dépôt (<code>.skipper/risk.json</code> de la branche de base) et le jugement du relecteur. Au-dessus : accord demandé dans le fil de la tâche, puis « Livrer ».
        </div>
        {maxAutoLevel !== '' && Number(maxAutoLevel) < 3 && (
          <div className="d-flex flex-wrap gap-2 align-items-center mt-2 small">
            <Form.Label className="mb-0 text-nowrap" htmlFor="delivery-veto-level">
              Au-dessus, partir sauf objection jusqu’au niveau
            </Form.Label>
            <Form.Select id="delivery-veto-level" value={vetoMaxLevel} onChange={(e) => setVetoMaxLevel(e.target.value)} size="sm" style={{ width: 'auto' }}>
              <option value="">aucun (accord explicite)</option>
              {LEVELS.map((l, i) => (i > Number(maxAutoLevel) ? <option key={i} value={i}>{i} · {l}</option> : null))}
            </Form.Select>
            {vetoMaxLevel !== '' && (
              <>
                <span>après</span>
                <Form.Control type="number" min={5} max={1440} value={vetoMinutes} onChange={(e) => setVetoMinutes(e.target.value)} size="sm" style={{ width: '5rem' }} aria-label="Délai d'opposition en minutes" />
                <span>min, entre</span>
                <Form.Control value={vetoHours} onChange={(e) => setVetoHours(e.target.value)} size="sm" style={{ width: '5rem' }} aria-label="Plage horaire (heure de Paris)" />
                <span>h (Paris)</span>
              </>
            )}
          </div>
        )}
        <Form.Check
          className="small mt-2"
          id="delivery-auto-deploy"
          checked={autoDeploy}
          disabled={!auto}
          onChange={(e) => setAutoDeploy(e.target.checked)}
          label="Mettre en production après une fusion automatique (déploiement configuré, vérification puis retour arrière s’il échoue)"
        />
        <Form.Check
          className="small mt-2"
          id="delivery-daily-digest"
          checked={dailyDigest}
          onChange={(e) => setDailyDigest(e.target.checked)}
          label="Bilan quotidien des livraisons dans #general (8 h)"
        />
        {auto && (
          <Alert variant="warning" className="small py-2 mt-2 mb-0">
            <i className="bi bi-person-check me-1" />
            Les fusions automatiques se feront avec <strong>votre compte</strong>{myName ? ` (${myName})` : ''} : en enregistrant, vous l’acceptez. Elles sont inscrites au journal du projet. Si vous n’êtes plus administrateur du projet, elles s’arrêtent.
          </Alert>
        )}
        {error && <Alert variant="danger" className="small py-2 mt-2 mb-0">{error.message}</Alert>}
      </Modal.Body>
      <Modal.Footer>
        <Button variant="outline-secondary" onClick={onClose}>
          Annuler
        </Button>
        <Button onClick={() => void submit()} disabled={loading}>
          {empty ? 'Retirer la politique' : 'Enregistrer'}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
