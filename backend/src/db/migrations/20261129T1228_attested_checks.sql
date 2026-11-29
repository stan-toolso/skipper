-- Contrôle attesté : Skipper lance lui-même le contrôle déclaré par le dépôt (.skipper/ci.json de la branche de base)
-- sur le commit exact d'une PR suivie, dans un dossier propre, et en garde le résultat ; il tient lieu de CI pour la
-- politique de livraison quand la forge n'a pas de check. Un résultat par commit et par projet ; « pr_open » : le
-- contrôle de pr_open, lancé par Skipper dans le dossier de travail propre (aucun fichier modifié) au même commit.
CREATE TABLE IF NOT EXISTS attested_checks (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id       uuid NOT NULL REFERENCES projects (id) ON DELETE CASCADE,
  sha              text NOT NULL,
  branch           text,
  pull_request_id  uuid REFERENCES pull_requests (id) ON DELETE SET NULL,
  status           text NOT NULL CHECK (status IN ('running', 'passed', 'failed', 'error')),
  source           text NOT NULL DEFAULT 'skipper' CHECK (source IN ('skipper', 'pr_open')),
  command          text,
  seconds          integer,
  log              text,
  error            text,
  attempts         integer NOT NULL DEFAULT 1,
  instance_id      text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  UNIQUE (project_id, sha)
);
CREATE INDEX IF NOT EXISTS attested_checks_pr_idx ON attested_checks (pull_request_id, created_at DESC);

-- Politique de livraison : mode des tâches qu'aucune règle ne désigne, et relecture de toutes les PR.
ALTER TABLE delivery_policies ADD COLUMN IF NOT EXISTS default_mode text NOT NULL DEFAULT 'manual';
ALTER TABLE delivery_policies ADD COLUMN IF NOT EXISTS review_all boolean NOT NULL DEFAULT false;
