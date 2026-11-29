-- Où en est la politique de livraison pour chaque PR suivie (contrôle, relecture, délai d'opposition, accord…) :
-- dernière décision de l'instance meneuse, rangée à chaque changement pour l'afficher sur la PR.
CREATE TABLE IF NOT EXISTS pull_request_policy_states (
  pull_request_id  uuid PRIMARY KEY REFERENCES pull_requests (id) ON DELETE CASCADE,
  action           text NOT NULL,
  reason           text NOT NULL,
  until            timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now()
);
