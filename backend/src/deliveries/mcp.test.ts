import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Project } from '../projects/types.js';
import type { DeliveryPolicy } from './policy.js';
import type { DeployConfig } from './types.js';

// Réglages de livraison modifiés par une session : seule une session demandée par un administrateur du projet écrit,
// au nom de cette personne (compte de fusion, contrôle de l'élément du coffre), en ne changeant que les champs donnés.
const m = vi.hoisted(() => ({
  session: { id: 's', ownerId: 'agent', requestedById: 'stan', takenOverById: null } as Record<string, string | null>,
  users: {} as Record<string, { id: string; kind: string; name: string; email: string }>,
  roles: {} as Record<string, string>,
  config: null as DeployConfig | null,
  policy: null as DeliveryPolicy | null,
  setConfig: vi.fn(),
  setPolicy: vi.fn(),
  audit: vi.fn(),
}));
vi.mock('../sessions/service.js', () => ({ sessionService: { get: async () => m.session } }));
vi.mock('../approvals/service.js', () => ({
  sessionRequester: async (s: { takenOverById: string | null; requestedById: string | null; ownerId: string | null }) => {
    for (const id of [s.takenOverById, s.requestedById, s.ownerId]) if (id && m.users[id]?.kind === 'person') return m.users[id];
    return null;
  },
}));
vi.mock('../users/service.js', () => ({
  userService: { roleFor: async (id: string) => m.roles[id] ?? null, get: async (id: string) => m.users[id] },
}));
vi.mock('../users/repository.js', () => ({ userRepository: { findById: async (id: string) => m.users[id] ?? null } }));
vi.mock('../auth/access.js', () => ({ createAuthContext: (u: unknown) => ({ user: u }), requireProject: async () => 'viewer' }));
vi.mock('../audit/service.js', () => ({ auditService: { record: m.audit } }));
vi.mock('./service.js', () => ({ deliveryService: { getConfig: async () => m.config, setConfig: m.setConfig } }));
vi.mock('./autoMerge.js', () => ({ deliveryPolicyService: { get: async () => m.policy, set: m.setPolicy } }));

const { createDeliveriesMcpServer } = await import('./mcp.js');

const project = { id: 'p', name: 'Skipper' } as Project;

async function call(server: McpSdkServerConfigWithInstance, name: string, args: Record<string, unknown> = {}) {
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.instance.connect(serverSide);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(clientSide);
  try {
    const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return { text: res.content.map((c) => c.text).join('\n'), isError: Boolean(res.isError) };
  } finally {
    await client.close();
  }
}

const config = (over: Partial<DeployConfig> = {}): DeployConfig => ({
  projectId: 'p',
  vaultItem: 'skipper-1',
  command: 'deploy.sh --ref {sha}',
  branch: null,
  timeoutMinutes: 30,
  verifyCommand: 'curl -f localhost',
  verifyMinutes: 10,
  rollbackCommand: null,
  updatedById: 'stan',
  updatedAt: new Date('2026-11-29T10:00:00Z'),
  ...over,
});

beforeEach(() => {
  m.session = { id: 's', ownerId: 'agent', requestedById: 'stan', takenOverById: null };
  m.users = {
    stan: { id: 'stan', kind: 'person', name: 'Stan', email: 'stan@x' },
    lea: { id: 'lea', kind: 'person', name: 'Léa', email: 'lea@x' },
    agent: { id: 'agent', kind: 'agent', name: 'Ben', email: 'ben@x' },
  };
  m.roles = { stan: 'admin', lea: 'member', agent: 'admin' };
  m.config = null;
  m.policy = null;
  m.setConfig.mockReset().mockImplementation(async (_p: string, input: Partial<DeployConfig> | null) => (input ? config(input) : null));
  m.setPolicy.mockReset().mockImplementation(async (_p: string, rules: DeliveryPolicy['rules'], userId: string, opts: Partial<DeliveryPolicy>) => ({ ...opts, rules, mergeUserId: userId, projectId: 'p' }) as DeliveryPolicy);
  m.audit.mockReset();
});

const server = () => createDeliveriesMcpServer({ project, sessionId: 's', rightsHolderId: 'agent' });

describe('serveur MCP deliveries', () => {
  it('lit la mise en production et la politique', async () => {
    expect((await call(server(), 'deploy_config')).text).toContain('Aucune mise en production');
    m.config = config();
    const res = await call(server(), 'deploy_config');
    expect(res.text).toContain('deploy.sh --ref {sha}');
    expect(res.text).toContain('curl -f localhost');
    expect((await call(server(), 'policy')).text).toContain('Aucune politique');
  });

  it("modifie la mise en production au nom de l'administrateur qui a demandé la session, champs donnés seulement", async () => {
    m.config = config();
    const res = await call(server(), 'set_deploy_config', { timeout_minutes: 45, branch: '' });
    expect(res.isError).toBe(false);
    expect(m.setConfig).toHaveBeenCalledWith('p', expect.objectContaining({ vaultItem: 'skipper-1', command: 'deploy.sh --ref {sha}', timeoutMinutes: 45, branch: '', verifyCommand: 'curl -f localhost' }), 'stan');
    expect(m.audit).toHaveBeenCalledWith(expect.objectContaining({ action: 'delivery.config', actor: { sessionId: 's' } }));
  });

  it('exige vault_item et command sans configuration existante', async () => {
    const res = await call(server(), 'set_deploy_config', { timeout_minutes: 45 });
    expect(res.isError).toBe(true);
    expect(m.setConfig).not.toHaveBeenCalled();
  });

  it("refuse l'écriture quand la personne à l'origine n'est pas administratrice, même si l'agent l'est", async () => {
    m.session = { id: 's', ownerId: 'agent', requestedById: 'lea', takenOverById: null };
    const res = await call(server(), 'set_policy', { rules: [{ tag: 'auto', mode: 'auto_merge' }] });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("n'est pas administrateur");
    expect(m.setPolicy).not.toHaveBeenCalled();
  });

  it('refuse une session lancée sans personne', async () => {
    m.session = { id: 's', ownerId: 'agent', requestedById: null, takenOverById: null };
    const res = await call(server(), 'set_deploy_config', { remove: true });
    expect(res.isError).toBe(true);
    expect(m.setConfig).not.toHaveBeenCalled();
  });

  it('garde les réglages non donnés de la politique et fait de la personne le compte de fusion', async () => {
    m.policy = { projectId: 'p', rules: [{ tag: 'auto', mode: 'auto_merge' }], defaultMode: 'manual', reviewAll: true, maxAutoLevel: 1, autoDeploy: false, autoDeploySuspendedAt: null, autoDeploySuspendedReason: null, vetoMaxLevel: 2, vetoMinutes: 45, vetoHours: '9-18', vetoSuspendedAt: null, vetoSuspendedReason: null, dailyDigest: true, mergeUserId: 'old', updatedAt: new Date() };
    const res = await call(server(), 'set_policy', { veto_max_level: -1 });
    expect(res.isError).toBe(false);
    expect(m.setPolicy).toHaveBeenCalledWith('p', [{ tag: 'auto', mode: 'auto_merge' }], 'stan', { defaultMode: 'manual', reviewAll: true, maxAutoLevel: 1, autoDeploy: false, vetoMaxLevel: null, vetoMinutes: 45, vetoHours: '9-18', dailyDigest: true });
    expect(res.text).toContain('Stan');
  });

  it('refuse la mise en production automatique sans mise en production configurée', async () => {
    const res = await call(server(), 'set_policy', { rules: [{ tag: 'auto', mode: 'auto_merge' }], auto_deploy: true });
    expect(res.isError).toBe(true);
    expect(m.setPolicy).not.toHaveBeenCalled();
  });
});
