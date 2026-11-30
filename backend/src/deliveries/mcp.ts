import { createSdkMcpServer, tool, type McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { sessionRequester } from '../approvals/service.js';
import { auditService } from '../audit/service.js';
import { createAuthContext, requireProject } from '../auth/access.js';
import { AppError } from '../errors.js';
import type { Project } from '../projects/types.js';
import { sessionService } from '../sessions/service.js';
import { userRepository } from '../users/repository.js';
import { userService } from '../users/service.js';
import { ROLE_RANK, type User } from '../users/types.js';
import { deliveryPolicyService } from './autoMerge.js';
import type { DeliveryPolicy } from './policy.js';
import { deliveryService } from './service.js';
import type { DeployConfig, DeployConfigInput } from './types.js';

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
const failure = (t: string) => ({ content: [{ type: 'text' as const, text: t }], isError: true });

/**
 * Outils libres du serveur `deliveries` : lecture seule. Modifier la mise en production ou la politique de livraison
 * passe par l'autorisation de la personne, et n'est permis qu'à une session dont la personne à l'origine est
 * administratrice du projet (les mêmes droits que les mutations setDeployConfig / setDeliveryPolicy).
 */
export const DELIVERIES_FREE_TOOLS = ['mcp__deliveries__deploy_config', 'mcp__deliveries__policy'];

/** Paragraphe du prompt système qui présente le serveur `deliveries`. */
export function deliveriesPromptSummary(): string {
  return "Réglages de livraison du projet (serveur MCP `deliveries`, les mêmes que l'onglet Livraisons) : `deploy_config` montre la mise en production configurée (serveur SSH du coffre, commande avec `{sha}` / `{branch}`, branche dont la CI doit être verte, délai, vérification et retour arrière), `policy` la politique de livraison (étiquettes de tâche en fusion automatique ou manuelle, mode par défaut, relecture de toutes les PR, plafond de risque, mise en production automatique, délai d'opposition, bilan quotidien). `set_deploy_config` et `set_policy` les modifient (seuls les champs donnés changent ; `remove: true` retire le réglage) : réservé aux sessions dont la personne à l'origine est administratrice du projet, toujours sous son autorisation, et seulement à sa demande. Enregistrer la politique fait de cette personne le compte avec lequel Skipper fusionne, et réarme la mise en production automatique et le délai d'opposition suspendus : dis-le-lui. Décris ce que tu as changé dans ta réponse.";
}

export interface DeliveriesMcpContext {
  project: Project;
  sessionId: string;
  /** Personne dont les droits valent pour la session (celle qui a pris la main, sinon le propriétaire) : lectures. */
  rightsHolderId: string | null;
}

const LEVELS = 'niveau de risque (0 à 3, voir .skipper/risk.json)';

/** Mise en production d'un projet, lisible par un agent. */
export function describeDeployConfig(c: DeployConfig | null): string {
  if (!c) return 'Aucune mise en production configurée pour ce projet. `set_deploy_config` pour en configurer une (élément SSH du coffre et commande).';
  return [
    `Serveur SSH du coffre : ${c.vaultItem}`,
    `Commande : ${c.command}`,
    `Branche dont la CI doit être verte : ${c.branch ?? 'branche principale du projet'}`,
    `Délai maximal : ${c.timeoutMinutes} min`,
    c.verifyCommand ? `Vérification (toutes les minutes pendant ${c.verifyMinutes} min, doit sortir en 0) : ${c.verifyCommand}` : 'Vérification : aucune',
    c.rollbackCommand ? `Retour arrière si la vérification échoue : ${c.rollbackCommand}` : 'Retour arrière : aucun',
    `Modifiée le ${c.updatedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC${c.updatedById ? ` par ${c.updatedById}` : ''}`,
  ].join('\n');
}

const modeLabel = (m: string) => (m === 'auto_merge' ? 'fusion automatique' : 'manuelle');

/** Politique de livraison d'un projet, lisible par un agent. */
export function describePolicy(p: DeliveryPolicy | null, mergeUser?: User | null): string {
  if (!p) return 'Aucune politique de livraison : toutes les PR se fusionnent à la main (bouton « Livrer »). `set_policy` pour en enregistrer une.';
  return [
    `Règles par étiquette de tâche : ${p.rules.length ? p.rules.map((r) => `« ${r.tag} » → ${modeLabel(r.mode)}`).join(', ') : 'aucune'} (une étiquette manuelle l'emporte)`,
    `Mode des tâches sans règle : ${modeLabel(p.defaultMode)}`,
    `Relire aussi les PR en livraison manuelle : ${p.reviewAll ? 'oui' : 'non'}`,
    `Plafond de fusion sans personne : ${p.maxAutoLevel === null ? 'aucun (pas de borne par niveau)' : `${LEVELS} ≤ ${p.maxAutoLevel}`}`,
    `Mise en production automatique après une fusion automatique : ${p.autoDeploy ? 'oui' : 'non'}${p.autoDeploySuspendedAt ? ` — suspendue (${p.autoDeploySuspendedReason ?? 'sans raison'})` : ''}`,
    `Délai d'opposition : ${p.vetoMaxLevel === null ? 'aucun' : `niveaux jusqu'à ${p.vetoMaxLevel}, ${p.vetoMinutes} min, plage ${p.vetoHours} (heure de Paris)`}${p.vetoSuspendedAt ? ` — suspendu (${p.vetoSuspendedReason ?? 'sans raison'})` : ''}`,
    `Bilan quotidien dans #general : ${p.dailyDigest ? 'oui' : 'non'}`,
    `Compte de fusion : ${mergeUser ? `${mergeUser.name || mergeUser.email} (${mergeUser.id})` : p.mergeUserId ?? '—'}`,
  ].join('\n');
}

export function createDeliveriesMcpServer(ctx: DeliveriesMcpContext): McpSdkServerConfigWithInstance {
  const { project, sessionId } = ctx;
  const run = async (fn: () => Promise<string>) => {
    try {
      return text(await fn());
    } catch (err) {
      return failure(`Erreur : ${(err as Error).message}`);
    }
  };
  const requireReader = async () => {
    if (!ctx.rightsHolderId) throw new AppError('Session sans propriétaire : réglages de livraison indisponibles');
    const user = await userRepository.findById(ctx.rightsHolderId);
    if (!user) throw new AppError('Propriétaire de la session introuvable');
    await requireProject(createAuthContext(user), project.id, 'viewer');
  };
  /** Personne à l'origine de la session (prise en main, demandeuse, propriétaire), administratrice du projet. */
  const requireAdmin = async (): Promise<User> => {
    const session = await sessionService.get(sessionId);
    if (!session) throw new AppError('Session introuvable');
    const person = await sessionRequester(session);
    if (!person) throw new AppError("Aucune personne à l'origine de cette session : seule une session demandée par un administrateur du projet peut modifier les réglages de livraison");
    const role = await userService.roleFor(person.id, project.id);
    if (role === null || ROLE_RANK[role] < ROLE_RANK.admin) {
      throw new AppError(`${person.name || person.email} n'est pas administrateur du projet : seule une session demandée par un administrateur peut modifier les réglages de livraison`, 'FORBIDDEN');
    }
    return person;
  };
  const audit = (action: string, details: Record<string, unknown>) =>
    auditService.record({ projectId: project.id, actor: { sessionId }, action, targetType: 'project', targetId: project.id, targetLabel: project.name, details });
  const mergeUserOf = (p: DeliveryPolicy | null) => (p?.mergeUserId ? userService.get(p.mergeUserId).catch(() => null) : Promise.resolve(null));

  return createSdkMcpServer({
    name: 'deliveries',
    version: '1.0.0',
    tools: [
      tool('deploy_config', `Mise en production configurée du projet "${project.name}" (serveur SSH, commande, branche, délai, vérification, retour arrière).`, {}, async () =>
        run(async () => {
          await requireReader();
          return describeDeployConfig(await deliveryService.getConfig(project.id));
        }),
      ),
      tool(
        'set_deploy_config',
        "Modifie la mise en production du projet (seuls les champs donnés changent ; sans configuration existante, vault_item et command sont requis). Réservé aux sessions demandées par un administrateur du projet ; à faire seulement à sa demande.",
        {
          vault_item: z.string().optional().describe('Nom de l’élément SSH du coffre du projet sur lequel lancer la commande'),
          command: z.string().optional().describe('Commande de déploiement ; {sha} et {branch} sont remplacés par le commit vérifié et sa branche'),
          branch: z.string().optional().describe('Branche dont la CI doit être verte (chaîne vide : branche principale du projet)'),
          timeout_minutes: z.number().int().min(1).max(120).optional().describe('Délai maximal de la commande (défaut 30)'),
          verify_command: z.string().optional().describe('Vérification relancée toutes les minutes après la commande, doit sortir en 0 (chaîne vide : aucune)'),
          verify_minutes: z.number().int().min(1).max(60).optional().describe('Durée de la vérification (défaut 10)'),
          rollback_command: z.string().optional().describe('Retour arrière si la vérification échoue ; {previous_sha} : dernier commit déployé (chaîne vide : aucun ; exige une vérification)'),
          remove: z.boolean().optional().describe('true : retirer la mise en production du projet'),
        },
        async (args) =>
          run(async () => {
            const person = await requireAdmin();
            if (args.remove) {
              await deliveryService.setConfig(project.id, null, person.id);
              await audit('delivery.config', { vaultItem: null, command: null, branch: null, via: 'session' });
              return 'Mise en production retirée du projet.';
            }
            const current = await deliveryService.getConfig(project.id);
            const vaultItem = args.vault_item ?? current?.vaultItem;
            const command = args.command ?? current?.command;
            if (!vaultItem || !command) throw new AppError('Aucune mise en production configurée : donne vault_item et command');
            const input: DeployConfigInput = {
              vaultItem,
              command,
              branch: args.branch !== undefined ? args.branch : current?.branch ?? null,
              timeoutMinutes: args.timeout_minutes ?? current?.timeoutMinutes ?? null,
              verifyCommand: args.verify_command !== undefined ? args.verify_command : current?.verifyCommand ?? null,
              verifyMinutes: args.verify_minutes ?? current?.verifyMinutes ?? null,
              rollbackCommand: args.rollback_command !== undefined ? args.rollback_command : current?.rollbackCommand ?? null,
            };
            // Mêmes contrôles que l'interface : élément SSH du coffre visible de la personne, commande permise par l'élément.
            const saved = await deliveryService.setConfig(project.id, input, person.id);
            await audit('delivery.config', { vaultItem: saved?.vaultItem ?? null, command: saved?.command ?? null, branch: saved?.branch ?? null, via: 'session' });
            return `Mise en production enregistrée au nom de ${person.name || person.email} :\n${describeDeployConfig(saved)}`;
          }),
      ),
      tool('policy', `Politique de livraison du projet "${project.name}" (fusion automatique par étiquette, plafond de risque, mise en production automatique, délai d'opposition, bilan, compte de fusion).`, {}, async () =>
        run(async () => {
          await requireReader();
          const p = await deliveryPolicyService.get(project.id);
          return describePolicy(p, await mergeUserOf(p));
        }),
      ),
      tool(
        'set_policy',
        "Modifie la politique de livraison du projet (seuls les champs donnés changent ; rules remplace toute la liste). La personne à l'origine de la session devient le compte de fusion ; enregistrer réarme la mise en production automatique et le délai d'opposition suspendus. Réservé aux sessions demandées par un administrateur du projet ; à faire seulement à sa demande.",
        {
          rules: z
            .array(z.object({ tag: z.string().describe('Étiquette de tâche'), mode: z.enum(['manual', 'auto_merge']).describe('manual : fusion par une personne ; auto_merge : fusion par Skipper après contrôle et relecture') }))
            .optional()
            .describe('Règles par étiquette (20 au plus), remplacent les actuelles'),
          default_mode: z.enum(['manual', 'auto_merge']).optional().describe('Mode des tâches sans règle (défaut manual)'),
          review_all: z.boolean().optional().describe('Contrôler et relire aussi les PR en livraison manuelle (sans les fusionner)'),
          max_auto_level: z.number().int().min(-1).max(3).optional().describe('Niveau de risque maximal fusionné sans personne (0 à 3 ; -1 : pas de borne)'),
          auto_deploy: z.boolean().optional().describe('Mettre en production après une fusion automatique (mise en production configurée du projet)'),
          veto_max_level: z.number().int().min(-1).max(3).optional().describe("Niveaux au-dessus du plafond et au plus celui-ci : délai d'opposition au lieu d'un accord explicite (-1 : aucun)"),
          veto_minutes: z.number().int().min(5).max(1440).optional().describe("Durée du délai d'opposition (défaut 30)"),
          veto_hours: z.string().optional().describe("Plage horaire du délai d'opposition, heure de Paris (ex. « 9-19 »)"),
          daily_digest: z.boolean().optional().describe('Bilan quotidien des livraisons dans #general'),
          remove: z.boolean().optional().describe('true : retirer la politique (toutes les PR à la main)'),
        },
        async (args) =>
          run(async () => {
            const person = await requireAdmin();
            if (args.remove) {
              await deliveryPolicyService.set(project.id, [], person.id, {});
              await audit('delivery.policy', { rules: [], via: 'session' });
              return 'Politique de livraison retirée : toutes les PR se fusionnent à la main.';
            }
            const current = await deliveryPolicyService.get(project.id);
            const level = (v: number | undefined, cur: number | null | undefined) => (v === undefined ? cur ?? null : v < 0 ? null : v);
            const rules = args.rules ?? current?.rules ?? [];
            const opts = {
              defaultMode: args.default_mode ?? current?.defaultMode ?? 'manual',
              reviewAll: args.review_all ?? current?.reviewAll ?? false,
              maxAutoLevel: level(args.max_auto_level, current?.maxAutoLevel),
              autoDeploy: args.auto_deploy ?? current?.autoDeploy ?? false,
              vetoMaxLevel: level(args.veto_max_level, current?.vetoMaxLevel),
              vetoMinutes: args.veto_minutes ?? current?.vetoMinutes ?? 30,
              vetoHours: args.veto_hours ?? current?.vetoHours ?? '9-19',
              dailyDigest: args.daily_digest ?? current?.dailyDigest ?? false,
            };
            if (opts.autoDeploy && !(await deliveryService.getConfig(project.id))) throw new AppError("Mise en production automatique impossible : aucune mise en production n'est configurée (set_deploy_config)");
            const saved = await deliveryPolicyService.set(project.id, rules, person.id, opts);
            await audit('delivery.policy', { rules, ...opts, via: 'session' });
            if (!saved) return 'Politique vide : retirée (toutes les PR se fusionnent à la main).';
            return `Politique de livraison enregistrée ; les fusions automatiques se feront avec le compte de ${person.name || person.email} :\n${describePolicy(saved, person)}`;
          }),
      ),
    ],
  });
}
