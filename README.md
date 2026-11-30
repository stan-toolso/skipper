# Skipper

Interface de gestion de sessions d'agents tournant en arrière-plan. Claude Code est le premier type
supporté, mais l'architecture est générique : un « provider » par type d'agent (`shell` est fourni
comme second exemple).

Trois notions :

- **Utilisateur** : connexion avec un compte Google, Microsoft ou GitHub, ou par e-mail et mot de passe. Personne ne s'inscrit seul : un
  utilisateur existe parce qu'il a été **invité sur un projet** (par e-mail), avec un rôle propre à
  ce projet (administrateur, membre, lecteur). Il ne voit que les projets dont il est membre.
- **Projet** : prompt système, dépôt git optionnel, et un dossier de travail (workspace) dédié dans
  `WORKSPACES_ROOT`. Le dépôt y est cloné à la création du projet.
- **Environnement d'exécution** : chaque projet a son conteneur Docker (limite de mémoire, plafond CPU
  optionnel, ne voit que le code de ce projet). Agents, terminaux et commandes y tournent **toujours** : rien ne
  s'exécute directement sur le serveur avec l'utilisateur de Skipper.
- **Session** : une conversation interactive avec un agent, rattachée à un projet, et **l'unité de travail
  de l'interface**. Chaque session a **son propre dossier de travail**, à côté du checkout principal — un
  `git worktree` sur sa propre branche pour un projet relié à un dépôt, un simple dossier sinon — où
  tournent son agent et ses terminaux : rien ne s'exécute dans le dossier principal. La branche est nommée
  d'après la consigne (un slug de ses premiers mots ; modifiable, avec son point de départ, à la création).
  Une tâche a **son** dossier et sa branche `task/<slug>`, créés à sa première session et repris par les
  suivantes. La consigne de départ est facultative : sans consigne, la session est créée sans démarrer et
  la première instruction envoyée depuis sa page la lance. On peut lui envoyer des instructions à tout
  moment, comme dans Claude Code ; une session terminée, arrêtée, interrompue ou archivée est relancée (reprise de la
  conversation) par un simple message — archivée, elle est d'abord restaurée avec son dossier. Un agent peut lui-même lancer d'autres sessions (outil MCP `sessions`) ; elles gardent
  la trace de la session qui les a lancées.
- **Work session** : le nom technique de ce dossier de travail (table `worksessions`, serveur MCP
  `worksessions`, champs `worksessionId` de l'API). **L'interface ne la nomme jamais** : elle crée et
  gère des sessions, et ne montre du dossier que sa branche. Règle : **une work session n'héberge qu'une
  session active** (`sessionService.create` refuse une work session occupée) ; archiver une session archive
  sa work session (terminaux fermés, dossier et branche conservés), la restaurer la restaure (refusé si une
  autre session y travaille depuis), la supprimer supprime le dossier (branche conservée sauf demande ; une
  work session dont il ne reste que des sessions archivées est archivée). Relancer une session, ou confier
  à nouveau une tâche à un agent, archive la session précédente et donne le dossier à la nouvelle
  (`sessionService.vacateWorksession`). Supprimer une work session par l'API ou l'outil MCP
  (`worksessions.delete`, fusion d'une PR depuis le panneau git) n'efface jamais ses sessions : elles sont
  archivées avec leur transcript, leur coût, leur planification et leur lien de tâche, et gardent le nom du
  dossier disparu (`Session.formerWorksession`) ; seule la mutation `deleteWorksession(deleteSessions:
  true)` les supprime définitivement. Les work sessions s'appelaient « worktrees » jusqu'à la migration
  `036_worksessions.sql` ; leurs dossiers restent sous `WORKSPACES_ROOT/<slug>.worktrees/`. Les sessions
  d'avant les work sessions, sans dossier à elles, reprennent dans le dossier principal.
- **Espace personnel** : un projet qui n'appartient qu'à une personne (jamais partagé, créé à sa
  première visite de `/me`), sans dépôt git, où elle ouvre des sessions, des chats et des tâches. Ses
  sessions ont accès à **toutes ses ressources** : projets, sessions et tâches, avec ses
  droits (lancer une session dans un projet, attendre sa réponse, créer une tâche…).
- **Chat** : conversation légère de l'espace personnel, sans dossier de travail ni conteneur (le CLI tourne
  sur le serveur sans outil de fichiers ni de commande, avec les seuls outils MCP de Skipper), ouverte
  en une question depuis le tableau de bord ; elle pilote des sessions en arrière-plan si besoin.
  Voir « Espace personnel et chats » plus bas.
- **Demande** : intervention humaine attendue par un agent (autorisation d'outil, question, saisie).
  La session reste en cours jusqu'à la réponse.
- **Contexte** : bibliothèque d'instructions propre à chaque projet, rangée en dossiers, stockée en
  base et versionnée. Les agents la consultent (skills) et la gèrent (outils MCP) ; elle est
  administrable dans l'application.
- **Terminal** : un shell interactif (pty) ouvert dans le workspace d'un projet et piloté depuis le
  navigateur (xterm.js relié par WebSocket), pour travailler comme dans un terminal, y compris avec
  le CLI `claude`.
- **Notification** : cloche en haut à droite de l'interface. Signale une demande d'un agent, une
  tâche créée ou terminée par un agent, une session terminée ou en erreur, une instruction ajoutée au
  contexte par un agent. La notification d'une demande est marquée lue d'elle-même dès que la demande
  est réglée (répondue, annulée avec la session, expirée au redémarrage) : la cloche ne réclame que ce
  qui attend encore. Réservées aux administrateurs de l'application : les limites d'utilisation de
  l'abonnement Claude (fenêtre à 75 % puis 90 %, tours refusés). Notifications natives du navigateur
  activables en option, avec le choix des familles reçues (voir « Notifications » plus bas).
- **Coffre** : serveurs SSH, bases PostgreSQL, API HTTP, comptes AWS, sites web, secrets et comptes Google que les
  agents utilisent sans jamais voir les identifiants : le serveur agit pour eux (outils MCP, saisie dans le
  navigateur headless). Un élément appartient à une personne (coffre personnel, partageable et ouvrable à
  des projets) ou à un projet. Le coffre garde aussi ce que Skipper utilise **lui-même** pour une
  personne, jamais offert aux agents : jetons applicatifs (abonnement Claude, clé API Anthropic, comptes
  GitHub, fournisseurs de modèles d'OpenCode), proxy LiteLLM, projet Langfuse. Voir « Coffre » plus bas.
- **Tâche** : élément de travail d'un projet avec priorité (basse, moyenne, haute, urgente) et statut.
  Chaque projet choisit ses statuts (Configuration › Statuts des tâches : nombre, libellés, ordre = colonnes du
  kanban) ; par défaut : À trier, À faire, En cours, À valider, Terminée, Annulée. Chaque statut appartient à une
  catégorie (à faire, en cours, terminée, annulée) qui porte son sens pour Skipper (ouverte, bloquante, cycle time…) ;
  un statut qui « attend une personne » (À trier, À valider) range la tâche dans « À traiter » et n'est jamais
  « agent arrêté ». Voir `backend/src/tasks/statuses.ts`. Créée et mise à jour par les humains (tableau dans
  l'application) comme par les agents (outils MCP). « Confier à un agent » lance une session avec la
  tâche comme consigne. **Une tâche = une branche = une pull request** : dès qu'une session modifie un fichier
  dans un dossier de travail sans tâche, Skipper crée la tâche de sa branche (« en cours », titre provisoire que
  l'agent précise ; « Ce n'est pas une tâche » l'annule et détache le dossier). La sidebar liste, par projet, les
  tâches en cours ou qui attendent une intervention (leurs sessions dessous), puis les sessions sans tâche ; l'onglet
  d'un dossier de tâche est celui de la tâche (fiche, sessions, fichiers, aperçu).
- **Agent de projet** : membre du projet qui n'est pas une personne (Product Manager, Developer…), avec ses propres
  comptes, ses instructions, ses déclencheurs et ses actions ; un utilisateur de genre « agent », propriétaire des
  sessions qu'il joue. On le convoque en le mentionnant dans le fil d'une tâche, en lui parlant ou en lui confiant
  une tâche. Voir « Agents de projet » plus bas.
- **Workflow** : graphe d'un projet (déclencheur, appels de modèle, sessions, tâches, créations de tâche,
  conditions, fins) avec des branches oui / non et « en cas d'erreur », lancé à la main, par
  planification ou par une tâche créée. Un nœud **appel de modèle** (`callLlm`) appelle directement un
  modèle (LiteLLM, OpenAI, Anthropic, tracé dans Langfuse) avec des instructions, un prompt à variables et
  une sortie texte ou JSON. Voir « Workflows » plus bas.

## Stack

- **Backend** : Node.js 20, TypeScript, GraphQL ([graphql-yoga](https://the-guild.dev/graphql/yoga-server)), PostgreSQL (`pg`, migrations SQL), [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk), Google, Microsoft et GitHub OAuth, mots de passe scrypt (sans dépendance)
- **Frontend** : React 18, Vite, Bootstrap 5 (react-bootstrap), Apollo Client, React Router
- **Infra locale** : Docker Compose (PostgreSQL 16)

## Démarrage rapide

Mise en production (cellule skipper-1, nginx, PostgreSQL local, déploiement bleu/vert) : voir `DEPLOY.md` et `deploy/cellule/README.md`.

Paramètres (menu en bas de la sidebar), **propres à chaque personne** : **Claude** (abonnement
connecté depuis la page ou clé API du coffre, modèles, budgets et consommation), **OpenCode** (modèle
par défaut, clés des fournisseurs, liste des modèles), **GitHub** (comptes connectés par code ou par
jeton du coffre, dépôts), **GitLab** (comptes gitlab.com ou d'une instance auto-hébergée, connectés
par jeton du coffre ou par code, dépôts), **Serveur** (administrateurs : santé, sessions simultanées, maintenance,
limites de l'abonnement), **Notifications** (familles reçues en push) et **Apparence**. Les sessions, actions git et pull requests d'une personne
utilisent ses propres comptes.

```bash
cp .env.example .env        # renseigner au moins un mode de connexion : Google, Microsoft, GitHub, ou rien (mot de passe, voir « Utilisateurs »)
npm install
npm run db:up               # lance PostgreSQL dans Docker
npm run dev                 # backend (http://localhost:4000/graphql) + frontend (http://localhost:5173)
```

Les migrations SQL (`backend/src/db/migrations/*.sql`) sont appliquées automatiquement au démarrage
du backend, ou à la main avec `npm run db:migrate`. Une nouvelle migration se crée avec
`npm run migration:new <nom>` : le fichier est préfixé par un horodatage UTC à la minute
(`20261102T0715_nom.sql`), si bien que deux branches qui en ajoutent chacune une fusionnent sans
renumérotation. Les fichiers numérotés `001_` à `055_` gardent leur nom (il est enregistré dans
`schema_migrations`) ; aucun nouveau `NNN_` n'est accepté. Une migration plus ancienne que la dernière
appliquée passe quand même, avec un avertissement au démarrage (« appliquée hors ordre »).

### Tests

```bash
npm test                    # tests du backend puis du frontend (Vitest)
TEST_DATABASE_URL=postgres://skipper:skipper@localhost:5432/skipper npm test   # avec le test des migrations
npm run test:watch -w backend   # relance à chaque modification
```

Les tests sont à côté du code (`src/**/*.test.ts`), exclus du build du backend mais vérifiés par
`npm run typecheck` (`backend/tsconfig.test.json`). Ils couvrent en priorité les services critiques :
contrôle d'accès par rôle (`auth/access.ts`), confinement de l'explorateur de fichiers
(`files/service.ts` : normalisation, chemins et liens symboliques sortants, `FILE_CONFLICT`),
chiffrement des secrets (`settings/crypto.ts`), et, côté frontend, les formulations de
`lib/humanize.ts`. Les dépendances qui touchent la base (services des utilisateurs, projets,
worksessions) sont simulées avec `vi.mock`.

Le test des migrations (`db/migrate.test.ts`) a besoin d'un PostgreSQL où le rôle peut créer des
bases, par exemple celui de `npm run db:up` : il crée une base `skipper_test_*`, y applique toutes
les migrations deux fois (le second passage ne doit rien faire), vérifie qu'une migration en échec
est annulée, puis supprime la base. Sans `TEST_DATABASE_URL` il est ignoré en local et échoue en CI.
Ne jamais y mettre l'URL de la base de production.

**CI** : `.github/workflows/ci.yml` lance `npm ci`, `npm run check:migrations -w backend` (échec sur
un nom de migration invalide ou un préfixe en double, avertissement si la branche ajoute une migration
plus ancienne que la dernière de main), `npm run typecheck`, `npm run build` et
`npm test` à chaque push et pull request, avec un service PostgreSQL 16 pour le test des migrations.
Le déploiement reste manuel (`DEPLOY.md`).

Le provider Claude s'appuie sur le [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk)
(`@anthropic-ai/claude-agent-sdk`), qui embarque son propre binaire Claude Code : chaque message du
flux `query()` est journalisé comme événement `claude.<type>`, sauf les `rate_limit_event` (un par
appel au modèle) : le dernier état des limites est gardé par `settings/rateLimits.ts` (clé
`claude.rate_limits` de app_settings) et le transcript ne garde que les changements de statut. Chaque
session s'authentifie avec les identifiants de **son propriétaire** (Paramètres → Claude : jeton
d'abonnement ou clé API, rangés dans son coffre), transmis au CLI par variables d'environnement.
`CLAUDE_BIN` permet, si besoin, d'imposer le binaire utilisé pour la connexion d'un abonnement depuis
l'interface ; les sessions utilisent toujours le CLI de l'image Docker du projet. Le provider
**OpenCode** (`sessions/providers/opencode.ts`) lance `opencode serve` dans le conteneur du projet et
le pilote par son API ; voir « OpenCode » plus bas.

## Structure

```
backend/
  src/
    index.ts                   # serveur HTTP + GraphQL (contexte = utilisateur du cookie de session)
    config.ts                  # variables d'environnement
    errors.ts                  # erreurs métier renvoyées au client
    pubsub.ts                  # canaux temps réel (subscriptions)
    db/                        # pool pg, runner de migrations, migrations SQL
    auth/
      routes.ts                # /auth/google, /auth/microsoft, /auth/github (+ /link, /callback), /auth/password/*, /auth/methods, /auth/logout
      google.ts                # flux OAuth Google (URL d'autorisation, échange du code, profil)
      providers.ts             # flux OAuth Microsoft (Entra ID) et GitHub, adresses garanties ou non
      password.ts              # empreinte scrypt, force du mot de passe, freinage des essais
      signInService.ts         # connexion Microsoft / GitHub / mot de passe, liens de mot de passe, comptes reliés
      session.ts               # sessions de connexion : jeton dans un cookie HttpOnly, hachage en base
      access.ts                # contexte GraphQL et gardes : requireUser, requireAdmin, requireProject(role)
    users/
      service.ts               # connexion Google, invitations et rôles par projet
    projects/
      service.ts               # création / édition, slug, préparation du workspace
      workspace.ts             # dossier du projet, clone git, infos de branche
    billing/
      statement.ts             # relevé mensuel de la cellule (abonnement, crédits d'agents, temps CTO), calcul pur
      service.ts               # réglages de facturation, saisies de temps CTO, lecture du ledger
    requests/
      service.ts               # demandes d'intervention humaine : création, attente de la réponse
    personal/
      service.ts               # espace personnel (un projet par personne, créé à la demande), chats, prompt de la portée
      scope.ts                 # portée d'une session personnelle : résolution d'un projet, droits, paramètre `project` des outils
      mcp.ts                   # serveur MCP `projects` (list, get) des sessions d'un espace personnel
    worksessions/
      names.ts                 # noms dérivés de la consigne (libellé, dossier, branche), uniques dans le projet
      service.ts               # work sessions (dossier de travail de chaque session) : création (git worktree ou dossier), tâche, archivage, suppression, cwd
      disk.ts                  # dossiers sur disque : place occupée (du), fusion, orphelins ; nettoyage des fusionnés, import, partage des dépendances
      mcp.ts                   # serveur MCP `worksessions` (list, create, delete)
    envFiles/
      template.ts              # modèles : références {{vault:élément.champ}}, chemins, clés dotenv (lecture, ajout, retrait), rendu
      vaultValues.ts           # champs d'un élément du coffre utilisables dans un fichier (url, password, token, champs d'un secret…)
      service.ts               # fichiers d'environnement d'un projet : édition, écriture confinée dans une work session (à sa création ou à la demande), journal du coffre
      mcp.ts                   # serveur MCP `env` (list, keys, set, unset, apply)
    terminals/
      service.ts               # shells pty (node-pty) par projet, relayés en WebSocket (/terminals/<id>)
    notifications/
      service.ts               # notifications (cloche) émises par les autres services
    schedules/
      cron.ts                  # expressions cron à cinq champs, fuseaux IANA, prochaine échéance
      service.ts               # planification des sessions : ordonnanceur, exécution, compte rendu et notification
      outcome.ts               # issue d'une exécution (terminée, bloquée, en erreur…) lue dans le transcript
      permissions.ts           # outils pré-autorisés d'une planification : validation, couverture d'un appel, suggestions
      activeRules.ts           # règles applicables pendant une exécution planifiée en cours (lues par les providers)
      mcp.ts                   # serveur MCP `schedules` des agents : lister, créer, modifier, suspendre, exécuter, supprimer
    settings/
      userStore.ts             # réglages par personne (table user_settings)
      claude.ts                # réglages Claude d'une personne : mode, jetons du coffre, modèles, budgets, vérification
      login.ts                 # connexion d'un abonnement Claude depuis l'interface (claude setup-token piloté)
      opencode.ts              # réglages OpenCode d'une personne : modèle par défaut, clés des fournisseurs, modèles
      github.ts                # comptes GitHub d'une personne : jeton par dépôt, identité des commits, dépôts
      githubDevice.ts          # connexion GitHub par code (device flow)
      gitlab.ts                # comptes GitLab d'une personne (gitlab.com ou instance) : jeton par dépôt, identité, dépôts
      gitlabDevice.ts          # connexion GitLab par code (device flow d'une application OAuth, GITLAB_CLIENT_ID)
      usage.ts                 # consommation (usage_ledger) par personne
      legacy.ts                # reprise des réglages Claude / GitHub d'application vers le premier administrateur
      server.ts / rateLimits.ts # réglages du serveur et limites de l'abonnement (administrateurs)
    workflows/
      graph.ts                 # définition d'un graphe : lecture, validation, prochains pas
      engine.ts                # exécution d'un workflow : nœuds, branches, journal, notification
      llm.ts / llmCall.ts      # nœud « appel de modèle » : appel direct (LiteLLM, OpenAI, Anthropic), clé du coffre, trace Langfuse
      template.ts              # modèles {{input.x}}, {{nodes.k.output}}, | default
      inputs.ts                # variables d'un déclencheur, valeurs d'une exécution, planification cron
      conditions.ts / expressions.ts / taskFilter.ts  # conditions visuelles, formules, filtres de tâches
      service.ts / triggers.ts / scheduler.ts         # file d'exécutions, déclencheur « tâche créée », planification
    agents/
      types.ts / templates.ts  # agents de projet (PM, Developer, personnalisé) : profil, modèles de départ
      repository.ts / service.ts # création (utilisateur agent + profil), gestionnaires, convocation (summon), actions planifiées, activité
      triggers.ts              # déclencheurs : tâche créée, mention, fil suivi, tâche prête, PR fusionnée
      prompt.ts / mcp.ts       # identité dans le prompt système ; serveur MCP agents (list, summon)
    tasks/
      service.ts               # tâches : création, mise à jour, personnes, champs, fil de discussion (messages, réponses, mentions, réactions), sessions en charge, résumé pour le prompt
      mentions.ts              # mentions @Nom / @e-mail / @session:<id> : candidats et résolution dans un texte
      sessionFeed.ts           # changements, messages et réactions transmis aux sessions reliées à la tâche (en charge, passées par la tâche, mentionnées)
      mcp.ts                   # serveur MCP `tasks` (list, get, create, update, claim, release, comment, react, people, pr_list, pr_open, pr_merge, pr_register, pr_update)
      launch.ts                # confier une tâche à un nouvel agent (refusé tant qu'elle est bloquée)
      dependencyGraph.ts       # dépendances entre tâches : détection des cycles (sans base)
      autoStart.ts             # enchaînement : tâche débloquée lancée automatiquement, notifiée
      api.ts                   # API REST /api/v1/tasks (clés d'API du projet, portées tasks:read / tasks:write)
    inbound/
      route.ts                 # point d'entrée entrant POST /api/v1/inbound : tâche et/ou triage par un agent (portées inbound:*, idempotence, débit, signature)
      signature.ts             # signature HMAC-SHA256 facultative des événements entrants
      repository.ts            # table inbound_events (idempotence, reprise d'un échec, comptage du débit)
    gitServer/
      paths.ts                 # dépôt Forgejo d'un projet (organisation, URL de clone et web), miroirs locaux
      forgejo.ts               # client Forgejo : API, comptes des personnes et jetons des sessions, dépôts et collaborateurs, webhook, pull requests
      accounts.ts              # table forge_accounts
      service.ts               # dépôts hébergés : création, import d'un projet sans dépôt, membres, sauvegarde (bundle en base) et recréation, passage de fond
      httpRoute.ts             # /api/forge/auth (connexion à Forgejo par la session Skipper, pour nginx), webhook, téléchargement des sauvegardes
      backups.ts               # table git_repository_backups
      browse.ts                # consultation d'un dépôt : références, historique, commit, arbre, fichier
    deliveries/
      service.ts               # livraisons : « Livrer » (base, push, PR, CI verte, fusion), déploiements sous verrou après CI verte, lots, reprise
      repository.ts            # tables deliveries et deploy_configs
      mcp.ts                   # serveur MCP `deliveries` des agents : lire et modifier la mise en production et la politique de livraison (sessions d'un admin)
    pullRequests/
      types.ts                 # pull request suivie : statut, étape dérivée (en préparation, brouillon, à fusionner, fusionnée, annulée), dépôt, textes pour les agents
      repository.ts            # table pull_requests
      local.ts                 # travail local d'une work session (commits en avance sur la base, fichiers non commités) pour les PR en préparation
      service.ts               # suivi : enregistrement, ouverture sur GitHub, mise à jour, synchronisation GitHub et PR en préparation, notifications
    vault/
      service.ts               # coffre : éléments, permissions, partages, liens, copie, révélation, tests, journal, versions et restauration
      versions.ts              # historique des versions des éléments (vault_item_versions) et calcul des différences sans valeur secrète
      agentEdit.ts             # outil vault.update_item : ce qu'une session peut modifier, résumé montré à la personne
      access.ts                # calcul des permissions (utiliser < lire < gérer)
      crypto.ts                # chiffrement par enveloppe, rotation de la clé maîtresse
      ssh.ts                   # client ssh2 : clés, exécution, SFTP, tunnels, clé d'hôte (TOFU)
      postgres.ts              # requêtes pg (lecture seule, tunnel, TLS), rendu des résultats, schéma
      api.ts / http.ts         # API HTTP : cible sous l'adresse de base, authentification, garde réseau, masquage
      website.ts               # sites web et secrets : champs, appartenance d'une page au site
      tokens.ts                # jetons applicatifs : services (claude, anthropic, github, openai…), forme des jetons
      llm.ts                   # proxy LiteLLM et projet Langfuse : adresses, clés, vérification
      aws.ts                   # comptes AWS : réglages, découpage et politique des commandes, OIDC et portail Identity Center, CLI en conteneur jetable
      awsService.ts            # comptes AWS : connexion par code, renouvellement des jetons, identifiants temporaires (cache), test
      scaleway.ts              # comptes Scaleway : réglages, découpage et politique des commandes scw, appels d'API, CLI en conteneur jetable
      scalewayService.ts       # comptes Scaleway : identifiants, exécution pour un agent, test (identité IAM)
      mcp.ts                   # serveur MCP `vault` (list, ssh_run, ssh_upload, ssh_download, sql_query, sql_schema, http_request, aws_run, scw_run, scw_api, browser_fill)
    google/
      service.ts               # comptes Google du coffre : OAuth hors ligne, jeton chiffré, appels d'API, vérification, prompt
      gmail.ts                 # client Gmail (recherche, lecture, pièce jointe, envoi / réponse, brouillons, corbeille, libellés)
      drive.ts                 # client Drive (recherche, lecture / export, téléchargement, dépôt, création de Docs)
      mcp.ts                   # serveur MCP `google` (outils selon les accès accordés)
    chrome/                    # extension « Skipper pour Chrome » : navigateurs reliés (jetons skc_), WebSocket de l'extension, routage des commandes entre instances, MCP `chrome`, archive de l'extension
    previews/                  # aperçus des branches : configuration, lancement dans le conteneur, proxy par sous-domaine, instantanés des dépendances, MCP `preview`
    sharedPages/               # pages partagées : publication, versions, membres, route de lecture en bac à sable, MCP `pages`
    board/                   # tableaux de bord configurables : catalogue des blocs natifs, agencements par défaut, validation, portées, versions, MCP `board`
    search/                    # recherche globale (projets, sessions, tâches, pages, coffre)
    audit/                     # journal d'audit : table audit_log, enveloppe des mutations GraphQL (mutations.ts), export CSV
    exports/                   # export d'une session en Markdown, archive tar.gz d'un projet et import (routes /api/…/export.*)
    sessionShares/             # liens publics de lecture d'une session (/share/<token>), filtrage et masquage des secrets
    apiKeys/                   # clés d'API des projets
    context/
      service.ts               # bibliothèque de contexte : dossiers, instructions, versions, journal
      mcp.ts                   # serveur MCP in-process exposé aux sessions Claude (tree, read, write...)
      skills.ts                # génération d'un plugin Claude Code (une skill par instruction)
    graphql/
      schema.graphql           # schéma (queries, mutations, subscriptions SSE)
      resolvers.ts
    sessions/
      types.ts                 # modèle Session / SessionEvent
      repository.ts            # accès SQL
      service.ts               # orchestration : création (avec le dossier de travail de la session), démarrage, arrêt, suivi des processus
      scheduledRuns.ts         # sessions dont l'exécution en cours vient de leur planification
      cleanup.ts               # nettoyage automatique : purge du transcript, compaction ou remise à zéro de la conversation
      mcp.ts                   # serveur MCP `sessions` (list, get, create, wait, send, end) : sessions lancées par un agent
      providers/
        provider.ts            # interface SessionProvider (à implémenter pour un nouvel agent)
        registry.ts            # enregistrement des providers disponibles
        process.ts             # utilitaire de spawn de processus (stdout/stderr ligne à ligne)
        claude.ts              # provider Claude Code (Claude Agent SDK)
        opencode.ts            # provider OpenCode (serveur dans le conteneur, API, autorisations, état miroir)
        opencodeBridge.ts      # ponts TCP vers les serveurs MCP de Skipper pour OpenCode
        shell.ts               # provider commande shell
frontend/
  src/
    apollo.ts                  # client GraphQL
    graphql/operations.ts      # queries / mutations + types TS (settings.ts, vault.ts, automation.ts…)
    pages/                     # projets, sessions, tâches, coffre, workflows, paramètres…
    components/                # layout, badge de statut, journal, carte de demande, dialogues (Dialogs.tsx)
    components/automation/     # workflows : éditeur de graphe (@xyflow/react), inspecteur des nœuds, exécutions
```

## Utilisateurs et droits

- **Connexion** : quatre modes, chacun actif dès qu'il est configuré ; tous ouvrent la même session de 30 jours
  (cookie `skipper_session` HttpOnly, `POST /auth/logout` la ferme) et tous ne laissent entrer qu'une **personne
  invitée** (`users.kind = 'person'` : un agent de projet ne se connecte jamais). `GET /auth/methods` dit à la page de
  connexion lesquels proposer.
  - **Google** (`GET /auth/google`) : `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (console Google Cloud, identifiant
    OAuth « application Web », URI de redirection `API_URL/auth/google/callback`). Le compte est relié (`googleSub`) à la
    première connexion d'une adresse vérifiée invitée.
  - **Microsoft** (`GET /auth/microsoft`) : `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT`
    (`common` par défaut). Une adresse n'est **garantie** que pour un compte personnel (outlook.com…), un compte de
    l'annuaire imposé par `MICROSOFT_TENANT`, ou un annuaire qui a prouvé son domaine (`xms_edov`) : ailleurs,
    l'administrateur d'un annuaire choisit l'adresse de ses comptes (attaque « nOAuth »), et le compte doit être relié
    depuis Paramètres › Connexion par une personne déjà connectée.
  - **GitHub** (`GET /auth/github`) : `GITHUB_LOGIN_CLIENT_ID`, `GITHUB_LOGIN_CLIENT_SECRET` (OAuth App distincte de
    `GITHUB_CLIENT_ID`, qui sert à la connexion des comptes git par code). Seules les adresses vérifiées du compte
    retrouvent une invitation.
  - **E-mail et mot de passe** (`POST /auth/password/login`, JSON) : actif sauf `PASSWORD_LOGIN=off`. Empreinte scrypt
    (`auth/password.ts`), freinage des essais par adresse et par IP, même message que l'adresse soit inconnue ou le mot
    de passe faux. Une personne choisit son mot de passe dans Paramètres › Connexion (après s'être connectée autrement)
    ou par un **lien à usage unique** `/reset-password?token=…` : « Mot de passe oublié » sur la page de connexion
    (valable une heure, envoyé seulement si l'envoi des e-mails par Brevo est configuré, Paramètres › Serveur), ou lien créé par un
    administrateur depuis la page Utilisateurs (valable 7 jours, copié ou envoyé par e-mail) — c'est ainsi qu'on invite
    une personne sans compte Google. Choisir un mot de passe par un lien ferme les autres sessions ; le changer depuis
    les paramètres ferme les autres sessions sauf la sienne.
  Comptes Microsoft et GitHub reliés : table `user_identities` (un par fournisseur et par personne, un compte n'est
  relié qu'à une personne). `APP_URL` (front, cible des redirections et origine autorisée en CORS) et `API_URL`.
  Une adresse qui ne correspond à aucun utilisateur est refusée (`Aucune invitation pour …`) : il n'y a pas
  d'inscription libre. Les routes JSON exigent `content-type: application/json` et refusent une origine étrangère.
- **User** : `email` (unique, minuscules), `name`, `avatarUrl`, `googleSub` (relié à la première
  connexion Google), `passwordSetAt` (null : pas de mot de passe ; l'empreinte n'est jamais chargée avec l'utilisateur), `isAdmin` (administrateur de l'application : page Paramètres, liste des
  utilisateurs ; n'ouvre aucun projet), `lastLoginAt` (null = invité jamais connecté).
- **ProjectMember** : `(projectId, userId)`, `role` et qui a invité. Rôles, du plus au moins
  puissant :
  - `admin` : modifier / supprimer le projet, gérer les membres, et tout ce qui suit ;
  - `member` : sessions, terminaux, tâches, contexte, réponses aux demandes ;
  - `viewer` : lecture seule ;
  - `guest` (« invité ») : **les conversations du projet seulement** (lire et écrire dans les canaux, répondre dans les
    fils, réagir, joindre des fichiers, mentionner les personnes et les agents — qui lui répondent), plus les artefacts
    qu'on lui a partagés nommément. Ni sessions, ni tâches, ni dépôt, ni coffre, ni contexte, ni tableau de bord : voir
    « Invités d'un projet » plus bas.
  Le créateur d'un projet en est administrateur. Un projet garde toujours au moins un
  administrateur. Inviter une adresse crée l'utilisateur s'il n'existe pas (« en attente » jusqu'à sa
  première connexion) ; réinviter change le rôle. L'invitation d'un invité part par e-mail (mot d'accueil, lien de
  connexion directe) si l'envoi des e-mails est configuré.
- **Contrôle d'accès** : chaque requête et mutation GraphQL vérifie le rôle sur le projet de l'objet
  visé (`backend/src/auth/access.ts`) ; les listes globales (projets, sessions, demandes, tâches,
  notifications) sont restreintes aux projets de l'utilisateur ; les subscriptions filtrent de même ;
  la WebSocket d'un terminal exige le cookie de session et le rôle `member`. Les notifications sont
  partagées entre les membres d'un projet (état lu / non lu commun).
- **Défenses HTTP** : les upgrades WebSocket (`/terminals/`, `/browsers/`) dont l'en-tête `Origin` n'est pas
  `APP_URL` (ou localhost) sont refusés en 403 (`backend/src/websockets.ts`, règle partagée avec le CORS dans
  `backend/src/origin.ts`) : le cookie `SameSite=Lax` part aussi depuis un autre sous-domaine. GraphQL refuse les
  POST « simples » sans en-tête `x-graphql-yoga-csrf` ou `apollo-require-preflight` (formulaire, `text/plain` :
  prévention CSRF, le client Apollo envoie du JSON) et réserve l'introspection (`__schema`, `__type`) aux
  utilisateurs connectés (`backend/src/graphql/security.ts`). Les en-têtes de sécurité (CSP, HSTS…) sont posés
  par nginx (voir DEPLOY.md) ; la CSP interdit les scripts en ligne : le thème initial est dans
  `frontend/public/theme-init.js`, pas dans `index.html`.
- Première migration : `stan@toolso.io` est créé administrateur de l'application et de tous les
  projets existants.
## Coffre

Page « Coffre » (`/vault`, menu de la sidebar) : tout ce que l'utilisateur peut voir ; page « Coffre » d'un
projet (`/projects/:id/vault`, bouton sur la fiche du projet) : ce que les agents de ce projet peuvent
utiliser. Huit types offerts aux agents : **serveur SSH**, **base PostgreSQL** (éventuellement via un
serveur SSH du même coffre, en tunnel), **API HTTP**, **compte AWS**, **compte Scaleway**, **site web**, **secret** et **compte Google** ;
trois types **réservés à Skipper** : **jeton applicatif**, **proxy LiteLLM** et **projet Langfuse**.
Chaque élément a un nom court (`prod`, `rds-prod`, `stripe`, `admin-site`) que les agents emploient.

**Propriété, partage, ouverture aux projets.** Un élément appartient soit à une personne (coffre
personnel), soit à un projet (géré par ses administrateurs, utilisable par ses membres). Un élément
personnel se **partage** avec des collègues, avec une permission `utiliser` < `lire` (révéler les secrets)
< `gérer`, et s'**ouvre à des projets** : pour toutes les sessions du projet (il faut gérer l'élément et
administrer le projet) ou seulement pour les sessions que l'on lance soi-même. Les agents d'une session
voient les éléments du projet, ceux ouverts à tous ses agents, et ceux que l'auteur de la session a
ouverts pour ses propres sessions ; un nom ne peut pas désigner deux éléments dans une même portée. Un
élément se **copie** dans un projet (secrets compris) pour une migration, et se **duplique** dans son propre coffre
(bouton de la ligne, permission `gérer`) sous un nouveau nom, secrets compris, sans ses partages, liens ni journal :
la copie s'ouvre aussitôt dans l'éditeur pour en faire une variante.

**Chiffrement.** Les secrets d'un élément forment un document chiffré (AES-256-GCM) avec une clé de
données propre à l'élément, elle-même enveloppée par la clé maîtresse (`SKIPPER_SECRET_KEY` ou
`.secret-key`) ; les deux sont liés à l'identifiant de l'élément. `SKIPPER_SECRET_KEY_PREVIOUS` permet une
rotation : les clés de données sont ré-enveloppées au démarrage (`backend/src/vault/crypto.ts`). Les
secrets ne sont jamais renvoyés à l'interface, sauf « révéler » (permission `lire`, journalisé, limité en
fréquence, masqué après 30 s) ; la clé privée SSH et le jeton Google ne quittent jamais le serveur.

**Par type.** SSH : paire ed25519 générée (clé publique à installer dans `authorized_keys`, au besoin
avec `restrict,command="…"`), clé d'hôte mémorisée à la première connexion et vérifiée ensuite, liste
blanche de préfixes de commandes (qui désactive alors enchaînements et transferts). PostgreSQL : rôle
dédié recommandé, « lecture seule » force des transactions `READ ONLY`, TLS avec certificat d'autorité
optionnel (Cloud SQL ; pour un hôte `*.<région>.rds.amazonaws.com` sans certificat, le bundle RDS de la
région est téléchargé et gardé en cache, nom d'hôte vérifié), une seule instruction par appel, résultats tronqués à 200 lignes. Le champ « base de
données » est facultatif : vide, l'élément couvre **le serveur entier** et l'agent nomme la base à chaque
appel (paramètre `database` de `sql_query` et `sql_schema`, base de maintenance `postgres` par défaut ;
`sql_schema` sans base liste les bases du serveur). API : l'agent
donne un chemin relatif à l'adresse de base, la requête ne sort ni de l'origine ni du chemin, le serveur
ajoute l'authentification (Bearer, en-tête, Basic, paramètre), ne suit pas les redirections, masque le jeton
dans la réponse ; « lecture seule » limite à GET, HEAD et OPTIONS ; les adresses internes sont refusées
(`vault/http.ts`). Site web : une adresse et des champs publics ou secrets ; l'agent sélectionne un champ
de formulaire puis appelle `browser_fill(item, champ)` : le serveur vérifie que la page appartient au site,
demande l'accord s'il le faut, puis tape la valeur par CDP ; les outils qui liraient la page en retour
(`browser_evaluate`, `browser_run_code`) sont retirés quand le coffre a tapé quelque chose. Secret : des
champs sans site, chaque saisie est soumise à accord avec la page affichée. Google : connecté par OAuth
(`GET /auth/google/connect?projectId=…|personal=1&gmail=…&drive=…`), accès lecture ou écriture pour Gmail et
Drive, même serveur MCP `google` qu'auparavant (`account` = nom de l'élément) : `gmail_search`, `gmail_read`,
`gmail_attachment` (pièce jointe d'un mail téléchargée dans le dossier de travail), `gmail_drafts`, `gmail_labels`, `gmail_send`,
`gmail_draft` (brouillon rédigé ou remplacé, sans envoi), `gmail_delete` (messages à la corbeille, brouillon
supprimé), `gmail_modify` (archive ou remet en boîte de réception, lu / non lu, libellés ajoutés, créés
au besoin, ou retirés ; fil entier par défaut) ; portées `gmail.compose` et `gmail.modify`, à reconnecter pour un compte relié avant), `drive_search`,
`drive_read`, `drive_download`, `drive_upload`, `drive_write`.

**Réservés à Skipper.** Un **jeton applicatif** (`backend/src/vault/tokens.ts`) est un identifiant
que Skipper utilise pour le compte d'une personne : jeton d'abonnement Claude (`claude`, obtenu par
la connexion de Paramètres → Claude, jamais révélable, renouvelé par Skipper), clé API Anthropic
(`anthropic`), jeton GitHub (`github`, collé ou obtenu par la connexion par code), jeton GitLab
(`gitlab`, idem ; gitlab.com ou instance auto-hébergée), clés des
fournisseurs de modèles d'OpenCode (`openai`, `google`, `openrouter`, `opencode`, `mistral`,
`deepseek`, `xai`, `groq`). Un **proxy LiteLLM** (adresse et clé) et un **projet Langfuse** (hôte, clé
publique, clé secrète) servent aux agents à appel direct de modèle. Ces éléments n'ont aucun outil
MCP, ne peuvent pas être ouverts à un projet, et les jetons OAuth ne se copient pas ; les réglages
d'une personne les **référencent** (identifiant de l'élément) et Skipper relit le secret à chaque
usage, après avoir vérifié qu'elle peut toujours s'en servir, en journalisant l'usage. Partager un
jeton (permission `utiliser`) permet à un collègue de le choisir dans ses réglages sans le voir. Le
test d'un élément vérifie le jeton auprès du service (Anthropic, GitHub, GitLab sur gitlab.com, LiteLLM `/v1/models`,
Langfuse `/api/public/projects`).

**AWS.** Deux modes : **IAM Identity Center** (`sso` : adresse du portail d'accès et région ; connexion par
code depuis les détails de l'élément, flux OAuth « device » de l'API OIDC, jetons d'accès et de renouvellement
chiffrés dans l'élément et renouvelés par Skipper, puis choix du compte et du rôle parmi ceux de la personne)
ou **clés d'accès** (`keys` : identifiant et clé secrète d'un utilisateur IAM, rôle à endosser optionnel par
`sts assume-role`). L'agent dispose de l'outil `aws_run(item, command)` : la commande du CLI sans `aws`,
découpée sans shell (guillemets acceptés, ni tube ni substitution), refusée si elle use d'un profil local, du
mode `--debug`, de `configure`/`sso`/`login` ou d'une session interactive (`ssm start-session`), limitée
aux opérations de consultation (`describe-*`, `get-*`, `list-*`, `s3 ls`…) quand l'élément est en
« lecture seule » (défaut), et aux préfixes autorisés s'il en a. Le serveur obtient des identifiants
temporaires (rôle Identity Center par le portail d'accès, ou rôle endossé ; les clés seules sinon), gardés en
mémoire jusqu'à cinq minutes avant leur expiration, puis lance `aws …` dans un **conteneur jetable** de l'image
du runner (`runner.runIsolated`, `vault/aws.ts`) : même uid que l'hôte, dossier personnel en tmpfs, seul le
dossier de travail de la session monté (chemins relatifs des commandes `s3 cp`, `lambda update-function-code`…),
identifiants transmis par l'environnement du client `docker` (jamais sur sa ligne de commande), conteneur
supprimé à la fin ou au délai. Rien ne transite par le conteneur du projet : l'agent n'y voit ni clé ni jeton.
Le test de l'élément exécute `sts get-caller-identity` et mémorise l'identité (ARN) constatée.

**Scaleway.** Une **clé d'API IAM** (clé d'accès `SCW…` publique, clé secrète chiffrée), de préférence celle d'une
application IAM dédiée aux agents avec une politique aux droits limités ; organisation, projet, région (`fr-par`) et zone
(`fr-par-1`) par défaut. Deux outils. `scw_run(item, command)` : la commande du CLI `scw` sans `scw`, découpée sans shell,
refusée si elle use d'un profil ou d'un fichier de configuration local (`-p`, `-c`), du mode `--debug`, de `init`, `config`,
`login`, `info`, d'une connexion interactive (`instance server ssh`, `console`) ou d'un fichier qui contiendrait la clé
secrète (`object config`, `k8s kubeconfig`, `registry login`) ; limitée aux verbes `list`, `get` et `wait` quand l'élément
est en « lecture seule » (défaut), hors chemins qui livrent des secrets ou des accès (`secret version`, `iam api-key`,
`mnq … credentials`, `rdb user`) ; aux préfixes autorisés s'il en a. Elle tourne dans le même **conteneur jetable** que
le CLI AWS (`vault/scaleway.ts`), identifiants par l'environnement (`SCW_ACCESS_KEY`, `SCW_SECRET_KEY`, organisation,
projet, région, zone). `scw_api(item, method, path, query, body)` : un appel à `https://api.scaleway.com` par le module
des API HTTP du coffre (chemin relatif sous l'origine, redirections non suivies, réponse tronquée à 2 Mo, clé masquée),
authentifié par le serveur (`X-Auth-Token`) ; en lecture seule, `GET` seulement et sans les chemins sensibles
(`…/versions/…/access`, `…/kubeconfig`, `iam/…/api-keys`, `…credentials`). Le test de l'élément interroge IAM
(`/iam/v1alpha1/api-keys/<clé>` puis l'application ou l'utilisateur), mémorise le principal constaté et complète
l'organisation et le projet par défaut s'ils manquent.

**Accès des agents.** Serveur MCP `vault` : `list`, `ssh_run`, `ssh_upload`, `ssh_download`, `ssh_write_secret`,
`sql_query`, `sql_schema`, `http_request`, `aws_run`, `scw_run`, `scw_api`, `browser_fill`, `request_secrets`,
`run_with_secrets`, `write_env_secret`, `update_item`. Le backend déchiffre, exécute, tronque, et
journalise chaque usage dans le **journal** de l'élément (`vault_audit_events`, conservé 400 jours) et
comme événement `connection` de la session. « Demander l'accord avant chaque usage » est appliqué par le
serveur lui-même : le mode « tout autoriser » d'une session ne le contourne pas ; l'accord peut être
mémorisé par élément pour la session ou le projet.

**Modification par une session et historique** (`backend/src/vault/agentEdit.ts`, `versions.ts`). `update_item(item, …)`
permet à une session de corriger un élément de sa portée : description, cible (hôte, port, utilisateur, base, adresse,
tunnel SSH d'une base vers un serveur SSH du même coffre), TLS d'une base (seulement l'activer), champs d'un secret ou d'un site web (ajoutés, modifiés, retirés), nouvelle valeur d'un secret **par référence seulement**
(`value_from`, `password_from`, `token_from` : `élément.champ` ou `session:nom.champ`, jamais en clair). La politique
d'accès (nom, lecture seule, accord à chaque usage, commandes autorisées, fichiers d'environnement) et les comptes
AWS / Scaleway (sauf la description) restent aux personnes. Il faut que la personne au nom de qui tourne la session ait la
permission `gérer`, et **chaque appel demande l'accord** de la personne (jamais mémorisé), avec le détail des changements
et un avertissement quand la cible d'un élément qui porte des identifiants change. Toute modification, par l'interface ou
par une session (création, mise à jour, secrets saisis, nouvelle paire de clés, restauration), fige une **version**
(`vault_item_versions` : état complet, secrets compris, chiffrés tels quels avec la clé de l'élément et ré-enveloppés à la
rotation de la clé maîtresse ; 100 dernières versions par élément ; auteur et session) avec ce qui a changé, sans jamais de
valeur secrète. Onglet « Historique » des détails d'un élément (permission `gérer`) : versions, auteur, session, différences,
et **Restaurer** (mutation `restoreVaultItemVersion`) qui crée une nouvelle version. Les renouvellements automatiques de jetons
n'y entrent pas, et les comptes reliés par une connexion (Google, jeton OAuth) n'ont pas d'historique.

**Secrets demandés par un agent** (`backend/src/vault/secretRequests.ts`, `frontend/src/components/SecretsRequest.tsx`).
Quand l'agent a besoin d'un secret que détient la personne (clé SSH à installer, jeton d'API), `request_secrets(item,
reason, fields)` pose une demande de type `secrets` : une **modale** s'ouvre d'office sur la page de la session (bouton
« Saisir les secrets… » sinon, aussi depuis « À traiter »), un champ par secret (masqué ; plusieurs lignes et « Charger
un fichier » pour une clé ou un certificat). Les valeurs partent par la mutation `provideSecrets` directement dans un
élément **secret** du coffre, créé dans le coffre personnel de la personne (ouvert à ses sessions du projet ; seulement
si la session tourne avec ses droits) ou dans celui du projet (administrateurs), ou mis à jour s'il existe déjà dans la
portée de la session (champs saisis remplacés, autres gardés ; permission `gérer`). La demande est réglée avec le seul
nom de l'élément et les clés des champs : aucune valeur dans la table des demandes, le transcript, le journal d'audit
ni la réponse de l'agent ; `answerRequest` refuse une demande de ce type. L'agent s'en sert ensuite sans la voir :
`ssh_write_secret(item, secret: "élément.champ", remote_path, mode)` l'écrit par SFTP dans un fichier du serveur (600 par
défaut, droits resserrés avant écriture, saut de ligne final pour une valeur sur plusieurs lignes), et `ssh_run` accepte
`stdin_secret: "élément.champ"` pour la passer sur l'entrée standard d'une commande (`docker login --password-stdin`,
`sudo tee …`) ; toute occurrence de la valeur (et de chacune de ses lignes) est masquée dans la sortie. Ces usages
passent par la porte d'approbation du secret **et** du serveur (« Demander mon accord à chaque usage », coché par défaut
dans la modale). Le masquage protège d'une fuite accidentelle dans la conversation, pas d'un agent qui voudrait
contourner (encodage, fichier relu) : l'accord à chaque usage reste le garde-fou. Le serveur `vault` est désormais
offert à toute session (hors relecture), même sans élément, pour que `request_secrets` soit disponible.

**Secrets pour cette session seulement** (`backend/src/vault/sessionSecrets.ts`, table `session_secrets`). La modale
propose aussi « Pour cette session seulement » (choisi d'office quand l'agent demande `ephemeral: true`) : la valeur
n'entre pas dans le coffre ; elle est chiffrée comme lui (clé de données propre, enveloppée par la clé maîtresse), lisible
par les seuls outils du coffre de cette session sous la référence `session:<nom>.<champ>`, et effacée à l'archivage de la
session (`sessionService.archive`, archivage d'un dossier de travail), à sa suppression (cascade) ou au bout de 24 h
(purge par l'instance meneuse). Une nouvelle saisie du même nom complète ou remplace les champs. Deux outils servent
ces secrets comme ceux du coffre : `run_with_secrets(command, env: { NOM: "réf" })` lance `sh -c` dans un **conteneur
jetable** de l'image du projet (`runner.runIsolated`, seul le dossier de travail monté, variables transmises par
l'environnement du client `docker`), sortie masquée ; `write_env_secret(path, name, secret)` écrit `NOM=valeur` dans
un fichier dotenv du dossier de travail (600, exclu de git par `info/exclude`, refusé pour un fichier géré par le
serveur `env`), **toujours avec accord** puisque la valeur devient lisible dans l'environnement de la session ; un
élément du coffre n'y est admis que s'il est ouvert aux fichiers d'environnement.

**Migration.** Les anciennes tables `connections` et `project_google_accounts` sont reprises dans
`vault_items` (mêmes identifiants, même nom ; comptes Google nommés `google-<adresse>`), les règles
`mcp__connections__*` renommées `mcp__vault__*`, les anciens secrets convertis au démarrage. Le mode
« shell » (ssh-agent, PGSERVICEFILE, variables d'environnement) n'existe plus : rien n'atteint le
conteneur de l'agent, sauf les valeurs d'un élément explicitement ouvert aux fichiers d'environnement (voir « Fichiers
d'environnement »).

## Serveur git hébergé (Forgejo)

Un projet sans dépôt distant peut faire **héberger son dépôt par Skipper**, dans sa forge **Forgejo** (forge open source,
fork communautaire de Gitea : pull requests, revues, issues, Actions), à la création (formulaire du projet, « Hébergé par
Skipper ») ou plus tard (page **Dépôt** du projet, « Héberger un dépôt git », administrateurs ; le dossier du projet
devient le premier commit de la branche principale, celui de chaque session une branche à son nom, recréé en worktree).
L'hébergement ne se désactive pas.

- **Installation** : `deploy/cellule/forgejo.sh --url https://<domaine>/forge` (root, idempotent) : conteneur Docker
  `forgejo` (image rootless, réseau de l'hôte, écoute sur 127.0.0.1:3000 seulement), base `forgejo` du PostgreSQL local,
  configuration `/var/lib/forgejo/conf/app.ini` (modèle `templates/forgejo-app.ini`), compte administrateur
  `skipper-admin`, et les variables `FORGEJO_URL`, `FORGEJO_INTERNAL_URL`, `FORGEJO_TOKEN`, `FORGEJO_WEBHOOK_SECRET`,
  `FORGEJO_CLI` ajoutées au `.env` (`backend/src/config.ts`). Sans elles, l'option « Hébergé par Skipper » est indisponible.
  nginx sert la forge sous `/forge/` (bloc dans `templates/nginx-site.conf`). Les données de Forgejo (`/var/lib/forgejo`)
  sont dans la sauvegarde restic, sa base dans pgBackRest.
- **Connexion** : on n'a pas de mot de passe Forgejo. nginx demande à Skipper (`auth_request` vers `/api/forge/auth`) le
  compte Forgejo de la personne connectée (cookie de session) et le transmet dans `X-WEBAUTH-USER` (authentification
  par proxy de Forgejo, réservée à 127.0.0.1) ; sans session, une page renvoie vers la connexion de Skipper, tandis que git
  et l'API passent (ils s'authentifient par jeton). Un compte Forgejo est créé par personne à la demande (table
  `forge_accounts`, nom tiré de l'e-mail).
- **Dépôts et droits** : un dépôt privé par projet dans l'organisation `skipper` (`FORGEJO_ORG`), nommé d'après le slug ;
  clone `<FORGEJO_URL>/skipper/<slug>.git`. Les membres du projet en sont collaborateurs (lecteur → lecture, membre →
  écriture, administrateur → administration), resynchronisés à chaque changement de membres et toutes les 10 minutes.
  Depuis le serveur, git passe par l'adresse directe avec le jeton administrateur (`forgejoGitAuthArgs`) ; les sessions et
  terminaux reçoivent le **jeton Forgejo de leur propriétaire** (créé par la CLI de Forgejo, l'API ne le permettant pas à
  un administrateur, puis gardé chiffré) par un credential helper (`SKIPPER_GIT_TOKEN`). Pour cloner depuis un poste, on
  crée son jeton dans Forgejo (Paramètres → Applications).
- **Pull requests** : celles d'un dépôt hébergé sont dans Forgejo et Skipper les traite comme celles de GitHub
  (`git/pullRequests.ts` choisit la forge selon le projet ; client `gitServer/forgejo.ts`) : liste avec statuts de commit,
  revues et conflits, ouverture et fusion depuis le panneau git ou par `tasks.pr_open` **au nom de la personne qui agit**
  (`sudo` de l'API), suivi, PR en préparation, notifications. Un webhook d'organisation signé (`/api/forge/webhook`) fait
  synchroniser les PR et sauvegarder le dépôt à chaque événement. `PullRequest.forgeName` donne le libellé (« GitHub »,
  « Forgejo »).
- **Sauvegarde en base** (table `git_repository_backups`) : un miroir local (`WORKSPACES_ROOT/.git-server/<slug>.git`) est
  rafraîchi depuis Forgejo et mis en bundle (toutes les branches et tags) quand ses références ont changé : après chaque
  push (webhook), au passage de fond (10 minutes) ou à la demande ; trois prises conservées. Un dépôt absent de Forgejo est
  **recréé automatiquement**, depuis le miroir, sinon depuis la plus récente sauvegarde (les dépôts nus du serveur git
  minimal qui a précédé Forgejo, au même endroit, sont repris de la même façon). Téléchargement : `/api/repo-backups/<id>`.
- **Page Dépôt** (`/projects/:id/repo`, aussi pour un dépôt GitHub) : lien « Ouvrir dans Forgejo », clone, sauvegardes, puis
  branches et tags, fichiers à une révision, historique, détail des commits (lus dans le checkout principal, références
  `origin/*` rafraîchies au plus toutes les minutes). Requêtes `repoRefs`, `repoLog`, `repoCommit`, `repoTree`, `repoFile`,
  `hostedGitAvailable` ; mutation `backupHostedGit` ; champs `Project.gitHosted`, `Project.hostedGit`.
- **Forge Forgejo distante** (`FORGEJO_REMOTES`) : un projet ordinaire (non hébergé) peut avoir pour dépôt un dépôt
  de la forge d'un autre serveur, typiquement une autre cellule Skipper (`https://skipper-2.toolso.io/forge/skipper/skipper.git`).
  On déclare la forge et le jeton d'un compte qui y a le droit d'écriture : `FORGEJO_REMOTES="https://<domaine>/forge|<jeton>"`
  (plusieurs séparées par une virgule). Git du serveur (`remoteForgeGitAuthArgs`), sessions et terminaux (credential
  helper, `SKIPPER_GIT_TOKEN`), pull requests (liste, ouverture, fusion, fermeture, commentaires), état de la CI (statuts
  de commit Forgejo ; sans statut, le contrôle attesté du dépôt prend le relais) passent alors par cette forge, **avec le
  compte du jeton** (pas de `sudo` sur une forge distante) ; `projectForgeRepo` choisit la forge du projet. Pas de webhook
  vers ce serveur : les PR sont suivies par la synchronisation périodique. Le compte du jeton doit avoir ses droits par une
  **équipe de l'organisation** sur la forge distante, pas comme collaborateur : la cellule qui héberge le dépôt
  resynchronise ses collaborateurs avec les membres de son projet et le retirerait.
- Tests : `gitServer/forgejo.test.ts` (fonctions pures toujours ; contre un vrai Forgejo jetable quand
  `FORGEJO_TEST_BIN` donne le binaire, ignoré sinon).

## Modèle

- **Project** : `name`, `slug` (nom du dossier, fixé à la création), `description`, `systemPrompt`,
  `gitUrl`, `gitBranch`, `gitHosted` (dépôt hébergé dans la forge Forgejo de Skipper, voir « Serveur git hébergé » ; `gitUrl` est alors dérivé). Le workspace est `WORKSPACES_ROOT/<slug>` ; il est créé (ou cloné) à la
  création du projet et au plus tard au démarrage d'une session. Supprimer un projet supprime ses
  sessions en base mais conserve le dossier sur disque.
- **VaultItem** : `ownerUserId` ou `ownerProjectId` (exactement l'un des deux), `name`, `kind` (ssh,
  postgres, api, aws, scaleway, website, secret, google, token, litellm, langfuse), `settings` (champs publics du type), secrets chiffrés par
  enveloppe (`secretCiphertext`, `wrappedKey`), `publicKey`, `hostKey`, `readOnly`, `requireApproval`,
  `commandAllowlist`, `expiresAt` (rappel de rotation), dernier test ; tables `vault_item_shares`,
  `vault_item_links` (portée `project` ou `personal`), `vault_audit_events`.
- **UserSettings** (`user_settings`, une ligne par personne et par clé : `claude`, `claude.verification`,
  `opencode`, `opencode.models`) et **UserGithubAccount** (`user_github_accounts` : `login`, `method`,
  `scopes`, `organizations`, `isDefault`, `vaultItemId` du jeton, expiration) et **UserGitlabAccount**
  (`user_gitlab_accounts` : `host` de l'instance, `login`, `name`, `email` des commits, `method`, `scopes`, `groups`,
  `isDefault`, `vaultItemId`, expiration).
- **Workflow** (`workflows`) : `projectId`, `name`, `definition` (nœuds et arêtes), `enabled`,
  planification (`schedule`, `scheduleInputs`, `scheduleOwnerId`), `eventOwnerId`. **WorkflowRun**
  (`workflow_runs`, `workflow_run_nodes`, `workflow_run_logs`) : définition figée au lancement, entrées,
  état de chaque nœud (entrée, sortie, erreur), journal, sortie. Une session garde `workflowRunId` quand
  une exécution l'a ouverte. (Les tables `agents` et `agent_runs` ont disparu avec la migration 039.)
- **Work session** (`worksessions`) : `projectId`, `name` (dossier), `branch` (le nom du dossier pour un
  projet sans dépôt), `label` (libellé libre, sinon la branche), `taskId` (tâche à laquelle elle est
  consacrée), `archivedAt`. Dossier `WORKSPACES_ROOT/<slug>.worktrees/<name>` ; pour un projet git, créé
  par `git worktree add` depuis le checkout principal, après un `fetch` : branche locale ou distante
  existante extraite, sinon nouvelle branche depuis `baseRef` (défaut : la branche principale **sur origin**,
  `origin/<branche du projet>`, pas le HEAD du checkout principal qui n'avance qu'aux fusions faites depuis
  Skipper ; le checkout principal est au passage avancé sur origin si c'est une avance rapide) ; pour un
  projet sans dépôt, un dossier vide. La
  suppression retire le dossier et conserve la branche sauf demande contraire. La carte « Dossiers de travail » de la page
  projet (`Project.worksessionDisk`, `worksessions/disk.ts`) liste les dossiers sur disque, archivés et orphelins compris :
  place propre (un seul `du`, les fichiers liés aux instantanés de dépendances comptés une fois ; mesure en arrière-plan,
  gardée 10 min), commits non fusionnés dans `origin/<branche principale>`, PR, tâche, dernière activité.
  `cleanMergedWorksessions` supprime ceux où rien ne tourne, sans modification non commitée et fusionnés (commits dans la
  branche principale, ou PR fusionnée et tout poussé), sauf le dossier encore vierge d'une session au travail : sessions
  archivées avec leur historique, branche locale supprimée. Un dossier inconnu de la base (créé hors de Skipper) s'importe
  (`importOrphanWorksession`) ou se supprime (`deleteOrphanWorksession`, administrateurs) ; `shareWorksessionDeps`
  remplace des `node_modules` installés à part par l'instantané lié de même lockfile. Sessions et terminaux portent
  un `worksessionId`, obligatoire à la création, qui fixe leur dossier de travail ; une work session
  n'héberge qu'une session active (voir « Work session » plus haut).
- **Session** : `projectId`, `worksessionId`, `ownerId` (auteur ; hérité de la session parente pour une
  session lancée par un agent), `archivedAt`, `parentSessionId` (session d'agent qui l'a lancée, null
  pour une session humaine), `name`, `provider`, `status` (`pending`, `queued`, `running`, `completed`, `failed`,
  `stopped`, `interrupted`), `activity` pour une session en cours (`busy` : l'agent travaille, `idle` :
  il attend des instructions), `prompt` (première instruction), `config` (JSON propre au provider),
  `externalId` (ex. `session_id` Claude), `exitCode`, `error`, horodatages. Le provider Claude utilise
  le mode « streaming input » du SDK : la session reste ouverte entre les tours, `sendSessionMessage`
  envoie une instruction, `interruptSession` interrompt le tour en cours (échap dans l'interface),
  `endSession` termine proprement, `stopSession` tue le processus. `updateSessionConfig` modifie la
  configuration (fusion clé par clé) : une session Claude en cours change immédiatement de modèle
  (`setModel`) ou de mode d'autorisation (`setPermissionMode`) ; les autres clés valent pour le prochain
  lancement. Pour que « tout autoriser » reste accessible en cours de session, le CLI est toujours
  lancé avec `--allow-dangerously-skip-permissions` (rend ce mode disponible sans l'activer). Chaque
  changement est journalisé comme événement `config`. Une session créée sans `permissionMode` (session
  de tâche, notamment) reçoit le mode par défaut du projet (`defaultPermissionMode` : `default`,
  `acceptEdits`, `bypassPermissions` ou `plan`, réglable dans le formulaire du projet) ; les sessions
  planifiées gardent le mode de leur session. Le formulaire de nouvelle session propose le dernier mode
  choisi sur ce projet dans ce navigateur (localStorage), sinon celui du projet.
  Le mode `dontAsk` s'appelle **« Refuser sans demander »** : il ne veut pas dire « ne plus me déranger » mais
  « refuser tout ce qui n'est pas autorisé d'avance ». Y passer depuis la page de session ouvre une modale qui dit ce
  qui sera refusé (commandes et fichiers hors règles, outils de Skipper soumis à autorisation, navigateur, écritures
  Google ; les connexions avec approbation restent soumises à un humain quel que soit le mode), signale la
  planification que porte la session (ses exécutions prennent ce mode), et propose plutôt « Modifier les fichiers
  librement » ou « Tout autoriser » (`dontAskConsequences` de `lib/humanize.ts`, `choose` de `Dialogs.tsx`). Un outil
  refusé par ce mode est signalé dans le transcript avec **« Autoriser cet outil pour la session »** : la règle
  déduite de l'appel (`ruleForCall` : `Bash(grep *)`, `mcp__vault__sql_query(prod)`, sinon l'outil) rejoint
  `allowedTools` de la session ; le provider Claude l'applique à chaud par son hook `PreToolUse` (le CLI ne relit
  pas `allowedTools`, et la décision d'un hook passe avant le mode), puis au prochain lancement par `allowedTools`.
  Pour une commande Bash que le SDK ne sait pas généraliser (substitution `$(…)`, sous-shell : le CLI ne la tient
  jamais pour sûre et ne suggère aucune règle), la demande d'autorisation propose quand même les règles déduites de
  ses commandes simples (`editableRules`), à retenir pour la session ou le projet en un clic.
- **PermissionRule** : autorisation d'outil mémorisée pour un projet (`toolName`, `ruleContent`
  optionnel, ex. `Bash(git status *)`). Créée en répondant « ne plus demander dans ce projet » à une
  demande d'autorisation ou à la main sur la page du projet ; chaque session Claude du projet les
  reçoit dans `allowedTools`, donc ne redemande pas. Le prompt d'autorisation propose les règles
  suggérées par le SDK en généralisant les commandes Bash exactes par préfixe (`git checkout main` →
  `Bash(git checkout *)`, `sed -n '…' f` → `Bash(sed *)`, commandes dangereuses comme `rm` gardées
  telles quelles) dans un champ modifiable ; la réponse porte les règles relues (`rules`), qui
  remplacent les suggestions pour la session comme pour le projet. Les règles sont stockées sous forme
  canonique (`git add:*` ≡ `git add *`) et sans doublon : une règle déjà couverte par une règle plus
  large n'est pas ajoutée, une règle plus large retire les plus étroites (`permissions/rules.ts`). Le
  provider compte les appels d'outils autorisés d'office par chaque règle (`use_count`,
  `last_used_at`, suivi depuis `usage_tracked_since`) ; la page du projet permet de modifier une règle
  en place et de retirer d'un coup celles jamais utilisées. Retirer ou modifier une règle ne concerne
  que les prochaines sessions. Pour les modifications de fichiers
  (`Edit`, `Write`, `NotebookEdit`), le SDK ne suggère pas de règle mais le mode `acceptEdits` :
  « ne plus demander pour cette session » passe la session dans ce mode (appliqué par le SDK et
  enregistré dans sa configuration, événement `config`) ; « dans ce projet » mémorise en plus les
  règles `Edit`, `Write`, `MultiEdit`, `NotebookEdit`.
- **Request** : `sessionId`, `type` (`permission`, `question`, `input`, ... extensible), `status`
  (`pending`, `answered`, `cancelled`, `expired`), `title`, `message`, `payload`, `response`. Un
  provider appelle `ctx.ask(...)` et reçoit la réponse humaine sous forme de JSON libre. Le provider
  Claude convertit les demandes de permission du SDK (`canUseTool`) en demandes `permission`
  (réponse `{ decision: "allow" | "deny", scope?: "session" | "project", message? }` : `scope` applique
  les règles suggérées à la session ou les mémorise pour le projet) et l'outil `AskUserQuestion` en
  demandes `question` (réponse `{ answers: { "<question>": "<réponse>" } }`). Arrêter une session
  annule ses demandes en attente ; au redémarrage du serveur elles passent à `expired`.
- **SessionEvent** : journal ordonné d'une session (`stdout`, `stderr`, `system`, `status`,
  `claude.assistant`, `claude.result`, ...), avec un `payload` JSON.

- **Contexte** : `ContextFolder` (arborescence, slug par niveau) et `ContextInstruction` (nom,
  description, contenu Markdown, `version`). Chaque modification de nom, description ou contenu crée
  une `ContextInstructionVersion` (auteur `human` ou `agent` avec la session, note de version) et
  toute opération, structure comprise, est journalisée dans `ContextChange`. Une ancienne version se
  restaure en créant une nouvelle version. Les chemins sont des suites de slugs (`api/auth/regles-jwt`).

  Exposition aux agents Claude, à chaque démarrage de session :
  - **skills** : la bibliothèque est matérialisée en plugin Claude Code local
    (`WORKSPACES_ROOT/.context-plugins/<slug>/skills/<chemin--avec--tirets>/SKILL.md`), donc chaque
    instruction est un skill `context:<nom>` découvert nativement ;
  - **outils MCP** (serveur in-process `context`, toujours autorisé) : `tree`, `read`, `search`,
    `write` (crée ou met à jour, dossiers créés à la volée), `create_folder`, `move`, `delete`,
    `history`. Les écritures sont attribuées à la session ;
  - **prompt système** : un résumé de l'arborescence est ajouté au prompt du projet.

- **Terminal** : `projectId`, `name`, `status` (`running`, `closed`), `exitCode`. Le processus vit en
  mémoire du serveur ; la sortie récente est rejouée à chaque connexion WebSocket. Le menu « + » d'un
  projet dans la sidebar propose d'ouvrir une session d'agent ou un terminal.

- **Task** : `projectId`, `title`, `description`, `status` (catégorie : `todo`, `in_progress`, `done`, `cancelled`),
  `state` (statut du projet, clé de `Project.taskStatuses` ; `stateLabel`, `stateAttention`),
  `priority` (`low`, `medium`, `high`, `urgent`), `sessionId` (session qui s'en occupe), auteur
  (`human` ou `agent` avec sa session), `dueDate`. Les sessions Claude reçoivent la liste des tâches
  ouvertes dans leur prompt système et le serveur MCP `tasks` (`list`, `get`, `create`, `update`,
  `claim`, `comment`, `react`, `people`). `startTaskSession` crée une session dont la consigne est la tâche, l'assigne et la passe en
  cours ; l'agent la passe en `done` quand il a fini. Le serveur MCP `sessions` (voir « Lancer des
  sessions ») lui permet de déléguer du travail à d'autres sessions, chacune dans son dossier.

- **Runner** (`backend/src/runners/`) : un seul, Docker, pour tous les projets (`projects.runner_config`
  = `{ image, memory, cpus, browser }`). Le runner fournit l'exécutable Claude Code donné au SDK, la
  commande du terminal web et celle du provider shell ; aucun de ces processus ne tourne sur l'hôte.
  Un conteneur `skipper-<slug>` est créé à partir de `deploy/runner/Dockerfile` (image `skipper-runner:latest`,
  construite avec `docker build -t skipper-runner deploy/runner`) ; le dossier du projet, ses
  work sessions et ses skills y sont montés **aux mêmes chemins absolus que sur l'hôte**, avec l'uid/gid
  de l'utilisateur de Skipper, donc aucune traduction de chemin. Le dossier personnel est un tmpfs
  inscriptible (512 Mo) dans lequel `~/.claude` (propre au projet) et `~/.gitconfig` de l'hôte sont
  montés : Chromium (rapports de plantage, profil) et npm (cache) exigent un dossier personnel
  inscriptible. Le SDK reste dans le backend : il
  reçoit un script de relais (`WORKSPACES_ROOT/.runners/<slug>/claude`) qui exécute `docker exec -i`
  du CLI dans le conteneur, stdio relayés ; demandes d'autorisation, outils MCP (contexte, tâches)
  et skills fonctionnent donc sans changement. Les identifiants Claude et le jeton GitHub **du
  propriétaire de la session** sont transmis par variables d'environnement à chaque `docker exec` ;
  le `~/.claude` du conteneur est un dossier propre au projet (`WORKSPACES_ROOT/.runners/<slug>/claude-home`,
  ses conversations survivent à la recréation) et seul `~/.gitconfig` vient de l'hôte. Le
  conteneur joint le serveur Skipper par `host.docker.internal` (ponts MCP des sessions OpenCode). Le
  terminal web est un `docker exec -it … bash -l`. Le conteneur démarre à la demande et se pilote depuis la
  page du projet (démarrer, arrêter, recréer). Il est lancé avec `--init` (processus init en PID 1, sinon
  `sleep infinity` laisse s'accumuler des processus zombies à chaque commande d'agent ou lancement de
  Chromium) et porte un label `skipper.spec` : le JSON de sa configuration de création (image et
  identifiant de l'image, `--init`, limites, utilisateur, montages, tmpfs, commande ; `runners/spec.ts`).
  `runnerStatus` compare ce label à la configuration attendue aujourd'hui et à l'image locale :
  `outdated` et `outdatedReasons` (« option --init ajoutée », « image reconstruite le … », « montage
  ~/.claude ajouté », « conteneur créé avant le suivi de sa configuration »…) ; la page du projet affiche
  alors un badge « à recréer » avec les raisons. Un conteneur obsolète est **recréé de lui-même** : au
  démarrage du backend (rien n'y tourne encore), puis par `ensureReady` dès que le projet est inactif
  (aucune session dont le processus tourne, aucun terminal ouvert) ; sinon il reste signalé jusqu'au
  clic « Recréer ». **Recréer** et **Arrêter** (`runners/lifecycle.ts`) interrompent d'abord proprement
  les sessions du projet qui tournent (statut `interrupted`, sans erreur, événement `system` de raison
  `runner_reset` ou `runner_stop`, demandes expirées) : leur processus meurt avec le conteneur et cette mort
  ne doit pas passer pour un manque de mémoire (code 137). Après « Recréer », le nouveau conteneur est
  démarré aussitôt et **toutes** les sessions interrompues sont reprises (celle qui travaillait reprend
  son tour, celle qui attendait retrouve sa conversation ouverte), avec une instruction qui explique la
  recréation ; une reprise impossible laisse la session interrompue, avec l'explication dans son
  transcript. Après « Arrêter », elles restent interrompues (bouton « Reprendre »). Les terminaux
  ouverts sont fermés. La carte compte aussi les processus zombies du conteneur (`docker top`), à titre de
  diagnostic : un conteneur recréé avec `--init` n'en a pas.

- **Mémoire et CPU des conteneurs** (`runners/stats.ts`, `runners/monitor.ts`) : `Project.containerStats`
  lit le cgroup v2 du conteneur par un `docker exec` (`memory.current` moins `inactive_file`, comme
  `docker stats` ; `memory.max`, swap, `cpu.max`, deux lectures de `cpu.stat` à 0,5 s d'écart,
  pression CPU `cpu.pressure` (PSI `some`, moyenne sur 60 s : part du temps où un processus attendait
  le processeur), compteur `oom_kill` de `memory.events`) et liste les processus `claude` avec leur mémoire. Chaque CLI
  de session reçoit `SKIPPER_SESSION_ID` (transmis par le script de relais) : un processus est ainsi
  relié à sa session, et les commandes qu'il lance (même variable héritée) sont comptées avec elle. Mesure
  en cache 4 s. La carte « Environnement d'exécution » de la page projet l'affiche toutes les 10 s
  (jauges, processus par session avec leur activité, processus orphelins) ; un administrateur y
  modifie les limites, appliquées à chaud par `docker update` (swap = 2 × mémoire, comme `docker run`)
  comme depuis le formulaire du projet. Toutes les 30 s, la surveillance mesure chaque conteneur : au-delà
  de 90 % de la limite pendant plus d'une minute, notification `container.memory_high` au projet
  (réarmée sous 80 %) ; pression CPU au-dessus de 50 % pendant plus de cinq minutes, notification
  `container.cpu_saturated` (réarmée sous 25 %). Par défaut un conteneur n'a pas de plafond CPU
  (`SKIPPER_RUNNER_CPUS` vide ; `runner_config.cpus` en fixe un) : les cœurs du serveur sont partagés
  équitablement, et la carte affiche la pression CPU plutôt qu'un taux par rapport à un plafond. À la fin d'une session en erreur, `containerMonitor.explainFailure` regarde le
  code 137 (SIGKILL), la hausse de `oom_kill` depuis la dernière mesure et `State.OOMKilled` : l'erreur
  du transcript et de la notification devient « le conteneur du projet a dépassé sa limite mémoire… »,
  suivie du détail d'origine.

- **Navigateur headless** (option « Navigateur headless pour les agents » du projet,
  `runner_config.browser`) : au début de chaque session, Skipper lance un Chromium sans fenêtre dans
  le conteneur (`docker exec -d`, profil jetable dans `/tmp/skipper-session-<id>-browser/`, port CDP
  choisi par Chromium et lu dans `DevToolsActivePort`), puis déclare un serveur MCP Playwright
  (`@playwright/mcp`) sous le nom `playwright`, attaché à ce Chromium par `--cdp-endpoint`. C'est le
  CLI qui lance ce serveur, et le CLI tourne dans le conteneur : la commande est donc directement
  `playwright-mcp` (image `skipper-runner` : Playwright et Chromium sont dans `/opt/ms-playwright`),
  sans `docker exec`. En fin de session, Chromium est arrêté et son dossier supprimé. Sa configuration passe
  sur la ligne de commande du CLI et ne contient aucune variable d'environnement du backend. Les
  outils d'observation (instantané de la page,
  capture d'écran, console, réseau, attente) sont autorisés d'office ; navigation, clics et saisies
  passent par les demandes d'autorisation, avec « toujours » possible. Les captures vont dans
  `.playwright-mcp/` du dossier de travail. Compter 300 à 500 Mo de mémoire par session.

  Disposition de `/opt/ms-playwright` (le nom du sous-dossier dépend de l'architecture) :
  `chromium_headless_shell-<révision>/chrome-headless-shell-linux64/chrome-headless-shell` en x86_64,
  `chromium_headless_shell-<révision>/chrome-headless-shell-linux-arm64/chrome-headless-shell` en arm64
  (skipper-1), à côté de `chromium-<révision>/` (Chromium complet, inutilisé) et `ffmpeg-<révision>/`.
  Skipper prend le dernier `chromium_headless_shell-*/chrome-headless-shell-*/chrome-headless-shell` : ne jamais
  chercher l'ancien chemin `chrome-linux/headless_shell`.

  **Diagnostic** (`backend/src/browser/check.ts`) : si Chromium ne démarre pas, la session part quand même, sans
  navigateur ; le transcript reçoit un avis « Navigateur headless indisponible : … » avec la cause lue dans le
  conteneur (playwright-mcp ou Chromium absents : image à reconstruire ; mémoire disponible sous 400 Mo), et le
  prompt système le dit à l'agent. Même avis si le CLI annonce le serveur MCP `playwright` en échec à son
  démarrage. Le prompt précise toujours que le navigateur est fourni par le serveur MCP `playwright` et qu'il ne
  faut pas tenter d'installer Chromium. La carte « Navigateur headless » des réglages du projet a un bouton
  « Tester » (mutation `testProjectBrowser`) qui refait le chemin d'une session dans le conteneur : relevé
  (version de Chromium, de playwright-mcp, architecture, mémoire disponible), lancement de Chromium,
  `playwright-mcp` par `docker exec -i` et client MCP, ouverture d'une page `data:` locale et capture, affichée
  avec la durée de chaque étape. Quand le coffre saisit des secrets, `browser_evaluate`, `browser_run_code` et
  `browser_run_code_unsafe` (nouveau nom) sont retirés à l'agent (`BROWSER_FIELD_READERS`).

- **Vue en direct du navigateur** (`backend/src/browser/`) : dès que l'agent a utilisé un outil
  `mcp__playwright__*`, une entrée « Navigateur » apparaît sous la session dans la sidebar
  (`Session.browserActive`) ; elle ouvre `/sessions/<id>/browser`, qui affiche en direct l'onglet
  que pilote l'agent (URL, titre, nombre d'onglets), en lecture seule. Le navigateur n'écoute que sur
  la boucle locale du conteneur : le backend s'y relie par un tunnel `docker exec -i … node` (relais
  TCP ↔ stdio) et utilise le screencast CDP (`Page.startScreencast`) : Chromium n'envoie une image
  JPEG (≈ 10 Ko) que lorsque la page change. Les images passent par le WebSocket `/browsers/<session>`
  (cookie de session, membre du projet). La connexion CDP n'existe que tant que quelqu'un regarde
  (fermée 10 s après le départ du dernier spectateur) ; la vue suit l'onglet le plus récent. Ce que
  l'agent saisit dans un champ texte ordinaire est visible dans la vue, y compris la valeur d'un
  secret de site web (un champ mot de passe reste masqué).

**Arrêt et redémarrage du backend.** À la réception de SIGINT / SIGTERM, le backend note d'abord,
de façon synchrone, qu'il s'arrête : pm2 envoie le signal à tout l'arbre de processus, les agents
meurent donc en même temps que lui et la fin de leur flux ne doit pas passer pour une erreur. Les
sessions en cours passent alors à `interrupted` (ni `exitCode` ni erreur, `activity` conservée :
`busy` si l'agent était au milieu d'un tour), avec l'événement `system` « Session interrompue par un
redémarrage du serveur » dans le transcript ; leurs demandes en attente passent à `expired`, leurs
flux sont fermés, et aucune notification n'est émise. L'arrêt est borné à 1,2 s (pm2 tue le
processus au bout de 1,6 s par défaut). Au démarrage suivant, ce qui est encore `running` en base
(arrêt brutal) passe de même à `interrupted`, les demandes en attente à `expired` et les terminaux à
`closed`. Une session interrompue reprend sa conversation au prochain message, ou avec le bouton
**Reprendre** de sa page (barre d'état et en-tête déplié ; aussi sur l'accueil) (`resumeSession`) :
l'agent reprend son tour avec une instruction qui explique la coupure s'il travaillait, sinon la
conversation est rouverte et il attend la suite. L'instruction nomme la cause (redémarrage du serveur,
ou environnement d'exécution du projet recréé ou arrêté), mémorisée par le serveur pour les sessions
qu'il a lui-même interrompues ; après un redémarrage, la cause est le redémarrage. Le provider distingue
un flux fermé par le serveur (`RunResult.closedByServer`) d'un agent qui s'est arrêté au milieu d'un
tour (erreur).

**Plusieurs instances : mises à jour sans interruption** (`backend/src/instances/`, déploiement bleu/vert de
`deploy/cellule/deploy.sh`). Pendant une mise à jour, l'ancienne instance du backend finit les tours en cours pendant
que nginx envoie déjà le trafic à la nouvelle.
- **Registre** (`registry.ts`, table `backend_instances`) : chaque instance s'inscrit au démarrage, bat toutes les
  5 s et se retire à l'arrêt ; elle est morte si son battement a plus de 30 s ou si son processus n'existe plus.
  Une session en cours porte l'instance qui tient son processus (`sessions.instance_id`), un terminal aussi. Au
  démarrage, une instance n'interrompt que les sessions (et n'expire que les demandes, ne ferme que les terminaux)
  qu'aucune instance vivante ne tient ; ensuite, l'instance qui tient les tâches périodiques fait de même chaque
  minute (instance disparue sans se retirer) et relance les sessions interrompues (reprise automatique).
- **Tâches périodiques uniques** (`leadership.ts`) : planificateurs des sessions et des workflows, synchronisation
  des pull requests, sauvegardes git, surveillance mémoire, reprise des sessions orphelines ne tournent que sur
  l'instance qui tient le verrou consultatif PostgreSQL (`pg_try_advisory_lock`, connexion dédiée, nouvel essai
  toutes les 5 s). Les échéances restent en plus réservées atomiquement : une planification ne s'exécute qu'une fois.
- **Drainage** (SIGUSR2) : l'instance cède le verrou, ne démarre plus de session (le démarrage est transmis à
  l'instance active), gare chaque session à la fin de son tour (`parked_at` : processus arrêté, conversation
  enregistrée, statut `running`/`idle` conservé, l'interface ne voit rien) et sort d'elle-même (code 0) quand plus
  aucune session ni terminal ne tourne, ou au bout de `SKIPPER_DRAIN_TIMEOUT_MINUTES` (120 par défaut : les sessions
  encore au travail sont alors interrompues puis relancées par l'instance active, prévenue par le bus). La
  première instruction à une session garée la relance (`--resume`) sur l'instance qui la reçoit ; une session
  garée sans instruction est terminée après le délai d'inactivité, comme les autres.
- **Routage** (`client.ts`, `internalRoute.ts`, `wsProxy.ts`) : une instruction, une interruption, un arrêt, une fin
  ou un changement de configuration visant une session dont le processus tourne sur une autre instance vivante lui
  est transmis par HTTP interne (`POST /internal/instance/<action>` sur son port, adresse locale et jeton de
  l'instance publié dans `backend_instances` ; nginx ne proxifie pas `/internal/`). Les WebSockets des terminaux et
  du navigateur d'une session sont relayés de la même façon.
- **Bus** (`bus.ts`, PostgreSQL LISTEN/NOTIFY, canal `skipper_bus`) : tant qu'une autre instance vit, chaque
  publication temps réel (`pubsub.ts` : événement et état de session, demandes, notifications) y est annoncée par
  référence ; les autres instances relisent la ligne et la livrent à leurs subscriptions GraphQL seulement (la logique
  serveur ne s'exécute qu'une fois, sur l'instance d'origine). Une réponse donnée sur l'instance active à une demande
  dont l'agent tourne sur l'ancienne y arrive par là (`requestService.settleLocalWaiter`).
- **Migrations** : la nouvelle instance applique les migrations pendant que l'ancienne tourne encore. Elles doivent
  rester compatibles avec la version précédente (ajouter des colonnes et des tables, pas en retirer ni en renommer
  dans la même livraison).
- **Limites connues** : le brouillon en direct (`Session.liveDraft`) d'une session tenue par l'autre instance n'est
  pas affiché (le message complet l'est) ; les réglages en mémoire (mode maintenance, réglages du serveur modifiés
  pendant la fenêtre) et les connexions en cours (Claude, AWS) ne sont pas partagés ; la limite de sessions
  simultanées est comptée par instance ; recréer le conteneur d'un projet depuis l'instance active pendant le
  drainage n'interrompt pas proprement les sessions de l'ancienne. Une commande de fond lancée par un agent dont la
  session est garée s'arrête avec son processus.

**Paramètres → Serveur.** Le **mode maintenance** (mémoire seulement, levé par le redémarrage)
refuse tout démarrage de session (création, relance par un message, tâche confiée à un agent ;
erreur `MAINTENANCE`) et affiche le nombre de sessions encore actives, au travail ou en attente,
pour choisir le moment du redémarrage. La **reprise automatique** (activée par défaut, désactivable) relance au
démarrage les sessions interrompues au milieu d'un tour depuis moins d'une heure, toutes (au-delà de la
limite de sessions simultanées, elles passent en file d'attente et repartent dès qu'une place se libère), avec
une instruction qui explique la coupure et signale que les demandes en attente ont été annulées (elles
ne sont pas rejouées : l'agent refait l'action s'il en a encore besoin). Les sessions qui attendaient
des instructions restent interrompues, sans occuper de mémoire, jusqu'au prochain message.

**Santé et sessions simultanées** (Paramètres → Serveur, `backend/src/health/service.ts`). Le bloc
**Santé** (query `serverHealth`, administrateurs) montre la mémoire disponible et le swap
(`/proc/meminfo`), la charge, les sessions en cours et en file, les terminaux ouverts, les processus du
CLI Claude (`ps`, conteneurs compris) avec leur mémoire, l'état de Docker et des conteneurs `skipper-*`
(`docker stats`), l'espace libre du disque des workspaces et la taille de chaque dossier (`du`, mesuré
en tâche de fond et gardé 10 minutes). Réglages (clé `server` de `app_settings`) :

- **Sessions simultanées au maximum** (`maxConcurrentSessions`, 0 : illimité), et par projet
  (`runnerConfig.maxSessions`, options avancées du formulaire). Toute session qui démarre passe par
  `sessionService.start` : lancement à la main, tâche confiée à un agent, planification, session lancée
  par un agent, relance par un message, reprise. Sans place libre, elle passe à `queued`
  (`queued_at`, et `queued_start` garde l'instruction de démarrage, donc la file survit à un
  redémarrage) avec un événement qui explique la limite atteinte. À chaque fin de session (et chaque
  minute, et quand une limite est relevée ou la maintenance levée), la file est servie dans l'ordre
  d'arrivée ; une session bloquée par la limite de son projet laisse passer celles des autres projets.
  Les places sont comptées en mémoire, réservées sans `await` entre la vérification et la réservation.
  Envoyer un message à une session en file est refusé (`SESSIONS_LIMIT`) ; l'arrêter la retire de la
  file. Une échéance planifiée d'une session déjà en file est ignorée. Au démarrage du serveur, la file
  est servie avant la reprise automatique.
- **Terminer une session inactive après** N minutes (`idleSessionTimeoutMinutes`, 60 par défaut, 0 :
  jamais) : une session en cours dont l'agent attend des instructions depuis ce délai est terminée
  proprement (`end`), sans notification, avec un événement `idle_timeout` dans le transcript ; sa place
  revient à la file. Un message la reprend.
- **Alerte mémoire** (`memoryAlertThresholdMb`, 200 Mo par défaut, 0 : jamais) : vérifiée chaque
  minute, une notification `server.memory_low` réservée aux administrateurs est émise au passage sous
  le seuil, puis plus rien tant que la mémoire n'est pas remontée à 1,5 fois le seuil.

`node-pty` a besoin que son binaire `spawn-helper` soit exécutable : le script `postinstall` s'en charge.

## Interface

Disposition façon Cursor (`frontend/src/workbench/`) : à gauche une sidebar avec les menus (Accueil,
Projets, Sessions, Tâches, Demandes, Pages, Coffre…) et un explorateur des projets ; à droite un
panneau à onglets. L'unité de navigation est la **session** : chaque session de premier niveau forme une
carte dans la sidebar (son état, sa tâche liée, l'icône de sa branche colorée selon l'état de la pull
request, « absent » si son dossier manque) avec des pastilles pour son navigateur, ses sous-agents qui
réclament l'attention et ses terminaux ; les sous-agents (sessions lancées par son agent) sont rangés
sous elle. Une session ouverte occupe **un seul onglet** dans la barre du haut (clé `/sessions/:id`,
`workbench/workspaces.ts`), et une **sous-barre** liste la session, son navigateur, ses fichiers
(`/sessions/:id/files`) et ses terminaux (`WorkspaceTabs`). Le checkout principal ne garde une carte
(« principal ») que pour les sessions et terminaux d'avant les work sessions. Les
pages restent montées quand on change d'onglet (React 19 `<Activity>`), les onglets ouverts sont
mémorisés dans le navigateur, un onglet fermé se rouvre (Alt+Maj+T), et la sidebar se replie. Le filtre
« Mes sessions / Tout le monde » cache les sessions des autres ; quand elles sont affichées, elles sont
**rangées par personne ou agent** sous une ligne repliable (pastille, nom, nombre de sessions, état ; ouverte
d'office quand l'une attend une réponse ou est affichée ; `ownerGroups` dans `workbench/workspaces.ts`),
pour que le travail des autres et des agents ne noie pas le sien. Les pastilles portent les initiales de leur auteur. Menu « ⋮ » d'une session : ouvrir, fichiers, nouveau terminal, arrêter, renommer,
archiver, supprimer. **Recherche** (⌘K ou Ctrl+K, `search`) sur les projets, sessions (nom et
conversation), tâches, pages et éléments du coffre ; **raccourcis** listés par « ? »
(`lib/shortcuts.ts`). Le panneau de droite a deux onglets : **Tâche** (la tâche liée à la session,
modifiable) et **Git** (état, branche comparée à sa base avec diff par fichier, commits, PR).
Les listes ne se rafraîchissent plus quand l'onglet du navigateur est caché (`usePollingQuery`).

Fluidité (30/10/2026) : le fil d'une session (`lib/sessionEvents.ts`) ne change d'état qu'à l'arrivée d'un
événement ou d'un brouillon différent, et garde son curseur quand l'onglet du workbench est caché (pas de
rechargement de l'historique au retour) ; le transcript mémoïse ses nœuds (`useMemo`) et `Markdown` est
mémoïsé : pendant qu'un agent écrit, seul le bloc « en direct » est re-rendu. Les pages lourdes ou rares
(éditeurs CodeMirror, terminal xterm, workflows, réglages, coffre…) sont chargées à la demande (`lazy` dans
`App.tsx`) : le bundle principal passe de 2,4 Mo à 1,1 Mo. Côté backend, les résolveurs de champ appelés une
fois par objet (propriétaire, work session, projet, tâche, demandes en attente) passent par des chargeurs
groupés par requête (`graphql/loaders.ts`, `loadersOf(ctx)`) : la sidebar coûte quelques requêtes SQL par
relevé au lieu de plusieurs centaines ; une opération GraphQL de plus de 500 ms est journalisée en `warn`
(`operationTimingPlugin`, toutes en `debug`). nginx compresse bundles et réponses GraphQL et sert en HTTP/2
(voir DEPLOY.md).

**Tableau de bord** (page d'accueil, `frontend/src/pages/DashboardPage.tsx`) : ce qui attend
l'utilisateur sur l'ensemble de ses projets. Quatre tuiles (demandes en attente, agents au travail
et en attente d'instructions, tâches ouvertes avec les retards, consommation du mois avec le
plafond), puis la liste « À traiter » (demandes, sessions en erreur ou interrompues depuis 24 h ;
une session qui attend simplement des instructions n'y figure pas, elle ne demande rien), les agents au travail, les tâches à surveiller (urgentes, hautes, en retard
ou à échéance proche), la consommation (par jour sur 30 jours, sessions les plus coûteuses du
mois), l'activité récente et une ligne par projet (espace personnel compris). Tout vient de la query `dashboard`
(`backend/src/dashboard/service.ts`), agrégée en SQL et restreinte aux projets de l'utilisateur ;
la page se rafraîchit toutes les dix secondes. En tête, la **zone de chat** (`components/ChatComposer.tsx`) :
une question, le mode d'autorisation et le modèle, et un chat de l'espace personnel s'ouvre sur sa page
(voir « Espace personnel et chats »). Sur mobile, le tableau des projets devient une
liste de cartes. Sans projet, la page redevient le parcours d'accueil en trois étapes, sous la zone de chat.

**À traiter** (`/inbox`, `frontend/src/pages/InboxPage.tsx`, entrée de la sidebar) : la file unifiée de ce qui attend une action
humaine sur tous les projets — demandes en attente (réponse sur place via `RequestCard`), sessions en erreur ou
interrompues depuis 24 h (pas celles qui attendent simplement des instructions) (bouton « Reprendre »), pull requests ouvertes (la puce ouvre la fenêtre de
revue et de fusion). Tri par urgence puis ancienneté, filtres par projet et par nature (`lib/inbox.ts`, pur et testé), rendu
mobile en cartes. Backend : `backend/src/inbox/service.ts`, queries `inbox` (éléments, sondée toutes les 5 s par la page) et
`inboxCounts` (une requête SQL, sondée par la sidebar pour le badge). Les tâches « à livrer » n'y sont pas encore (voir la tâche
« Tâches terminées dont la branche n'est pas fusionnée »).

Sur les pages d'un projet ou d'une session (projet, session, terminal, fichiers, tâches, contexte),
un **panneau git** à droite (`frontend/src/workbench/GitPanel.tsx`) montre la branche courante et son
avance/retard, les fichiers indexés et modifiés (clic : diff coloré ; boutons indexer, désindexer,
abandonner), une zone de commit, les branches (bascule, création) et l'historique (clic : diff du
commit), avec fetch, pull et push. Backend : `backend/src/git/service.ts` (queries `gitStatus`,
`gitDiff`, `gitCommitDiff`, `gitBranches`, `gitLog` ; mutations `gitStage`, `gitUnstage`,
`gitDiscard`, `gitCommit`, `gitFetch`, `gitPull`, `gitPush`, `gitCheckout`, `gitMergeBase`, `gitAbortOperation`).

**Conflits git** : `gitStatus.operation` signale une fusion, un rebase, un cherry-pick ou un revert interrompu
(marqueurs `MERGE_HEAD`, `rebase-merge`… lus par `git rev-parse --git-path`, donc aussi dans un worktree), et
`GitFileChange.conflicted` les fichiers non fusionnés. Le panneau affiche alors un bandeau (« Fusion arrêtée sur N
conflit(s) », ou « à terminer » quand tout est résolu) et une section « En conflit » (✓ : marquer résolu, `git add`),
avec **Abandonner** (`gitAbortOperation`, `git <op> --abort`) et **Résoudre avec un agent** (`resolveGitConflicts`,
`backend/src/git/conflicts.ts`) : la session active du dossier reçoit la consigne, sinon une session Claude « Conflits
git · <branche> » est lancée dans le même dossier ; consigne : résoudre en gardant les deux côtés, typecheck et tests,
terminer l'opération (`git commit --no-edit`, `… --continue`), **ne pas pousser** — la personne garde la main sur le
push. Pas proposé dans le dossier principal du projet (aucune session n'y tourne). La section « Branche vs base » a un
bouton **Fusionner la base** (`gitMergeBase` : fetch puis `git merge --no-edit <base>` ; un conflit laisse la fusion
en cours au lieu d'échouer) ; le pull reste en avance rapide seulement.

**Pull requests GitHub** (section du panneau git, `backend/src/git/pullRequests.ts`), pour un projet
dont le dépôt est sur GitHub (sur GitLab : merge requests, voir « GitLab » plus bas ; hébergé : Forgejo), avec le compte GitHub de la personne qui agit (Paramètres → GitHub ;
compte choisi d'après le propriétaire du dépôt, sinon le compte par défaut) : la PR de la branche courante, ou
« Créer une pull request » (titre et description pré-remplis avec la tâche liée à la branche et les
commits, base = branche du projet sinon celle du dépôt ; la branche est poussée au besoin), puis les
autres PR ouvertes avec l'état des checks, des conflits et des revues (API GraphQL de GitHub, une
requête, cache de 20 s). La fenêtre d'une PR la fusionne (squash, commit de fusion, rebase) et
propose le nettoyage : branche distante, dossier de travail et branche locale (sessions encore ouvertes
arrêtées au choix, archivées, historique conservé, terminaux fermés), tâches liées passées à « terminée » ; le
dossier principal est ensuite mis à jour (fetch, pull s'il est sur la base). API : queries
`githubPullRequests`, `githubPullRequest`, `githubPullRequestDraft` ; mutations `createPullRequest`,
`mergePullRequest`.

**Pull requests suivies** (`backend/src/pullRequests/`, table `pull_requests`) : l'objet qui matérialise une PR
dans Skipper, rattaché au projet et le plus souvent à une **tâche**, pour suivre ce qui est en préparation, à
fusionner, fusionné ou annulé sans dépendre de GitHub à chaque affichage. Il porte le dépôt GitHub
(`repo`, « owner/name » : celui du projet le plus souvent, mais une PR peut viser **un autre dépôt**), le numéro,
l'URL, le titre, les branches, le **statut** (en préparation, ouverte, fusionnée, fermée), le brouillon, un
instantané GitHub (checks, revue, conflits) rafraîchi à la synchronisation, et une **note** libre. L'**étape** en
découle : *en préparation*, *brouillon*, *à fusionner*, *fusionnée*, *annulée* (pas d'étape « déployée » : le
déploiement n'était qu'une déclaration à la main, rarement tenue à jour, colonnes retirées par la migration 045). La PR
existe **avant GitHub** :
dès qu'une work session (branche) porte des modifications (commits en avance sur la base, ou fichiers non commités)
sans PR ouverte dans le dépôt du projet, la synchronisation crée une PR *en préparation* (sans numéro, rattachée à la
work session et à la tâche de la branche, titre dérivé, travail local `localCommits` / `localChanges` ;
`backend/src/pullRequests/local.ts`), la met à jour, et la retire quand la branche n'a plus rien à proposer ou que la
work session disparaît ; « Créer la pull request » (fenêtre du panneau git) l'ouvre sur GitHub, et le **même objet**
reçoit alors son numéro (identifiant, note et tâche conservés). Après une fusion, seuls les commits postérieurs à la
fusion comptent (un squash laisse les anciens commits « en avance »). Il naît aussi par une session d'agent (outils
`tasks.pr_open`, qui pousse la branche courante et ouvre la PR sur GitHub avec le compte de la personne qui pilote la
session, soumis à son autorisation, avec un paramètre `path` pour ouvrir la PR sur le dépôt d'un autre clone présent
dans un sous-dossier du dossier de travail ; `tasks.pr_register`, qui déclare une PR ouverte par un autre moyen, par
l'URL de n'importe quel dépôt GitHub ou par son numéro dans le dépôt du projet ; `tasks.pr_update` tient à jour
statut, note et tâche, mais une PR en préparation ne change pas de statut ainsi ; `tasks.pr_merge` fusionne une PR
ouverte quand une personne le demande : l'outil pose lui-même une demande d'autorisation, jamais mémorisable et posée
même en mode « refuser sans demander », et la fusion est faite avec le compte de la personne qui l'accepte (`answered_by`
de la demande, remis à l'outil par `requestService` sous la clé `answeredById` ; au moins membre du projet), à son nom,
branche distante supprimée et tâches de la branche terminées, dossier de travail gardé (`pullRequests/mergeApproval.ts`) ;
`tasks.pr_list` liste par
étape ; `tasks.get` montre les PR d'une tâche ; les PR d'un autre dépôt sont désignées « owner/name#n »), par
l'interface (création ou fusion depuis le panneau git, bouton « Suivre une PR » de la page des pull requests ou de
la fiche d'une tâche), ou par la **synchronisation** (`trackedPullRequestService.sync`, à l'affichage de la page d'un
projet, au plus toutes les 20 s, liste GitHub relue sans cache, forçable par « Rafraîchir ») qui recopie l'état GitHub des PR suivies (celles d'un
autre dépôt sont lues une à une dans leur dépôt, avec le compte GitHub qui le sert), notifie une fusion ou une
fermeture faite ailleurs (`pull_request.merged`, `pull_request.closed`), adopte les PR ouvertes du dépôt sur la
branche d'une tâche ou d'une work session, puis examine le travail local des branches. Un agent qui ouvre ou déclare
une PR déclenche `pull_request.opened`. Interfaces : onglet **Pull requests** d'un projet
(`/projects/:id/pull-requests`, groupes par étape, filtres « À traiter » (en préparation comprises) / par étape /
texte, menu d'actions : détail et fusion ou création, statut, note, détacher, ne plus suivre), carte
**Code** de la fiche d'une tâche, colonne PR de la grille et cartes du kanban (PR suivies d'abord, PR GitHub en
direct sinon), section « Pull requests à traiter » du tableau de bord (ouvertes : à fusionner, brouillons ; compteur
des PR en préparation). La fenêtre de détail et de fusion d'une PR d'un autre dépôt ne propose que la suppression de la
branche distante (ni dossier de travail ni tâche à nettoyer).
API : query `pullRequests(projectId, taskId, status, stage, limit)`, `pullRequest(id)`, `Task.pullRequests`,
`Dashboard.pullRequests` et compteurs `openPullRequests` / `pendingPullRequests` ;
mutations `registerPullRequest`, `updatePullRequest`, `deletePullRequest`, `syncPullRequests` ;
`githubPullRequest` et `mergePullRequest` acceptent `repo` (« owner/name ») pour une PR d'un autre dépôt.

**Livraisons** (`backend/src/deliveries/`, table `deliveries`, migration `20261103T1224_deliveries`) : le bouton
**« Livrer »** (actions d'une session qui a un dossier de travail, carte Code de la fiche d'une tâche ; membres)
remplace les « push sur main » tapés à la main. Il refuse tout de suite un dossier avec des fichiers non commités, une
opération git en cours ou un agent au travail, puis, en arrière-plan : fusion de la branche de base dans la branche,
push (sous le nom de la branche, même si elle suivait `origin/main`), PR reprise ou ouverte, **attente des checks**
(relus toutes les 15 s ; rouge = échec sans fusion ; aucun check au bout de 2 min = fusion signalée), fusion avec le
compte de la personne qui a cliqué (branche distante supprimée, tâches de la branche terminées). Chaque étape s'écrit
dans la livraison et dans le transcript de la session (événement `system`) ; un conflit (à la fusion de la base, ou
base qui bouge pendant l'attente) est confié à l'agent de la session (`requestGitConflictResolution` avec
`delivery: true` : il résout, vérifie et pousse, puis la personne relance). Une livraison au plus par dossier (index
unique partiel). Case « Puis mettre en production » (administrateurs, si un déploiement est configuré).
**Déploiement** par projet (table `deploy_configs`, onglet **Livraisons** `/projects/:id/deliveries`) : une commande
lancée par le backend sur un serveur SSH du coffre (`{sha}` et `{branch}` remplacés par le commit vérifié), à la
demande d'un administrateur (son clic vaut accord), **seulement quand la CI de la branche déployée est verte** (en
cours : attente ; rouge : refus), **jamais deux à la fois** (index unique partiel sur le déploiement en cours), et les
demandes faites pendant un déploiement **se regroupent** en un seul déploiement en attente (un seul redémarrage par lot).
Pour Skipper, la commande est `deploy/cellule/deploy.sh --ref {sha}` en bleu/vert : l'instance qui mène le déploiement
reçoit SIGUSR2 et attend la fin de la livraison avant de s'arrêter (drainage), et une livraison d'une instance
disparue passe en échec (tâche des orphelins). L'onglet montre aussi la CI de la branche et l'**historique** (qui,
quel commit, durée, résultat, étapes et sortie). Les agents lisent l'état de la CI avec l'outil `tasks.ci_status`
(branche ou commit, même lecture des checks que les PR, `git/ci.ts`). API : queries `deliveries`, `delivery`,
`deployConfig`, `ciStatus` ; mutations `deliver`, `requestDeploy`, `cancelDelivery`, `setDeployConfig`.

**Contrôles des tâches** (`backend/src/deliveries/attestedChecks.ts`, table `attested_checks`) : quand le dépôt
déclare un contrôle (`.skipper/ci.json` **de la branche de base**, ex. `{ "command": "npm run ci", "timeout": 600 }`),
c'est Skipper qui l'exécute et l'atteste, dans un dossier propre extrait au commit exact et l'environnement du projet.
Chaque exécution est un objet suivi : rattaché à la tâche, à la PR et au dossier de travail, avec son déclencheur
(commit poussé d'une PR, politique de livraison, agent, personne, `pr_open`, mise en production), qui l'a demandé, sa
place dans la **file du projet** (un contrôle à la fois par projet, lancés par l'instance meneuse), sa durée, son code
de sortie et la fin de sa sortie ; l'historique est gardé (une relance ne remplace rien). **Chaque commit poussé d'une
PR ouverte d'une tâche est contrôlé** (balayage d'`origin/<branche>` chaque minute ; les commits dépassés en file sont
annulés). Les agents demandent le contrôle avec `tasks.check_run` et reçoivent le résultat par un message
« [Contrôle] » ; un contrôle rouge d'un commit poussé revient à la session d'agent de la branche (« [Contrôle
attesté] »). Interface : section **Contrôles** de la page d'une tâche (historique, sortie, Lancer/Relancer, Annuler
un contrôle en file) et pastille sur la carte de la tâche dans la sidebar. API : `Task.checks`, `Task.latestCheck`,
`Task.checkConfigured`, `TrackedPullRequest.attestedCheck` ; mutations `runTaskCheck`, `cancelTaskCheck` (journal
d'audit `task.check_run` / `task.check_cancel`).

**Depuis un agent** (serveur MCP `deliveries`, `backend/src/deliveries/mcp.ts`) : une session lit et modifie les
réglages de l'onglet Livraisons. Outils libres (lecture, droits de la personne qui pilote) : `deploy_config` (mise en
production) et `policy` (politique de livraison, compte de fusion). Outils soumis à l'autorisation de la personne :
`set_deploy_config` et `set_policy` (seuls les champs donnés changent ; `rules` remplace la liste ; `remove: true`
retire le réglage). **Réservés aux sessions dont la personne à l'origine** (celle qui a pris la main, sinon celle qui
a demandé le travail à l'agent, sinon la propriétaire ; `sessionRequester` des demandes d'accord) **est
administratrice du projet** : un agent administrateur lancé sans personne, ou à la demande d'un simple membre, ne
peut rien modifier. Les écritures se font au nom de cette personne (contrôle de l'élément SSH du coffre pour elle ;
elle devient le compte de fusion de la politique, ce qui réarme aussi la mise en production automatique et le délai
d'opposition suspendus) et sont inscrites au journal d'audit (`delivery.config`, `delivery.policy`, acteur = la
session, `via: 'session'`). Pas de serveur `deliveries` dans l'espace personnel ni dans les chats.

**Revue de code par un agent** (`backend/src/reviews/`) : « Faire relire par un agent » (section « Branche vs base »
du panneau git, menu « ⋮ » d'une PR suivie ouverte ou en préparation) lance une session Claude **en lecture seule**
dans le dossier de travail de la branche (un nouveau dossier sur la branche d'une PR qui n'en a pas), à côté de la
session qui y travaille (la règle « une session active par dossier » ne compte pas les relectures). Sa consigne : le
diff complet par rapport à la base (commits, travail non validé, fichiers non suivis ; joint en fichier au-delà de
60 000 caractères), la tâche liée et une grille (bugs et régressions, sécurité, simplifications, tests), avec un format
de rapport (verdict puis constats par gravité, `fichier:ligne`). Lecture seule garantie par le provider
(`config.review` de la session) : outils intégrés réduits à Read, Grep et Glob, contexte en lecture, mode `dontAsk`
(tout autre outil refusé sans demande), ni coffre, ni tâches, ni navigateur, ni réglages ou hooks du dépôt. À la fin du
premier tour, le rapport est publié une fois : message dans le fil de la tâche, commentaire GitHub sur la PR ouverte
(compte de la personne qui a demandé la relecture), bloc « Relecture » de l'onglet Session du panneau de droite ; puis
la session est terminée (un message la relance pour discuter du rapport). API : mutation
`requestCodeReview(projectId, worksessionId | pullRequestId)`, champ `Session.review`.

La page de session a un onglet **Modifications** (`frontend/src/components/SessionChanges.tsx`) : les
fichiers modifiés dans son dossier de travail depuis le début de la session, avec le nombre de lignes
et le diff coloré de chacun, un bouton pour l'ouvrir dans l'éditeur et un pour l'abandonner (retour à
l'état de départ, index et arbre de travail, sans toucher aux commits). La référence est le commit HEAD
enregistré au premier démarrage (`sessions.base_commit`), donc les commits faits par l'agent sont inclus ;
sans ce commit (session plus ancienne, commit disparu), la comparaison se fait avec HEAD ; dans un
dossier sans git, la liste vient des dates de modification, sans diff. La liste se recharge après
chaque résultat d'un outil Edit, Write ou Bash de la session. Backend : `backend/src/sessions/changes.ts`
et `gitService.changesSince` / `diffSince` / `restoreFromBase` (queries `sessionChanges`,
`sessionFileDiff` ; mutation `discardSessionFile`).

Thème sombre inspiré de Claude Code (`frontend/src/theme.css`). Par défaut (détails techniques masqués),
une session **se lit comme une conversation**, à la manière d'un canal : chaque instruction et chaque tour de
l'agent sont un message avec avatar, nom et heure, en police de texte (`ChatRow`, prop `participants` de
`Transcript`). **Chaque instruction est signée** : l'événement `instruction` porte son `author`
(`backend/src/sessions/instructionAuthor.ts` : une personne, une session d'agent ou Skipper lui-même — reprise
après redémarrage, planification, fil d'une tâche, nettoyage), passé par `sessionService.sendMessage(…, { author })`
et `start(…, { author })` jusqu'au provider, à travers la file d'attente et les appels entre instances. La consigne
de départ revient à la session qui l'a lancée, sinon à la personne qui l'a demandée, sinon à sa propriétaire
(`promptAuthor`). Le modèle le voit aussi : une ligne `[Message de Nom <e-mail>]` (ou `[Message de la session
d'agent « Nom » (@session:<id>)]`) précède l'instruction qu'il reçoit, sans figurer dans le texte journalisé (rien
pour Skipper ni devant une commande `/…`) ; l'export Markdown et le résumé de conversation la reprennent. Les
instructions d'avant le 03/11/2026, sans auteur, sont attribuées à la personne qui pilote la session. Répond
l'agent de projet qui joue la session, sinon « Claude ». Tout le tour de l'agent tient dans son message (étapes repliées en une ligne discrète,
messages, questions) et un tour réussi ne laisse pas de ligne « Terminé ». Avec « Afficher les détails
techniques », la page de session (`frontend/src/components/Transcript.tsx`) reproduit l'affichage du terminal : instructions préfixées par `>`,
réponses `⏺`, appels d'outils `⏺ Outil(arguments)` (`Bash(commande)`, `Update(fichier)`,
`Search(pattern: "x")`, `serveur - outil (MCP)(...)`) suivis de leur résultat `⎿` repliable : résumé
pour les lectures et recherches, diff numéroté pour les modifications, début de la sortie pour les
commandes. Les chemins sont relatifs au dossier de travail ; les messages internes des sous-agents
sont résumés sur l'appel qui les lance ; les autorisations accordées ne laissent pas de trace (un
refus apparaît comme l'erreur de l'outil). Pour rester lisible, les étapes d'un tour sont **repliées
en une ligne** (`⏺ 12 étapes · Read ×4 · Bash ×5`, dépliée au clic) : seuls le dernier message de
l'agent et ses questions restent en vue ; pendant un tour, la ligne nomme l'étape en cours. Une
commande sortie en code non nul avec une sortie est un avertissement (code en jaune), pas une erreur.
Côté serveur, `sessions/providers/claudeNoise.ts` n'enregistre pas les messages du SDK sans intérêt
pour l'historique (progression des outils, compteurs). « Afficher les détails techniques » montre
chaque étape et ajoute les lignes de service : démarrage, demandes d'autorisation, audit des
connexions, erreurs brutes. Les événements
sont chargés par pages puis au fil de l'eau (`frontend/src/lib/sessionEvents.ts`, curseur `after`) :
seuls les nouveaux sont demandés à chaque relevé. La réponse en cours d'écriture s'affiche avant d'être
complète : le provider Claude reçoit les événements de streaming du SDK (`includePartialMessages`), en
reconstitue le texte en mémoire (`sessions/live.ts`, jamais journalisé) et l'expose en `Session.liveDraft`,
relevé avec les événements toutes les 400 ms tant que l'agent écrit (1,5 s sinon) ; le transcript le montre
en bas avec un curseur, puis le message journalisé le remplace. Prompts d'autorisation et questions à
options numérotées (chiffres, flèches et Entrée au clavier), zone de saisie `>` en bas avec Entrée
pour envoyer, échap pour interrompre, flèche haut et flèche bas pour reprendre une instruction déjà
envoyée. La barre d'état propose deux listes déroulantes pour changer le modèle et les autorisations
de la session, y compris pendant qu'elle tourne.

Aucune alerte native du navigateur (`window.alert`, `confirm`, `prompt`) : les confirmations, saisies
courtes et messages d'erreur passent par les modales de `frontend/src/components/Dialogs.tsx`
(`useDialogs()` → `confirm`, `prompt`, `alert`, `showError`, toutes asynchrones, fournies par
`DialogProvider` dans `App.tsx`). Une confirmation peut porter une case à cocher (« Supprimer aussi la
branche locale »).

## Mobile

Sous 768 px (`workbench.css`, `terminal.css`) : la sidebar devient un tiroir ouvert par le bouton
menu de la barre du haut et refermé à chaque navigation ; les onglets défilent sans barre de
défilement (ombres de débordement, onglet actif ramené en vue, menu listant tous les onglets) ; les
en-têtes de page passent à la ligne ; la page de session a un bouton d'envoi ; sur écran tactile les
actions au survol de l'explorateur sont toujours visibles et les cibles sont agrandies.

### Dictée vocale

Un bouton **micro** dicte au lieu de taper : saisie d'une session, chat du tableau de bord, consigne de la modale de
lancement, description d'une tâche, et commentaires de l'outil d'annotation des aperçus. Le texte s'écrit au fil de la
parole après ce qui était déjà saisi ; un nouveau clic (ou un silence prolongé) arrête. C'est la reconnaissance de la
parole du navigateur (Web Speech API, `frontend/src/lib/dictation.ts`, `components/DictationButton.tsx`) : Chrome,
Edge et Safari (iPhone compris), dans la langue du navigateur ; rien ne passe par le serveur de Skipper (Chrome confie le
son à son propre service) et le bouton n'apparaît pas là où elle manque (Firefox). Le cadre de l'onglet « Aperçu »
autorise le micro (`allow="microphone"`).

## Application installable (PWA)

Skipper s'installe sur l'écran d'accueil d'un téléphone (Android : fenêtre d'installation ou
bouton « Installer l'application » en bas de la sidebar ; iPhone : Safari, Partager, « Sur l'écran
d'accueil ») et comme application de bureau (Chrome, Edge). `vite-plugin-pwa` (`vite.config.ts`)
génère le manifeste (`manifest.webmanifest`, icônes `frontend/public/icon-*.png` et
`apple-touch-icon.png`, produites depuis la rose des vents) et un service worker qui met en cache la
coquille de l'application et se met à jour seul ; l'API GraphQL, les WebSockets des terminaux et
l'authentification ne passent jamais par le cache. `frontend/src/lib/pwa.ts` enregistre le service
worker et garde l'événement d'installation d'Android pour le bouton. En mode plein écran, les zones
sûres d'iOS sont respectées (`env(safe-area-inset-*)`). Sur écran tactile, aucun champ ne reçoit le
focus automatiquement (`frontend/src/lib/device.ts`) : le clavier virtuel ne s'ouvre qu'au toucher.

## Identité visuelle

Le pictogramme est une rose des vents à huit pointes, héritière de l'astérisque ✻ de Claude Code,
pointe nord en couleur d'accent (`#d97757`). Composant React `frontend/src/components/Logo.tsx` ;
fichiers SVG dans `frontend/public/` : `favicon.svg` (pastille sombre), `logo-mark.svg` (fond
sombre), `logo-mark-dark.svg` (fond clair), `logo-mark-mono.svg` (masque CSS, utilisé devant les
titres `h1`). Mot-symbole : « Skipper » en Fraunces 600 pour les supports hors interface.

## Tâches et branches

« Confier à un agent » lance la session dans le **dossier de la tâche** : créé à sa première
session — dossier `task-<slug du titre>`, et branche `task/<slug>` à partir du checkout principal pour un
projet git (`backend/src/tasks/launch.ts`, suffixe numérique si le nom existe déjà) —, puis repris
par toutes ses sessions suivantes (colonne `worksessions.task_id`, restauré s'il était archivé) ; la
session précédente de la tâche, si elle est encore active, est arrêtée et archivée (une seule session par
dossier), ce que la modale annonce. Quand la tâche a déjà une session dans ce dossier (la plus récente en
charge, sinon la dernière passée par la tâche : `Task.resumableSession`), le bouton devient « Reprendre » et
la modale propose par défaut de **reprendre sa conversation** : un message modifiable envoyé à cette session
comme depuis sa page (mutation `resumeTaskSession` : session restaurée si elle était archivée, autres
sessions actives du dossier archivées, tâche repassée en cours), sans nouvelle session ni nouveau nom ; un
lien permet de lancer plutôt une nouvelle session avec la consigne complète. Une fois la session lancée, on reste sur la page d'où on l'a confiée
(liste, kanban, tâche) : la session apparaît sur la tâche et dans la sidebar. La tâche affiche sa branche (colonne `tasks.branch`, conservée après
suppression du dossier) et sa pull request GitHub avec ses checks et revues ; un clic ouvre la fenêtre de
fusion. Cycle complet sans quitter Skipper : tâche → session sur sa branche → PR (panneau git) → fusion →
nettoyage du dossier et de la branche.

Une tâche porte aussi un **responsable** et un **rapporteur** (membre du projet, ou nom et/ou e-mail libres ;
une nouvelle tâche est rapportée par et assignée à sa créatrice ou son créateur), une **étiquette d'état**
(court libellé de l'avancement dans le statut, « en revue », « bloquée »…, affiché dans la pastille du statut
et tenu à jour par la session en charge), des **étiquettes** libres (filtre de la liste, `?tag=` de l'API),
des **champs personnalisés** (clé → valeur), des **fichiers joints** (captures collées ou fichiers déposés
dans la description ou un commentaire ; `WORKSPACES_ROOT/.task-attachments/`, route
`/api/task-attachments/<tâche>/<id>` ; la session à qui l'on confie la tâche les reçoit avec sa consigne,
`tasks.get` montre les images) et un **fil de discussion** (voir ci-dessous).
Les **consignes des sessions de tâches** du projet (fiche du projet) sont ajoutées après le texte de la tâche
dans l'instruction de toute session qui la réalise. Une tâche se **déplace** dans un autre projet (sa session
et sa branche restent dans l'ancien).
Chaque tâche a sa page (`/tasks/:id`). La liste des tâches (`/tasks`, `/projects/:id/tasks`) est par défaut une
**grille** (`components/TaskGrid.tsx`, logique pure dans `lib/taskTable.ts`) : une tâche par ligne, toujours sur une
seule ligne, colonnes que l'on réordonne (glisser l'en-tête), redimensionne (poignée, double clic pour la largeur par
défaut), trie et choisit (bouton « Colonnes », avec flèches pour l'ordre), filtres par colonne sous les en-têtes
(texte sans accents ni casse, listes pour statut, priorité, échéance, origine, projet) ; la disposition est mémorisée
dans `localStorage` (`skipper.tasks.table.v1`). Le kanban reste disponible (filtres de la barre d'outils : priorité,
responsable, rapporteur, étiquette), ainsi que « mes tâches ouvertes » et « voir les annulées » dans les deux vues.

**Coût d'une tâche.** `Task.costUsd` et `Task.sessionCosts` (`backend/src/tasks/cost.ts`, chargeur `taskCost`) lisent `usage_ledger`,
la même source que le tableau de bord. Règle de répartition : chaque tour facturé d'une session est partagé **à parts
égales** entre les tâches auxquelles la session était reliée à la date du tour (`task_sessions.linked_at` ; la fin
d'une prise en charge n'étant pas datée, une session libérée reste reliée) ; un tour antérieur à toute liaison n'est
attribué à aucune tâche, donc le total des tâches ne dépasse jamais celui des sessions. Les champs passent par la
conversion d'unité (`billing/display.ts`) : crédits dans une cellule facturée, jamais d'USD. Affichage : total et part
de chaque session sur la page de la tâche, colonne « Coût » (masquée par défaut, triable) de la grille.

**Sessions en charge.** Une tâche peut avoir **plusieurs sessions en charge** à la fois, et une session mener
**plusieurs tâches** (`task_sessions.in_charge_since`, null pour un simple passage ; `tasks.session_id` reste la
plus récente des sessions en charge). Prend la charge : « Confier à un agent » (la nouvelle session remplace les
précédentes, archivées avec le dossier), `tasks.claim`, une tâche **créée par un agent directement en cours ou
terminée** (son propre travail : rattachée d'office, paramètre `assign_to_me` pour en décider), ou une tâche libre
qu'un agent passe en cours ou terminée (prise implicite) ; `tasks.release` rend une tâche. Chaque session en charge
reçoit les changements faits par d'autres (`[Mise à jour de la tâche]`) et les nouveaux commentaires
(`[Commentaire sur la tâche]`, qui relancent une session terminée) ; l'historique des passages est conservé
(`task_sessions`). La page d'une session montre toutes ses tâches en charge, et son panneau de droite a **un onglet
« Tâche » par tâche** (le début du titre sert de libellé quand il y en a plusieurs). API : `Task.session`,
`Task.sessionsInCharge`, `Session.task`, `Session.tasks`, `UpdateTaskInput.sessionId` (prend la charge, null : plus
personne) et `releaseSessionIds`. « Confier à un agent »
montre la consigne envoyée à l'agent et permet de la modifier avant le lancement. Une **API REST**
(`/api/v1/tasks`, clés `skp_…` créées sur la fiche du projet, haché en base) permet à un outil externe de
lister et créer des tâches. Chaque clé a des **portées** (`tasks:read`, `tasks:write`, `inbound:task`, `inbound:triage`) ;
le **point d'entrée entrant** `POST /api/v1/inbound` crée une tâche et/ou convoque un agent du projet (triage, le
Product Manager par défaut) avec le payload reçu, de façon idempotente (`Idempotency-Key` ou `externalId`), avec une
signature HMAC facultative et un débit limité par clé (instruction de contexte dev/points-d-entree-entrants).

**Dépendances entre tâches (« bloquée par »).** Table `task_dependencies (task_id, depends_on_task_id)` (migration
`20261102T2057_task_dependencies`) : une tâche dépend d'autres tâches **du même projet** ; tant que l'une d'elles n'est pas
**terminée** (une dépendance annulée bloque encore : on la retire), elle est bloquée et ne peut pas être confiée à un
agent (`assertUnblocked` dans `startTaskSession`, `resumeTaskSession` et `tasks.claim` ; pas de prise implicite par
`tasks.update`). Les **cycles sont refusés** à l'écriture (`dependencyCycle` de `tasks/dependencyGraph.ts`, message qui
nomme le chemin) ; déplacer une tâche dans un autre projet retire ses dépendances. Option **« Lancer automatiquement
quand débloquée »** (`tasks.auto_start_when_unblocked`, au nom de `auto_start_by_id`, la personne qui l'a armée ou le
propriétaire de la session d'agent) : quand la dernière dépendance passe à terminée, l'écouteur de `tasks/autoStart.ts`
consomme l'option (une seule session même si deux dépendances se terminent en même temps) et appelle
`startTaskSession` avec la configuration par défaut du projet (celle de l'agent si l'option a été armée par un agent
de projet), puis notifie `task.unblocked` (ou `task.autostart_failed`, famille « Tâches »). L'option n'est armée que si
une dépendance reste à terminer. Exposé : GraphQL `Task.dependsOn`, `blockedBy`, `blocked`, `dependents`,
`autoStartWhenUnblocked`, `autoStartBy` et `dependsOnIds` / `autoStartWhenUnblocked` des entrées ; MCP `tasks`
(`depends_on` et `auto_start` de `create` / `update`, détail dans `get` et `list`) ; REST `dependsOn` / `blockedBy`.
Le prompt système des agents indique, pour chaque tâche ouverte, ce qui la bloque. Interface : badge « bloquée » (cadenas,
éclair si lancement automatique) sur les cartes, la grille et la fiche ; champ « Bloquée par » et interrupteur dans le
formulaire ; listes « Bloquée par » / « Bloque » dans la fiche et le panneau de droite ; bouton « Confier » désactivé.

**Agent arrêté.** Une tâche **en cours** dont des sessions ont la charge, mais dont **aucune ne tourne plus** (terminée,
arrêtée, en erreur ou interrompue) et **sans pull request ouverte** (la suite serait alors la fusion), est « agent
arrêté » : `Task.stalledSince` (fin de la plus récente de ces sessions), calculé en SQL par `STALLED_SINCE_SQL`
(`tasks/repository.ts`, filtre `TaskFilter.stalled`). Elle apparaît dans « À traiter » (page `/inbox`, compteur
`InboxCounts.stalledTasks` de la sidebar, tableau de bord global et de projet : `staleTasks`) dès le sondage suivant,
avec « Reprendre » (modale de la tâche : message à sa session, qui repart avec son historique, ou nouvelle session dans
le même dossier) et « Remettre à faire » ; badge rouge « agent arrêté » sur la grille, le kanban et la fiche. Quand le
processus d'une session se termine (`sessionService.onEnded`, branché par `tasks/stalled.ts`) en laissant une telle
tâche, les membres du projet reçoivent `task.stalled` (famille « Tâches », lien vers la session) ; les fins
silencieuses (inactivité, archivage, remise à zéro, prise en main) et les interruptions par redémarrage (reprises
d'office) ne notifient pas, mais la tâche est signalée quand même. Le prompt système rappelle aux agents de passer
leurs tâches à `done`, de les rendre ou d'expliquer dans le fil ce qui reste avant de finir.

### Le fil d'une tâche : une conversation

La fiche d'une tâche (`pages/TaskPage.tsx`) se lit comme un canal de discussion : la description **ouvre le fil**, puis
viennent les **messages** (la conversation de la tâche, sur les tables des canaux : voir plus bas), de personnes ou de sessions d'agent, dans l'ordre ; à droite, ce qui
décrit la tâche (personnes, dates, étiquettes, champs) et son code. Le composant `components/TaskThread.tsx` (aussi dans
l'onglet « Tâche » du panneau de droite et dans la modale d'édition, en mode compact) offre, comme un fil Slack :

- des **réponses en fil** sous un message racine (`parent_id`, un seul niveau : une réponse à une réponse rejoint la
  racine ; le fil se replie au-delà de trois réponses) ;
- des **réactions** emoji sur un message ou sur la tâche elle-même (table `task_reactions`, une par acteur, emoji et
  message ; puces « emoji n » en relief quand on en est, sélecteur rapide et emoji libre ; mutation `toggleTaskReaction`) ;
- des **mentions** : taper « @ » propose les membres du projet et les sessions d'agent non archivées
  (`Task.mentionables`). Dans le texte, une personne se mentionne par son nom ou son e-mail (`@Alice Martin`,
  `@alice@example.com`), une session par `@session:<id>` (identifiant complet ou ses 8 premiers caractères) ou par son
  nom ; la résolution (`tasks/mentions.ts`, sans casse ni accents, alias le plus long) se fait à l'écriture et les
  mentions sont stockées avec le message (`mentions` jsonb), rendues en pastilles (lien vers la session). Une
  personne mentionnée reçoit une notification `task.mentioned`, l'auteur d'un message auquel on répond une
  `task.replied` (lien `/tasks/<id>#comment-<id>`, qui amène au message et le met en relief) ; une **session
  mentionnée** reçoit le message, est relancée si elle était terminée, et est **reliée à la tâche**.

**Les sessions d'un projet contribuent au fil** avec les outils `tasks.comment` (paramètre `reply_to`), `tasks.react`
(sur un message ou sur la tâche) et `tasks.people` (qui l'on peut mentionner) ; `tasks.get` montre le fil avec les
identifiants des messages, les réponses indentées et les réactions. **Toute session reliée à une tâche** (en charge,
créatrice, passée par la tâche ou mentionnée dans son fil : `task_sessions`) reçoit ses changements
(`[Mise à jour de la tâche]`), ses messages (`[Commentaire sur la tâche]`) et, pour l'autrice d'un message, les
réactions qu'il reçoit (`[Réaction sur la tâche]`) ; un message relance la session en charge et les sessions
mentionnées, les autres sessions reliées ne le reçoivent que si elles tournent (`tasks/sessionFeed.ts`, `feedsFor`).
Seul ce qui s'adresse à la session lui ouvre un tour (une instruction, résumée en une ligne dans le transcript) :
un message du fil d'une tâche dont elle est en charge ou qui la mentionne, une modification faite par une personne
d'une tâche dont elle est en charge. Le reste (modification par une autre session d'agent, tâche seulement reliée,
réaction) est une **note discrète** (`sessionService.notify`) : le provider Claude la remet avec le résultat du
prochain lot d'outils (hook `PostToolBatch`, `additionalContext`) ou avec la prochaine instruction, sans tour ni
réponse de l'agent ; le transcript en garde un événement `task_note`, replié avec les étapes de l'agent.
Le prompt système d'une session cite la tâche dont elle a la charge et celles auxquelles elle est reliée. La liste des
tâches ouvertes qu'il embarque (relue à chaque tour) est plafonnée à 15 (`tasks/promptList.ts`) : celles de la session,
puis les tâches en cours, puis les plus prioritaires ; un décompte par priorité renvoie vers `tasks.list` pour le reste.

## Conversations d'équipe (canaux)

Chaque projet a des **canaux de conversation** (onglet « Conversations », route `/projects/:id/conversations/:slug?`) :
`#général` est créé d'office, les membres en créent d'autres (nom, sujet ; un administrateur archive, le général ne
s'archive pas). Un canal se lit comme le fil d'une tâche : des **messages** en Markdown, des **réponses en fil** (un
niveau), des **réactions**, des **mentions**. Même vocabulaire et même moteur de rendu (`components/Thread.tsx`,
partagé avec `TaskThread`) et mêmes tables (`conversations`, `messages`, `message_reactions`, `message_attachments`,
`conversation_sessions`, `conversation_reads` ; module `backend/src/conversations`). L'espace personnel n'a pas de
canaux (ses chats en tiennent lieu).

**Le fil d'une tâche est une conversation** de genre « task » (`conversations.kind`, `conversations.task_id`, slug
`task-<id>`), créée à son premier message ou à sa première réaction (fonction SQL `task_conversation_id`). Ses
messages sont des `messages`, ses réactions des `message_reactions` (une réaction sur la tâche elle-même a un
`message_id` nul) et les fichiers de ses messages des `message_attachments`, rangés sur le disque sous la tâche
(`.task-attachments/<tâche>/`). `Task.comments` et les outils `tasks.comment` / `react` sont des façades
(`taskRepository`) : les effets propres aux tâches (notifications `task.*`, sessions reliées à la tâche, convocation
des agents) restent ceux de `taskService`. Les canaux ne montrent pas ces conversations et refusent d'y écrire. Dans
l'onglet Conversations, la section **« Fils de tâches »** liste les fils que je suis (j'y ai écrit, réagi ou été
mentionné, ou je suis responsable ou rapporteur de la tâche ; `Project.followedTaskThreads`) et ouvre le fil au centre
(`/projects/:id/conversations/task-<tâche>`), le même que sur la page de la tâche. Les anciennes tables
`task_comments` / `task_reactions` (et les lignes de `task_attachments` qui ont un `comment_id`) ne sont plus lues ;
des triggers y recopient les écritures de l'ancienne version pendant une mise à jour bleu/vert, en attendant leur
retrait.

- **Partout dans l'application**, le bouton « Messages » de la barre du haut (à côté de la cloche, raccourci
  `Alt+M`) montre le total des messages non lus de mes projets (requête `unreadMessagesByProject`) et ouvre un
  panneau latéral non modal (`workbench/MessagesPanel.tsx`) : projet affiché par défaut (sinon celui qui a le plus de
  non-lus), canaux en pastilles avec leurs non-lus, le canal choisi et sa zone de saisie, et un lien vers la page.
- **Mentionner une personne** (`@Nom`, `@e-mail`) la notifie (`conversation.mentioned`, famille « Mentions et
  réponses ») ; l'auteur d'un message auquel on répond reçoit `conversation.replied`. Le lien
  `/projects/<id>/conversations/<slug>#m-<id>` amène au message.
- **Mentionner un agent du projet** (`@Chris`) le **convoque** sur le fil (`agentService.summon` avec `thread`) : sa
  session reçoit le fil complet et répond dedans avec l'outil `conversations.post` ; le fil montre « Chris répond… »
  tant que sa session travaille, puis sa réponse avec son avatar et le lien vers la session. La session reste reliée au
  fil (`conversation_sessions`) : les messages suivants lui parviennent — comme instruction s'ils la mentionnent ou si
  l'agent suit les fils où il intervient (`threadFollowed`), en note discrète sinon (`conversations/feed.ts`, mêmes
  règles que le fil des tâches). Un message écrit par une session d'agent ne convoque jamais un autre agent.
- **Mentionner une session** (`@session:<id>`) lui transmet le message et la relie au fil.
- **Les sessions écrivent aussi d'elles-mêmes** : serveur MCP `conversations` (`list`, `read` d'un canal ou d'un fil,
  `post` avec `reply_to`, `react`), autorisé d'office, présent dans toute session d'un projet qui a des canaux (et dans
  les chats de l'espace personnel, avec le paramètre `project`). Le prompt système nomme les canaux et explique les
  textes `[Message dans un canal]`.
- **Fichiers joints** : comme dans le fil d'une tâche, un message accepte des fichiers (captures collées, fichiers
  déposés ou choisis ; le texte devient alors facultatif ; 10 fichiers, 10 Mo chacun), retirés ou ajoutés à
  l'édition. Métadonnées dans `message_attachments`, contenu sous `WORKSPACES_ROOT/.message-attachments/<canal>/<id>/`,
  téléchargement par `GET /api/message-attachments/<canal>/<id>` (cookie, accès lecteur au projet). Les agents les
  reçoivent : joints à l'instruction quand le message leur est adressé (ou les convoque), nommés dans une note
  discrète, et `conversations.read` montre les images en blocs image (les plus récentes, 10 et 12 Mo au plus).
- **Non-lus** par personne et par canal (`conversation_reads`, marqué lu à l'affichage) : pastille sur l'onglet
  Conversations et dans la liste des canaux. Le canal affiché est sondé toutes les 3 s (`ChannelThread`).
- **Lecture du fil** (`lib/threadGroups.ts`, pur et testé, partagé avec le fil des tâches) : séparateurs de jour
  (« Aujourd'hui », « Hier », la date), repère rouge **« Nouveaux messages »** devant le premier message des autres
  posté depuis la dernière lecture (`Conversation.lastReadAt`, figé à l'ouverture du canal), messages d'un même auteur
  à moins de cinq minutes **groupés** sans répéter l'en-tête (l'heure apparaît au survol). Le fil **suit** les nouveaux
  messages quand on est en bas ; sinon une pastille « n nouveaux messages » propose d'y descendre ; son propre message
  envoyé y mène toujours.
- **Saisie** : **Entrée envoie**, Maj+Entrée va à la ligne (sur écran tactile, Entrée va à la ligne et le bouton
  envoie ; ⌘/Ctrl+Entrée envoie partout) ; la zone grandit avec le texte.
- **Invités** : un membre de rôle `guest` écrit dans les canaux comme un membre (pas de création ni de réglage de
  canal), son nom porte la pastille « invité » (`Message.authorRole`) et « Qui est là » le range à part ; il ne voit ni
  les liens vers les sessions des agents ni les fils de tâches. Voir « Invités d'un projet ».
- Pas encore : messages directs, canaux privés, recherche, export dans
  l'archive du projet.

## Tableau de bord et réglages d'un projet

La page d'un projet (`/projects/:id`, `pages/ProjectDetailPage.tsx`) est son **tableau de bord** (query
`projectDashboard`, `dashboard/service.ts` : la vue d'ensemble de l'accueil restreinte au projet, plus l'équipe, les
tâches abandonnées, les planifications et les tâches des 13 dernières semaines) : tuiles de santé (demandes, agents,
tâches, consommation ou pull requests), le canal `#général` embarqué pour parler à l'équipe, « À traiter » (demandes,
sessions en erreur ou interrompues, tâches en cours sans agent dessus, tâches « à valider », PR à fusionner),
« L'équipe en ce moment » (chaque membre, ses sessions et les tâches qu'elles ont en charge), les tâches à
surveiller, le **flux des tâches** par étiquette d'état (vocabulaire des agents : à cadrer → prête → en dev → à
valider → à livrer), le **débit hebdomadaire** (créées / terminées, `lib/taskStats.ts`), les prochaines échéances et
planifications, l'activité récente (sessions terminées, PR fusionnées, tâches terminées).

**Lancer une release** (en-tête du tableau de bord, membres et administrateurs) : un clic convoque l'agent du projet
qui sait faire une release — celui dont la fiche porte l'action `release` (« Préparer une release » du modèle Product
Manager), sinon un agent Product Manager actif avec une consigne équivalente — et ouvre sa session. L'agent rédige les
notes de version, crée la tâche « Release du … » et demande dans son fil l'accord d'un administrateur avant toute mise
en production. Le bouton n'apparaît pas sans agent capable (en pause ou archivé, il ne compte pas) ; plusieurs agents
capables donnent un menu ; une tâche « Release… » encore en cours est signalée (lien « Release en cours ») et demande
une confirmation avant d'en lancer une autre.

Les réglages (dossier de
travail, instructions permanentes, membres, autorisations mémorisées, conteneur, disque, clés d'API, suppression)
sont dans l'onglet **Réglages** (`/projects/:id/settings`, `pages/ProjectSettingsPage.tsx`).

## Tableaux de bord configurables

L'accueil d'une personne et le tableau de bord d'un projet sont des **agencements de blocs** par région (tuiles, colonne
principale, colonne latérale, pleine largeur), composables depuis l'interface (bouton **Personnaliser**) et par les
agents (serveur MCP `board`). Conception : `docs/conception/board-configurable.md`. Module `backend/src/board/` :
`catalog.ts` (le **catalogue** des blocs natifs : clé, libellé, portées admises, régions, paramètres typés ; chaque clé
a son composant dans `frontend/src/board/registry.tsx`), `defaults.ts` (les agencements par défaut, identiques aux
pages d'avant : rien ne change tant que personne n'enregistre), `layout.ts` (validation d'un agencement et application
d'opérations `add` / `remove` / `move` / `set`, pur et testé), `scope.ts` (portées : `home` propre à chaque personne,
`home:default` l'accueil par défaut de toute la cellule que les administrateurs règlent et dont hérite qui n'a rien réglé,
`project:<id>` partagé par l'équipe, `project:<id>:tasks` la vue pilotage des tâches, `agent:<id>` l'onglet Activité de la
fiche d'un agent ; `project:<id>:page:<slug>` réservée),
`repository.ts` et `service.ts` (tables `board_layouts` et `board_layout_versions`, migration
`20261112T1941_board_layouts` : chaque enregistrement crée une version, la réinitialisation garde l'historique ;
lecture avec le rôle lecteur, écriture avec le rôle membre ; un bloc qu'une version plus récente du catalogue ne
connaît plus est ignoré à la lecture). Un bloc natif est masqué quand il n'a rien à montrer à la personne (tuile de
consommation sans crédits, canal d'un espace personnel) ; le mode édition le signale au lieu de le cacher.

Les blocs de la vue pilotage (`board/widgets/pilot.tsx` : tuiles d'indicateurs, graphiques, répartitions et listes,
calculs de `lib/taskStats.ts`) et de la fiche d'un agent (`widgets/agent.tsx`) sont rendus par `TaskDashboard` et
l'onglet Activité d'`AgentPage` depuis leur agencement, colonnes 6/6 pour le pilotage ; sans projet (pilotage de tous les
projets), l'agencement par défaut, non modifiable.

Interface (`frontend/src/board/`) : `useBoard(scope)` (agencement relu toutes les 30 s, brouillon pendant l'édition,
bandeau « mis à jour par … » quand un agent ou un autre membre l'a changé), `BoardView` (rendu des régions ; en
édition : barre par bloc — titre, région, monter / descendre, réglages, retirer —, zone « Ajouter » par région, barre
Historique / Réinitialiser / Annuler / Enregistrer), `BoardEditor` (catalogue avec un volet « Demander à un agent »
qui ouvre une session à la consigne pré-remplie, formulaire des paramètres généré depuis le catalogue, historique
avec restauration). API : `boardLayout(scope)`, `boardLayoutHistory(scope)` ; `updateBoardLayout(scope, layout,
note)`, `resetBoardLayout(scope)`, `restoreBoardLayout(scope, version)` (auditées `board.*`).

Agents (`board/mcp.ts`, outils `board.get` et `board.history` libres ; `update`, `reset` et `restore` soumis à
l'autorisation de la personne, mémorisable) : `get` renvoie l'agencement et le catalogue de la portée (`project` =
le projet de la session, `home` = l'accueil du propriétaire de la session), `update` applique des opérations ou un
agencement complet et décrit ce qui a changé ; `board.query` exécute une requête GraphQL de lecture avec les droits de la
personne qui pilote et `board.schema` décrit les champs disponibles (mise au point d'une source `graphql`).

**Blocs artefacts** : un artefact (page, données, diapositives) s'épingle dans un agencement (`{ kind: "artifact",
artifact: <id>, region, title?, params?, height?, pollSeconds? }` ; volet « Artefacts » du catalogue, « Épingler dans un
tableau de bord » du menu d'un artefact, mutation `pinArtifactToBoard`). Il est servi dans un cadre en bac à sable par
la route de lecture en mode **`embed=1`** (`sharedPages/viewRoute.ts`, `injectEmbed` de `inject.ts`) : variables du
thème `--cc-*` (`board/embedTheme.ts`), `Skipper.context` (personne, projet, portée, région, paramètres du bloc, thème),
`Skipper.onContext`, et trois actions vers l'hôte exécutées par l'interface (`Skipper.navigate`, `Skipper.openSession`,
`Skipper.summon`), plus `sharedPages/widget-client.js` qui mesure la hauteur (le bloc suit son contenu). Le cadre est
rechargé quand les données de l'artefact changent. Un artefact se place dans toute région, **tuiles comprises** : il y
prend l'habit d'une tuile native (libellé = titre du bloc, lien « Ouvrir », hauteur bornée à 160 px) et la page, prévenue
par `Skipper.context.region` et `html[data-region="tiles"]`, ne montre qu'un indicateur (une grande valeur, une ligne de
détail) ; c'est ainsi qu'on met en tuile un chiffre qu'aucun bloc natif ne donne (chiffre d'affaires, inscriptions…). Épingler ne donne aucun droit : chaque personne voit le bloc si elle
voit l'artefact ; pour l'équipe, l'artefact s'ouvre **aux membres du projet** (`SharedPage.projectAccess`, « Partager »
› Accès général) et le serveur avertit sinon (`BoardLayout.warnings`). **Pages personnalisées et onglets** (`board/projectPages.ts`, table `project_pages` et colonne `projects.tabs`, migration
`20261112T2050`) : une page personnalisée est un onglet de plus dans l'en-tête du projet (`/projects/<id>/p/<slug>`,
`pages/ProjectCustomPage.tsx`) dont le contenu est l'agencement de la portée `project:<id>:page:<slug>`, vide au départ,
avec les mêmes blocs que le tableau de bord et les artefacts épinglables (une page « Reporting client » peut n'être qu'un
artefact en pleine largeur). Réglages › **Onglets et pages** (`board/ProjectTabsCard.tsx`) : masquer les onglets natifs
inutiles (jamais le tableau de bord ni les réglages), les ordonner, créer, renommer et supprimer des pages ; l'en-tête
(`ProjectHeader`, `lib/projectTabs.ts`) lit ce réglage par une requête légère en cache. API : `Project.pages`,
`Project.tabs`, `createProjectPage`, `updateProjectPage`, `deleteProjectPage` (membres), `updateProjectTabs`
(administrateurs) ; outils `board.pages_list`, `page_create`, `page_update`, `page_delete`, `tabs`. L'export d'un projet
emporte onglets, pages et agencements partagés (sans les blocs artefacts, propres au serveur d'origine).

**La boucle avec les agents** : le volet « Demander à un agent » du catalogue confie la demande au Product Manager du
projet s'il en a un (`summonAgent`, session ouverte), sinon à une session neuve pré-remplie ; le modèle Product Manager
est responsable du tableau de bord et de ses pages (section d'instructions, action « Revoir le tableau de bord du
projet »). Le bandeau « Tableau de bord mis à jour par … » ouvre l'historique, qui montre à chaque version les blocs
ajoutés, retirés ou réglés, et permet de restaurer.

## Lancer des sessions

**Depuis l'interface.** « Nouvelle session » (sidebar, pages Projets, Sessions, projet, accueil) ouvre la
modale `frontend/src/components/SessionLauncher.tsx` (fournie à toute l'application par
`SessionLauncherProvider` dans le layout), qui pose une seule question : « que voulez-vous faire ? ». La
session reçoit son propre dossier de travail ; pour un projet git, la branche nommée d'après la consigne
est affichée sous la zone de texte, modifiable avec son point de départ. Type d'agent, modèle et
autorisations sont des options repliées. Sans consigne, la session est créée sans démarrer. Côté API,
`CreateSessionInput.newWorksession { name, branch, label, baseRef }` (ou `worksessionId`, pour une work
session existante et libre) est **obligatoire** : la work session est créée puis la session dans la même
mutation (la work session est retirée si la session ne peut pas être créée) ; sans nom, branche ni
libellé, elle est nommée d'après la consigne (`backend/src/worksessions/names.ts`, miroir côté front dans
`frontend/src/lib/worksessions.ts`). `createTerminal` exige aussi un `worksessionId` : l'interface ouvre
les terminaux depuis le menu d'une session, dans son dossier.

**Fichiers joints.** La consigne (modale de lancement) comme toute instruction envoyée ensuite (zone de
saisie de la session) peut être accompagnée de fichiers : bouton trombone, collage d'une image depuis le
presse-papiers (capture d'écran) ou dépôt dans la zone de texte. Limites : 10 fichiers, 10 Mo par fichier,
12 Mo par instruction, envoyés en base64 dans la mutation GraphQL (`AttachmentInput`). Le backend
(`backend/src/sessions/attachments.ts`) les enregistre dans `WORKSPACES_ROOT/<slug>.attachments/<session>/<id>/<nom>`
(dossier monté au même chemin dans le conteneur du runner docker) et complète l'instruction avec la liste
des fichiers et leur chemin, lisibles par l'agent avec `Read` ; les images (png, jpeg, gif, webp jusqu'à
5 Mo) et les PDF (jusqu'à 10 Mo) sont en plus transmis au modèle comme blocs `image` / `document`. Les
métadonnées sont conservées (`Session.promptAttachments` pour la consigne, payload `attachments` de
l'événement `instruction` ensuite) et le transcript les affiche (vignettes, liens) via la route
`GET /api/attachments/<session>/<id>` (cookie de session, accès au projet requis). Supprimer la session
supprime ses fichiers. Une instruction sans texte mais avec des fichiers reçoit le texte « Voir les
fichiers joints. ».

**Depuis un agent.** Chaque session Claude reçoit deux serveurs MCP supplémentaires, décrits dans son
prompt système :

- `worksessions` : `list` (dossiers de travail avec libellé, branche, commit et sessions en cours),
  `create(name?, branch?, label?, base_ref?)`, `delete(name, delete_branch?)`. Lister et créer sont toujours
  autorisés ; supprimer passe par la demande d'autorisation habituelle.
- `sessions` : `list`, `get(id)` (état et dernière réponse de l'agent), `create(prompt, name?,
  worksession? | new_branch?, base_ref?, permission_mode?, model?)` (même provider et même configuration
  que la session appelante par défaut ; sans `worksession` ni `new_branch`, une nouvelle work session nommée
  d'après la consigne ; `worksession` doit être libre : une work session n'héberge qu'une session active,
  jamais celle de l'appelant), `wait(id, timeout_seconds?)` (attend la fin du tour, 120 s par
  défaut, 600 s au plus, à rappeler si l'agent travaille encore), `send(id, text)`, `end(id)`. Un agent
  ne peut envoyer une instruction ou terminer que les sessions qu'il a lancées. `create` et `send`
  consomment du budget : ils passent par la demande d'autorisation (mode « me demander »), ou sont
  pré-autorisables avec `mcp__sessions` dans les outils autorisés de la session ; les autres outils
  sont libres.

Garde-fous (`backend/src/sessions/service.ts`) : une session lancée par un agent reste dans le projet de
l'agent, l'imbrication est limitée à deux niveaux (humain → agent → agent → stop), et au plus trois
sessions lancées par une même session tournent en même temps. Une session lancée par un agent déclenche
une notification `session.created`. Dans l'interface ces sessions sont des **sous-agents**, identifiables d'un
coup d'œil : dans la sidebar (et la sous-barre d'un dossier), une session parente porte un compteur
« robot N » et ses sous-agents sont repliés derrière une ligne « N sous-agents » (dépliée d'office quand on
est sur l'un d'eux ou qu'un sous-agent attend une réponse) ; dépliés, ils apparaissent indentés, reliés par
└ et marqués d'un robot ; un sous-agent dont la parente est dans un autre dossier reste au premier niveau avec
son robot. La page d'un sous-agent s'ouvre par un bandeau « Sous-agent · lancée par l'agent de la session
« … » » avec l'état de la parente et un bouton vers elle ; celle de la parente liste ses sous-agents avec leur
état, un lien et de quoi les terminer (`Session.parentSession`, `Session.childSessions`). Dans le transcript,
les identifiants de session cités par les outils `sessions` (dont celui renvoyé par `create`) sont des liens.
Rien ne change pour les sessions lancées par un humain.

## Espace personnel et chats

Chaque personne a un **espace personnel** (`backend/src/personal/`) : un projet ordinaire en base
(`projects.personal_owner_id`, un par personne, index unique), sans dépôt git, nommé « Espace
personnel », dossier `WORKSPACES_ROOT/moi-<partie locale de l'e-mail>`, créé à la première demande
(query `personalSpace`, route `/me` qui redirige vers `/projects/:id`). La personne en est l'unique
membre (administratrice) ; il ne se partage pas (`inviteProjectMember`, `updateProjectMemberRole`,
`removeProjectMember` et `deleteProject` le refusent), un super administrateur n'y a **pas** accès
(`roleFor` ne lui accorde pas le rôle administrateur sur l'espace personnel d'un autre), et il
n'apparaît pas dans la liste des projets (`projects(includePersonal: true)` pour l'obtenir, ce que fait
la modale de lancement) mais en tête de la sidebar (« Mon espace ») et dans le tableau de bord. Ses
pages sont celles d'un projet (`ProjectHeader` en mode personnel : Aperçu, Chats, Tâches, Contexte,
Coffre, Historique ; ni membres, ni clés d'API, ni suppression), avec son conteneur, les dossiers de ses
sessions (simples dossiers), sa bibliothèque de contexte et ses tâches. Les tâches et sessions de l'espace
figurent dans les listes globales (Tâches, Sessions) comme celles d'un projet.

**Portée d'une session personnelle** (`personal/scope.ts`). Toute session (ou chat) de l'espace
personnel reçoit une `ProjectScope` : les projets dont la personne est membre, résolus par nom,
dossier ou identifiant, avec ses droits (lecture dès le rôle lecteur, écriture à partir du rôle
membre). Les serveurs MCP `sessions`, `tasks` et `worksessions` acceptent alors un paramètre
`project` sur leurs outils de liste et de création (`withProjectParam` : le schéma des sessions
ordinaires ne change pas), et leurs outils par identifiant (`get`, `wait`, `update`, `claim`,
`comment`…) atteignent les objets de tous les projets de la portée ; un serveur `projects` (`list`,
`get`, lecture seule, toujours autorisé) décrit les projets et leur activité. Le prompt système
décrit la portée et liste les projets (`personalService.promptSummary`). Garde-fou côté service :
`sessionService.create` n'accepte une session lancée par un agent dans un autre projet que si la session
parente appartient à un espace personnel et que son propriétaire a le rôle membre sur le projet visé ;
la session créée appartient à cette personne et travaille avec ses comptes, dans une nouvelle work
session du projet par défaut.

**Chats.** Un chat est une session de l'espace personnel avec `sessions.kind = 'chat'` (migration
`040_personal_spaces.sql`) : même transcript, mêmes demandes d'autorisation, même coût relevé, mais
sans dossier de travail (`worksessionId` null, dossier = celui de l'espace) et **sans conteneur** :
le provider Claude lance le CLI du serveur (`CLAUDE_BIN`, sinon celui du SDK, comme la vérification des
identifiants) avec `tools: []` (aucun outil intégré : ni fichiers, ni commandes, ni web), `settingSources: []`
(aucun réglage lu sur le disque), un dossier de configuration propre à l'espace
(`CLAUDE_CONFIG_DIR = WORKSPACES_ROOT/.runners/<slug>/chat-home`, où ses conversations sont reprises) et
les serveurs MCP `context`, `tasks`, `sessions`, `worksessions`, `projects`, `vault`, `google` et `agents` (quand un
de ses projets a des agents)
(pas de `pages` ni de navigateur). Les chats sont exclus des listes de sessions (`SessionFilter.kind`,
« session » par défaut ; « all » pour une liste par identifiants ou par session parente), de la sidebar,
du tableau de bord et de la recherche ; ils se listent par `chats(limit)` (page `/chats`) et s'ouvrent
par `createChat(text, attachments, config)` (zone de chat du tableau de bord et de la page des chats :
mode d'autorisation « demander » ou « tout autoriser », modèle, fichiers joints, suggestions de départ).
Le chat est présenté comme le moyen de **créer et lancer des tâches** : la zone demande « Que voulez-vous
faire ? », les suggestions de départ (`SUGGESTIONS` de `ChatComposer.tsx`) créent, découpent, lancent ou
suivent des tâches, et le prompt système du chat (`sessions/identity.ts`) lui dit de traduire la demande
en tâches du projet concerné puis, si on le lui demande, de lancer une session sur la tâche.
La page d'un chat est celle d'une session (`/chats/:id`, `SessionDetailPage` en mode chat : pas de
panneau git, d'onglet Modifications ni de planification). Dans la sidebar, sous « Mon espace », une ligne
**Chats** ouvre la liste (et se replie) et montre les derniers chats avec leur état, un menu pour les arrêter
ou les supprimer, et un lien vers les autres (requête `Sidebar`, champ `chats`). Un chat relancé reste un chat ; l'arrêt des
sessions inactives le termine comme une session, un message le reprend.

## Agents de projet

Un **agent** est un membre du projet qui n'est pas une personne : un **Product Manager** qui cadre les demandes et
anime les tâches, un **Developer** qui réalise les tâches qu'on lui confie et ouvre les pull requests, ou un agent
personnalisé. Chaque agent a un **nom** (c'est son alias de mention), un avatar, des **instructions**, des réglages
par défaut pour ses sessions, des **déclencheurs**, des **actions** nommées, et **ses propres comptes** : réglages
Claude, OpenCode, GitHub, GitLab, coffre personnel, consommation.

**Modèle** (`backend/src/agents/`, migration `054_agents.sql`). Un agent est un **utilisateur** (`users.kind =
'agent'`) : il est membre de son projet (rôle membre) comme une personne, et tout ce qui est indexé par l'identifiant
d'une personne vaut pour lui sans code particulier — ses sessions (`sessions.owner_id`), ses identifiants Claude
(`user_settings`), ses comptes GitHub / GitLab, son coffre personnel (`owner_user_id`, portée des agents inchangée),
sa consommation (`usage_ledger` par session), ses mentions (`@Nom`), la responsabilité d'une tâche. Il ne se connecte
jamais (e-mail technique `agent-<id>@agents.skipper`, jamais invitable ni rapproché d'un compte Google), ne reçoit pas
de notification (un agent mentionné est convoqué à la place), et n'apparaît pas dans les listes où l'on choisit une
personne (administration des utilisateurs, partages du coffre). Son profil est dans `agent_profiles` (`kind`
`product_manager` / `developer` / `custom`, `avatar`, `description`, `instructions`, `task_folder`, `defaults`,
`context_folder`, `triggers`, `actions`, `enabled`, `archived_at`) ; ses **gestionnaires** dans `agent_managers`
(un `owner`, des `manager` ; les administrateurs du projet gèrent toujours). Une session jouée par un agent porte en
plus `sessions.requested_by_id` : la personne qui l'a demandée (le client qui parle à l'agent, la personne qui lui
confie la tâche), à qui l'agent répond d'abord ; « Mes sessions » inclut celles qu'on a demandées. Le provider Claude
ouvre le prompt système d'une telle session par l'identité et les instructions de l'agent (`agents/prompt.ts`),
applique ses réglages par défaut (`defaults`, sous ceux demandés explicitement), signe ses messages de fil de son nom,
et décrit à toute session du projet les agents qui existent et comment les convoquer.

**Bibliothèque de contexte propre à chaque agent** (migration `055_agent_libraries.sql`). Les tables du contexte
(`context_folders`, `context_instructions`, `context_changes`) portent un `agent_id` : null pour la bibliothèque du
projet, l'identifiant de l'agent pour la sienne (mêmes chemins, mêmes versions, mêmes outils ; `contextService` prend
un `agentId` sur ses entrées par bibliothèque, `tree`, `resolve`, `createFolder`, `createInstruction`,
`writeInstructionAtPath`, `search`, `changes`, `promptSummary`). Les sessions d'un agent reçoivent sa bibliothèque
(skills `memoire:<chemin>`, cible par défaut de leurs outils `context`) et, si `inherit_context` (réglage « Hérite
aussi de la bibliothèque du projet », vrai par défaut), celle du projet (skills `context:`). **Toute session du
projet** (personne ou agent) lit et modifie n'importe quelle bibliothèque par le paramètre `library` des outils
`context` (« projet », ou le nom ou l'identifiant d'un agent ; outil `libraries` pour la liste). Dans
l'application, la page Contexte d'un projet a un sélecteur de bibliothèque (Projet, puis un onglet par agent ;
`?library=<id>`) et les entrées GraphQL prennent `agentId` (`Project.contextFolders`, `contextInstructions`,
`contextChanges`, `searchContext`, `createContextFolder`, `CreateContextInstructionInput`).

**Comptes prêtés (délégation).** Plutôt que de régler des comptes propres à l'agent, la personne qui le configure peut
lui **prêter son propre compte** Claude (`claude_delegate_id` : identifiants, modèle par défaut, budgets de cette
personne), son compte **GitHub** (`github_delegate_id`) et/ou son compte **GitLab** (`gitlab_delegate_id`), chacun
séparément ; GitHub et GitLab se prêtent **en lecture seule** par défaut (`github_delegate_read_only`,
`gitlab_delegate_read_only`), avec ou sans le droit d'ouvrir des **pull requests / merge requests**
(`github_delegate_pull_requests`, `gitlab_delegate_pull_requests`, faux par défaut). Un dépôt hébergé par Skipper (forge) sert toujours avec le compte de l'agent lui-même.
On ne prête que son propre compte (mutation `setAgentDelegation(id, account: CLAUDE | GITHUB | GITLAB, delegate,
readOnly, pullRequests)`, carte « Comptes prêtés » de l'onglet Comptes) ; un gestionnaire peut retirer une délégation.
`agentService.accounts(agent)` / `accountsForOwner(ownerId)` donnent les comptes effectifs (`OwnerAccounts` :
`claudeUserId`, `githubUserId` / `githubReadOnly` / `githubPullRequests`, `gitlabUserId` / `gitlabReadOnly` /
`gitlabPullRequests`, `forgeUserId`) : le provider
Claude lit les réglages Claude du délégant (`claudeSettings.forSession`), passe les comptes à `agentGitEnv` (jeton
GitHub de l'un, GitLab de l'autre) qui, si le compte de l'hébergeur de l'origine est prêté en lecture seule, pose une
adresse de push inexistante sur `origin` (`remote.origin.pushurl`) ; `tasks.pr_open` choisit le compte de
l'hébergeur du dépôt (`gitAccountFor`) et refuse alors d'ouvrir une PR, sauf si le prêt permet les pull requests :
Skipper pousse alors lui-même la branche de travail (jamais la base) avec le compte prêté et ouvre la PR, tandis qu'un
`git push` lancé par l'agent reste bloqué ; le prompt de l'agent lui dit ce qu'il peut faire. La
consommation reste imputée à l'agent (propriétaire des sessions) ; le plafond mensuel vérifié est celui du délégant.

**Prendre la main sur la session d'un agent** (migration `20261102T2230_session_taken_over_by.sql`). La personne qui
a demandé la session, un gestionnaire de l'agent ou un administrateur du projet (rôle membre au moins) peut cliquer
« Prendre la main » (actions de la session ; mutation `takeOverSession`, `handBackSession` pour rendre) : la session
continue — même conversation, même dossier, toujours au nom de l'agent, coût imputé à l'agent — mais avec **les
comptes et les droits de cette personne** (`sessions.taken_over_by_id`) : ses identifiants Claude, ses comptes GitHub
et GitLab en écriture (push, `tasks.pr_open`), son coffre et ses comptes Google. `agentService.accountsForSession`
remplace `accountsForOwner` partout où l'on choisit les comptes d'une session (providers Claude et OpenCode,
`tasks.pr_open`). Les comptes d'un processus étant fixés à son lancement, une session en cours finit son tour puis se
termine sans bruit (`sessionService.setTakenOver`) ; l'instruction suivante la relance avec les nouveaux comptes. Le
prompt de l'agent dit qui a la main, lève ses règles de rôle et les phrases « lecture seule ».

**Règles de rôle** (`roleRulesPrompt`, `agents/prompt.ts`). Les instructions d'un agent sont copiées du modèle à sa
création et ne suivent pas les évolutions des modèles ; Skipper ajoute donc au prompt des règles par rôle, quelles que
soient ses instructions : un **Product Manager** ne modifie pas le code, ne commite, ne pousse ni n'ouvre de PR
(`tasks.pr_open` le lui refuse) ; un changement de code nécessaire, y compris un bug qui bloque une release, devient une
tâche « prête » confiée aussitôt à l'agent développeur, la tâche bloquée en dépendant. Un **Developer** ne met rien en
production et ne fusionne pas de sa propre initiative : quand une personne le lui demande, il passe par `tasks.pr_merge`,
que cette personne accepte et qui fusionne avec son compte. Ces règles sont levées quand une personne a pris la main.

**Type de session et modèles.** Le profil (carte « Sessions ») règle le **type de session par défaut**
(`defaults.provider` : Claude Code ou OpenCode ; `agentService.providerOf`), le **modèle par défaut**
(`defaults.model`) et les **modèles autorisés** (`agent_profiles.allowed_models`, vide : tous ; le modèle par défaut
doit en faire partie, `agentService.validModels`). Une session de l'agent ne peut utiliser qu'un modèle autorisé :
`sessionConfig` refuse un modèle demandé hors liste et applique sinon le modèle de l'agent (ou le premier autorisé),
`sessionService.updateConfig` refuse de passer à un autre, et `sessionService.start` ramène une session dont le modèle
n'est plus autorisé (fiche modifiée depuis, session planifiée) au modèle par défaut (`constrainModel`). Les lanceurs
(« Nouvelle session » en tant qu'agent, « Confier à un agent ») préremplissent type, modèle et autorisations de
l'agent et ne proposent que ses modèles autorisés (`lib/agentSessions.ts`).

**Convoquer un agent** (`agentService.summon`) : avec une tâche, sa session non archivée reliée à la tâche reçoit le
message (relancée si elle était terminée) ; sinon une session s'ouvre pour lui sur la tâche — dans le **dossier de la
tâche** (branche `task/…`, comme « Confier à un agent », la session précédente du dossier archivée) pour un agent
`task_folder`, dans un **dossier à part** reliée à la tâche (sans en prendre la branche) sinon. Sans tâche, une
nouvelle session dans son propre dossier, nommée d'après le message. Quatre façons de convoquer :

- **mention** `@Nom` dans le fil d'une tâche (`agents/triggers.ts`) : sans session reliée, l'agent est convoqué avec le
  message ; avec une session reliée, celle-ci reçoit le message comme une instruction (relancée au besoin) ;
- **« Parler à … »** : zone de chat du tableau de bord (sélecteur « Mon assistant » ou un agent de ses projets),
  bouton de l'onglet Agents et de la fiche (mutation `summonAgent`) ;
- **« Confier à un agent »** avec un agent choisi (le Developer du projet par défaut ; `startTaskSession(agentId)`),
  « Nouvelle session » en tant qu'un agent (`CreateSessionInput.agentId`), session planifiée d'un agent
  (`CreateScheduledSessionInput.agentId`), nœud de workflow dont le propriétaire est l'agent (nom, e-mail ou
  identifiant) ;
- depuis une session (serveur MCP `agents` : `list` libre, `summon` soumis à autorisation ; `mcp__agents` pour le
  pré-autoriser). Un agent convoqué par une session n'en est pas le sous-agent : c'est un collègue, qui répond dans le
  fil de la tâche ;
- depuis un **chat** ou une session de l'espace personnel : le prompt système liste les agents de **tous les projets**
  de la personne avec leur rôle et leur projet (`scopedAgentsPromptSummary`), et le serveur `agents` reçoit la portée
  (`list` sur tous les projets ou `project`, `summon` qui cherche l'agent par nom ou « @Nom » dans tous les projets,
  rôle membre exigé, nom ambigu refusé sans `project`). Interpeller un agent dans le chat (« @Chris : … ») le convoque
  au nom de la personne (`requestedById`) ; le chat attend sa réponse avec `sessions.wait` et la rapporte.

**Déclencheurs** (`triggers`, écouteurs du service des tâches et des PR suivies, garde anti-boucle : rien de ce qu'une
session d'agent fait ne déclenche les agents) : `taskCreated` (tâche créée par une personne ou l'API, filtrable par
étiquette : le PM intervient pour la cadrer), `threadFollowed` (une réponse humaine dans un fil où l'agent est
intervenu revient à sa session comme instruction, via `tasks/sessionFeed.ts` ; si ses sessions sur la tâche ont été
archivées — les agents rangent les leurs une fois le travail rendu —, il est convoqué à nouveau, message « [Fil suivi] »), `prMerged` (PR d'une tâche
fusionnée), `taskReady` (tâche passée par une personne à l'étiquette d'état `taskReadyTag`, « prête » : le Developer
démarre). **Actions** : instructions nommées jouées à la demande (menu « Actions ») ou à heures fixes (`cron` : une
session planifiée dédiée dont l'agent est propriétaire, créée et tenue à jour par `syncActionSchedules`). Les modèles
PM et Developer (`agents/templates.ts`) préremplissent instructions, déclencheurs et actions (« Faire le point »,
« Préparer une release », « Corriger les retours de la PR », « Mettre la branche à jour ») ; le vocabulaire des
étiquettes d'état (« à cadrer », « prête », « en dev », « à valider », « à livrer », « livrée ») vit dans les
instructions.

**Interface** : onglet **Agents** d'un projet (`pages/ProjectAgentsPage.tsx` : cartes, « Ajouter un agent » d'après un
modèle, « Parler à », actions) et **fiche** (`pages/AgentPage.tsx`, `/projects/:id/agents/:agentId`) : Profil
(formulaire des gestionnaires : identité, sessions, déclencheurs, instructions, actions, gestionnaires), **Comptes**
(les sections de Paramètres rendues sous un client GraphQL qui agit pour le compte de l'agent : `?actAs=<id>` sur
l'URL GraphQL, `AuthContext.actAs` réservé à ses gestionnaires, `settingsUser(ctx)` dans les résolveurs des réglages
et du coffre personnel), Activité (sessions, tâches, coût). Partout ailleurs, une pastille : avatar de l'agent dans
la sidebar et l'en-tête de session (« demandée par … »), messages du fil signés de son nom avec son avatar, membres
du projet marqués « agent », mentions avec un robot. API : `type Agent`, `Project.agents`, `User.kind` / `User.agent`,
`Session.agent` / `Session.requestedBy`, `TaskComment.agent`, `agent`, `agentTemplates`, `myAgents`, mutations
`createAgent`, `updateAgent`, `setAgentEnabled`, `deleteAgent` (retrait : profil archivé, appartenance retirée,
planifications des actions supprimées ; l'historique reste), `setAgentManagers`, `summonAgent`, `runAgentAction`.

## Tâches récurrentes (planifications de tâches)

Une **tâche récurrente** (planification de tâche, table `session_schedules`) crée à heures fixes une **nouvelle
tâche** et la confie aussitôt à une session, exactement comme « Confier à un agent » : la tâche s'appelle
« <nom> · jj/mm hh:mm », porte l'instruction en description, la **priorité** et les **étiquettes** de la tâche
récurrente (`task_priority`, `task_tags`, migration `20261130T0811_recurring_tasks`), et la session travaille dans
le dossier et la branche `task/<slug>` de cette tâche (`startTaskSession` de `tasks/launch.ts`). La session reçoit le
texte de la tâche, les consignes de tâches du projet, et une consigne de clore la tâche (done, ou « à valider »)
une fois le travail de l'exécution fait (`recurringTaskInstructions`, `schedules/task.ts`). Une tâche, une session
et une branche par exécution : les tâches d'exécution vivent comme les autres (sidebar, kanban, PR éventuelle).
`ScheduleRun.task` (colonne `session_schedule_runs.task_id`) donne la tâche d'une exécution, `Task.schedule` la
tâche récurrente d'une tâche. Avant le 30/11/2026, une exécution lançait une session seule, sans tâche.

**Où les retrouver** : page **Tâches récurrentes** (`frontend/src/pages/SchedulesPage.tsx`, routes inchangées
`/schedules` et `/projects/:id/schedules`). Une carte par tâche récurrente : nom, fréquence en clair (`describeCron`
de `lib/cron.ts` : « Du lundi au vendredi à 7 h 30 »), prochaine échéance, projet, propriétaire (ses comptes et son
budget servent aux exécutions), priorité et étiquettes des tâches, les dix dernières exécutions en pastilles
colorées, l'issue de la dernière avec sa **tâche** et sa session, et l'historique dépliable. Filtres Toutes /
Actives / En pause / **À surveiller** (dernière exécution bloquée, en erreur ou hors délai). Actions directes :
**Exécuter** (sans attendre l'échéance), **Pause / Reprendre**, Modifier.

**Créer** : « Nouvelle tâche récurrente » sur la page (ou dans le menu « ⋮ » d'un projet), ou bouton « Planifier »
sur la page d'une session existante. Rien n'est créé avant la première exécution. La modale
(`components/ScheduleModal.tsx`) demande le nom, la description des tâches, leur priorité et leurs étiquettes, la
fréquence simple (toutes les heures, tous les jours, du lundi au vendredi, toutes les semaines, tous les mois) ou une
expression cron à cinq champs (alias `@hourly`, `@daily`, `@weekly`, `@monthly`), le fuseau (celui du navigateur par
défaut), et montre les prochaines échéances (`scheduleNextRuns`). Elle règle aussi le propriétaire (soi ou un agent
du projet), le modèle, le **mode d'autorisation** des sessions d'exécution, le budget, l'archivage et les outils
pré-autorisés. Pour une tâche récurrente existante, elle montre les dix dernières exécutions et « Exécuter
maintenant ».

À chaque échéance, l'ordonnanceur (`backend/src/schedules/service.ts`, vérification toutes les trente secondes)
crée la tâche puis sa session et la démarre. Par défaut, la session est **terminée à la fin de chaque exécution**
pour ne pas garder un processus ouvert entre deux échéances.

**Historique et issue** : chaque exécution est une ligne de `session_schedule_runs` (migration `052`) : déclencheur
(échéance, ou à la main avec la personne), échéance visée, début, fin, durée, coût, message et **début de la
dernière réponse de l'agent** (« Voir la réponse »). Issues (`schedules/outcome.ts`, testé) :
- **Terminée** ;
- **Bloquée** : un appel d'outil a été refusé (`permission_denials` du résultat du tour : mode « Refuser
  sans demander », refus d'un humain), ou une demande d'autorisation est restée **dix minutes** sans réponse (la
  demande reste ouverte ; l'agent repart si quelqu'un y répond). L'agent a pu répondre poliment, l'exécution
  n'est quand même pas présentée comme réussie ;
- **En erreur**, **Délai dépassé** (toujours au travail après quatre heures) ;
- **Ignorée** : agent encore au travail, exécution précédente en cours, file d'attente, maintenance, plafond de
  budget ou identifiants manquants, session archivée ;
- **Manquée** : échéance passée pendant un arrêt du serveur ; au démarrage seule une échéance de moins de dix
  minutes est encore exécutée, les autres sont notées manquées et recalculées depuis maintenant.

La fin d'une exécution produit une notification `schedule.run`, `schedule.blocked` (avec l'outil refusé),
`schedule.failed` ou `schedule.skipped` (famille push « Planifications »), et les événements `schedule` jalonnent
le transcript avec le nom de la planification et l'issue. Le compte rendu texte `last_result` reste tenu à jour
pour compatibilité. Le coût est exprimé dans l'unité d'affichage (`ScheduleRun.costUsd` dans `COST_FIELDS`,
champ `cost` des événements `schedule` converti, `describeCost` dans les messages).

**Depuis un agent** (serveur MCP `schedules`, `backend/src/schedules/mcp.ts`, tâche edf79449) : une session
d'agent gère les planifications de son projet sans passer par l'interface. Outils libres (lecture) : `list`,
`get` (réglages, prochaines échéances, instruction), `runs` (historique : issue, coût, tâche, session), `preview`
(échéances d'une expression cron). Outils soumis à l'autorisation de la personne : `create` (nom, cron, instruction,
priorité et étiquettes des tâches, fuseau, modèle, mode d'autorisation, archivage, outils pré-autorisés, `run_now`), `update` (seuls les champs donnés
changent), `pause`, `resume`, `run_now`, `delete`. Mêmes droits que l'interface (lecteur pour lire, membre pour
écrire), évalués pour la personne qui pilote la session (celle qui a pris la main, sinon le propriétaire) ; la
planification créée appartient au propriétaire de la session (personne ou agent ; pour un agent, la personne qui
l'a convoqué en est le demandeur). Les écritures sont inscrites au journal d'audit (`schedule.*`, acteur = la
session). Pas de serveur `schedules` dans l'espace personnel.

**Plusieurs instances** : la réservation d'une échéance est atomique en base (`session_schedules.next_run_at` avancé
sous condition), donc une seule instance l'exécute. Le suivi d'une exécution vit dans le processus qui l'a lancée ;
si ce processus disparaît (déploiement, arrêt), la reprise (`scheduleService.reconcile`, à chaque passage de
l'ordonnanceur) clôt les exécutions « en cours » depuis plus de cinq minutes dont la session est au repos, avec ce
que dit le transcript ; la clôture est atomique (`finishRun ... WHERE status = 'running'`), une seule notification.
L'analyseur cron (`backend/src/schedules/cron.ts`, testé par `cron.test.ts`) n'a pas de dépendance et gère les
fuseaux IANA. Aux changements d'heure, il suit le cron classique :
- **heure répétée** (retour à l'heure d'hiver, 2 h → 3 h deux fois) : une planification à heure fixe (`30 2 * * *`)
  ne tourne qu'une fois, à la première occurrence ; une planification dont le champ des heures commence par `*`
  (`*/15 * * * *`, `0 * * * *`, `0 */2 * * *`) tourne aux échéances des deux occurrences ;
- **heure absente** (passage à l'heure d'été, 2 h → 3 h) : une planification à heure fixe est décalée à la première
  minute qui existe (`30 2 * * *` tourne à 3 h ce jour-là, une seule fois même si plusieurs échéances tombent dans
  le trou) ; une planification dont le champ des heures commence par `*` saute les minutes absentes.

Modèle : `SessionSchedule` (`session_schedules`, une ligne par session au plus : `name`, `cron`, `timezone`,
`prompt`, `enabled`, `endAfterRun`, `nextRunAt`, `lastRunAt`, `lastResult`), exposée par `Session.schedule`
(chargeur groupé) et par `Query.sessionSchedules(projectId)` (sessions non archivées, avec `session`, `project`,
`runs(limit)`) ; `ScheduleRun` ; mutations `setSessionSchedule`, `setSessionScheduleEnabled`,
`createScheduledSession`, `clearSessionSchedule` (efface aussi l'historique), `runSessionScheduleNow`.

## Réglages et nettoyage d'une session

Bouton « Réglages » sur la page d'une session (`frontend/src/components/SessionSettingsModal.tsx`) : renommer
la session et configurer un **nettoyage automatique** de son historique, indispensable pour une session
planifiée qui tourne tous les jours. Deux réglages indépendants (`Session.cleanup`, colonne `sessions.cleanup`) :

- **Purge du transcript** : les événements de plus de N jours sont supprimés (`retentionDays`). La consommation
  enregistrée (`usage_ledger`) n'est pas touchée. Appliquée avant chaque exécution planifiée et par un balayage
  toutes les heures (`cleanupService.sweep`, lancé par l'ordonnanceur).
- **Conversation de l'agent** : **repartir d'une conversation neuve à chaque exécution planifiée**
  (`contextAction: fresh`, réglage par défaut d'une nouvelle planification : le contexte reste stable d'un jour à
  l'autre), ou, quand le contexte du modèle dépasse `contextMaxTokens`, soit **compacter** (`compact` : la
  commande `/compact` est envoyée à la session, relancée au besoin, et l'on attend la fin du tour), soit
  **repartir d'une conversation neuve** (`reset` : `externalId` remis à null, le prochain lancement ne reprend
  plus la conversation ; le transcript affiché est conservé). Appliqué avant chaque exécution planifiée ; une
  session qui attend des instructions est d'abord terminée, une session au travail est laissée tranquille (le
  nettoyage est reporté).

**Limite de contexte d'une session manuelle** (opt-in, jamais imposée) : une session dont la conversation est en
`compact` ou `reset` avec un seuil est nettoyée **à la fin de chaque tour** (hors exécution planifiée) où le contexte
dépasse ce seuil (`cleanupService.afterTurn`, appelé quand l'activité repasse à « idle ») : compaction, ou remise à
zéro **en gardant un résumé** (la session, qui attend des instructions, est terminée sans notification ; la prochaine
instruction ouvre une conversation neuve avec le résumé). Sans limite, rien ne change : le bandeau propose seulement. La
limite se choisit :

- **à la création** : option « Contexte » du formulaire de nouvelle session, à côté des autorisations (« Me proposer de
  nettoyer au-delà de 150 k », « Compacter au-delà de N k », « Repartir d'une conversation neuve au-delà de N k »),
  rappelée dans la ligne récapitulative des options et mémorisée par projet dans le navigateur
  (`skipper.launcher.contextLimit.<projet>`) ; le formulaire envoie toujours son choix (`CreateSessionInput.cleanup`,
  objet vide : aucune limite) ;
- **par projet** : « Contexte des nouvelles sessions » dans le formulaire du projet (`projects.default_context_cleanup`,
  migration `20261102T2056_project_context_cleanup`, null par défaut) ; présélectionné au lancement (« défaut du
  projet ») et appliqué aux sessions qui n'en choisissent pas : tâches, sessions lancées par un agent (`sessions.create`), workflows. Une relance garde la
  limite de la session d'origine ; une relecture par un agent n'en a jamais ;
- **depuis la jauge** : cliquer la jauge de l'en-tête ouvre les réglages sur « Conversation de l'agent », avec
  « Recommandé : compacter au-delà de 100 k tokens » et un bouton « Appliquer » ; la jauge affiche la limite choisie
  (« 84 k / limite 100 k »).

La modale de planification porte le même réglage (`SessionScheduleInput.cleanup`) : une nouvelle planification
part sur « nouvelle conversation à chaque exécution », une planification existante sans nettoyage affiche un
avertissement et un bouton « Activer le nettoyage par défaut » (rien n'est modifié sans l'accord de l'utilisateur ;
la migration `034` ne touche pas aux planifications existantes).

La taille du contexte (`Session.contextTokens`) est relevée par le provider Claude sur les messages assistant
(tokens d'entrée, cache compris, du dernier appel au modèle) et sur les frontières de compaction
(`compact_boundary`, `post_tokens`). Elle est **visible sans ouvrir les réglages** : jauge dans l'en-tête de la
page de session (`Session.context` : tokens, part de la fenêtre du modèle, coût approximatif de la relecture du
contexte à froid, d'après le dernier modèle facturé ; `sessions/context.ts`), pastille dans les onglets au-delà
du seuil de signalement (la sidebar n'en affiche pas, pour rester lisible). Ce seuil est **propre à chaque personne** (Paramètres › Claude ›
« Signaler le contexte d'une session à partir de », en milliers de tokens, `ClaudeSettings.contextWarnTokens`) :
150 000 tokens par défaut (`CONTEXT_WARN_TOKENS`), vide pour ne jamais être signalé. Au-delà de ce seuil, un bandeau dans l'onglet
« Session » du panneau de droite (dans la page elle-même pour un chat, qui n'a pas de panneau) propose
« Compacter » (`compactSessionContext`), « Repartir d'une conversation neuve » (`resetSessionContext`, avec ou
sans résumé des derniers échanges, transmis au modèle avec la prochaine instruction via `sessions.resume_digest`)
ou « Ignorer » (jusqu'à 50 000 tokens de plus) ; rien n'est fait automatiquement pour une session manuelle sans limite choisie.
« Nettoyer maintenant » applique les réglages sans attendre (`applySessionCleanup`) ;
`updateSession(id, { name, cleanup })` renomme et enregistre les réglages. Les événements `cleanup` (purge,
compaction, remise à zéro, report) apparaissent dans le transcript.

## Aperçus des branches

L'onglet **« Aperçu »** du panneau de droite (toute page qui a un dossier de travail, `workbench/PreviewPanel.tsx`)
montre l'application de la branche **en direct, sans déploiement** : Skipper lance son serveur de développement dans le
conteneur du projet et le sert sur un sous-domaine (`https://<nom>.apercu.skipper.toolso.io`), réservé aux membres du
projet (lecteurs compris). Un clic sur « Lancer l'aperçu » ; ensuite l'application s'affiche dans le panneau, en plein
écran, dans un nouvel onglet ou **sur un téléphone par QR code** (lien personnel à usage unique, 10 minutes, qui ouvre
l'aperçu sans connexion à Skipper). Le rechargement à chaud du serveur de dev (WebSocket) passe aussi : chaque
modification de l'agent apparaît d'elle-même.

- **Configuration** (`previews/config.ts`) : `.skipper/preview.json` dans le dépôt (chaque branche peut avoir la sienne)
  — `{ "command": "…", "cwd": "frontend", "install": "…", "installCwd": "…", "env": { … } }` ; la commande doit écouter sur
  `0.0.0.0` et le port `$PORT` (attribué par Skipper, 41000–41999, un par work session). Sans fichier, un script `dev`
  Vite, Next, Nuxt ou Astro est détecté à la racine ou dans `frontend/`, `web/`, `app/`, `apps/web/`, `client/`, avec les
  options d'hôte et de port. Sinon, « Demander à l'agent de le configurer » envoie la consigne à la session ; le prompt
  système des sessions décrit le fichier (`previewPrompt`).
- **Lancement** (`previews/service.ts`) : un script `run.sh` exécuté par `docker exec -d … setsid sh` (groupe de processus
  à lui, l'arrêt tue tout l'arbre) installe les dépendances puis lance la commande. Son état vit dans
  `<projet>.worktrees/.skipper-previews/<work session>/` (`events`, `log`, `pid`, `deps.json`), lisible de toutes les
  instances et des agents : le processus survit aux redémarrages du backend (bleu/vert), l'état est **déduit** à chaque
  lecture (`previews/state.ts` : événements, processus vivant, port ouvert). Table `previews` (migration
  `050_previews.sql`) : nom d'hôte et port stables. Une work session archivée ou supprimée arrête son aperçu
  (`worksessionHooks.beforeRetire`). Un aperçu en marche **compte comme une activité du conteneur** : un conteneur obsolète
  n'est pas recréé sous lui, ni au démarrage du backend ni au passage (`previewService.liveWorksessions` dans la
  vérification d'inactivité du runner) ; « Recréer le conteneur » depuis la page du projet relance les aperçus qui
  tournaient (`runnerLifecycle.reset`).
- **Proxy** (`previews/proxy.ts`) : toute requête dont l'hôte correspond à `PREVIEW_URL` passe avant les autres routes et
  est relayée à `IP du conteneur:port` (Host réécrit en `localhost:<port>` pour les contrôles d'hôte de Vite et webpack,
  nom public en `X-Forwarded-Host`), WebSockets compris (`attachWebSockets(…, hostHandlers)`, avant le contrôle
  d'origine de l'API). Accès : la mutation `previewAccessUrl` donne un lien `/__skipper/acces?t=…` (table
  `preview_access`, empreinte SHA-256, usage unique, 10 min) échangé contre le cookie `skipper_apercu` du sous-domaine
  (12 h, `SameSite=None; Secure`, retiré des requêtes transmises à l'application) ; les droits sont revérifiés chaque minute.
- **Dépendances rapides** (`previews/deps.ts`). Chaque work session est un dossier neuf : sans rien faire, chacune
  réinstallait ses `node_modules` (près de 900 Mo et 41 000 fichiers pour Skipper, plusieurs minutes de `npm ci`).
  Désormais :
  - après une installation réussie, les `node_modules` (racine et workspaces) sont enregistrés comme **instantané par
    liens physiques** (`cp -al`, moins d'une seconde, aucun espace disque en plus) dans
    `<projet>.worktrees/.skipper-deps/<empreinte>/`, l'empreinte couvrant lockfiles et `package.json` ; caches d'outils
    (`.vite`, `.cache`) exclus, quatre instantanés gardés ;
  - une work session de même empreinte les reçoit de la même façon **dès sa création** (agents compris : typecheck sans
    installer) et au lancement de l'aperçu, qui n'installe alors rien (marqueur `node_modules/.skipper-deps`) ; avec une
    autre empreinte, l'instantané le plus récent est lié (à la création comme au lancement de l'aperçu) puis
    l'installation ne fait que la différence (`npm install` plutôt que `npm ci`, pnpm et yarn en
    `--frozen-lockfile --prefer-offline`) ;
  - sans instantané exact, la création de la work session lance aussi **l'installation en arrière-plan** dans le
    conteneur (crochet `worksessionHooks.afterCreate`, `previewService.installInBackground`, script `INSTALL_SCRIPT` de
    `previews/scripts.ts`), avec la commande et le dossier de l'aperçu (`"install": ""` la désactive). Elle laisse
    `install.pid` (tant qu'elle tourne), `install.log` et `install.exit` dans `.skipper-previews/<work session>/` ; à sa
    réussite, le backend enregistre l'instantané, que les work sessions suivantes de même lockfile reçoivent tout fait.
    Un aperçu lancé pendant ce temps l'attend puis n'installe que si le marqueur ne correspond toujours pas ; le prompt
    des agents leur dit de l'attendre plutôt que d'en lancer une deuxième ; l'archivage l'arrête ;
  - les caches des gestionnaires de paquets sont **persistants** : `~/.npm` et `~/.cache` du conteneur sont montés depuis
    `.runners/<projet>/cache/` (avant : dans le tmpfs de 512 Mo du dossier personnel, perdus à chaque recréation) ;
  - les liens sont partagés : un fichier de `node_modules` modifié **en place** le serait partout. npm, pnpm et yarn
    remplacent les fichiers (le lien est rompu, l'original intact) ; le marqueur est écrit par renommage.
- **Lien public** : l'adresse `https://<nom>.apercu…` s'ouvre directement pour un membre connecté à Skipper (lien donné
  par un agent, collé dans un message) : sans cookie d'accès, une navigation de premier niveau (`Sec-Fetch-Dest:
  document`, jamais un cadre, où un cookie tiers refusé ferait boucler) est renvoyée vers
  `/api/previews/<work session>/open?next=…` sur Skipper (`handlePreviewOpenRoute`), qui vérifie la connexion (sinon
  connexion Google puis retour) et les droits, puis redirige avec un lien d'accès à usage unique.
- **Outils des agents** (serveur MCP `preview`, `previews/mcp.ts`, sessions qui ont un dossier de travail quand les
  aperçus sont activés, outils libres comme le bouton de l'onglet) : `status` (état, commande, lien public, adresse
  interne `http://localhost:<port>` pour le navigateur headless), `start` (lance puis attend que le serveur réponde, installation
  comprise, 90 s par défaut ; fin du journal en cas d'échec ; un aperçu déjà en lancement ou prêt n'est pas relancé,
  seulement attendu, sauf `restart: true`), `stop`, `log` (dernières lignes), `screenshot` (capture PNG
  `desktop` 1280×800 ou `mobile` 390×844 d'un chemin de l'application, faite dans le conteneur par le
  `chrome-headless-shell` de l'image, sans le navigateur de la session ; image renvoyée au modèle et fichier gardé
  dans `.skipper-previews/<work session>/captures/`, dix au plus). Le prompt système (`previewMcpPrompt`) décrit la
  boucle « je modifie, tu vois » : lancer, vérifier, capturer, donner le lien. Les données base64 des images renvoyées
  par un outil ne sont pas gardées dans les événements de la session (le fichier est sur disque).
- **Annoter la page pour l'agent** (« je pointe, l'agent corrige », `previews/annotate.ts`) : le proxy ajoute à
  chaque page HTML de l'aperçu (navigation ou cadre de l'onglet, réponse non compressée : la page est demandée en
  `Accept-Encoding: identity`, sans validation conditionnelle) la balise `<script src="/__skipper/annoter.js">`. Le script
  (`previews/annotate-client.js`, JavaScript sans build, servi en ASCII seulement, interface dans un shadow DOM) affiche
  un bouton **« Annoter »** si la personne est membre du projet et qu'une session existe sur la branche
  (`GET /__skipper/session`). On clique sur un ou plusieurs éléments de la page (le clic ne les active pas), on écrit ou
  **dicte** ce qu'il faut changer, on ajoute une remarque générale si besoin, puis « Envoyer à l'agent » :
  `POST /__skipper/annotations` (en-tête `X-Skipper-Annotation`, JSON, même origine) envoie le lot comme **instruction**
  à la session la plus récente de la branche (hors relecture ; relancée si elle était terminée), avec pour chaque élément
  un sélecteur CSS, son texte, un extrait HTML, sa position, la page et la taille de la fenêtre, et la consigne de
  vérifier le résultat avec les outils `preview`. Un bandeau suit ensuite la session (« L'agent applique vos
  annotations… » puis « C'est fait ») jusqu'au rechargement de la page par le serveur de développement. Les annotations
  en attente survivent à un rechargement (`sessionStorage`).
- **API** : `preview(worksessionId)`, `previewLog(worksessionId)`, `startPreview`, `stopPreview` (membres),
  `previewAccessUrl(worksessionId, path)`. L'interface sonde l'état toutes les 2,5 s quand l'onglet est ouvert et affiche
  le temps de lancement (« Prêt en 3,4 s · dépendances liées depuis le cache, rien à installer »).
- **Aperçu de Skipper lui-même** (`.skipper/preview.json` du dépôt) : le frontend en dev a besoin d'une API, et on ne lance
  jamais de second backend ; la commande démarre donc le serveur GraphQL factice du test mobile
  (`frontend/scripts/mobile-audit/mock-server.mjs`, `MOCK_STABLE=1` pour des données stables d'un sondage à l'autre) sur
  `$PORT + 1000`, et Vite le sert à travers son proxy (`SKIPPER_PREVIEW_API`, `VITE_GRAPHQL_URL=/graphql`) : l'aperçu
  montre toute l'interface avec des données inventées.
- **Arrêt des aperçus sans visite** (`previews/idle.ts`) : la dernière visite est notée dans le fichier `seen` du dossier
  d'état (requête relayée, au plus une fois par minute ; WebSocket ouverte ; capture d'un agent). Toutes les dix minutes,
  l'instance meneuse arrête un aperçu vivant sans visite ni lancement depuis `PREVIEW_IDLE_HOURS` (4 h par défaut, 0 =
  jamais) ; l'événement `stopped idle <h>` l'explique dans l'onglet « Aperçu ».
- **Mise en service** : `PREVIEW_URL` (`https://*.apercu.<domaine>` ; vide = aperçus désactivés), DNS et certificat
  génériques, bloc nginx `deploy/cellule/templates/nginx-previews.conf` et `frame-src` de la CSP : voir DEPLOY.md. En
  local : `PREVIEW_URL=http://*.localhost:4000` (`*.localhost` résout vers la machine dans Chrome et Firefox).

## Navigateur Chrome de la personne (extension « Skipper pour Chrome »)

Les sessions peuvent agir dans **le Chrome de la personne qui les pilote**, avec ses comptes connectés, comme
l'extension Claude in Chrome avec Claude Code. On ne s'appuie pas sur l'extension d'Anthropic : elle passe par un relais
non documenté (`bridge.claudeusercontent.com`) et n'accepte que la connexion `/login` complète du CLI, pas les jetons
`setup-token` ni les clés d'API que Skipper donne aux sessions. Skipper a donc sa propre extension (`chrome-extension/`,
Manifest V3, sans étape de build).

- **Installation** : Paramètres › Chrome. L'archive `/api/chrome/extension.zip` est construite à la volée avec l'adresse
  du serveur dans `config.json` (`chrome/routes.ts`, `chrome/zip.ts`). On la charge « non empaquetée » depuis
  `chrome://extensions` (mode développeur) : l'extension n'est pas sur le Chrome Web Store pour l'instant.
- **Appairage** : icône de l'extension › « Connecter à Skipper » ouvre `/chrome/connect?state=…` (`ChromeConnectPage`).
  La personne confirme, `connectChromeBrowser` crée un jeton `skc_…` propre à ce navigateur (table `chrome_browsers`,
  seul le hachage est gardé). La page le passe dans le fragment de l'adresse (`#state=…&token=…`, jamais envoyé au
  serveur et effacé de l'historique) ; l'extension, qui surveille l'onglet, vérifie `state` et garde le jeton. En
  secours, la popup accepte un jeton collé. `removeChromeBrowser` révoque le jeton et ferme la connexion.
- **Connexion** : WebSocket `/api/chrome/connect` (sous `/api/`, déjà proxifié par nginx), authentifié par le premier
  message `hello` avec le jeton. Comme l'origine est `chrome-extension://…`, le gestionnaire passe avant le contrôle
  d'origine des WebSockets ; il n'utilise jamais le cookie. L'extension envoie un ping toutes les 20 s, ce qui garde son
  service worker éveillé, et une alarme la reconnecte chaque minute si Chrome l'a arrêté.
- **Bleu/vert** : n'importe quelle instance peut tenir la connexion. `chrome_browsers.instance_id` dit laquelle, et une
  commande passe par l'appel interne `chrome.command` (résultat renvoyé tel quel) quand ce n'est pas l'instance de la
  session. Au drainage, l'instance ferme les connexions (code 1012) : les extensions se reconnectent à l'instance
  active.
- **Outils des sessions** (serveur MCP `chrome`, `chrome/mcp.ts`) :
  - Le serveur est proposé dès que la personne a relié un navigateur. Pour une session d'agent, c'est le navigateur de
    la personne qui a pris la main, sinon de celle qui a convoqué l'agent ; une revue de code n'y a jamais accès.
  - Libres : `tabs`, `read_page`, `screenshot`, `console`, `wait`, `scroll`.
  - Soumises à l'autorisation : `open`, `navigate`, `click`, `type`, `press_key`, `close_tab`.
  - Une commande échoue avec un message clair quand aucun navigateur n'est connecté.
- **Portée dans le navigateur** (`chrome-extension/commands.js`) :
  - Une session n'agit que sur les onglets de son groupe (« Skipper · nom de la session », ceux qu'elle ouvre) et sur
    ceux que la personne a confiés à Skipper (groupe « Skipper », bouton de la popup).
  - Elle ne ferme que ses propres onglets.
  - Elle refuse de saisir dans un champ mot de passe, et la valeur d'un tel champ n'est jamais lue.
  - Elle n'ouvre que des adresses http(s).
  - Le pilotage passe par `chrome.debugger` (CDP) : Chrome affiche son bandeau « a commencé à déboguer ce navigateur »
    pendant que Skipper est attaché.
  - **Onglet piloté visible** (`installIndicator` de `page.js`) : un bandeau Skipper s'affiche en haut de la page. Il
    est complet pendant une action (« Skipper agit dans cet onglet », nom de la session avec lien, bouton « Reprendre la
    main ») et se réduit au repos en une languette « 🤖 Skipper ». Le titre de l'onglet est préfixé de 🤖. L'indicateur
    est posé à chaque nouveau document tant que Skipper pilote l'onglet. Il est dans un shadow DOM fermé, hors de
    `read_page`, et ne capte que les clics sur ses propres boutons.
  - « Reprendre la main » (bouton du bandeau, liaison CDP `__skipperRelease`, ou popup) rend l'onglet à la personne :
    l'indicateur est retiré, le débogueur détaché et l'onglet sort de son groupe. Sortir soi-même l'onglet d'un groupe
    Skipper a le même effet.
- **Tests** :
  - `backend/src/chrome/*.test.ts` couvrent les jetons, le routage local ou entre instances, le WebSocket et l'archive.
  - `chrome-extension/test/e2e.mjs` charge l'extension dans un vrai Chromium (Playwright, dans un dossier jetable) et
    joue toutes les commandes contre un faux serveur.

## Fichiers d'environnement

Page « Environnement » d'un projet (`/projects/:id/env`, onglet de l'en-tête, `pages/ProjectEnvPage.tsx`) : des fichiers
(`.env`, `backend/.env`, `config/local.json`… : tout fichier texte) dont le modèle est **écrit dans le dossier de travail de
chaque nouvelle session** (crochet `worksessionHooks.onCreated`, attendu, pour tous les chemins de création : interface, tâches,
workflows, agents, relectures). Un fichier déjà présent n'est pas remplacé (fichier suivi par git, par exemple) ; les fichiers
écrits ont les droits 0600 et sont ajoutés à `info/exclude` du dépôt pour ne jamais être commités. L'éditeur (CodeMirror, Ctrl/Cmd+S)
refuse d'écraser une version modifiée entre-temps par un agent ; l'option « Écrit à la création de chaque session » se décoche par
fichier. Le panneau de droite d'une session (onglet Session, ligne « Environnement ») **réécrit les fichiers** dans son dossier
(valeurs du coffre à jour, fichiers présents remplacés).

**Valeurs du coffre.** `{{vault:élément.champ}}` est remplacé à l'écriture par la valeur de l'élément, résolu dans la portée des
agents de la personne qui crée la session (comme les outils `vault`). Champs : ceux d'un secret ou d'un site web (et `url`) ;
`url` (`postgresql://…`), `host`, `port`, `user`, `password`, `database` d'une base ; `url` et `token` (ou `user`,
`password` en Basic) d'une API ; `host`, `port`, `user`, `private_key` d'un serveur SSH ; `access_key_id`, `secret_access_key`,
`region` d'un compte AWS à clés ; `access_key`, `secret_key`, `organization_id`, `project_id`, `region`, `zone` d'un compte
Scaleway. Dans un fichier dotenv, une valeur faite d'une seule référence est citée si besoin. **Exception explicite à la règle « rien
du coffre n'atteint le conteneur »** : la valeur écrite est lisible par l'agent ; un élément n'est donc utilisable que si la personne
qui le gère a coché « Utilisable dans les fichiers d'environnement » (`vault_items.env_export`, badge « fichiers .env » dans le
coffre). Une référence non résolue (élément absent, non autorisé, champ inconnu) est écrite vide et signalée dans la page ; chaque
écriture est journalisée dans le journal de l'élément (`env_export`, chemin et dossier).

**Agents.** Serveur MCP `env` (outils libres, sessions qui ont un dossier de travail) : `list`, `keys` (clés d'un fichier
dotenv et leur source — valeur du modèle ou référence au coffre, jamais la valeur d'un secret ; un fichier libre est renvoyé en
entier), `set` (ajoute ou modifie une clé pour tout le projet et dans le fichier de son dossier, sans réécrire le reste),
`unset`, `apply` (réécrit les fichiers dans son dossier). API : `envFiles`, `envVaultChoices`, `saveEnvFile`,
`deleteEnvFile`, `applyEnvFiles` (membres). Table `project_env_files` (migration `051_env_files.sql`) ; les modèles sont
stockés en clair : y mettre des références au coffre plutôt que des secrets.

## Explorateur de fichiers et éditeur

Chaque dossier de travail a une entrée « Fichiers » (`frontend/src/pages/FilesPage.tsx`) : à gauche
l'arborescence (dossiers chargés à la demande, création, renommage et suppression au survol), à droite
les fichiers ouverts dans des onglets internes mémorisés par dossier, le fichier actif étant dans l'URL
(`/…/files/chemin`). L'éditeur (`components/FileEditor.tsx`, CodeMirror 6, thème clair ou sombre) colore
selon l'extension, enregistre avec Ctrl/Cmd+S, marque d'un point orange ce qui n'est pas enregistré, et
offre pour un fichier HTML un **aperçu** rendu dans un bac à sable (`GET /api/files/view/…`, CSP
`sandbox`), le **téléchargement** et la **publication** comme page partagée. « Actualiser » recharge
l'arborescence et les fichiers non modifiés ; c'est aussi fait au retour sur l'onglet et quand l'état git
change. L'enregistrement transmet la date de modification lue à
l'ouverture : si le fichier a changé entre-temps (agent, autre onglet), le serveur refuse
(`FILE_CONFLICT`) et l'éditeur propose de recharger ou d'écraser.

Côté serveur (`backend/src/files/service.ts`), tout chemin est normalisé puis vérifié à l'intérieur
de la racine du workspace, liens symboliques résolus compris ; les fichiers de plus de 2 Mo ou
binaires ne sont pas ouverts. API : `workspaceEntries`, `workspaceFile`, `writeWorkspaceFile`,
`createWorkspaceEntry`, `renameWorkspaceEntry`, `deleteWorkspaceEntry` (arguments `projectId` et
`worksessionId` optionnel : sans lui, le dossier principal). L'explorateur d'une session est sous
`/sessions/:id/files` (`lib/files.ts` résout son dossier par la query `session`).

## Historique et archives

Une session s'**archive** (bouton sur sa page, menu de la sidebar, liste des sessions) : elle quitte la
sidebar et reste consultable, restaurable et relançable depuis l'**historique** du projet
(`/projects/:id/history`, recherche dans les noms, consignes et conversations). « Reprendre » (session
arrêtée, terminée, en échec ou archivée, dont le dossier existe encore ; `components/ResumeSessionModal.tsx`)
continue la **même** conversation : un message modifiable lui est envoyé comme depuis sa page, après l'avoir
restaurée si elle était archivée — même session, même nom, même historique. « Relancer » crée une
nouvelle session avec un résumé de la précédente (`<previous_conversation>`, 40 k caractères au plus).
La relance travaille dans le dossier et sur la branche de la session d'origine (restaurés si besoin ;
la session d'origine est archivée, arrêtée si elle tournait : une seule session par dossier), ou dans un
nouveau dossier si le sien a été supprimé. Archiver une session archive son dossier (terminaux fermés,
dossier et branche conservés) ; la restaurer le restaure ; un dossier disparu est recréé à la prochaine
utilisation. Une session se renomme depuis la sidebar (menu « ⋮ »), ses réglages, ou d'un double-clic (ou clic droit)
sur son onglet.

**Titre généré** (`backend/src/sessions/autoTitle.ts`) : une session lancée sans nom explicite (lanceur, chat,
`sessions.create` sans `name`) reçoit un nom provisoire (début de la consigne) et le drapeau `config.autoTitle`. À
la fin de son premier tour, Haiku 4.5 (`claude-haiku-4-5-20251001`, par le SDK Agent avec les identifiants Claude
de la session, clé API ou abonnement) propose un titre de 4 à 8 mots d'après la consigne et la première réponse ; il
remplace le nom provisoire et le drapeau tombe (un échec garde le nom provisoire, sans réessayer). Un renommage
manuel retire le drapeau et l'emporte toujours. Les sessions de tâches et planifiées gardent leur nom (pas de
drapeau). Le coût est inscrit dans `usage_ledger`. Réglage par personne : Paramètres → Claude → Modèles,
« Titrer les sessions automatiquement » (`ClaudeSettings.autoTitle`, activé par défaut).

**Une session peut s'archiver elle-même** (outil MCP `sessions.archive`, libre) : sans `id`, la session
courante, archivée **à la fin de son tour** (`sessionService.archiveWhenDone` : fin propre par `end`, puis
`archiveSessionCascade` branché par `onArchiveWhenDone` dans `index.ts` ; un événement `agent_archive` le note
dans le transcript, avec la raison donnée) ; avec un `id`, une session qu'elle a lancée. Le prompt système dit quand
(`archivePromptSummary` dans `sessions/mcp.ts`) : une session **d'agent de projet** se range elle-même une fois son
travail rendu (fil à jour, PR ouverte, rien de non poussé, aucune sous-session en cours, pas de conversation en cours
avec la personne qui l'a demandée) ; une **sous-session** laisse sa parente l'archiver ; une session **pilotée par une
personne** ne s'archive que si elle le demande ; toutes archivent les sessions qu'elles ont lancées une fois leur
réponse lue. Les mutations `archiveWorksession`,
`restoreWorksession`, `renameWorksession` et `deleteWorksession` restent dans l'API (sans interface).

## Journal d'audit

Le **journal** d'un projet (onglet « Journal », `/projects/:id/audit`, `pages/AuditPage.tsx`) dit qui a fait quoi,
personnes comme agents : sessions lancées, arrêtées, interrompues, archivées ; réponses aux demandes (décision,
portée, règles autorisées) ; tâches créées, changées de statut, supprimées ; contexte ; membres, autorisations
mémorisées, clés d'API ; coffre du projet (jamais les valeurs) ; commit, push, pull, checkout du panneau git ; pull
requests ; agents, workflows, planifications, fichiers d'environnement. Filtres par acteur (personne ou agent, type
d'acteur), type, action et période ; export CSV avec les mêmes filtres (`GET /api/projects/:id/audit.csv`, 10 000
lignes au plus). Ouvert aux **lecteurs** du projet (`auditLog`, `auditFacets`).

- Table `audit_log` (`backend/src/audit`) : projet (NULL pour une action de l'application : utilisateurs, réglages du
  serveur), acteur (`actor_user_id` ; `session_id` pour une session d'agent, la personne ou l'agent qui la porte étant
  complété ; les deux NULL : Skipper, ex. une tâche terminée à la fusion de sa PR), action `<type>.<verbe>`, cible et
  son libellé au moment de l'action, détails JSON bornés. Une écriture ratée est journalisée sans faire échouer l'action.
- **Mutations GraphQL** : `withAudit` enveloppe `Mutation` (`audit/mutations.ts`) ; la table `AUDITED` dit pour
  chacune l'action, où lire le projet et la cible (lue *avant* la mutation : une suppression ne laisse rien à lire) et
  les détails. Le test `audit/mutations.test.ts` exige que **chaque mutation du schéma** soit classée : `AUDITED`,
  `AUDITED_BY_SERVICE` (tâches) ou `NOT_AUDITED` (réglages personnels, fils de discussion, lectures, préparation git…).
  Une nouvelle mutation fait donc échouer les tests tant qu'elle n'est pas classée ; une action nouvelle prend son
  libellé dans `audit/labels.ts`.
- **Agents** : tâches par `taskService` (création, changement de statut, aussi pour les personnes et les clés d'API),
  contexte par `contextRepository.addChange` (auteur agent), et les outils `sessions.create/end/archive`,
  `agents.summon`, `tasks.pr_open`.

## Export et import

- **Session en Markdown** : le bouton de téléchargement de l'en-tête d'une session télécharge `GET /api/sessions/<id>/export.md`
  (accès au projet suffisant) : instructions citées, réponses de l'agent, appels d'outils repliés dans des `<details>`
  (entrée et résultat, coupés à 4 000 caractères), demandes faites aux humains et leurs réponses, fins de tour. La
  réflexion, le détail interne des sous-agents, le coût et les événements techniques n'y sont pas. Le fichier se lit
  sans l'application (GitHub, éditeur, texte brut). Calcul pur : `backend/src/exports/sessionMarkdown.ts`.
- **Session partagée par lien public** : actions de la session › « Partager » (rôle membre) crée un lien
  `/share/<token>` valable 1 heure à 30 jours (table `session_shares`), révocable depuis la même modale. La page se lit
  **sans connexion**, en lecture seule (seul `GET /api/share/<token>` est servi ; un lien expiré, révoqué ou inconnu
  renvoie 404). Le transcript y passe par une liste blanche (`sessionShares/publicEvents.ts` : ni réflexion, ni coût,
  ni fichiers joints, ni stderr, ni audit des connexions ; demandes et réponses incluses) et les secrets sont masqués
  (`sessionShares/redact.ts`, règles partagées avec le journal du CLI de connexion Claude). Un **lecteur** du projet
  voit la page de session sans saisie, réponses aux demandes ni actions.
- **Projet en archive** : page de modification du projet (administrateurs) › « Exporter le projet »
  (`GET /api/projects/<id>/export.tar.gz`). L'archive contient `manifest.json`, `project.json` (réglages, règles
  d'autorisation, fichiers d'environnement réduits à leurs clés et références au coffre), `context/library.json`
  (dossiers, instructions et toutes leurs versions) et `context/**/*.md` (contenu actuel lisible), `tasks.json` et
  `tasks.md` (tâches et leur fil ; fichiers joints listés, pas inclus), `connections.json` (éléments du coffre du projet
  **sans secrets** : champs secrets vidés, identifiants retirés des adresses). Bibliothèque du projet seulement, pas
  celles de ses agents. Format tar.gz écrit et lu sans dépendance (`exports/tar.ts`, noms longs PAX et GNU).
- **Import** : même carte, « Importer une archive » (mutation `importProjectArchive`, archive en base64, 50 Mo au plus),
  au choix contexte, tâches, réglages. Le contexte reproduit la même arborescence (noms, slugs, versions et notes de
  version) ; une instruction déjà présente au même chemin est laissée telle quelle. Les tâches sont ajoutées avec leur fil,
  sans session, sans notification ni déclencheur d'agent. Les réglages remplacent prompt système, consignes des tâches
  et mode d'autorisation ; les règles d'autorisation s'ajoutent. Les connexions ne sont jamais recréées. Tout se fait dans
  une transaction. Test d'aller-retour sur PostgreSQL : `exports/service.db.test.ts`.

## Artefacts : pages et données

Les **artefacts** sont ce que les agents produisent pour les personnes : des **pages** (rapport, maquette,
note : un fichier HTML), des **données** (une page dont les chiffres viennent de sources que Skipper
rafraîchit tout seul) et des **diapositives** (un deck HTML lu par le lecteur de Skipper). D'autres types
viendront (`shared_pages.kind`, enum GraphQL `ArtifactKind`, `ARTIFACT_KINDS` côté frontend). La galerie `/shared` (`pages/SharedPagesPage.tsx`) les montre en cartes avec un
aperçu réduit, des filtres (les vôtres, partagés avec vous, par type) et des tuiles « Créer » qui ouvrent une
nouvelle session avec une consigne à compléter.

Un agent (outil `pages.publish`) ou l'éditeur de fichiers publie un fichier HTML comme **page**
(`/shared/:id`, `backend/src/sharedPages/`), privée à son propriétaire jusqu'à ce qu'il la partage avec
des personnes, l'ouvre aux membres de son projet d'origine (`projectAccess`, jamais aux invités) ou à toute personne connectée disposant du lien. Chaque publication crée une
version ; la page est servie par `GET /api/shared/:id[?v=N][&download=1]` dans un bac à sable (CSP
`sandbox` sans `allow-same-origin` : la page ne lit ni les cookies ni l'API), l'accès étant revérifié
à chaque chargement. Être ajouté à une page envoie une notification.

**Artefact de données** (`kind: data`, table `shared_page_sources`, `sharedPages/dataSources.ts`,
`dataService.ts`) : l'agent déclare dans `pages.publish` des **sources** (`sources`), chacune une requête SQL en
lecture seule sur un élément PostgreSQL du coffre (`{ name, type: "sql", item, query }`, 5000 lignes au plus) ou
un script node, python ou sh lancé dans l'environnement Docker du projet (`{ name, type: "script", interpreter,
code }`, sortie standard en JSON, sans identifiant du coffre), et un intervalle de **rafraîchissement automatique**
(`refresh_minutes`, 5 minutes à 7 jours ; absent : à la demande), ou une **source `graphql`** (`{ name, type: "graphql", query,
variables }`) : une requête de lecture sur l'API de Skipper, **vivante**, exécutée à chaque lecture de la page avec les droits
de la personne qui regarde (`board/liveSources.ts` : même schéma et même contexte que l'API, une opération `query`,
pas d'introspection, 8 niveaux et 80 champs au plus, cache de 15 s par personne et variables), jamais rafraîchie en base ;
variables modèles `{{project.id}}`, `{{viewer.id}}`, `{{params.<clé>}}` (paramètres du bloc quand la page est épinglée
dans un tableau de bord), `{{now}}`, `{{now-7d}}` (`board/graphqlSource.ts`). Les sources SQL et scripts sont exécutées **au nom du
propriétaire** de l'artefact, dans la portée du coffre de son projet, l'une après l'autre, jamais deux fois en même
temps pour un même artefact ; une source en échec garde ses dernières données. Le planificateur (tâche de
l'instance meneuse, un passage par minute) rafraîchit les artefacts dont l'échéance est passée et qui ont été
lus ou modifiés depuis moins de 14 jours (`viewed_at`, noté à l'ouverture ; sinon le rafraîchissement se met en
veille jusqu'à la prochaine lecture). Un élément du coffre **soumis à approbation** n'est jamais utilisé sans une
personne : ses sources sont `skipped` en automatique et par les agents, et s'exécutent quand le propriétaire
clique « Rafraîchir ». À la lecture, les données sont **injectées en tête de la page** (`inject.ts`,
`injectDataScript`) comme `window.Skipper` : `Skipper.data.<source>` (`{ columns, rows }` pour une requête SQL,
le JSON d'un script), `Skipper.meta` (`refreshedAt`, état des sources) et `Skipper.ready(fn)` ; la page se
dessine elle-même à partir de ces données (jamais de chiffres en dur). Outils des agents : `pages.refresh`
(relance les sources) et `pages.data` (ce que la page reçoit). Interface : bouton **Données** de la page (panneau
`components/pages/PageData.tsx` : état de chaque source, requête ou script pour le propriétaire et les
administrateurs, intervalle, « Rafraîchir »), mutation `refreshSharedPageData`, `SharedPageInput.refreshMinutes`.

**Alertes des artefacts de données** (`alerts` de `pages.publish`, table `shared_page_alerts`, `sharedPages/alerts.ts`
pur et testé, `alertService.ts`) : une règle porte sur une source (sql, script ou agent ; pas graphql, vivante) —
un chemin dans ses données (`rows.0.taux`, `rows.*.status`, `rows.length`), un opérateur (`>`, `>=`, `<`, `<=`,
`==`, `!=`, `contains`, `not_contains`, `empty`, `not_empty`, `changed`, `failed`) et une valeur, `match: any|all`
pour un chemin avec `*`. Elle est évaluée à chaque rafraîchissement de sa source (planificateur, bouton, `pages.refresh`,
publication, `pages.set_data`) et n'agit qu'au **franchissement** : passage à « déclenchée », puis retour à la normale,
avec un anti-rebond (`for` : N évaluations de suite pour basculer). Actions : notification `page.alert` /
`page.alert_resolved` (famille « Alertes des artefacts de données », au propriétaire ou à tout le projet : `notify`),
et/ou une session lancée avec le contexte de l'alerte (valeur, lignes en cause) : consigne `prompt` au nom du
propriétaire, ou agent du projet convoqué (`agent`) — une par alerte et par heure au plus, jamais tant que la
précédente travaille, après contrôle du budget. Pas d'expression JavaScript (rien n'isole `vm` du serveur). Les
définitions sont versionnées avec les sources (`shared_page_versions.alerts`) ; l'état se lit dans le panneau Données
(section « Alertes ») et par `SharedPage.alerts`.

**Diapositives** (`kind: slides`) : l'agent écrit un seul fichier HTML, une `<section class="slide">` (ou
`[data-slide]`) de **1280 × 720** par diapositive, `data-title` pour le titre, `<aside class="notes">` pour les notes
de l'orateur (jamais affichées). À la lecture, Skipper injecte le **lecteur** `sharedPages/slides-client.js`
(`injectSlidesScript`, avant `</body>`) : une diapositive à la fois, mise à l'échelle de la fenêtre, clavier (flèches,
espace, Home/End, G pour la grille, Échap), balayage sur mobile, **vue en grille** (toutes les diapositives, clic pour
y aller), **mode présentation** (plein écran du cadre, un clic avance) et **export PDF** (`?print=1` : toutes les
diapositives, une page chacune, puis impression ; `?thumb=1` : première diapositive pour l'aperçu de la galerie ;
`download=1` et `raw=1` : le fichier tel que publié). Le lecteur dialogue avec l'application par `postMessage`
(`ready`, `slide`, `grid` ; `goto`, `next`, `prev`, `grid`, `present`), source vérifiée : barre de navigation
`components/pages/SlidesBar.tsx` sous l'en-tête (précédent / suivant, compteur et titre, Grille, Présenter) et
« Exporter en PDF » dans le menu. Pas d'export PowerPoint.

La page (`pages/SharedPagePage.tsx`) a un en-tête d'une ligne : le titre (cliquer déplie les détails : propriétaire,
accès, choix de la version, origine), **Données** et **Rafraîchir** (artefact de données), **Commentaires**, **Partager**
(propriétaire) et un menu « ⋯ » (copier le lien, ouvrir dans un onglet, télécharger, renommer, supprimer, quitter).

**Commentaires** (`backend/src/sharedPages/commentService.ts`, table `shared_page_comments`,
`components/pages/PageComments.tsx`) : toute personne qui voit la page y laisse des commentaires, **généraux** ou
**ancrés sur un élément de la page** (« Pointer un endroit » puis un clic dans la page, comme dans un document
partagé). Chaque commentaire est une micro-conversation (réponses) avec un état **traité** (à traiter / traités /
tous) ; l'auteur modifie son texte, l'auteur ou le propriétaire supprime, quiconque voit la page traite ou rouvre.
Pour pointer un élément et placer les repères numérotés, le serveur injecte dans la page servie un script en ligne
(`sharedPages/comment-client.js`, `inject.ts` ; pas pour `download=1` ni `raw=1`) qui dialogue avec l'application
**par `postMessage` seulement** (le cadre est en bac à sable, sans cookie ni stockage) : repères à afficher, choix
d'un élément (sélecteur CSS, balise, extrait du texte), clic sur un repère, mise en avant d'un élément, repères
introuvables dans la version affichée. Un commentaire garde la version de la page où il a été fait. Nouveau
commentaire ou réponse : notification `page.commented` au propriétaire et aux participants du fil (lien
`/shared/<id>?comment=<id>` qui ouvre le panneau dessus). Les agents lisent et répondent avec `pages.comments`,
`pages.reply` et `pages.resolve` (outils libres), par exemple pour corriger une page et marquer les retours traités.

**Mise à jour par l'agent** (mutation `requestSharedPageUpdate`, `sharedPages/updateRequest.ts`) : le propriétaire
d'une page publiée par une session lui renvoie, en une instruction, les commentaires à traiter (« Transmettre à
l'agent » dans le panneau) et/ou une demande libre (« Demander une mise à jour à l'agent » dans le menu de la page).
La session est relancée, ou restaurée si elle était archivée ; l'agent modifie le fichier HTML, republie avec
`pages.publish` (`page_id`) puis marque les commentaires traités avec `pages.resolve`.

**Invités d'un projet** (rôle `guest` de `project_members`, migration `20261112T2140_project_role_guest.sql`) : une
personne invitée pour **participer aux conversations** d'un projet (un client, un partenaire…) sans rien voir d'autre.
Dans l'ordre des rôles (`ROLE_RANK`, `users/types.ts`), `guest` est sous `viewer` : `requireProject` exige le rôle
lecteur par défaut, donc tout l'existant lui est fermé, et seul ce qui le vise s'ouvre explicitement avec `'guest'` :
`project(id)`, les canaux (`conversation`, `conversationBySlug`, `postMessage`, `updateMessage`, `deleteMessage`,
`toggleMessageReaction`, `markConversationRead`, route des fichiers des messages), `unreadMessagesByProject` et la
requête `guestProjects` (les projets où l'on n'est qu'invité, absents de `projects` et de la sidebar des sessions). Sur
les types qu'un invité atteint (`Project`, et par un message `Session` et `Agent`), seuls les champs de
`GUEST_TYPE_FIELDS` (`graphql/guestFields.ts`) lui répondent : les autres, résolveur ou simple colonne, lèvent
`FORBIDDEN` (test `guestFields.test.ts`). Les listes globales et les flux (`accessibleProjectIds`, `canAccessProject`)
ignorent ses projets ; les artefacts ouverts « aux membres du projet » sont réservés aux lecteurs et plus (il ne voit
que ceux où il a été ajouté) ; il n'est pas collaborateur du dépôt Forgejo. Mentionner un agent depuis un canal le
convoque aussi pour un invité (la session est demandée par lui, mais il ne peut ni la voir ni la prendre en main).
Interface : onglet **Conversations** seul (`ProjectHeader`), toute autre page du projet ramène aux conversations
(`components/GuestGate.tsx`), section « Conversations » de la sidebar avec les non-lus, sélecteur de rôle « Invité »
dans les membres avec un mot d'accueil. Une personne qui **n'a que des accès d'invité** (`User.conversationsOnly`,
`users/restricted.ts` : ni administratrice ni membre d'aucun projet) n'a ni espace personnel, ni chat, ni création de
projet, ni recherche ; son accueil mène aux conversations de son projet (`RestrictedHome`) et son menu se réduit aux
artefacts partagés ; elle se connecte par le **lien de connexion directe** de son e-mail d'invitation
(`users/invitations.ts`, gabarit `users/invitationEmail.ts`, 30 jours), comme un invité des pages — les liens
(`signInService.createLoginLink`, `loginWithLink`, « Recevoir un lien de connexion ») valent pour tout compte restreint.

**Invités des pages** (`users.guest`, `User.isGuest`) : partager une page avec une adresse qui n'a pas de compte
Skipper propose de l'**inviter** (« Inviter et partager », `addSharedPageMember(invite: true)` ; sans `invite`,
l'erreur `NO_ACCOUNT`). Un compte d'invité est créé : la personne se connecte avec cette adresse, par n'importe quel mode
de connexion (compte Google, Microsoft ou GitHub de cette adresse, ou mot de passe choisi par « Mot de passe oublié »
ou par un lien créé depuis la page Utilisateurs ; « Paramètres › Connexion » lui reste fermé, comme tous les réglages)
et ne voit **que les pages où elle a été ajoutée** (pas celles ouvertes « à toute personne avec le lien »), qu'elle lit
et commente. Ni projet, ni espace personnel, ni chat, ni coffre, ni réglage : le serveur n'exécute pour elle que les
champs racines de la liste blanche `GUEST_ROOT_FIELDS` (`backend/src/graphql/security.ts`, plugin `guestGuardPlugin`
; un nouveau champ lui est fermé tant qu'on ne l'y ajoute pas), et les routes HTTP hors projet la refusent (compte
Google du coffre, forge). Le frontend lui donne une interface réduite (`components/GuestLayout.tsx` : la liste
« Pages partagées avec vous », la page ouverte, la déconnexion). Si l'envoi des e-mails est configuré, un e-mail
d'invitation lui donne le lien ; sinon le propriétaire le lui envoie (« Copier le lien »). L'inviter sur un projet,
dans l'application ou le passer administrateur en fait une personne ordinaire. La page Utilisateurs marque ces
comptes « invité des pages ».

## Notifications

Chaque notification vise soit tous les membres d'un projet, soit une personne (`notifications.user_id`).
La cloche propose d'activer les **notifications push** : l'appareil s'abonne (`push_subscriptions`,
clés VAPID générées au premier démarrage dans `app_settings`), le service worker (`frontend/src/sw.ts`,
`vite-plugin-pwa` en mode `injectManifest`) affiche la notification système même application fermée,
met à jour le badge de l'icône et ouvre la page concernée au clic. « Tester » envoie une notification
à tous ses appareils ; des conseils par système sont affichés quand elles sont bloquées.

**Ce que chacun reçoit** se règle dans Paramètres › Notifications (lien « Choisir ce que vous recevez »
dans la cloche) : les notifications sont regroupées en familles (`backend/src/notifications/preferences.ts`,
`PUSH_CATEGORIES` : demandes d'un agent, sessions terminées ou en erreur, sessions lancées par un agent,
tâches, mentions et réponses dans le fil d'une tâche, pull requests, planifications, workflows, contexte, pages
partagées, alertes des artefacts de données, budget des projets, ressources des projets et,
pour les administrateurs, alertes du serveur et de l'abonnement), chacune activable ou non. Le choix suit
la personne sur tous ses appareils (`user_settings`, clé `notifications.push`, qui ne garde que les
familles coupées : une famille ajoutée plus tard est reçue par défaut). Il filtre l'envoi push
(`pushService.deliver`) et les notifications du navigateur affichées par la cloche quand la fenêtre n'a
pas le focus ; la cloche elle-même affiche tout. Un type de notification absent des familles est toujours
envoyé. API : `pushPreferences`, `setPushPreference(category, enabled)`.

Une notification push de **demande d'autorisation** porte les boutons « Autoriser » et « Refuser » là où le
navigateur les affiche (Chrome, Edge, Android ; ailleurs, le clic ouvre la session). Le service worker répond par
`POST /api/push/action` avec un jeton signé propre au destinataire et à la demande (HMAC dérivé de la clé maîtresse,
24 h, `notifications/pushActions.ts`) : le serveur revérifie que la personne est toujours membre du projet, répond à
la demande en son nom et l'inscrit au journal d'audit (`request.answer`, `via: push`).

**Canaux hors navigateur** (`notifications/channels.ts`, table `notification_channels`) : webhook **Slack**, webhook
**Discord** ou **e-mail**, en plus de la cloche et du push. Un canal appartient à un projet (Réglages du projet,
administrateurs : les notifications adressées à tous ses membres y sont relayées) ou à une personne (Paramètres ›
Notifications : tout ce qu'elle verrait dans sa cloche). Chaque canal choisit ses familles (mêmes clés que
`PUSH_CATEGORIES` ; par défaut demandes, sessions, tâches, budget et alertes des artefacts), peut être mis en pause et testé ; l'adresse du
webhook est chiffrée et n'est jamais renvoyée (seuls l'hôte et ses quatre derniers caractères). Seules les adresses
`https://hooks.slack.com/…` et `https://discord.com/api/webhooks/…` sont acceptées. Le message porte un lien absolu
(`APP_URL`) vers la demande ou la session. **Anti-rafale** (`notifications/batcher.ts`) : par canal, la première
notification part aussitôt, les suivantes de la minute sont envoyées ensemble à la fin de la fenêtre ; une demande
d'un agent part toujours aussitôt. La mémoire de l'anti-rafale est celle de l'instance, vidée à l'arrêt. L'e-mail
part, comme tous les e-mails de Skipper, par l'API transactionnelle de **Brevo** (`notifications/mail.ts`,
`POST https://api.brevo.com/v3/smtp/email`) : clé d'API réglée dans Paramètres › Serveur › « Envoi des e-mails
(Brevo) » (chiffrée, vérifiée auprès de Brevo à l'enregistrement, e-mail de test) ou variables `BREVO_API_KEY` et
`MAIL_FROM` (expéditeur, défaut `Skipper <skipper@toolso.io>`, à valider dans Brevo), qui l'emportent. API :
`myNotificationChannels`, `projectNotificationChannels`, `create/update/delete/testNotificationChannel`,
`mailSettings`, `updateMailSettings`, `clearMailSettings`, `sendTestEmail`.

## Apparence

Paramètres › Apparence : thème **Système**, **Clair** ou **Sombre**, mémorisé dans le navigateur
(`skipper.theme`), appliqué avant le premier rendu par un script de `index.html` (`data-bs-theme`),
suivi par le transcript, les terminaux (xterm) et l'éditeur (CodeMirror). Toutes les couleurs sont des
variables CSS définies pour chaque thème (`theme.css`). Les Paramètres sont ouverts à tout le monde ;
seul l'onglet Serveur est réservé aux administrateurs.

## Super administrateur

Un administrateur peut être **super administrateur** (page Utilisateurs, accordé par un super
administrateur seulement) : il administre tous les projets, membre ou non (rôle effectif `admin`,
projets listés avec un badge « non membre », recherche étendue). Les listes de membres et les sessions
« de tout le monde » restent fondées sur l'appartenance. La page Utilisateurs (`/users`) invite, change
les rôles et supprime des comptes.

## Consommation et facture de la cellule

Page **Consommation** (`/billing`, menu du compte, administrateurs) : ce que la cellule coûtera au client à la fin
du mois, en **euros hors taxes**, mois par mois (`backend/src/billing/`, calcul pur et testé dans `statement.ts`).
Trois postes :

- **Abonnement** : forfait de l'offre (taille de la cellule) avec N projets compris, puis un prix mensuel par projet
  supplémentaire (projets hors espaces personnels existant à la fin du mois).
- **Travail des agents**, en **crédits** et en **équivalent jours-homme** (indicatif) : le coût des modèles de
  `usage_ledger` (USD au tarif API) est converti en crédits, vendus à un prix unitaire. Le client ne voit ni ce
  coût ni le taux de conversion : la requête `billingStatement` ne les renvoie (champ `operator` : coût réel, marge
  projetée) qu'à un super administrateur. Projection de fin de mois : le réalisé, plus les jours restants au rythme
  des 7 derniers jours.
- **Accompagnement CTO Toolso** : temps saisi par un super administrateur (date, heures, projet, description ;
  table `cto_time_entries`), facturé au tarif journalier.

Les tarifs (offre, prix du crédit, crédits par USD et par jour-homme, tarif et durée d'une journée de CTO, taux
USD → EUR) sont des réglages de la cellule (`app_settings`, clé `billing`), modifiables par un super administrateur
sur la même page. Convention pour une cellule client : Toolso y est super administrateur, le client administrateur.
**Unité des coûts dans toute l'interface** (`backend/src/billing/display.ts`) : dès que la facturation est configurée,
tous les coûts sortent du serveur **en crédits**, pour tout le monde : coût des sessions, tableau de bord, Paramètres →
Claude (consommation et budgets), workflows, jauge de contexte, événements du transcript (`total_cost_usd`,
`modelUsage.*.costUSD`, `usage`), message de plafond atteint. Les champs gardent leur nom (`costUsd`, `usd`…) mais
portent des crédits ; `Query.costDisplay` donne l'unité, que le front lit à la connexion (`formatCost`,
`costUnitLabel` de `lib/humanize.ts`). Les budgets saisis en crédits sont reconvertis en USD avant d'être enregistrés ;
le budget USD par session du formulaire de lancement n'est plus proposé. Le coût en USD n'apparaît plus que dans la
vue Toolso de la page Consommation. Sans facturation configurée (instance interne), tout reste en USD : **configurer
la facturation à la création d'une cellule client**.

## Consommation des projets et budget par projet

Relevé de `usage_ledger` (un enregistrement par tour facturé d'une session) sur les 7, 30 ou 90 derniers jours,
calculé par `backend/src/usage/report.ts` (query `usageReport(projectId, days)`) : total, nombre de tours et de
sessions, coût par projet, par modèle (colonne `models`), par jour et par semaine (lundi), et les 15 sessions les plus
coûteuses. Les totaux par projet, jour, semaine et session se recoupent (même source) ; jours dans le fuseau du
serveur Node. Deux entrées, même composant (`components/UsageReportView.tsx`) :

- **Paramètres › Consommation** (administrateurs de l'application) : tous les projets, avec le budget de chacun
  (modifiable sur place) ;
- onglet **Consommation** d'un projet (`/projects/:id/usage`, tous ses membres) : ce projet seul, et son budget
  (modifiable par ses administrateurs).

**Budget mensuel par projet** (`projects.monthly_budget_usd`, `backend/src/projects/budget.ts`), en plus du plafond
mensuel de chaque personne : la consommation du mois calendaire de toutes les sessions du projet s'y compare. Atteint,
le projet ne démarre plus de session et refuse les nouvelles instructions (`BUDGET_EXCEEDED`, vérifié aux mêmes
endroits que le plafond par personne : providers Claude et OpenCode, exécutions planifiées). Après chaque tour, les
membres sont prévenus à **80 %** (`project.budget_warning`) puis à **100 %** (`project.budget_exceeded`), une fois par
palier et par mois (`budget_alert_month`, `budget_alert_level`, réservés par un UPDATE conditionnel ; remis à zéro
quand le budget change). Mutation `setProjectBudget(projectId, monthlyBudgetUsd)` (administrateurs du projet ou de
l'application ; saisi dans l'unité d'affichage des coûts). Le coût de chaque session apparaît dans la liste des
sessions, l'infobulle de sa ligne dans la sidebar et son panneau ; celui de chaque tâche sur sa page, dans la liste et
sur sa carte du kanban.

## Paramètres par personne (Claude, OpenCode, GitHub, GitLab)

Page « Paramètres » (menu du bas de la sidebar). Chaque personne a ses réglages (table
`user_settings`, `backend/src/settings/userStore.ts`) et ses identifiants, rangés dans son coffre
personnel comme **jetons applicatifs** (voir « Coffre ») ; les réglages ne gardent que l'identifiant de
l'élément choisi. Les réglages Claude et GitHub qu'une version antérieure gardait pour toute
l'application sont repris au démarrage dans le coffre et les réglages du premier administrateur
(`settings/legacy.ts`).

**Claude** (`settings/claude.ts`) :

- **Authentification** : deux modes. `oauth` : le jeton d'abonnement Claude de la personne, obtenu
  **depuis l'interface** (`settings/login.ts` pilote `claude setup-token` dans un pseudo-terminal, en
  extrait l'URL d'autorisation claude.com, transmet le code collé, et lit l'écran du CLI reconstitué
  par un terminal headless) et rangé dans son coffre (élément `claude`, jamais révélable, renouvelé
  par Skipper), ou un élément `claude` existant choisi dans le coffre. `api_key` : un élément `anthropic`
  du coffre (clé API collée dans le coffre). Le secret du mode actif est passé à chaque session de
  la personne via `env` (`CLAUDE_CODE_OAUTH_TOKEN` ou `ANTHROPIC_API_KEY`), relu dans le coffre à
  chaque démarrage et journalisé sur l'élément ; sans identifiant utilisable, la session ne démarre pas.
- **Vérifier la connexion** : lance Claude Code sans prompt avec les identifiants du mode et lit
  `accountInfo()` (e-mail, abonnement) et `supportedModels()` ; le résultat est mémorisé
  (`claude.verification`) et alimente la liste des modèles de la personne.
- **Modèles** : modèles proposés à la création d'une session (`allowedModels`, vide = tous), modèle
  par défaut et modèle de repli. Le champ « Modèle » du formulaire de session devient une liste
  déroulante ; un modèle hors liste est refusé côté serveur.
- **Modèle par projet, par planification et par tâche** : un projet peut fixer le modèle de ses nouvelles
  sessions (`projects.default_model`) et celui des sessions de tâches selon la priorité (`projects.task_models`,
  ex. `{"low": "sonnet"}`), dans son formulaire. À la création d'une session Claude sans modèle choisi
  (`sessionService.create`), on prend celui de la priorité de la tâche (`startTaskSession`), sinon celui du
  projet, **seulement s'il est autorisé** par le compte Claude du propriétaire (sinon son modèle par défaut) ;
  il est alors écrit dans `config.model`. Le modèle d'un agent l'emporte. Une planification choisit le modèle
  de sa session (modale de planification) : elle peut tourner sur Sonnet pendant que les sessions manuelles
  restent sur Opus. « Confier à un agent » préremplit le modèle proposé pour la priorité. `Session.model`
  (configuration, sinon défaut du propriétaire) s'affiche dans la sidebar quand ce n'est pas Opus. Rien ne
  change tant que ces réglages sont vides.
- **Facturation** : plafond mensuel (USD, toutes les sessions de la personne), budget par défaut par
  session (`maxBudgetUsd` du SDK) et nombre d'étapes par défaut. À chaque fin de tour, le delta de
  `total_cost_usd` est enregistré dans `usage_ledger` (par session, projet et personne, ventilé par
  modèle) ; le plafond atteint bloque le démarrage des sessions et l'envoi d'instructions
  (`BUDGET_EXCEEDED`). Ce coût est une estimation au tarif API : avec un abonnement il n'est pas facturé.

- **Compte Claude de la cellule (« crédits Skipper »)** (`settings/cellClaude.ts`, Paramètres › Serveur) : un
  administrateur choisit un jeton de **son** coffre (abonnement `claude` ou clé `anthropic`), rangé dans `app_settings`
  (clé `claude.cell`, relue à chaque usage : rien à invalider entre instances bleu/vert). Il sert de **repli** à toute
  personne ou tout agent sans identifiant pour son mode actif (`UserClaudeSettings.usesCellAccount`) : `credentialEnv` le lit
  avec les droits de l'administrateur qui l'a choisi (`useToken(configuredById, …)`), l'usage étant journalisé au nom de
  la personne servie. Dès qu'une personne connecte son abonnement ou sa clé, ses sessions l'utilisent à la place. La
  vérification par le repli masque l'adresse et l'organisation du compte de la cellule. Sans compte de la cellule, rien ne
  change : chacun doit connecter le sien. `ClaudeAuthStatus.cellAccountAvailable` / `usesCellAccount` alimentent
  l'interface (badge « crédits Skipper »). La facturation de la cellule ne distingue pas encore les tours servis par le
  compte de la cellule de ceux servis par le compte d'une personne.

**Premiers pas** (`/welcome`, `pages/OnboardingPage.tsx`, `settings/onboarding.ts`) : assistant en cinq étapes —
bienvenue, Claude (crédits Skipper, abonnement ou clé API, avec la carte d'authentification de Paramètres), GitHub /
GitLab (sections de Paramètres), coffre (cas d'usage par type : Google, SSH, PostgreSQL, API, site web, AWS / Scaleway,
chacun ouvrant l'éditeur du coffre sur ce type), récapitulatif. Chaque cas d'usage est expliqué en deux lignes. L'état
des étapes se lit dans les réglages eux-mêmes ; seul l'avancement est gardé (`user_settings`, clé `onboarding` :
`dismissedAt`, `completedAt` ; mutation `updateOnboarding`). Ouverture d'office (`lib/onboarding.ts`) : sur le tableau
de bord, une fois par chargement, pour qui ne l'a ni passé ni terminé et n'a encore aucun compte à soi (ni Claude, ni
GitHub, ni GitLab) ; les personnes déjà installées ne le voient pas surgir. On le rouvre depuis le menu du compte
(« Premiers pas »), la palette de recherche ou la carte du tableau de bord (`OnboardingBanner`) ; `?step=claude|git|vault`
ouvre une étape.

**GitHub** (`settings/github.ts`, `settings/githubDevice.ts`) : une personne connecte **un ou plusieurs
comptes** (table `user_github_accounts`), par **connexion par code** (device flow de l'OAuth App
`GITHUB_CLIENT_ID`, sinon l'identifiant public du CLI GitHub ; `GITHUB_CLIENT_ID=none` la désactive) ou
en choisissant un **jeton personnel** déposé dans le coffre (élément `github`). Le jeton de chaque
compte est un jeton applicatif du coffre ; un jeton OAuth expirant est renouvelé par Skipper. Pour
chaque dépôt, le compte retenu est celui dont l'identifiant ou l'une des organisations possède le
dépôt, sinon le compte par défaut. Ce compte sert aux actions git de la personne (clone, fetch, pull,
push, création du dossier d'une session), à ses pull requests, et aux agents de ses sessions (credential helper
par variables d'environnement, jamais écrit sur disque ; identité des commits = celle du compte).

**GitLab** (`settings/gitlab.ts`, `settings/gitlabDevice.ts`) : même principe, table `user_gitlab_accounts`.
Un compte appartient à une **instance** (`host` : gitlab.com ou une instance auto-hébergée, jointe en https).
Connexion par **jeton personnel** déposé dans le coffre (élément `gitlab`, portées `api` et `write_repository`)
en indiquant l'instance, ou par **code** (device authorization grant, GitLab 17.2+) quand une application OAuth
de l'instance est configurée : `GITLAB_CLIENT_ID` (et `GITLAB_URL` hors gitlab.com, `GITLAB_CLIENT_SECRET` si
l'application est confidentielle) ; GitLab n'a pas de client public comme le CLI GitHub, donc sans
`GITLAB_CLIENT_ID` seuls les jetons personnels sont proposés. Les jetons OAuth (2 h) sont renouvelés par Skipper.
Une URL de dépôt est GitLab si son hôte est gitlab.com ou l'instance d'un compte de la personne ; le compte
retenu est celui de l'instance dont l'identifiant ou un groupe de premier niveau possède l'espace du dépôt,
sinon le compte par défaut. Il sert aux actions git de la personne (`gitAuthFor` : en-tête `oauth2:<jeton>`),
à la liste des dépôts du formulaire de projet (`gitlabRepositories`) et aux agents : credential helper pour
l'instance, `GITLAB_TOKEN` et `GITLAB_HOST` (lus par `glab`), identité des commits du compte GitLab quand le
dépôt du projet est sur GitLab.

**Merge requests GitLab** (`git/gitlabMergeRequests.ts`, API v4 `/projects/:id/merge_requests`) : un projet dont le
dépôt est sur GitLab (gitlab.com, ou une instance où **une personne du serveur** a connecté un compte : liste
`user_gitlab_accounts.host` relue au plus une fois par minute, `refreshKnownGitlabHosts`) a ses merge requests
traitées comme les pull requests GitHub, au même format (`PullRequest.forge = 'gitlab'`, `forgeName` « GitLab ») :
panneau git (liste, création, fusion et nettoyage), `tasks.pr_open` / `pr_register` (URL
`https://<instance>/<groupe>/<projet>/-/merge_requests/<n>`, groupes imbriqués compris), synchronisation des PR
suivies (de fond comprise : `syncTargets` préfère un membre qui a un compte de la forge du dépôt) et commentaire
de la revue de code. Le numéro est l'`iid` de la MR, le dépôt (`repo`) le chemin complet du projet. Les MR
ouvertes sont détaillées : pipeline du dernier commit (`head_pipeline` → `checksState`) et ses jobs (checks ; un
job `allow_failure` en échec est neutre), approbations (`reviewDecision` : APPROVED, REVIEW_REQUIRED ;
`detailed_merge_status` donne conflits, rebase nécessaire, blocages). La fenêtre de détail lit aussi commits et
diff. Brouillon = préfixe « Draft: ». Fusion merge ou squash (`PUT …/merge`, `squash`) ; pas de rebase à la
demande (refusé, l'option est masquée). Jeton : compte GitLab de la personne qui agit sur l'instance du dépôt
(`gitlabService.apiToken`), sinon « GitLab non connecté ». Limites : seules les MR du dépôt du projet sont suivies
(pas d'autre projet GitLab), `pr_open` avec `path` reste réservé aux clones GitHub.

**OpenCode** (`settings/opencode.ts`) : modèle par défaut (`fournisseur/modèle`), budget par session,
et la clé de chaque fournisseur de modèles (OpenAI, Anthropic, Google, OpenRouter, OpenCode Zen,
Mistral, DeepSeek, xAI, Groq) choisie parmi les jetons applicatifs du coffre ; « Actualiser la liste
des modèles » exécute `opencode models` dans l'image Docker avec ces clés (`settings/opencodeCheck.ts`).

**Serveur** (administrateurs) : santé, compte Claude de la cellule, sessions simultanées, mode maintenance, reprise des sessions
interrompues, limites d'utilisation de l'abonnement (voir « Modèle d'exécution »).

## OpenCode

Deuxième type de session d'agent (`backend/src/sessions/providers/opencode.ts`), au même rang que
Claude Code : mêmes options (mode d'autorisation, modèle, budget, outils pré-autorisés), même
transcript (les événements sont émis sous les types `claude.*` que l'interface sait afficher), mêmes
demandes d'autorisation et questions, mêmes outils MCP de Skipper (contexte, tâches, coffre,
worksessions, sessions, pages). Le serveur `opencode serve` tourne dans le conteneur du projet
(`docker exec`, image avec `opencode-ai` installé : reconstruire `deploy/runner`), joint par un tunnel
TCP ; ses serveurs MCP sont des **ponts** (`opencodeBridge.ts`) : Skipper écoute sur un port de l'hôte,
OpenCode lance par serveur un relais `node -e` qui s'annonce avec un jeton propre à la session, et
chaque connexion est servie par une instance neuve du serveur MCP in-process. La configuration et les
clés (`OPENCODE_CONFIG_CONTENT`, `OPENCODE_AUTH_CONTENT`, lues dans le coffre du propriétaire) ne
sont remises qu'au serveur OpenCode, et un plugin masque l'environnement aux outils de l'agent. L'état
de la conversation est reflété en base (`opencode_sessions`, `opencodeState.ts`) pour reprendre une
session après recréation du conteneur. Les décisions d'autorisation passent par les règles du projet
puis par les demandes humaines, comme pour Claude.

## Workflows

**Workflows** (`/workflows`, `/projects/:id/workflows`, `backend/src/workflows/`). Un workflow est un
**graphe** dessiné dans l'interface (canvas `@xyflow/react`, mise en page automatique) : un ou
plusieurs **déclencheurs** (manuel, avec ses **variables** déclarées — clé, libellé, obligatoire, valeur
par défaut, disponibles comme `{{input.ticket}}` ou `{{ticket | default: "…"}}` —, ou « tâche créée »
avec un filtre visuel sur la tâche), des nœuds **appel de modèle**, **tâche** (session qui traite une
tâche existante, dans le dossier de la tâche), **session** (session libre sur une branche donnée ou
propre à l'exécution — dossier repris s'il existe, sa session précédente archivée —, avec ou sans
attente du tour, terminée ou non ensuite), **créer une tâche**,
**condition** (règles visuelles imbriquées ou formule `nodes.review.json.approved and input.env ==
"prod"`, voir `expressions.ts`) et **fin** (sortie de l'exécution). Les arêtes d'une condition portent
sa branche oui / non ; un appel de modèle, une tâche, une session ou une création de tâche peuvent avoir
une branche « en cas d'erreur ». Le graphe est **validé** en continu (`graph.ts` : déclencheur absent,
arête orpheline, appel de modèle sans clé ni modèle, cycle, branches mal utilisées…) ; les erreurs
bloquent l'exécution, pas les avertissements.

**Appel de modèle** (nœud `callLlm`, `llm.ts`, `llmCall.ts`). Le nœud appelle **directement** un
modèle de langage, sans session ni outils : un **fournisseur** (proxy LiteLLM, OpenAI ou Anthropic) et la
**clé du coffre** correspondante (élément `litellm`, ou jeton applicatif OpenAI / Anthropic de la
personne), le **modèle**, la température et la longueur maximale de la réponse, un projet **Langfuse**
optionnel où tracer l'appel, des **instructions** (prompt système), le **prompt** (modèle rendu avec
`{{input.x}}` et `{{nodes.k.output}}`), une sortie **texte** ou **JSON** (forme attendue montrée au
modèle, réponse lue comme JSON dans `nodes.k.json`) et un délai (10 min par défaut). La clé est résolue
au nom du propriétaire de l'exécution ; l'enregistrement du nœud garde la sortie, le modèle qui a répondu
et les jetons consommés, le coût (rapporté par LiteLLM) s'ajoute à celui de l'exécution. Une réponse vide
ou non JSON met le nœud en échec (branche « en cas d'erreur » ou arrêt de l'exécution). Une **exécution** (`workflow_runs`) fige la définition,
avance nœud par nœud (`engine.ts`, journal détaillé, état de chaque nœud, coût cumulé, annulation),
et se lance à la main (choix du déclencheur, saisie des variables), en test, par planification
(`scheduler.ts`, toutes les 30 s), ou par une **tâche créée** dans le projet (`triggers.ts` : file
d'exécutions, au plus cinq actives par workflow, garde anti-boucle quand la tâche vient d'une session
du workflow lui-même). Les sessions ouvertes par une exécution appartiennent à la personne qui l'a
lancée (ou au propriétaire de la planification / du déclencheur) et travaillent avec ses comptes.
Notifications `workflow.run` et `workflow.failed` à la fin des exécutions.

## Ajouter un type d'agent

1. Implémenter `SessionProvider` (`backend/src/sessions/providers/provider.ts`) : `describe(ctx)` expose
   les champs de configuration au front (avec, si besoin, les réglages de la personne : modèles
   autorisés…), `start(ctx)` lance l'exécution dans `ctx.cwd` (workspace du projet), journalise via
   `ctx.emit` et sollicite l'humain via `ctx.ask` si besoin.
2. L'enregistrer dans `backend/src/sessions/providers/registry.ts`.

Le front génère automatiquement le formulaire de création à partir de `configFields`.

## API GraphQL

Toutes les opérations exigent une session (cookie), sauf `me`. Les erreurs de droits portent le code
`UNAUTHENTICATED` (pas connecté) ou `FORBIDDEN` (rôle insuffisant).

- `me` (utilisateur connecté, null sinon) ; `users` (administrateurs de l'application)
- `Project.permissionRules` ; `addProjectPermissionRule(projectId, toolName, ruleContent)`, `deleteProjectPermissionRule(id)` (membres)
- `Project.members`, `Project.myRole` ; `inviteProjectMember(projectId, email, role)`, `updateProjectMemberRole(projectId, userId, role)`, `removeProjectMember(projectId, userId)` (administrateurs du projet)
- `settings` (réglages Claude, statut d'authentification, modèles connus, consommation ; administrateurs de l'application) ; `updateClaudeSettings`, `setClaudeApiKey`, `clearClaudeOauthToken`, `verifyClaudeAuth(mode)`
- `AppSettings.server` (maintenance, sessions actives, reprise automatique) ; `setMaintenanceMode(enabled, message)`, `updateServerSettings(autoResumeInterrupted)`
- Connexion OAuth : `startClaudeLogin` (URL à ouvrir), `completeClaudeLogin(id, code)`, `cancelClaudeLogin`, `claudeLogin(id)`
- `providers` : types d'agents disponibles et leurs options
- `projects`, `project(id)` ; `createProject`, `updateProject`, `prepareProjectWorkspace`, `deleteProject`, `importProjectArchive(projectId, archive, context, tasks, settings)` (voir « Export et import »)
- `sessions(projectId, status, provider, limit, offset)`, `session(id)` avec `events(after, limit)` et `requests(status)`
- `createSession(input)` (`input.newWorksession { name, branch, label, baseRef }` ou `input.worksessionId` d'une work session libre, l'un des deux obligatoire), `startSession(id)`, `stopSession(id)`, `archiveSession(id)` (avec son dossier), `unarchiveSession(id)`, `relaunchSession(id, { name, instruction })`, `deleteSession(id, deleteBranch)` (avec son dossier) ; `Session.parentSession`, `Session.childSessions`
- `sendSessionMessage(id, text, attachments)`, `resumeSession(id)`, `interruptSession(id)`, `endSession(id)`, `updateSessionConfig(id, config)` ; `CreateSessionInput.attachments` et `Session.promptAttachments` (fichiers joints, voir « Lancer des sessions »)
- `requests(status, sessionId, limit, newestFirst)` (statut à null = tout l'historique), `request(id)` ; `answerRequest(id, response)`, `cancelRequest(id)`
- `Project.contextFolders`, `Project.contextInstructions`, `Project.contextChanges(limit)`, `contextInstruction(id)` avec `versions`, `searchContext(projectId, query)`
- `createContextFolder`, `renameContextFolder`, `moveContextFolder`, `deleteContextFolder`, `createContextInstruction`, `updateContextInstruction`, `deleteContextInstruction`, `restoreContextInstructionVersion`
- `notifications(unreadOnly, limit)`, `unreadNotificationCount` ; `markNotificationRead(id)`, `markAllNotificationsRead` ; subscription `notificationCreated`
- `Project.tasks(status)`, `tasks(projectId, status, priority, limit)`, `task(id)` ; `createTask`, `updateTask`, `deleteTask`, `startTaskSession(id, provider, config)`
- `githubPullRequests(projectId, state, limit)`, `githubPullRequest(projectId, number, repo)`, `githubPullRequestDraft(projectId, worksessionId)` ; `createPullRequest(projectId, worksessionId, title, body, base, draft)`, `mergePullRequest(projectId, number, method, cleanup, repo)` ; `Task.branch`, `Task.pullRequest`
- Tableaux de bord configurables : `boardLayout(scope)` (agencement résolu, catalogue, `canEdit`), `boardLayoutHistory(scope)` ; `updateBoardLayout(scope, layout, note)`, `resetBoardLayout(scope)`, `restoreBoardLayout(scope, version)`
- Pull requests suivies : `pullRequests(projectId, taskId, status, stage, limit)`, `pullRequest(id)`, `Task.pullRequests`, `Dashboard.pullRequests` ; `registerPullRequest(projectId, url, number, taskId, note)`, `updatePullRequest(id, input { status, note, taskId })`, `deletePullRequest(id)`, `syncPullRequests(projectId)`
- `Project.worksessions`, `worksession(id)` avec `sessions` et `terminals` ; `createWorksession(projectId, branch?, name?, baseRef?, label?)`, `deleteWorksession(id, deleteBranch)` ; `CreateSessionInput.worksessionId`, `createTerminal(..., worksessionId)` (API technique : l'interface ne manipule que des sessions)
- `Project.terminals`, `terminal(id)` ; `createTerminal(projectId, name)`, `closeTerminal(id)`, `deleteTerminal(id)` ; WebSocket `/terminals/<id>` (messages JSON `input`, `resize` / `data`, `exit`)
- Subscriptions SSE : `sessionEvents(sessionId)`, `sessionUpdated`, `requestCreated`, `requestUpdated`

## Scripts

| Commande              | Effet                                          |
| --------------------- | ---------------------------------------------- |
| `npm run dev`         | backend + frontend en mode développement       |
| `npm run build`       | build des deux packages                        |
| `npm run typecheck`   | vérification TypeScript des deux packages, du schéma GraphQL et des requêtes du front |
| `npm test`            | tests Vitest des deux packages (voir « Tests ») |
| `npm run db:up`       | démarre PostgreSQL (Docker)                    |
| `npm run db:down`     | arrête PostgreSQL                              |
| `npm run db:migrate`  | applique les migrations                        |
