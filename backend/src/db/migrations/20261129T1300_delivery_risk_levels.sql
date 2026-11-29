-- Livraison autonome, lot 2 : niveau de risque des PR suivies, fusion automatique bornée par niveau, mise en
-- production automatique avec vérification et retour arrière.

-- Niveau de risque d'une PR au commit évalué : règles du dépôt (.skipper/risk.json de la base) et relecteur, le plus haut.
CREATE TABLE IF NOT EXISTS pull_request_risks (
  pull_request_id  uuid PRIMARY KEY REFERENCES pull_requests (id) ON DELETE CASCADE,
  sha              text NOT NULL,
  level            smallint NOT NULL CHECK (level BETWEEN 0 AND 3),
  rules_level      smallint CHECK (rules_level BETWEEN 0 AND 3),
  reviewer_level   smallint CHECK (reviewer_level BETWEEN 0 AND 3),
  reasons          jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Accord demandé (niveau au-dessus du plafond) pour ce commit : la demande n'est faite qu'une fois.
  approval_asked_at timestamptz,
  assessed_at      timestamptz NOT NULL DEFAULT now()
);

-- Politique : niveau maximal fusionné sans personne (null : pas de borne par niveau), mise en production automatique
-- après une fusion automatique, et sa suspension (retour arrière, décision d'une personne).
ALTER TABLE delivery_policies ADD COLUMN IF NOT EXISTS max_auto_level smallint CHECK (max_auto_level BETWEEN 0 AND 3);
ALTER TABLE delivery_policies ADD COLUMN IF NOT EXISTS auto_deploy boolean NOT NULL DEFAULT false;
ALTER TABLE delivery_policies ADD COLUMN IF NOT EXISTS auto_deploy_suspended_at timestamptz;
ALTER TABLE delivery_policies ADD COLUMN IF NOT EXISTS auto_deploy_suspended_reason text;

-- Déploiement : vérification répétée après la commande, et retour arrière ({previous_sha} : dernier déploiement réussi).
ALTER TABLE deploy_configs ADD COLUMN IF NOT EXISTS verify_command text;
ALTER TABLE deploy_configs ADD COLUMN IF NOT EXISTS verify_minutes integer NOT NULL DEFAULT 10;
ALTER TABLE deploy_configs ADD COLUMN IF NOT EXISTS rollback_command text;
