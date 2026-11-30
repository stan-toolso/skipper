# Cellule Skipper : installation et exploitation d'une machine dédiée

Une **cellule** est une machine qui porte un Skipper complet : backend, PostgreSQL, conteneurs des projets, nginx,
sauvegardes. Une cellule par client ; la première est celle de Toolso (`skipper-1`, Elastic Metal EM-A116X-SSD,
Scaleway fr-par-2, Ubuntu 24.04), la deuxième `skipper-2` (même offre, skipper-2.toolso.io, cellule vierge du
30/11/2026). Ces scripts sont idempotents : relançables sans dégât.

| Script | Qui | Rôle |
| --- | --- | --- |
| `bootstrap.sh --domain …` | root, une fois | Paquets, Node 22, Docker durci, PostgreSQL 17 + pgBackRest, nginx + certbot, utilisateur `skipper`, services systemd (via `bluegreen-setup.sh`), forge Forgejo des dépôts hébergés (via `forgejo.sh`, sauf `--no-forgejo`), pare-feu, fail2ban, mises à jour automatiques |
| `bluegreen-setup.sh` | root | Bleu/vert : unité `skipper@.service` (blue 4101, green 4102), upstream nginx commuté `/etc/nginx/skipper-upstream.conf`, sudo restreint de `deploy.sh`. Appelé par `bootstrap.sh` ; une fois à la main sur une cellule installée avant |
| `postgres.sh [--s3-…]` | root | Rôle et base `skipper`, réglages, sauvegardes pgBackRest chiffrées vers un bucket Object Storage ; écrit `/etc/skipper/db.env` |
| `backup-files.sh --install --s3-…` | root | Sauvegarde restic quotidienne des workspaces, de la clé maîtresse, des pièces jointes et du `.env` |
| `install-skipper.sh --domain …` | skipper | Clone, `.env`, dépendances, build, front, image du runner, démarrage |
| `forgejo.sh --url https://<domaine>/forge` | root | Forge Forgejo des dépôts hébergés : base PostgreSQL `forgejo`, conteneur `forgejo` (127.0.0.1:3000), compte `skipper-admin`, variables `FORGEJO_*` ajoutées au `.env` (ou mises en attente dans `/home/skipper/.forgejo-pending.env`, reprises par `install-skipper.sh`, quand le `.env` n'existe pas encore). Lancé par `bootstrap.sh` ; à la main sur une cellule installée avant, puis `deploy.sh --force` (et le bloc nginx `/forge/` s'il manque) |
| `deploy.sh` | skipper | **Mise à jour sans interruption** : build dans le dossier de l'autre couleur, démarrage et vérification de la nouvelle instance, bascule de nginx, drainage de l'ancienne (front seul : publication sans rien redémarrer) |
| `migrate-from-ec2.sh --old …` | skipper | Reprise des données de l'ancienne installation (base RDS, workspaces, secrets du `.env`) |

## Installation d'une cellule

```bash
# 0. Commander le serveur (API ou CLI Scaleway du coffre), enregistrer les clés SSH dans IAM, installer Ubuntu 24.04
#    avec ces clés (RAID 1 par défaut), créer l'enregistrement DNS du domaine vers l'adresse du serveur.
# 1. En root, sur la machine :
git clone https://github.com/stan-toolso/skipper.git /root/skipper-install
cd /root/skipper-install/deploy/cellule
./bootstrap.sh --domain <domaine> --hostname skipper-1 --certbot-email ops@toolso.io   # long : nohup … > /var/log/skipper-bootstrap.log &
#    Clé d'API Object Storage (application IAM « sauvegardes », permission ObjectStorageFullAccess), déposée une fois :
install -m 600 /dev/null /etc/skipper/s3.env && printf 'S3_BUCKET=skipper-sauvegardes\nS3_KEY=SCW...\nS3_SECRET=...\nS3_REGION=fr-par\n' > /etc/skipper/s3.env
./postgres.sh                 # lit /etc/skipper/s3.env ; ou --s3-bucket/--s3-key/--s3-secret ; ou rien pour commencer sans sauvegarde
./backup-files.sh --install
# 2. En skipper (les scripts root ne sont pas lisibles par skipper : en copier le dossier) :
cp -r /root/skipper-install/deploy/cellule /home/skipper/cellule-install && chown -R skipper:skipper /home/skipper/cellule-install
sudo -iu skipper
~/cellule-install/install-skipper.sh --domain <domaine>       # ou avec --google-client-id/--google-client-secret ; long : nohup … &
#    Depuis une session d'agent (ssh_run) : lancer avec « setsid nohup … & disown ». Sans setsid, le deploy.sh final
#    d'install-skipper.sh meurt à la fermeture de la connexion (journal ~/deploy-logs vide, constaté sur skipper-2) :
#    le relancer alors avec ~/skipper/deploy/cellule/deploy.sh --force --ref HEAD.
#    Les secrets Google peuvent aussi être posés dans ~/skipper/.env (cloné d'abord, .env écrit depuis
#    templates/env.example) avant install-skipper.sh, qui conserve un .env existant : rien sur la ligne de commande.
# 3. Migration depuis une ancienne installation (fait pour skipper-1 le 30/10/2026 ; facultatif) : répétition, puis --freeze
~/skipper/deploy/cellule/migrate-from-ec2.sh --old skipper@skipper.toolso.io
```

Le clone de l'étape 1 ne sert qu'à lancer les scripts root ; celui de Skipper lui-même est `/home/skipper/skipper`
(étape 2). Les secrets Google et GitHub ne transitent pas par la ligne de commande quand on migre : `migrate-from-ec2.sh`
les copie de l'ancien `.env` vers le nouveau, de machine à machine.

## Disposition

| Élément | Emplacement |
| --- | --- |
| Clone de Skipper, `.env` | `/home/skipper/skipper` (sources et scripts ; aucun backend n'y tourne en bleu/vert) |
| Instances du backend | `/home/skipper/skipper-blue`, `/home/skipper/skipper-green` : worktrees détachés du clone, chacun avec ses `node_modules` et son build |
| Workspaces, clé maîtresse `.secret-key`, pièces jointes | `/home/skipper/skipper-workspaces` |
| Front publié | `/var/www/skipper` |
| Backend | services systemd `skipper@blue` (port 4101) et `skipper@green` (4102), une seule activée hors mise à jour (`journalctl -u skipper@blue`) ; instance active : `/etc/nginx/skipper-upstream.conf`. Ancien mode : service `skipper`, port 4100 |
| Base | PostgreSQL 17 local, `DATABASE_URL` dans `/etc/skipper/db.env` ; réglages `/etc/postgresql/17/main/conf.d/skipper.conf` |
| Sauvegardes | pgBackRest (`/etc/pgbackrest/pgbackrest.conf`, complète le dimanche, différentielle les autres jours, WAL en continu) et restic (`/etc/skipper/restic.env`, 3 h 30) vers `s3://<bucket>/<hôte>/` ; phrases secrètes dans `/etc/skipper/` **à copier hors de la machine** |
| nginx | `/etc/nginx/sites-available/skipper` (modèle `templates/nginx-site.conf` : compression gzip des bundles et du JSON), TLS Let's Encrypt, HTTP/2 ajouté par bootstrap.sh aux écoutes TLS de certbot |
| Docker | `/etc/docker/daemon.json` : `icc=false` (les conteneurs de projets ne se voient pas), `no-new-privileges`, `live-restore` (les conteneurs survivent au redémarrage du démon), journaux bornés |

## Mettre à jour

```bash
sudo -iu skipper ~/skipper/deploy/cellule/deploy.sh            # origin/main
~/skipper/deploy/cellule/deploy.sh --ref origin/ma-branche      # une autre référence
~/skipper/deploy/cellule/deploy.sh --force                      # tout reconstruire et changer d'instance même sans changement
```

Depuis une session d'agent (`ssh_run` plafonne à 600 s) : `sudo -iu skipper bash -c 'nohup ~/skipper/deploy/cellule/deploy.sh
> /dev/null 2>&1 < /dev/null & disown'`, puis lire `~/deploy-logs/latest.log` (le script écrit lui-même son journal,
`~/deploy-logs/<date>-<heure>.log`, 30 gardés ; chaque étape porte le temps écoulé). Un seul déploiement à la fois
(verrou `~/.skipper-deploy.lock` : un second lancement s'arrête aussitôt sans rien toucher). Après la récupération,
le script se relance depuis une copie de la version à déployer (`git show <rev>:deploy/cellule/deploy.sh`) : la mise
à jour du clone ne le coupe plus en pleine exécution, et c'est la nouvelle logique qui s'applique. Le build du
backend et celui du front tournent en parallèle, le front sans son typecheck (la CI le fait) : ~15 s.

**Bleu/vert** (cellule préparée par `bluegreen-setup.sh`). Deux instances du backend, `skipper@blue` (4101) et
`skipper@green` (4102), chacune dans son dossier ; nginx envoie le trafic à l'instance active. `deploy.sh` :

1. construit la référence dans le dossier de l'autre couleur (`git worktree` détaché du clone, `npm ci` si le lockfile
   a changé, build, image du runner si `deploy/runner/` a changé) : l'instance active n'est pas touchée ;
2. si seul `frontend/` a changé : publie le front, rien d'autre ;
3. sinon démarre la nouvelle instance (elle applique les migrations, s'inscrit dans `backend_instances`, laisse en
   place les sessions de l'autre), attend qu'elle réponde sur `/graphql` (échec : elle est arrêtée, nginx n'a pas
   bougé), réécrit `/etc/nginx/skipper-upstream.conf` sur place (skipper possède le fichier, pas `/etc/nginx` :
   aucun fichier temporaire à côté), `nginx -t` puis recharge nginx, publie le front. Toute sortie entre le démarrage
   et la bascule arrête la nouvelle instance (piège `EXIT`) ;
4. envoie SIGUSR2 à l'ancienne et la désactive au boot. Elle cède les planificateurs à la nouvelle, finit les tours
   en cours, gare chaque session à la fin de son tour (la prochaine instruction la relance sur la nouvelle instance,
   conversation comprise) et sort d'elle-même quand plus rien n'y tourne (au plus `SKIPPER_DRAIN_TIMEOUT_MINUTES`,
   120 par défaut). Pendant ce temps, l'interface servie par la nouvelle instance voit ce que fait l'ancienne (bus
   PostgreSQL) et lui transmet instructions, interruptions et réponses aux demandes ; les connexions déjà ouvertes
   (subscriptions, terminaux) restent sur l'ancienne jusqu'à sa sortie, puis se reconnectent.

Suivi : `sudo journalctl -u skipper@blue -f` ; instances : `SELECT label, port, heartbeat_at, draining_since FROM
backend_instances`. Une mise à jour lancée pendant que l'instance précédente se vide encore attend sa sortie (au plus
`--max-wait`, puis abandon, ou arrêt forcé avec `--force`). Une instance de la couleur cible qui tourne **sans** se vider (`draining_since`
vide : déploiement arrêté entre son démarrage et la bascule) n'est pas attendue pour rien : si elle tourne déjà la
révision voulue et répond, le déploiement reprend directement à la bascule ; sinon elle reçoit SIGUSR2 et se vide. Les migrations doivent rester compatibles avec la version
précédente, qui tourne encore pendant le drainage : ajouter, pas retirer ni renommer dans la même livraison.

**Transition d'une cellule installée avant** (skipper-1) : `sudo …/deploy/cellule/bluegreen-setup.sh` (root, depuis
un clone à jour), qui laisse l'upstream sur l'ancien service (4100) ; le `deploy.sh` suivant fait une dernière mise à
jour avec interruption (attente de la fin des tours, arrêt et désactivation de `skipper`, démarrage de `skipper@blue`,
bascule). L'ancienne version ne sait pas se vider : la nouvelle prendrait ses sessions pour orphelines si les deux
tournaient ensemble.

**Ancien mode** (sans `/etc/nginx/skipper-upstream.conf`) : attente que plus aucune session ne soit `busy` (au plus
`--max-wait`), redémarrage du service `skipper` (3 à 5 secondes), sessions coupées en plein tour relancées par le
nouveau backend.

## Restaurer

```bash
# Base, au dernier état (ou --type=time --target="2026-10-30 14:00:00+01")
sudo systemctl stop skipper@blue skipper@green postgresql
sudo -u postgres pgbackrest --stanza=skipper --delta restore
sudo systemctl start postgresql skipper@blue      # la couleur de /etc/nginx/skipper-upstream.conf (4101 : blue, 4102 : green)
# Fichiers
sudo bash -c '. /etc/skipper/restic.env; restic snapshots; restic restore latest --target /'
```

Tester une restauration sur une machine vide tous les mois : c'est la seule preuve que les sauvegardes valent quelque chose.

## Changer de domaine

1. Ajouter l'URI de redirection `https://<domaine>/auth/google/callback` au client OAuth (console Google Cloud).
2. Pointer le DNS, puis `sudo certbot --nginx -d <domaine>` et remplacer `server_name` dans le site nginx.
3. Mettre `APP_URL`, `API_URL`, `VITE_GRAPHQL_URL` à jour dans `.env`, puis `deploy.sh --force` (rebuild du front, nouvelle instance).
4. Retirer l'ancien nom : supprimer son enregistrement DNS et son URI de redirection OAuth ; réémettre le certificat
   pour le seul nouveau nom (`sudo certbot certonly --nginx --cert-name <domaine> -d <domaine>`), corriger les chemins
   `ssl_certificate*` du site nginx, retirer le bloc `if ($host = <ancien>)`, `nginx -t`, recharger, puis
   `sudo certbot delete --cert-name <ancien>`.
