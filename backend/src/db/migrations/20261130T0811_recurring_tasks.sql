-- Planifications de tâches (tâches récurrentes) : chaque exécution crée une tâche, avec la priorité et les étiquettes
-- de la planification, et la confie à sa session (dossier et branche de la tâche).
ALTER TABLE session_schedules ADD COLUMN IF NOT EXISTS task_priority text NOT NULL DEFAULT 'medium';
ALTER TABLE session_schedules ADD COLUMN IF NOT EXISTS task_tags text[] NOT NULL DEFAULT '{}';
ALTER TABLE session_schedule_runs ADD COLUMN IF NOT EXISTS task_id uuid REFERENCES tasks(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS session_schedule_runs_task_idx ON session_schedule_runs (task_id) WHERE task_id IS NOT NULL;
