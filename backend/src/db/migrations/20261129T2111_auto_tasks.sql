-- Tâches créées d'office par Skipper au premier fichier modifié dans un dossier de travail sans tâche
-- (une tâche = une branche = une pull request), et dossiers qui n'en veulent plus (« Ce n'est pas une tâche »).
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS auto_created_at timestamptz;
ALTER TABLE worksessions ADD COLUMN IF NOT EXISTS auto_task_opt_out_at timestamptz;
