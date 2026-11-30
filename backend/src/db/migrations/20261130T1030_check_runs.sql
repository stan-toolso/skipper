-- Contrôles des tâches : le contrôle attesté (.skipper/ci.json de la branche de base) devient un objet suivi de Skipper.
-- Une ligne par exécution (historique complet : une relance ne remplace plus l'essai précédent), rattachée à la tâche,
-- à la PR et au dossier de travail, avec son déclencheur (commit poussé, politique de livraison, demande d'un agent ou
-- d'une personne, pr_open, mise en production), qui l'a demandé, une file d'attente par projet (un contrôle à la fois)
-- et l'heure de début réelle.

ALTER TABLE attested_checks DROP CONSTRAINT IF EXISTS attested_checks_project_id_sha_key;

ALTER TABLE attested_checks DROP CONSTRAINT IF EXISTS attested_checks_status_check;
ALTER TABLE attested_checks ADD CONSTRAINT attested_checks_status_check
  CHECK (status IN ('queued', 'running', 'passed', 'failed', 'error', 'cancelled'));

ALTER TABLE attested_checks ADD COLUMN IF NOT EXISTS task_id uuid REFERENCES tasks (id) ON DELETE SET NULL;
ALTER TABLE attested_checks ADD COLUMN IF NOT EXISTS worksession_id uuid REFERENCES worksessions (id) ON DELETE SET NULL;
ALTER TABLE attested_checks ADD COLUMN IF NOT EXISTS trigger text NOT NULL DEFAULT 'policy'
  CHECK (trigger IN ('push', 'policy', 'agent', 'manual', 'pr_open', 'deploy'));
ALTER TABLE attested_checks ADD COLUMN IF NOT EXISTS requested_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL;
ALTER TABLE attested_checks ADD COLUMN IF NOT EXISTS requested_by_session_id uuid REFERENCES sessions (id) ON DELETE SET NULL;
ALTER TABLE attested_checks ADD COLUMN IF NOT EXISTS timeout_seconds integer;
ALTER TABLE attested_checks ADD COLUMN IF NOT EXISTS started_at timestamptz;
ALTER TABLE attested_checks ADD COLUMN IF NOT EXISTS exit_code integer;
ALTER TABLE attested_checks ADD COLUMN IF NOT EXISTS cancelled_by_user_id uuid REFERENCES users (id) ON DELETE SET NULL;

-- Reprise de l'existant : début = création, déclencheur d'après la source, tâche d'après la PR.
UPDATE attested_checks SET started_at = created_at WHERE started_at IS NULL AND status <> 'queued';
UPDATE attested_checks SET trigger = 'pr_open' WHERE source = 'pr_open' AND trigger <> 'pr_open';
UPDATE attested_checks c SET task_id = p.task_id FROM pull_requests p WHERE c.pull_request_id = p.id AND c.task_id IS NULL;

-- Un seul contrôle actif (en file ou en cours) par commit, un seul en cours par projet (les commandes partagent souvent
-- une base de test) : la réservation est atomique entre instances.
CREATE UNIQUE INDEX IF NOT EXISTS attested_checks_active_sha_idx ON attested_checks (project_id, sha) WHERE status IN ('queued', 'running');
CREATE UNIQUE INDEX IF NOT EXISTS attested_checks_running_project_idx ON attested_checks (project_id) WHERE status = 'running';
CREATE INDEX IF NOT EXISTS attested_checks_sha_idx ON attested_checks (project_id, sha, created_at DESC);
CREATE INDEX IF NOT EXISTS attested_checks_task_idx ON attested_checks (task_id, created_at DESC);
CREATE INDEX IF NOT EXISTS attested_checks_queued_idx ON attested_checks (created_at) WHERE status = 'queued';
