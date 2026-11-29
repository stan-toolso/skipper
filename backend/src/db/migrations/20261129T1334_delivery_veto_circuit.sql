-- Livraison autonome, lot 3 : délai d'opposition, disjoncteur de confiance, bilan quotidien.

-- Politique : niveaux au-dessus du plafond qui partent après un délai d'opposition (au lieu d'un accord explicite),
-- durée et plage horaire (« 9-19 », heure de Paris) ; suspension par le disjoncteur ; bilan quotidien dans #general.
ALTER TABLE delivery_policies ADD COLUMN IF NOT EXISTS veto_max_level smallint CHECK (veto_max_level BETWEEN 0 AND 3);
ALTER TABLE delivery_policies ADD COLUMN IF NOT EXISTS veto_minutes integer NOT NULL DEFAULT 30;
ALTER TABLE delivery_policies ADD COLUMN IF NOT EXISTS veto_hours text NOT NULL DEFAULT '9-19';
ALTER TABLE delivery_policies ADD COLUMN IF NOT EXISTS veto_suspended_at timestamptz;
ALTER TABLE delivery_policies ADD COLUMN IF NOT EXISTS veto_suspended_reason text;
ALTER TABLE delivery_policies ADD COLUMN IF NOT EXISTS daily_digest boolean NOT NULL DEFAULT false;
ALTER TABLE delivery_policies ADD COLUMN IF NOT EXISTS last_digest_on date;

-- Niveau de risque : fichiers touchés (disjoncteur), délai d'opposition annoncé, blocage, fusion automatique lancée.
ALTER TABLE pull_request_risks ADD COLUMN IF NOT EXISTS files jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE pull_request_risks ADD COLUMN IF NOT EXISTS veto_until timestamptz;
ALTER TABLE pull_request_risks ADD COLUMN IF NOT EXISTS blocked_at timestamptz;
ALTER TABLE pull_request_risks ADD COLUMN IF NOT EXISTS blocked_by_id uuid REFERENCES users (id) ON DELETE SET NULL;
ALTER TABLE pull_request_risks ADD COLUMN IF NOT EXISTS blocked_reason text;
ALTER TABLE pull_request_risks ADD COLUMN IF NOT EXISTS auto_merged_at timestamptz;

-- Disjoncteur : dossiers touchés par une PR fusionnée sans personne puis rattachée à une régression, remontés d'un
-- niveau jusqu'à `until`. Une ligne par (régression, PR, dossier).
CREATE TABLE IF NOT EXISTS risk_bumps (
  project_id       uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  path             text NOT NULL,
  task_id          uuid NOT NULL REFERENCES tasks (id) ON DELETE CASCADE,
  pull_request_id  uuid NOT NULL REFERENCES pull_requests (id) ON DELETE CASCADE,
  until            timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, pull_request_id, path)
);
CREATE INDEX IF NOT EXISTS risk_bumps_project_idx ON risk_bumps (project_id, until);
