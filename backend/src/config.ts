import os from 'node:os';
import path from 'node:path';

function env(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) {
    throw new Error(`Variable d'environnement manquante : ${name}`);
  }
  return value;
}

const logLevels = ['debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof logLevels)[number];

function logLevel(): LogLevel {
  const value = (process.env.LOG_LEVEL || 'info').trim().toLowerCase();
  if (!(logLevels as readonly string[]).includes(value)) {
    throw new Error(`LOG_LEVEL invalide : ${value} (attendu : ${logLevels.join(', ')})`);
  }
  return value as LogLevel;
}

const logTimestamps = ['auto', 'on', 'off'] as const;
export type LogTimestamp = (typeof logTimestamps)[number];

function logTimestamp(): LogTimestamp {
  const value = (process.env.LOG_TIMESTAMP || 'auto').trim().toLowerCase();
  if (!(logTimestamps as readonly string[]).includes(value)) {
    throw new Error(`LOG_TIMESTAMP invalide : ${value} (attendu : ${logTimestamps.join(', ')})`);
  }
  return value as LogTimestamp;
}

export const config = {
  port: Number(env('PORT', '4000')),
  databaseUrl: env('DATABASE_URL', 'postgres://skipper:skipper@localhost:5432/skipper'),
  /** Binaire Claude Code du serveur, pour l'authentification du compte uniquement ; sinon celui du SDK. */
  claudeBin: process.env.CLAUDE_BIN || undefined,
  /** Image Docker des conteneurs de projet (seul environnement d'exécution) et limites par défaut. */
  runnerImage: process.env.SKIPPER_RUNNER_IMAGE || 'skipper-runner:latest',
  runnerMemory: process.env.SKIPPER_RUNNER_MEMORY || '1g',
  /** Plafond CPU par défaut des conteneurs (`--cpus`) ; vide : aucun plafond, les cœurs de l'hôte sont partagés équitablement (CFS) entre conteneurs et backend. */
  runnerCpus: process.env.SKIPPER_RUNNER_CPUS || '',
  /** Dossier commun contenant un sous-dossier par projet (workspace). */
  workspacesRoot: path.resolve(env('WORKSPACES_ROOT', path.join(os.homedir(), 'skipper-workspaces'))),
  /** URL publique de l'application (front) : cible des redirections après connexion, origine autorisée en CORS. */
  appUrl: env('APP_URL', 'http://localhost:5173').replace(/\/+$/, ''),
  /** URL publique de l'API (callback OAuth `${API_URL}/auth/google/callback`, attribut Secure des cookies). */
  apiUrl: env('API_URL', `http://localhost:${env('PORT', '4000')}`).replace(/\/+$/, ''),
  /**
   * Adresse des aperçus des work sessions, `*` à la place du nom de chaque aperçu : `https://*.apercu.skipper.toolso.io`
   * (DNS et certificat génériques, nginx qui envoie ces noms au backend), `http://*.localhost:4000` en local. Vide :
   * aperçus désactivés.
   */
  previewUrl: (process.env.PREVIEW_URL ?? '').trim().replace(/\/+$/, ''),
  /** Un aperçu sans visite ni lancement depuis ce nombre d'heures est arrêté (previews/idle.ts) ; 0 : jamais. */
  previewIdleHours: Math.max(0, Number(process.env.PREVIEW_IDLE_HOURS ?? 4) || 0),
  /** Identifiants OAuth Google (console Google Cloud, type « application Web »). */
  googleClientId: process.env.GOOGLE_CLIENT_ID ?? '',
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '',
  /**
   * Connexion Microsoft (Entra ID, inscription d'application « Web », URI de redirection `${API_URL}/auth/microsoft/callback`).
   * `MICROSOFT_TENANT` : `common` (comptes personnels et professionnels, défaut), `organizations`, `consumers` ou
   * l'identifiant d'un annuaire précis (seuls ses comptes peuvent alors se connecter).
   */
  microsoftClientId: process.env.MICROSOFT_CLIENT_ID ?? '',
  microsoftClientSecret: process.env.MICROSOFT_CLIENT_SECRET ?? '',
  microsoftTenant: (process.env.MICROSOFT_TENANT || 'common').trim(),
  /**
   * Connexion GitHub (OAuth App distincte de celle de la connexion par code `GITHUB_CLIENT_ID`, callback
   * `${API_URL}/auth/github/callback`).
   */
  githubLoginClientId: process.env.GITHUB_LOGIN_CLIENT_ID ?? '',
  githubLoginClientSecret: process.env.GITHUB_LOGIN_CLIENT_SECRET ?? '',
  /** Connexion par e-mail et mot de passe : active sauf `PASSWORD_LOGIN=off`. */
  passwordLogin: !/^(off|false|0|no)$/i.test((process.env.PASSWORD_LOGIN ?? '').trim()),
  /** Nom de l'instance dans le registre (couleur du déploiement bleu/vert), pour les journaux et le diagnostic. */
  instanceLabel: process.env.SKIPPER_INSTANCE || '',
  /** Drainage (SIGUSR2) : délai maximal d'attente de la fin des sessions et terminaux avant l'arrêt, en minutes. */
  drainTimeoutMinutes: Number(process.env.SKIPPER_DRAIN_TIMEOUT_MINUTES || 120),
  /** Niveau minimal du journal (debug, info, warn, error). */
  logLevel: logLevel(),
  /** Horodatage des lignes du journal : auto (absent quand pm2 ou journald datent déjà chaque ligne), on, off. */
  logTimestamp: logTimestamp(),
  /**
   * Forge Forgejo qui héberge les dépôts des projets « hébergés » (voir gitServer/). Sans `FORGEJO_URL` ni `FORGEJO_TOKEN`,
   * l'hébergement de dépôts est indisponible.
   */
  forgejo: {
    /** Adresse publique (navigateurs, conteneurs des sessions, URL de clone), ex. https://skipper.toolso.io/forge. */
    url: (process.env.FORGEJO_URL ?? '').replace(/\/+$/, ''),
    /** Adresse directe depuis le serveur (sans nginx), ex. http://127.0.0.1:3000 ; défaut : l'adresse publique. */
    internalUrl: (process.env.FORGEJO_INTERNAL_URL || process.env.FORGEJO_URL || '').replace(/\/+$/, ''),
    /** Jeton d'un compte administrateur de Forgejo (portée « all »). */
    token: process.env.FORGEJO_TOKEN ?? '',
    /** Organisation qui possède les dépôts des projets. */
    org: process.env.FORGEJO_ORG || 'skipper',
    /** Commande de la CLI Forgejo, pour créer les jetons des personnes (l'API ne le permet pas à un administrateur). */
    cli: (process.env.FORGEJO_CLI || 'docker exec forgejo forgejo').split(/\s+/).filter(Boolean),
    /** Secret des webhooks Forgejo → Skipper (signature HMAC). */
    webhookSecret: process.env.FORGEJO_WEBHOOK_SECRET ?? '',
    /**
     * Adresse à laquelle Forgejo joint Skipper pour ses webhooks ; défaut : l'adresse publique de l'API, qui suit l'instance
     * active du backend (bleu/vert : les ports des instances changent à chaque mise à jour).
     */
    webhookUrl: process.env.FORGEJO_WEBHOOK_URL || `${env('API_URL', `http://localhost:${env('PORT', '4000')}`).replace(/\/+$/, '')}/api/forge/webhook`,
    /**
     * Forges Forgejo d'autres serveurs (une autre cellule Skipper, par exemple) dont les dépôts peuvent servir de dépôt
     * à un projet : `FORGEJO_REMOTES="https://skipper-2.toolso.io/forge|<jeton>"`, plusieurs séparées par une virgule ou
     * un saut de ligne. Le jeton (portée repository et issue en écriture, user en lecture) est celui d'un compte de cette
     * forge qui a le droit d'écriture sur les dépôts : git, pull requests et commentaires passent par lui.
     */
    remotes: parseForgejoRemotes(process.env.FORGEJO_REMOTES ?? ''),
  },
};

/** Forges Forgejo distantes : « url|jeton » séparés par des virgules ou des sauts de ligne (voir `config.forgejo.remotes`). */
export function parseForgejoRemotes(text: string): { url: string; token: string }[] {
  return text
    .split(/[,\n]+/)
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const i = entry.lastIndexOf('|');
      return i < 0 ? null : { url: entry.slice(0, i).trim().replace(/\/+$/, ''), token: entry.slice(i + 1).trim() };
    })
    .filter((r): r is { url: string; token: string } => Boolean(r && /^https?:\/\//.test(r.url) && r.token));
}

/** Forgejo est-il configuré (hébergement de dépôts disponible) ? */
export const forgejoConfigured = (): boolean => Boolean(config.forgejo.url && config.forgejo.token);
